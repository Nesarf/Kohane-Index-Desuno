// Kohane's mixer (deps/decoders/mix.mjs): gain, pan and bus routing over rendered stems, plus the
// two send-bus effects. The float semantics mirror the JS side exactly - Float32Array elements are
// read as f32, widened to f64 for the arithmetic, and written back as f32 with round-to-nearest -
// and the accumulation order is the JS loop order, so the rendered samples are bit-identical, not
// just close.
//
// Two things here exist only to keep that bit-identity. First, the tail of a reverb or a delay is
// computed by repeating the feedback multiplies rather than by taking logs: log() in V8 and log() in
// the Rust runtime agree to within an ulp, and an ulp in the tail is a whole extra frame of output.
// Second, a resolved parameter is snapped to a 1e-9 grid, because the normalised-to-physical map
// goes through pow(), which has the same problem; a billionth of a delay time is far below anything
// audible, and the grid constant is the part that matches.
use crate::json::Json;
use crate::md5;
use std::path::{Path, PathBuf};

pub fn pan_coeffs(pan: f64) -> (f64, f64) {
    let p = if pan.is_finite() { pan } else { 0.0 };
    let p = p.clamp(-1.0, 1.0);
    (
        ((p + 1.0) * std::f64::consts::PI / 4.0).cos(),
        ((p + 1.0) * std::f64::consts::PI / 4.0).sin(),
    )
}

// ---- the parameter model (deps/decoders/param.mjs) ------------------------------------------

/// One declared parameter: a physical range, a default, and the skew that maps the stored 0..1
/// curve position onto it. `skew` is not recomputed here from a midpoint - the log() that would
/// take is the same ulp problem - so the value is written out and the JS side is asked for it.
struct ParamSpec {
    id: &'static str,
    min: f64,
    max: f64,
    default: f64,
    skew: f64,
}

const REVERB_PARAMS: [ParamSpec; 5] = [
    ParamSpec { id: "roomSize", min: 0.0, max: 1.0, default: 0.5, skew: 1.0 },
    ParamSpec { id: "damping", min: 0.0, max: 1.0, default: 0.5, skew: 1.0 },
    ParamSpec { id: "width", min: 0.0, max: 1.0, default: 1.0, skew: 1.0 },
    ParamSpec { id: "preDelay", min: 0.0, max: 250.0, default: 20.0, skew: 1.0 },
    ParamSpec { id: "mix", min: 0.0, max: 1.0, default: 0.3, skew: 1.0 },
];

const DELAY_PARAMS: [ParamSpec; 3] = [
    // skew = log(0.5) / log((200 - 1) / (2000 - 1)): the middle of the control is 200 ms.
    ParamSpec { id: "time", min: 1.0, max: 2000.0, default: 250.0, skew: 0.30044121569325083 },
    ParamSpec { id: "feedback", min: 0.0, max: 0.95, default: 0.35, skew: 1.0 },
    ParamSpec { id: "mix", min: 0.0, max: 1.0, default: 0.25, skew: 1.0 },
];

/// Three bands, in the same order and over the same ranges as `EFFECT_PARAMS.eq` in param.mjs. The
/// skews are written out rather than derived, for the reason ParamSpec above gives: deriving one
/// takes a log(), and a log() is where two engines stop agreeing.
const EQ_PARAMS: [ParamSpec; 7] = [
    ParamSpec { id: "lowFreq", min: 20.0, max: 800.0, default: 120.0, skew: 0.4 },
    // skewFromMid 0 over -24..12: the middle of a gain control is 0 dB, not the arithmetic -6 dB.
    ParamSpec { id: "lowGain", min: -24.0, max: 12.0, default: 0.0, skew: 1.7095112913514545 },
    ParamSpec { id: "midFreq", min: 150.0, max: 8000.0, default: 1000.0, skew: 0.35 },
    ParamSpec { id: "midGain", min: -24.0, max: 12.0, default: 0.0, skew: 1.7095112913514545 },
    ParamSpec { id: "midQ", min: 0.2, max: 8.0, default: 1.0, skew: 0.5 },
    ParamSpec { id: "highFreq", min: 1000.0, max: 18000.0, default: 6000.0, skew: 0.5 },
    ParamSpec { id: "highGain", min: -24.0, max: 12.0, default: 0.0, skew: 1.7095112913514545 },
];

/// A stereo-linked peak compressor, matching `EFFECT_PARAMS.compressor` in param.mjs.
const COMPRESSOR_PARAMS: [ParamSpec; 5] = [
    // skewFromMid -14 over -60..0: the middle of the control is -14 dB, not the arithmetic -30.
    ParamSpec { id: "threshold", min: -60.0, max: 0.0, default: -14.0, skew: 2.6087275951256856 },
    ParamSpec { id: "ratio", min: 1.0, max: 20.0, default: 4.0, skew: 0.5 },
    ParamSpec { id: "attack", min: 0.1, max: 200.0, default: 10.0, skew: 0.4 },
    ParamSpec { id: "release", min: 10.0, max: 2000.0, default: 120.0, skew: 0.4 },
    ParamSpec { id: "makeup", min: -12.0, max: 24.0, default: 0.0, skew: 0.6309297535714574 },
];

/// A mid/side width stage, matching `EFFECT_PARAMS.imager` in param.mjs.
const IMAGER_PARAMS: [ParamSpec; 2] = [
    // skewFromMid 1 over 0..3: width 1.0 is the neutral setting, and the middle of the control is
    // where a neutral setting belongs rather than one third of the way along.
    ParamSpec { id: "width", min: 0.0, max: 3.0, default: 1.0, skew: 0.6309297535714574 },
    // skewFromMid 120 over 20..1000: the corner is a frequency, and a frequency control follows the
    // ear rather than the arithmetic - 510 Hz would be the middle of a linear one.
    ParamSpec { id: "bassMonoHz", min: 20.0, max: 1000.0, default: 120.0, skew: 0.3036945890004702 },
];

const PARAM_QUANTUM: f64 = 1e9;

fn snap_quantum(v: f64) -> f64 {
    (v * PARAM_QUANTUM).round() / PARAM_QUANTUM
}

fn from_normalised(n: f64, spec: &ParamSpec) -> f64 {
    let n = n.clamp(0.0, 1.0);
    let proportion = if spec.skew == 1.0 { n } else { n.powf(1.0 / spec.skew) };
    spec.min + proportion * (spec.max - spec.min)
}

/// JSON.stringify's rendering of a number, near enough for the one place it appears in a message.
fn json_number_literal(v: f64) -> String {
    if !v.is_finite() {
        "null".to_string()
    } else {
        format!("{v}")
    }
}

