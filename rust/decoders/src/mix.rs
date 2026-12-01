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

fn effects_of(holder: Option<&Json>) -> Vec<Json> {
    match holder.and_then(|h| h.get("effects")) {
        Some(Json::Arr(items)) => items.clone(),
        _ => Vec::new(),
    }
}

/// Throw unless every declared effect is one this build executes, with parameters it can read, in a
/// place it can execute them. A track may not carry an effect even when the kind is executable: the
/// mixer runs chains on buses and on the master, and letting a track pass here would export audio
/// that silently differs from the document.
pub fn assert_renderable(mix: &Json) -> Result<(), String> {
    let walk = |label: &str, holder: Option<&Json>, effects_allowed: bool| -> Result<(), String> {
        for fx in effects_of(holder) {
            let kind = match fx.get("kind") {
                Some(Json::Str(s)) if !s.is_empty() => s.clone(),
                _ => "?".to_string(),
            };
            if !matches!(kind.as_str(), "reverb" | "delay") {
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

/// Mix rendered stems into one interleaved stereo buffer. stems: [{frames, l, r, route}];
/// mix: {buses: [{name, gain, effects}], master: {gain, effects}}. The receipt carries the sample
/// digest instead of the sample array, like the kba receipt.
fn render_mix(stems: &Json, mix: &Json, sample_rate: u32) -> Result<(Vec<f32>, usize, u32), String> {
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
            bus_effects.push(effects_of(Some(b)));
        }
    }
    let master_effects = effects_of(mix.get("master"));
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
        let l_items = match s.get("l") {
            Some(Json::Arr(items)) => items,
            _ => return Err("a stem carries no l channel".into()),
        };
        let r_items = match s.get("r") {
            Some(Json::Arr(items)) => items,
            _ => return Err("a stem carries no r channel".into()),
        };
        if route == "master" {
            for i in 0..n {
                let lv = match l_items.get(i) {
                    Some(Json::Num(v)) => *v as f32,
                    _ => 0.0,
                };
                let rv = match r_items.get(i) {
                    Some(Json::Num(v)) => *v as f32,
                    _ => 0.0,
                };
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
            let lv = match l_items.get(i) {
                Some(Json::Num(v)) => *v as f32,
                _ => 0.0,
            };
            let rv = match r_items.get(i) {
                Some(Json::Num(v)) => *v as f32,
                _ => 0.0,
            };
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

/// The mix as a receipt: frames, rate, channels and a digest of the samples.
pub fn mix_stems(stems: &Json, mix: &Json, sample_rate: u32) -> Result<Json, String> {
    let (samples, frames, rate) = render_mix(stems, mix, sample_rate)?;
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
        let mix = crate::json::parse(
            r#"{"tracks":[{"name":"drums","effects":[{"kind":"eq","note":"low shelf"}]}]}"#,
        )
        .unwrap();
        let e = assert_renderable(&mix).unwrap_err();
        assert_eq!(
            e,
            "track \"drums\" declares effect \"eq\" (low shelf), which this build does not execute - refusing rather than rendering something the mix does not say"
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
}