fn resolve_params(kind: &str, fx: &Json, specs: &[ParamSpec]) -> Result<Vec<f64>, String> {
    let stored = match fx.get("params") {
        Some(Json::Obj(_)) => fx.get("params"),
        _ => None,
    };
    if let Some(Json::Obj(pairs)) = stored {
        let known: Vec<&str> = specs.iter().map(|s| s.id).collect();
        for (key, _) in pairs {
            if !known.contains(&key.as_str()) {
                return Err(format!(
                    "effect \"{kind}\" has no parameter \"{key}\" (declared: {})",
                    known.join(", ")
                ));
            }
        }
    }
    let mut out = Vec::with_capacity(specs.len());
    for spec in specs {
        let stored_value = match stored {
            Some(Json::Obj(pairs)) => pairs.iter().find(|(k, _)| k == spec.id).map(|(_, v)| v),
            _ => None,
        };
        let n = match stored_value {
            None => {
                out.push(spec.default);
                continue;
            }
            Some(Json::Num(v)) => *v,
            // A non-numeric value is outside 0..1 by definition; report it the way JS does.
            _ => f64::NAN,
        };
        if !n.is_finite() || n < 0.0 || n > 1.0 {
            return Err(format!(
                "effect \"{kind}\" parameter \"{}\" is {}, outside 0..1 - parameters are stored normalised, so a physical value would be read as a curve position",
                spec.id,
                json_number_literal(n)
            ));
        }
        out.push(snap_quantum(from_normalised(n, spec)));
    }
    Ok(out)
}

struct ReverbParams {
    room_size: f64,
    damping: f64,
    width: f64,
    pre_delay: f64,
    mix: f64,
}

struct DelayParams {
    time: f64,
    feedback: f64,
    mix: f64,
}

fn reverb_params(fx: &Json) -> Result<ReverbParams, String> {
    let v = resolve_params("reverb", fx, &REVERB_PARAMS)?;
    Ok(ReverbParams {
        room_size: v[0],
        damping: v[1],
        width: v[2],
        pre_delay: v[3],
        mix: v[4],
    })
}

fn delay_params(fx: &Json) -> Result<DelayParams, String> {
    let v = resolve_params("delay", fx, &DELAY_PARAMS)?;
    Ok(DelayParams { time: v[0], feedback: v[1], mix: v[2] })
}

struct CompressorParams {
    threshold: f64,
    ratio: f64,
    attack: f64,
    release: f64,
    makeup: f64,
}

struct EqParams {
    low_freq: f64,
    low_gain: f64,
    mid_freq: f64,
    mid_gain: f64,
    mid_q: f64,
    high_freq: f64,
    high_gain: f64,
}

struct ImagerParams {
    width: f64,
    bass_mono_hz: f64,
}

fn eq_params(fx: &Json) -> Result<EqParams, String> {
    let v = resolve_params("eq", fx, &EQ_PARAMS)?;
    Ok(EqParams {
        low_freq: v[0],
        low_gain: v[1],
        mid_freq: v[2],
        mid_gain: v[3],
        mid_q: v[4],
        high_freq: v[5],
        high_gain: v[6],
    })
}

fn compressor_params(fx: &Json) -> Result<CompressorParams, String> {
    let v = resolve_params("compressor", fx, &COMPRESSOR_PARAMS)?;
    Ok(CompressorParams {
        threshold: v[0],
        ratio: v[1],
        attack: v[2],
        release: v[3],
        makeup: v[4],
    })
}

fn imager_params(fx: &Json) -> Result<ImagerParams, String> {
    let v = resolve_params("imager", fx, &IMAGER_PARAMS)?;
    Ok(ImagerParams { width: v[0], bass_mono_hz: v[1] })
}

// ---- tails ----------------------------------------------------------------------------------

/// How many times a gain has to multiply itself before it is below -60 dB. A loop of multiplies
/// rather than log(0.001)/log(g): the multiply is exact on both sides, the quotient is not.
fn repeats_to_60db(g: f64) -> u32 {
    if !(g > 0.0 && g < 1.0) {
        return 0;
    }
    let mut a = 1.0f64;
    let mut n = 0u32;
    while a >= 0.001 && n < 1_000_000 {
        a *= g;
        n += 1;
    }
    n
}

const REVERB_COMBS: [f64; 4] = [1116.0, 1188.0, 1277.0, 1356.0];
const REVERB_ALLPASSES: [f64; 2] = [556.0, 441.0];
const REVERB_SPREAD: f64 = 23.0;
const REVERB_FEEDBACK_BASE: f64 = 0.7;
const REVERB_FEEDBACK_RANGE: f64 = 0.28;
const REVERB_DAMPING_SCALE: f64 = 0.4;
const REVERB_ALLPASS_G: f64 = 0.5;
const REVERB_DC_BLOCK_HZ: f64 = 20.0;
/// The longest comb in the network, in samples at 44.1 kHz. Because the comb lengths scale with the
/// sample rate, this quotient is the repeat period in seconds at every rate.
const REVERB_LONGEST_COMB_SECONDS: f64 = (1356.0 + REVERB_SPREAD) / 44100.0;
const MAX_TAIL_SECONDS: f64 = 60.0;

fn effect_tail_seconds(fx: &Json) -> Result<f64, String> {
    let kind = match fx.get("kind") {
        Some(Json::Str(s)) if !s.is_empty() => s.clone(),
        _ => "?".to_string(),
    };
    match kind.as_str() {
        "reverb" => {
            let p = reverb_params(fx)?;
            let feedback = REVERB_FEEDBACK_BASE + REVERB_FEEDBACK_RANGE * p.room_size;
            let decay = repeats_to_60db(feedback) as f64 * REVERB_LONGEST_COMB_SECONDS;
            Ok(MAX_TAIL_SECONDS.min(p.pre_delay / 1000.0 + decay))
        }
        "delay" => {
            let p = delay_params(fx)?;
            let time_sec = p.time / 1000.0;
            let repeats = repeats_to_60db(p.feedback);
            if repeats == 0 {
                Ok(time_sec)
            } else {
                Ok(MAX_TAIL_SECONDS.min(time_sec * repeats as f64))
            }
        }
        // An EQ changes what is already there and adds nothing, so its tail is zero. That is also
        // why it is the one effect a per-track use would not be expensive in - the reason tracks are
        // refused above is the tail, and this effect has none.
        "eq" => {
            eq_params(fx)?;
            Ok(0.0)
        }
        // A compressor changes gain over time and stores no energy, so it adds no output either.
        "compressor" => {
            compressor_params(fx)?;
            Ok(0.0)
        }
        // A width stage moves energy between the two channels and adds none of its own. Its tail is
        // zero, which also means the only cost it shares with the EQ is the one tracks are refused
        // for: there is no tail, so a per-track use would not be expensive either.
        "imager" => {
            imager_params(fx)?;
            Ok(0.0)
        }
        _ => Err(format!("effect \"{kind}\" has no parameter model")),
    }
}

fn chain_tail_seconds(effects: &[Json]) -> Result<f64, String> {
    let mut t = 0.0;
    for fx in effects {
        t += effect_tail_seconds(fx)?;
    }
    Ok(t)
}

/// The effects one holder runs: its named chain first, then its own inline list.
///
/// A chain is a named list of the same effect objects an inline list holds, so naming one lets a bus
/// reuse a description instead of copying it. Expanding here rather than in the container is what
/// keeps a .kbm a record of what was written: the container hands back the chain table and the
/// reference, and what a reference means is a render's business. The order is stated rather than
/// implied - the chain runs, then whatever the holder adds of its own.
fn effects_of(mix: &Json, holder: Option<&Json>, label: &str) -> Result<Vec<Json>, String> {
    let mut out: Vec<Json> = Vec::new();
    let chain = match holder.and_then(|h| h.get("chain")) {
        Some(Json::Str(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    };
    if let Some(name) = chain {
        let list = mix.get("chains").and_then(|c| c.get(name.as_str()));
        match list {
            Some(Json::Arr(items)) => out.extend(items.iter().cloned()),
            _ => {
                return Err(format!(
                    "{label} names chain \"{name}\", which this mix does not declare"
                ))
            }
        }
    }
    if let Some(Json::Arr(items)) = holder.and_then(|h| h.get("effects")) {
        out.extend(items.iter().cloned());
    }
    Ok(out)
}

/// Throw unless every declared effect is one this build executes, with parameters it can read, in a
/// place it can execute them. A track may not carry an effect even when the kind is executable: the
/// mixer runs chains on buses and on the master, and letting a track pass here would export audio
/// that silently differs from the document.
pub fn assert_renderable(mix: &Json) -> Result<(), String> {
    let walk = |label: &str, holder: Option<&Json>, effects_allowed: bool| -> Result<(), String> {
        for fx in effects_of(mix, holder, label)? {
            let kind = match fx.get("kind") {
                Some(Json::Str(s)) if !s.is_empty() => s.clone(),
                _ => "?".to_string(),
            };
            if !matches!(kind.as_str(), "reverb" | "delay" | "eq" | "compressor" | "imager") {
                let note = match fx.get("note") {
                    Some(Json::Str(s)) if !s.is_empty() => format!(" ({s})"),
                    _ => String::new(),
                };
                return Err(format!(
                    "{label} declares effect \"{kind}\"{note}, which this build does not execute - refusing rather than rendering something the mix does not say"
                ));
            }
            if !effects_allowed {
                return Err(format!(
                    "{label} declares effect \"{kind}\", and effects run on buses and the master only - a per-track effect pays one tail for every track that carries it, which is the cost the send bus exists to avoid"
                ));
            }
            effect_tail_seconds(&fx).map_err(|inner| format!("{label} declares effect \"{kind}\": {inner}"))?;
        }
        Ok(())
    };
    if let Some(Json::Arr(tracks)) = mix.get("tracks") {
        for t in tracks {
            walk(&format!("track \"{}\"", str_of(t, "name")), Some(t), false)?;
        }
    }
    if let Some(Json::Arr(buses)) = mix.get("buses") {
        for b in buses {
            walk(&format!("bus \"{}\"", str_of(b, "name")), Some(b), true)?;
        }
    }
    walk("master", mix.get("master"), true)
}

// ---- effects --------------------------------------------------------------------------------

fn nonzero(v: usize) -> usize {
    v.max(1)
}

fn apply_reverb(l: &[f32], r: &[f32], len: usize, p: &ReverbParams, sample_rate: f64) -> (Vec<f32>, Vec<f32>, usize) {
    let tail_frames = (effect_tail_seconds_of_reverb(p) * sample_rate).ceil() as usize;
    let out_len = len + tail_frames;
    let mut out_l = vec![0f32; out_len];
    let mut out_r = vec![0f32; out_len];

    let scale = sample_rate / 44100.0;
    let feedback = REVERB_FEEDBACK_BASE + REVERB_FEEDBACK_RANGE * p.room_size;
    let comb_norm = ((1.0 - feedback * feedback) / REVERB_COMBS.len() as f64).sqrt();
    let damp = p.damping * REVERB_DAMPING_SCALE;
    let pre_delay_frames = ((p.pre_delay / 1000.0) * sample_rate).round() as usize;
    let wet1 = p.width / 2.0 + 0.5;
    let wet2 = (1.0 - p.width) / 2.0;
    let mix = p.mix;
    let dry = 1.0 - mix;
    let dc_coef = (1.0 - (2.0 * std::f64::consts::PI * REVERB_DC_BLOCK_HZ) / sample_rate).max(0.0);
    let mut dc_in = 0f64;
    let mut dc_out = 0f64;

    let comb_len = |base: f64, spread: f64| nonzero(((base + spread) * scale).round() as usize);
    let mut comb_l: Vec<(Vec<f32>, usize, f64)> = REVERB_COMBS
        .iter()
        .map(|b| (vec![0f32; comb_len(*b, 0.0)], 0usize, 0f64))
        .collect();
    let mut comb_r: Vec<(Vec<f32>, usize, f64)> = REVERB_COMBS
        .iter()
        .map(|b| (vec![0f32; comb_len(*b, REVERB_SPREAD)], 0usize, 0f64))
        .collect();
    let mut ap_l: Vec<(Vec<f32>, usize)> = REVERB_ALLPASSES
        .iter()
        .map(|b| (vec![0f32; comb_len(*b, 0.0)], 0usize))
        .collect();
    let mut ap_r: Vec<(Vec<f32>, usize)> = REVERB_ALLPASSES
        .iter()
        .map(|b| (vec![0f32; comb_len(*b, REVERB_SPREAD)], 0usize))
        .collect();

    let sample_at = |buf: &[f32], i: usize| -> f64 { if i < buf.len() { buf[i] as f64 } else { 0.0 } };

    for i in 0..out_len {
        let wet_in_l = if i >= pre_delay_frames {
            sample_at(l, i - pre_delay_frames)
        } else {
            0.0
        };
        let wet_in_r = if i >= pre_delay_frames {
            sample_at(r, i - pre_delay_frames)
        } else {
            0.0
        };
        let dry_l = sample_at(l, i);
        let dry_r = sample_at(r, i);
        let mono = (wet_in_l + wet_in_r) * 0.5;
        let blocked = mono - dc_in + dc_coef * dc_out;
        dc_in = mono;
        dc_out = blocked;
        let feed = blocked;
        let mut wet_l = 0f64;
        let mut wet_r = 0f64;
        for c in 0..REVERB_COMBS.len() {
            let (buf, idx, store) = &mut comb_l[c];
            let outl = buf[*idx] as f64;
            *store = outl * (1.0 - damp) + *store * damp;
            buf[*idx] = (feed + *store * feedback) as f32;
            *idx = if *idx + 1 >= buf.len() { 0 } else { *idx + 1 };
            wet_l += outl;

            let (buf, idx, store) = &mut comb_r[c];
            let outr = buf[*idx] as f64;
            *store = outr * (1.0 - damp) + *store * damp;
            buf[*idx] = (feed + *store * feedback) as f32;
            *idx = if *idx + 1 >= buf.len() { 0 } else { *idx + 1 };
            wet_r += outr;
        }
        wet_l *= comb_norm;
        wet_r *= comb_norm;
        for a in 0..REVERB_ALLPASSES.len() {
            let (buf, idx) = &mut ap_l[a];
            let bufl = buf[*idx] as f64;
            buf[*idx] = (wet_l + REVERB_ALLPASS_G * bufl) as f32;
            *idx = if *idx + 1 >= buf.len() { 0 } else { *idx + 1 };
            wet_l = bufl - REVERB_ALLPASS_G * wet_l;

            let (buf, idx) = &mut ap_r[a];
            let bufr = buf[*idx] as f64;
            buf[*idx] = (wet_r + REVERB_ALLPASS_G * bufr) as f32;
            *idx = if *idx + 1 >= buf.len() { 0 } else { *idx + 1 };
            wet_r = bufr - REVERB_ALLPASS_G * wet_r;
        }
        let wet_out_l = wet_l * wet1 + wet_r * wet2;
        let wet_out_r = wet_r * wet1 + wet_l * wet2;
        out_l[i] = (dry_l * dry + wet_out_l * mix) as f32;
        out_r[i] = (dry_r * dry + wet_out_r * mix) as f32;
    }
    (out_l, out_r, out_len)
}

fn effect_tail_seconds_of_reverb(p: &ReverbParams) -> f64 {
    let feedback = REVERB_FEEDBACK_BASE + REVERB_FEEDBACK_RANGE * p.room_size;
    let decay = repeats_to_60db(feedback) as f64 * REVERB_LONGEST_COMB_SECONDS;
    MAX_TAIL_SECONDS.min(p.pre_delay / 1000.0 + decay)
}

fn apply_delay(l: &[f32], r: &[f32], len: usize, p: &DelayParams, sample_rate: f64) -> (Vec<f32>, Vec<f32>, usize) {
    let time_sec = p.time / 1000.0;
    let repeats = repeats_to_60db(p.feedback);
    let tail_sec = if repeats == 0 { time_sec } else { MAX_TAIL_SECONDS.min(time_sec * repeats as f64) };
    let tail_frames = (tail_sec * sample_rate).ceil() as usize;
    let out_len = len + tail_frames;
    let mut out_l = vec![0f32; out_len];
    let mut out_r = vec![0f32; out_len];

    let delay_frames = time_sec * sample_rate;
    let whole = delay_frames.floor() as usize;
    let frac = delay_frames - delay_frames.floor();
    let buf_len = nonzero(whole + 2);
    let mut line_l = vec![0f32; buf_len];
    let mut line_r = vec![0f32; buf_len];
    let feedback = p.feedback;
    let mix = p.mix;
    let dry = 1.0 - mix;
    let mut idx = 0usize;

    let wrap = |v: isize| -> usize { (((v % buf_len as isize) + buf_len as isize) % buf_len as isize) as usize };
    let sample_at = |buf: &[f32], i: usize| -> f64 { if i < buf.len() { buf[i] as f64 } else { 0.0 } };

    for i in 0..out_len {
        let i0 = wrap(idx as isize - whole as isize);
        let i1 = wrap(i0 as isize - 1);
        let tap_l = sample_at(&line_l, i0) * (1.0 - frac) + sample_at(&line_l, i1) * frac;
        let tap_r = sample_at(&line_r, i0) * (1.0 - frac) + sample_at(&line_r, i1) * frac;
        let in_l = sample_at(l, i);
        let in_r = sample_at(r, i);
        line_l[idx] = (in_l + tap_l * feedback) as f32;
        line_r[idx] = (in_r + tap_r * feedback) as f32;
        out_l[i] = (in_l * dry + tap_l * mix) as f32;
        out_r[i] = (in_r * dry + tap_r * mix) as f32;
        idx += 1;
        if idx >= buf_len {
            idx = 0;
        }
    }
    (out_l, out_r, out_len)
}

/// One second-order section, normalised so a0 is 1.
struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

/// RBJ's cookbook coefficients for one band. Two shelves and a bell, the same three shapes the JS
/// side implements and in the same order, because the round trip compares the two renders sample for
/// sample: a different formula would be a different filter, not a rounding difference.
///
/// The shelf slope is fixed at S = 1, which collapses alpha to sin(w0)/2 * sqrt(2).
fn eq_coeffs(kind: &str, f0: f64, gain_db: f64, q: f64, sample_rate: f64) -> Biquad {
    let nyquist = sample_rate * 0.49;
    let f = f0.max(1.0).min(nyquist);
    let w0 = (2.0 * std::f64::consts::PI * f) / sample_rate;
    let cosw = w0.cos();
    let sinw = w0.sin();
    let a = 10f64.powf(gain_db / 40.0);
    let (b0, b1, b2, a0, a1, a2);
    if kind == "bell" {
        let alpha = sinw / (2.0 * q.max(0.05));
        b0 = 1.0 + alpha * a;
        b1 = -2.0 * cosw;
        b2 = 1.0 - alpha * a;
        a0 = 1.0 + alpha / a;
        a1 = -2.0 * cosw;
        a2 = 1.0 - alpha / a;
    } else {
        let alpha = (sinw / 2.0) * std::f64::consts::SQRT_2;
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        if kind == "lowshelf" {
            b0 = a * ((a + 1.0) - (a - 1.0) * cosw + two_sqrt_a_alpha);
            b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosw);
            b2 = a * ((a + 1.0) - (a - 1.0) * cosw - two_sqrt_a_alpha);
            a0 = (a + 1.0) + (a - 1.0) * cosw + two_sqrt_a_alpha;
            a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosw);
            a2 = (a + 1.0) + (a - 1.0) * cosw - two_sqrt_a_alpha;
        } else {
            b0 = a * ((a + 1.0) + (a - 1.0) * cosw + two_sqrt_a_alpha);
            b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cosw);
            b2 = a * ((a + 1.0) + (a - 1.0) * cosw - two_sqrt_a_alpha);
            a0 = (a + 1.0) - (a - 1.0) * cosw + two_sqrt_a_alpha;
            a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cosw);
            a2 = (a + 1.0) - (a - 1.0) * cosw - two_sqrt_a_alpha;
        }
    }
    Biquad { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 }
}

/// One biquad over one channel. The state is f64 even though the signal is f32, which is what the JS
/// side does with its untyped locals: the sample is widened on read and narrowed on write, and the
/// memory between those two points is a double on both sides.
fn run_biquad(x: &[f32], c: &Biquad) -> Vec<f32> {
    let mut y = vec![0f32; x.len()];
    let (mut x1, mut x2, mut y1, mut y2) = (0f64, 0f64, 0f64, 0f64);
    for (i, item) in x.iter().enumerate() {
        let xi = *item as f64;
        let yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        x2 = x1;
        x1 = xi;
        y2 = y1;
        y1 = yi;
        y[i] = yi as f32;
    }
    y
}

fn apply_eq(l: &[f32], r: &[f32], len: usize, p: &EqParams, sample_rate: f64) -> (Vec<f32>, Vec<f32>, usize) {
    let mut stages: Vec<Biquad> = Vec::new();
    if p.low_gain != 0.0 {
        stages.push(eq_coeffs("lowshelf", p.low_freq, p.low_gain, 1.0, sample_rate));
    }
    if p.mid_gain != 0.0 {
        stages.push(eq_coeffs("bell", p.mid_freq, p.mid_gain, p.mid_q, sample_rate));
    }
    if p.high_gain != 0.0 {
        stages.push(eq_coeffs("highshelf", p.high_freq, p.high_gain, 1.0, sample_rate));
    }
    let mut cur_l = l.to_vec();
    let mut cur_r = r.to_vec();
    for c in &stages {
        cur_l = run_biquad(&cur_l, c);
        cur_r = run_biquad(&cur_r, c);
    }
    let mut out_l = vec![0f32; len];
    let mut out_r = vec![0f32; len];
    out_l.copy_from_slice(&cur_l[..len]);
    out_r.copy_from_slice(&cur_r[..len]);
    (out_l, out_r, len)
}

/// A stereo-linked peak compressor, matching `applyCompressor` in mix.mjs step for step.
///
/// Stereo-linked because the signal is almost centred: compressing the channels apart would pull the
/// image toward whichever side was louder at that instant. The detector is a one-pole follower with
/// separate attack and release coefficients, and the gain comes from the envelope rather than from
/// the instantaneous peak - an instant detector would click on every new peak.
fn apply_compressor(l: &[f32], r: &[f32], len: usize, p: &CompressorParams, sample_rate: f64) -> (Vec<f32>, Vec<f32>, usize) {
    let mut out_l = vec![0f32; len];
    let mut out_r = vec![0f32; len];
    let threshold = 10f64.powf(p.threshold / 20.0);
    let slope = 1.0 / p.ratio - 1.0;
    let makeup = 10f64.powf(p.makeup / 20.0);
    let atk_coef = (-1.0 / ((p.attack.max(0.01) / 1000.0) * sample_rate)).exp();
    let rel_coef = (-1.0 / ((p.release.max(1.0) / 1000.0) * sample_rate)).exp();
    let mut env = 0f64;
    for i in 0..len {
        let in_l = l[i];
        let in_r = r[i];
        let peak = (in_l.abs() as f64).max(in_r.abs() as f64);
        let coef = if peak > env { atk_coef } else { rel_coef };
        env = coef * env + (1.0 - coef) * peak;
        let mut gain = 1.0;
        if env > threshold && env > 0.0 {
            gain = (env / threshold).powf(slope);
        }
        out_l[i] = (in_l as f64 * gain * makeup) as f32;
        out_r[i] = (in_r as f64 * gain * makeup) as f32;
    }
    (out_l, out_r, len)
}

/// A mid/side width stage with the low end folded to mono, matching `applyImager` in mix.mjs.
///
/// The side is taken apart by frequency rather than scaled whole: subtracting a one-pole lowpass of
/// the side from the side itself leaves a one-pole highpass at the same corner, so the crossover is
/// the subtraction and needs no second filter and no second state. Width 1 is the identity above the
/// corner, and below it the stage still removes the side - that is the part a mono fold would throw
/// away anyway, so removing it early costs nothing a listener can hear in stereo.
fn apply_imager(l: &[f32], r: &[f32], len: usize, p: &ImagerParams, sample_rate: f64) -> (Vec<f32>, Vec<f32>, usize) {
    let mut out_l = vec![0f32; len];
    let mut out_r = vec![0f32; len];
    let width = p.width;
    // The same one-pole form mix.mjs writes: coefficient from exp(-2*pi*fc/sr), state per sample.
    let coef = if p.bass_mono_hz > 0.0 {
        1.0 - (-2.0 * std::f64::consts::PI * p.bass_mono_hz / sample_rate).exp()
    } else {
        0.0
    };
    let mut low_side = 0f64;
    for i in 0..len {
        let in_l = l[i] as f64;
        let in_r = r[i] as f64;
        let mid = (in_l + in_r) * 0.5;
        let side = (in_l - in_r) * 0.5;
        let mut shaped = side;
        if coef > 0.0 {
            low_side += coef * (side - low_side);
            shaped = side - low_side;
        }
        shaped *= width;
        out_l[i] = (mid + shaped) as f32;
        out_r[i] = (mid - shaped) as f32;
    }
    (out_l, out_r, len)
}

fn apply_effect(l: &[f32], r: &[f32], len: usize, fx: &Json, sample_rate: f64) -> Result<(Vec<f32>, Vec<f32>, usize), String> {
    let kind = match fx.get("kind") {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    };
    if kind == "delay" {
        let p = delay_params(fx)?;
        return Ok(apply_delay(l, r, len, &p, sample_rate));
    }
    if kind == "reverb" {
        let p = reverb_params(fx)?;
        return Ok(apply_reverb(l, r, len, &p, sample_rate));
    }
    if kind == "eq" {
        let p = eq_params(fx)?;
        return Ok(apply_eq(l, r, len, &p, sample_rate));
    }
    if kind == "compressor" {
        let p = compressor_params(fx)?;
        return Ok(apply_compressor(l, r, len, &p, sample_rate));
    }
    if kind == "imager" {
        let p = imager_params(fx)?;
        return Ok(apply_imager(l, r, len, &p, sample_rate));
    }
    Err(effect_tail_seconds(fx).err().unwrap_or_else(|| format!("effect \"{kind}\" is not executable")))
}

fn apply_chain(l: &[f32], r: &[f32], len: usize, effects: &[Json], sample_rate: f64) -> Result<(Vec<f32>, Vec<f32>, usize), String> {
    let mut cur_l = l.to_vec();
    let mut cur_r = r.to_vec();
    let mut cur_len = len;
    for fx in effects {
        let (nl, nr, nlen) = apply_effect(&cur_l, &cur_r, cur_len, fx, sample_rate)?;
        cur_l = nl;
        cur_r = nr;
        cur_len = nlen;
    }
    Ok((cur_l, cur_r, cur_len))
}

fn str_of(j: &Json, key: &str) -> String {
    match j.get(key) {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    }
}

fn num_of(j: &Json, key: &str) -> Option<f64> {
    match j.get(key) {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    }
}

/// One channel of a stem: either an inline array of numbers, or a reference to a raw sample file.
///
/// The file form exists because of the size the build actually renders. A stem of the piece is
/// 18.4M frames, and 18.4M numbers written as JSON text is around a gigabyte per channel - the
/// shape that is convenient for a four-voice fixture is the shape that stops the real mix from
/// crossing a process boundary. `f32le` is the default because kitStem and the build's stereo
/// stage both produce Float32Array data; `f64le` is there for a synth's dumped mono channel,
/// which is written as f64.
///
/// A file shorter than the stem's declared `frames` is refused rather than padded with silence:
/// the length is declared twice, so a disagreement means one of the two is wrong, and the wrong
/// one may be a truncated write. An inline array is not held to that standard, because its length
/// is visible in the file itself - a short one is a short one, not a claim that failed.
fn channel_of(stem: &Json, side: &str, base: Option<&Path>, declared: usize) -> Result<Vec<f32>, String> {
    match stem.get(side) {
        Some(Json::Arr(items)) => Ok(items
            .iter()
            .map(|v| match v {
                Json::Num(n) => *n as f32,
                _ => 0.0,
            })
            .collect()),
        Some(Json::Obj(_)) => {
            let holder = stem.get(side).expect("matched above");
            let name = str_of(holder, "path");
            if name.is_empty() {
                return Err(format!("a stem's {side} channel names no path"));
            }
            let format = {
                let f = str_of(holder, "format");
                if f.is_empty() {
                    "f32le".to_string()
                } else {
                    f
                }
            };
            let resolved = match base {
                Some(dir) if !Path::new(&name).is_absolute() => dir.join(&name),
                _ => PathBuf::from(&name),
            };
            let bytes = std::fs::read(&resolved)
                .map_err(|e| format!("cannot read the {side} channel {}: {e}", resolved.display()))?;
            let width = match format.as_str() {
                "f32le" => 4,
                "f64le" => 8,
                other => {
                    return Err(format!(
                        "the {side} channel {} of {} asks for format \"{other}\" (only f32le and f64le are read)",
                        resolved.display(),
                        stem.get("route").map(|_| "a stem").unwrap_or("a stem")
                    ))
                }
            };
            if bytes.len() % width != 0 {
                return Err(format!(
                    "the {side} channel {} is {} bytes, which is not a whole number of {format} samples",
                    resolved.display(),
                    bytes.len()
                ));
            }
            let got = bytes.len() / width;
            if got < declared {
                return Err(format!(
                    "the {side} channel {} holds {got} frames but the stem declares {declared}",
                    resolved.display()
                ));
            }
            let mut out = Vec::with_capacity(got);
            for chunk in bytes.chunks_exact(width) {
                out.push(if width == 4 {
                    f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
                } else {
                    f64::from_le_bytes([
                        chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6], chunk[7],
                    ]) as f32
                });
            }
            Ok(out)
        }
        _ => Err(format!("a stem carries no {side} channel")),
    }
}

/// A mono file read back as f64: the shape a synth dumps, and the shape the stereo stage wants
/// before it applies gain and pan. `format` is f64le by default, matching what `synth --dump`
/// writes.
pub fn read_mono(path: &Path, format: &str) -> Result<Vec<f64>, String> {
    let format = if format.is_empty() { "f64le" } else { format };
    let bytes = std::fs::read(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    let width = match format {
        "f32le" => 4,
        "f64le" => 8,
        other => {
            return Err(format!(
                "{} is asked for as \"{other}\" (only f32le and f64le are read)",
                path.display()
            ))
        }
    };
    if bytes.len() % width != 0 {
        return Err(format!(
            "{} is {} bytes, which is not a whole number of {format} samples",
            path.display(),
            bytes.len()
        ));
    }
    let mut out = Vec::with_capacity(bytes.len() / width);
    for chunk in bytes.chunks_exact(width) {
        out.push(if width == 4 {
            f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as f64
        } else {
            f64::from_le_bytes([
                chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6], chunk[7],
            ])
        });
    }
    Ok(out)
}

/// The build's stereo stage: one mono channel at a gain, placed at a pan. The product is computed
/// in f64 and rounded once on the way into f32, which is what assigning to a Float32Array does -
/// rounding the gain in first and the pan after would land on different samples.
///
/// It lives here rather than in the build script because a build that renders its voices with the
/// core and then widens them with the JS original is still a build that cannot run without the JS
/// original.
pub fn stereo_from_mono(mono: &[f64], pan: f64, gain: f64) -> (Vec<f32>, Vec<f32>) {
    let (pan_l, pan_r) = pan_coeffs(pan);
    let mut l = Vec::with_capacity(mono.len());
    let mut r = Vec::with_capacity(mono.len());
    for m in mono {
        let v = m * gain;
        l.push((v * pan_l) as f32);
        r.push((v * pan_r) as f32);
    }
    (l, r)
}

/// Mix rendered stems into one interleaved stereo buffer. stems: [{frames, l, r, route}];
/// mix: {buses: [{name, gain, effects}], master: {gain, effects}}. The receipt carries the sample
/// digest instead of the sample array, like the kba receipt.
///
/// `base` is the directory a relative channel path resolves against - the stems document's own
/// directory, so a set of stems and the files beside them move together.
fn render_mix_in(
    stems: &Json,
    mix: &Json,
    sample_rate: u32,
    base: Option<&Path>,
) -> Result<(Vec<f32>, usize, u32), String> {
    // Every public entry point reaches this one, so the check that a mix is renderable belongs here
    // rather than only at the tool: a caller that comes straight to the engine - a build script, a
    // test - gets the same refusal instead of a render that silently drops an effect it cannot run.
    assert_renderable(mix)?;
    let stems = match stems {
        Json::Arr(items) => items,
        _ => return Err("stems must be a list".into()),
    };
    let sr = sample_rate as f64;
    let mut stem_frames = 0usize;
    for s in stems {
        let n = num_of(s, "frames").unwrap_or(0.0) as usize;
        if n > stem_frames {
            stem_frames = n;
        }
    }
    let mut bus_names: Vec<String> = Vec::new();
    let mut bus_gain: Vec<f64> = Vec::new();
    let mut bus_effects: Vec<Vec<Json>> = Vec::new();
    if let Some(Json::Arr(buses)) = mix.get("buses") {
        for b in buses {
            bus_names.push(str_of(b, "name"));
            bus_gain.push(match num_of(b, "gain") {
                Some(g) if g.is_finite() => g,
                _ => 1.0,
            });
            bus_effects.push(effects_of(mix, Some(b), &format!("bus \"{}\"", str_of(b, "name")))?);
        }
    }
    let master_effects = effects_of(mix, mix.get("master"), "master")?;
    let master_gain = match mix.get("master").and_then(|m| num_of(m, "gain")) {
        Some(g) if g.is_finite() => g,
        _ => 1.0,
    };

    let mut bus_tail = 0usize;
    for effects in &bus_effects {
        let t = (chain_tail_seconds(effects)? * sr).ceil() as usize;
        if t > bus_tail {
            bus_tail = t;
        }
    }
    let frames = stem_frames + bus_tail + (chain_tail_seconds(&master_effects)? * sr).ceil() as usize;

    let mut out_l = vec![0f32; frames];
    let mut out_r = vec![0f32; frames];
    let mut bus_l: Vec<Vec<f32>> = (0..bus_names.len()).map(|_| vec![0f32; stem_frames]).collect();
    let mut bus_r: Vec<Vec<f32>> = (0..bus_names.len()).map(|_| vec![0f32; stem_frames]).collect();

    for s in stems {
        let n = (num_of(s, "frames").unwrap_or(0.0) as usize).min(stem_frames);
        let route = str_of(s, "route");
        let route = if route.is_empty() { "master".to_string() } else { route };
        let declared = num_of(s, "frames").unwrap_or(0.0) as usize;
        let l_items = channel_of(s, "l", base, declared)?;
        let r_items = channel_of(s, "r", base, declared)?;
        if route == "master" {
            for i in 0..n {
                let lv = l_items.get(i).copied().unwrap_or(0.0);
                let rv = r_items.get(i).copied().unwrap_or(0.0);
                out_l[i] = (out_l[i] as f64 + lv as f64) as f32;
                out_r[i] = (out_r[i] as f64 + rv as f64) as f32;
            }
            continue;
        }
        let bi = match bus_names.iter().position(|b| *b == route) {
            Some(i) => i,
            None => {
                let declared = if bus_names.is_empty() { "none".to_string() } else { bus_names.join(", ") };
                return Err(format!("track routed to unknown bus \"{route}\" (declared buses: {declared})"));
            }
        };
        for i in 0..n {
            let lv = l_items.get(i).copied().unwrap_or(0.0);
            let rv = r_items.get(i).copied().unwrap_or(0.0);
            bus_l[bi][i] = (bus_l[bi][i] as f64 + lv as f64) as f32;
            bus_r[bi][i] = (bus_r[bi][i] as f64 + rv as f64) as f32;
        }
    }

    for bi in 0..bus_names.len() {
        let g = bus_gain[bi];
        let (bl, br, blen) = if bus_effects[bi].is_empty() {
            (std::mem::take(&mut bus_l[bi]), std::mem::take(&mut bus_r[bi]), stem_frames)
        } else {
            apply_chain(&bus_l[bi], &bus_r[bi], stem_frames, &bus_effects[bi], sr)?
        };
        let touch = frames.min(blen);
        for i in 0..touch {
            out_l[i] = (out_l[i] as f64 + bl[i] as f64 * g) as f32;
            out_r[i] = (out_r[i] as f64 + br[i] as f64 * g) as f32;
        }
    }

    let (fin_l, fin_r, fin_frames) = if master_effects.is_empty() {
        (out_l, out_r, frames)
    } else {
        apply_chain(&out_l, &out_r, frames, &master_effects, sr)?
    };
    let mut samples = Vec::with_capacity(fin_frames * 2);
    for i in 0..fin_frames {
        samples.push((fin_l[i] as f64 * master_gain) as f32);
        samples.push((fin_r[i] as f64 * master_gain) as f32);
    }
    Ok((samples, fin_frames, sample_rate))
}

/// The inline-only entry point: every stem carries its channels as arrays, so nothing is read from
/// disk and a caller that has no directory to resolve against needs to know nothing.
fn render_mix(stems: &Json, mix: &Json, sample_rate: u32) -> Result<(Vec<f32>, usize, u32), String> {
    render_mix_in(stems, mix, sample_rate, None)
}

/// The mix as a receipt: frames, rate, channels and a digest of the samples.
pub fn mix_stems(stems: &Json, mix: &Json, sample_rate: u32) -> Result<Json, String> {
    mix_stems_in(stems, mix, sample_rate, None)
}

/// The receipt for a stems document whose channels may name files beside it.
pub fn mix_stems_in(
    stems: &Json,
    mix: &Json,
    sample_rate: u32,
    base: Option<&Path>,
) -> Result<Json, String> {
    let (samples, frames, rate) = render_mix_in(stems, mix, sample_rate, base)?;
    let mut bytes = Vec::with_capacity(samples.len() * 4);
    for s in &samples {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    let digest = md5::Md5::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect::<String>();
    Ok(Json::obj(vec![
        ("frames", Json::int(frames as i64)),
        ("sampleRate", Json::int(rate as i64)),
        ("channels", Json::int(2)),
        ("samplesMd5", Json::str(&digest)),
        ("samplesCount", Json::int(samples.len() as i64)),
    ]))
}

/// The mix itself, interleaved stereo at the given rate. A caller that is about to write a file needs
/// this and not the receipt - and until this round it could not have it, which is why the mix export
/// stayed on the JS side with a reason that had stopped being true.
pub fn mix_stems_pcm(stems: &Json, mix: &Json, sample_rate: u32) -> Result<(Vec<f32>, usize, u32), String> {
    render_mix(stems, mix, sample_rate)
}

/// The PCM for a stems document whose channels may name files beside it - the entry point a build
/// uses for a piece far too large to serialise into one JSON document.
pub fn mix_stems_pcm_in(
    stems: &Json,
    mix: &Json,
    sample_rate: u32,
    base: Option<&Path>,
) -> Result<(Vec<f32>, usize, u32), String> {
    render_mix_in(stems, mix, sample_rate, base)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pan_extremes_isolate_channels() {
        let (l, r) = pan_coeffs(-1.0);
        assert!((l - 1.0).abs() < 1e-12);
        assert!(r.abs() < 1e-12);
        let (l, r) = pan_coeffs(1.0);
        assert!(l.abs() < 1e-12);
        assert!((r - 1.0).abs() < 1e-12);
        let (l, r) = pan_coeffs(0.0);
        assert!((l - r).abs() < 1e-12);
    }

    #[test]
    fn unknown_bus_refuses() {
        let stems = crate::json::parse(
            r#"[{"frames":2,"l":[0.5,0.5],"r":[0.5,0.5],"route":"ghost"}]"#,
        )
        .unwrap();
        let mix = crate::json::parse(r#"{"buses":[{"name":"reverb","gain":0.5}],"master":{"gain":1}}"#).unwrap();
        let e = mix_stems(&stems, &mix, 44100).unwrap_err();
        assert_eq!(e, "track routed to unknown bus \"ghost\" (declared buses: reverb)");
    }

    #[test]
    fn undeclared_effect_refuses() {
        // "chorus" rather than a kind that merely happens to be missing today. This judge is about a
        // kind the build does not have, so the example has to be one nothing implements - it was eq,
        // then compressor, and each of those turned this into a passing render the day it landed.
        let mix = crate::json::parse(
            r#"{"tracks":[{"name":"drums","effects":[{"kind":"chorus","note":"low shelf"}]}]}"#,
        )
        .unwrap();
        let e = assert_renderable(&mix).unwrap_err();
        assert_eq!(
            e,
            "track \"drums\" declares effect \"chorus\" (low shelf), which this build does not execute - refusing rather than rendering something the mix does not say"
        );
    }

    #[test]
    fn unknown_parameter_refuses() {
        let mix = crate::json::parse(
            r#"{"buses":[{"name":"fx","effects":[{"kind":"reverb","params":{"wetness":0.5}}]}]}"#,
        )
        .unwrap();
        let e = assert_renderable(&mix).unwrap_err();
        assert_eq!(
            e,
            "bus \"fx\" declares effect \"reverb\": effect \"reverb\" has no parameter \"wetness\" (declared: roomSize, damping, width, preDelay, mix)"
        );
    }

    #[test]
    fn stems_sum_to_the_master() {
        let stems = crate::json::parse(
            r#"[{"frames":2,"l":[0.25,0.25],"r":[0.25,0.25],"route":"master"},{"frames":2,"l":[0.25,0.25],"r":[0.25,0.25],"route":"master"}]"#,
        )
        .unwrap();
        let mix = crate::json::parse(r#"{"master":{"gain":1}}"#).unwrap();
        let r = mix_stems(&stems, &mix, 44100).unwrap();
        assert_eq!(r.get("frames").unwrap().render(), "2");
        assert_eq!(r.get("channels").unwrap().render(), "2");
    }

    #[test]
    fn an_effect_extends_the_output() {
        let stems = crate::json::parse(
            r#"[{"frames":4,"l":[1,0,0,0],"r":[1,0,0,0],"route":"fx"}]"#,
        )
        .unwrap();
        let mix = crate::json::parse(
            r#"{"buses":[{"name":"fx","gain":1,"effects":[{"kind":"reverb","params":{"mix":0.5}}]}]}"#,
        )
        .unwrap();
        let r = mix_stems(&stems, &mix, 48000).unwrap();
        let frames: usize = r.get("frames").unwrap().render().parse().unwrap();
        assert!(frames > 4, "frames was {frames}");
    }

    // The EQ is the one effect with no tail, and that is the whole reason it can sit on a bus
    // without moving the output length. The parameters are given as curve positions, not as dB, so
    // this also holds the model's rule that a stored value is normalised.
    #[test]
    fn an_eq_renders_and_adds_no_length() {
        let stems = crate::json::parse(
            r#"[{"frames":4,"l":[1,0,0,0],"r":[1,0,0,0],"route":"fx"}]"#,
        )
        .unwrap();
        let mix = crate::json::parse(
            r#"{"buses":[{"name":"fx","gain":1,"effects":[{"kind":"eq","params":{"lowGain":0.6,"midGain":0.5,"highGain":0.4}}]}]}"#,
        )
        .unwrap();
        let r = mix_stems(&stems, &mix, 44100).unwrap();
        assert_eq!(r.get("frames").unwrap().render(), "4");
    }

    // The imager's job is a relationship rather than a level: it must keep the mid exactly and scale
    // only the side, and with the crossover at 0 it must not filter anything at all. Both are stated
    // arithmetically here rather than by ear, because a stage that quietly moved the mid would still
    // sound "wider" while losing the centre - which is the one thing a master must not do.
    #[test]
    fn an_imager_scales_the_side_and_keeps_the_mid() {
        let l = [0.5f32, 0.25];
        let r = [-0.5f32, 0.5];
        let wide = ImagerParams { width: 2.0, bass_mono_hz: 0.0 };
        let (out_l, out_r, len) = apply_imager(&l, &r, 2, &wide, 44100.0);
        assert_eq!(len, 2);
        for i in 0..2 {
            let mid = (l[i] as f64 + r[i] as f64) * 0.5;
            let side = (l[i] as f64 - r[i] as f64) * 0.5;
            assert!((out_l[i] as f64 - (mid + 2.0 * side)).abs() < 1e-6);
            assert!((out_r[i] as f64 - (mid - 2.0 * side)).abs() < 1e-6);
        }
        // Width 1 with the crossover off is the identity, sample for sample - that is what makes the
        // neutral setting neutral rather than merely close.
        let neutral = ImagerParams { width: 1.0, bass_mono_hz: 0.0 };
        let (same_l, same_r, _) = apply_imager(&l, &r, 2, &neutral, 44100.0);
        assert_eq!(same_l, l.to_vec());
        assert_eq!(same_r, r.to_vec());
    }

    // Only the tool used to call assert_renderable, so a caller that came straight to mix_stems - the
    // build script, a test - got a render that dropped an effect it could not run instead of a
    // refusal. Every public entry point reaches render_mix_in, so the check lives there now and this
    // judge asks the engine directly, with no tool in the way.
    //
    // The kind is chorus for the reason undeclared_effect_refuses gives: the example has to be one
    // nothing implements, or this stops being a refusal judge and becomes a render that succeeds.
    #[test]
    fn the_engine_checks_for_itself() {
        let stems = crate::json::parse(
            r#"[{"frames":4,"l":[0,0,0,0],"r":[0,0,0,0],"route":"fx"}]"#,
        )
        .unwrap();
        let mix = crate::json::parse(
            r#"{"buses":[{"name":"fx","effects":[{"kind":"chorus"}]}],"master":{"gain":1}}"#,
        )
        .unwrap();
        let err = mix_stems(&stems, &mix, 44100).unwrap_err();
        assert!(err.contains("effect \"chorus\""), "{err}");

        // And a mix that names a chain the table does not define is refused by the engine too.
        let chained = crate::json::parse(
            r#"{"buses":[{"name":"fx","chain":"ghost"}],"master":{"gain":1}}"#,
        )
        .unwrap();
        let err = mix_stems(&stems, &chained, 44100).unwrap_err();
        assert!(err.contains("chain \"ghost\""), "{err}");
    }

    // A stem's channels may point at files instead of carrying arrays. The form exists for the size
    // the real build renders, so the judge has to show that the two forms mix to the same samples -
    // that the file is read at all is not the interesting part.
    #[test]
    fn a_stem_may_carry_its_channels_as_files() {
        let dir = std::env::temp_dir().join("kid-mix-file-stems");
        std::fs::create_dir_all(&dir).unwrap();
        let l: [f32; 3] = [0.5, -0.25, 0.125];
        let r: [f32; 3] = [-0.5, 0.25, -0.125];
        let mut lb: Vec<u8> = Vec::new();
        let mut rb: Vec<u8> = Vec::new();
        for v in l {
            lb.extend_from_slice(&v.to_le_bytes());
        }
        for v in r {
            rb.extend_from_slice(&v.to_le_bytes());
        }
        std::fs::write(dir.join("a.l.f32"), &lb).unwrap();
        std::fs::write(dir.join("a.r.f32"), &rb).unwrap();

        let inline = crate::json::parse(
            r#"[{"frames":3,"l":[0.5,-0.25,0.125],"r":[-0.5,0.25,-0.125],"route":"master"}]"#,
        )
        .unwrap();
        let by_file = crate::json::parse(
            r#"[{"frames":3,"l":{"path":"a.l.f32"},"r":{"path":"a.r.f32"},"route":"master"}]"#,
        )
        .unwrap();
        let mix = crate::json::parse(r#"{"master":{"gain":1}}"#).unwrap();

        let (a, af, _) = mix_stems_pcm(&inline, &mix, 44100).unwrap();
        let (b, bf, _) = mix_stems_pcm_in(&by_file, &mix, 44100, Some(&dir)).unwrap();
        assert_eq!(af, bf);
        assert_eq!(a, b);
        // The path is relative, so without a base it resolves against the working directory, where
        // nothing by that name exists. That failure is what says the base was used rather than
        // ignored.
        assert!(mix_stems_pcm_in(&by_file, &mix, 44100, None).is_err());
    }

    // A truncated channel file is the failure this form can produce and an inline array cannot: the
    // length is declared twice, so a disagreement has to be reported rather than padded with
    // silence.
    #[test]
    fn a_channel_file_that_is_short_is_refused() {
        let dir = std::env::temp_dir().join("kid-mix-short-stem");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("b.l.f32"), 0f32.to_le_bytes()).unwrap();
        std::fs::write(dir.join("b.r.f32"), 0f32.to_le_bytes()).unwrap();
        let stems = crate::json::parse(
            r#"[{"frames":4,"l":{"path":"b.l.f32"},"r":{"path":"b.r.f32"},"route":"master"}]"#,
        )
        .unwrap();
        let mix = crate::json::parse(r#"{"master":{"gain":1}}"#).unwrap();
        let e = mix_stems_pcm_in(&stems, &mix, 44100, Some(&dir)).unwrap_err();
        assert!(e.contains("holds 1 frames but the stem declares 4"), "{e}");
    }
}
