// Keygen-music synthesis, ported from deps/decoders/synth.mjs. The score is data, the sound is
// generated on demand: oscillators (sine / square / saw / triangle / noise) with a per-note ADSR
// envelope, summed into one mono float stream and hard-clamped at the unit range. The float
// semantics mirror the JS side exactly - samples accumulate in f64, the noise is one xorshift32
// per note seeded from the pitch, and the envelope gates and releases at the same boundaries - so
// the non-sine waves render bit-identical and the sine wave differs only by libm's last digit.
//
// Two more shapes sit between the oscillator and the amplifier, matching the JS side operation for
// operation:
//
//   filter     a topology-preserving state-variable filter per voice, cutoff carried by its own ADSR
//   pitchEnv   a linear ramp on the note's frequency, which is how a kick is made
//
// Both are written with additions, subtractions, multiplications and divisions only. That is not a
// style choice: the selfcheck compares this renderer's digest against the JS one, and any operation
// whose two libms may disagree in the last bit would weaken a bit-identical contract into a
// tolerance. The one existing exception is the sine oscillator, which needs sin by definition.
//
// What this side does not render: sampled voices and wavetable voices. Both need a payload the score
// cannot carry - decoded PCM, or 2048 frames of single-cycle data - and this command's input is a
// JSON score. The JS side holds those tables in memory, so the difference is in the input shape, not
// in the arithmetic; the refusals below say so instead of quietly rendering the fallback wave.
use crate::json::Json;
use crate::md5;

const MIDDLE_A: f64 = 440.0;
/// One turn of phase. Named so the modulated modes read as phase arithmetic rather than as a
/// constant repeated five times, and so the JS side's `2 * Math.PI` has one obvious counterpart.
const TAU: f64 = std::f64::consts::TAU;
const CUTOFF_FLOOR: f64 = 20.0;
const FILTER_ENV_DEFAULT: (f64, f64, f64, f64) = (0.001, 0.15, 0.0, 0.05);

pub fn pitch_hz(pitch: f64) -> f64 {
    MIDDLE_A * 2f64.powf((pitch - 69.0) / 12.0)
}

fn wave_sine(phase: f64) -> f64 {
    (2.0 * std::f64::consts::PI * phase).sin()
}
fn wave_square(phase: f64) -> f64 {
    if phase < 0.5 {
        1.0
    } else {
        -1.0
    }
}
fn wave_saw(phase: f64) -> f64 {
    1.0 - 2.0 * phase
}
fn wave_triangle(phase: f64) -> f64 {
    4.0 * (phase - 0.5).abs() - 1.0
}

/// tan(pi * fc / fs) by the [3/2] Pade approximant, so the filter runs on four operations and the
/// two sides agree bit for bit. Accurate to 0.01 percent up to a cutoff of fs/8 and 0.6 percent at
/// 0.38 fs; the cutoff is clamped below 0.45 fs, where the approximant's pole sits at pi/2.
fn tan_approx(x: f64) -> f64 {
    (x * (15.0 - x * x)) / (15.0 - 6.0 * x * x)
}

fn noise_seed(pitch: f64, index: usize) -> u32 {
    // JS: (((pitch * 2654435761) ^ (index * 40503)) >>> 0) || 1 - f64 products that are exact
    // integers, ToInt32 on both sides, zero replaced by one.
    let a = (pitch * 2654435761.0) as i64;
    let b = (index as f64 * 40503.0) as i64;
    let x = ((a as u32) ^ (b as u32)) as u32;
    if x == 0 {
        1
    } else {
        x
    }
}

fn next_noise(state: &mut u32) -> f64 {
    let mut x = *state;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *state = x;
    x as f64 / 0xffffffffu32 as f64
}

fn envelope_at(env: &(f64, f64, f64, f64), t: f64, dur: f64) -> f64 {
    let (a, d, s, r) = *env;
    let gate = t.min(dur);
    let mut level = if gate <= a {
        if a > 0.0 {
            gate / a
        } else {
            1.0
        }
    } else if gate <= a + d {
        if d > 0.0 {
            1.0 - ((gate - a) / d) * (1.0 - s)
        } else {
            s
        }
    } else {
        s
    };
    if t > dur {
        let mut rel = (t - dur) / r;
        if rel > 1.0 - 1e-9 {
            rel = 1.0;
        }
        level *= 1.0 - rel;
    }
    level
}

/// The pitch ramp: the note's own pitch is the frequency at the attack, and `amount` is where the
/// ramp takes it. -0.75 ends at a quarter of the start, two octaves down. Linear in frequency, not
/// in pitch, which is what a drum machine does.
fn pitch_env_at(t: f64, time: f64) -> f64 {
    if t <= 0.0 {
        0.0
    } else if t >= time {
        1.0
    } else {
        t / time
    }
}

// A 24 dB filter is two of these stages in series, and the Q is split the way a fourth-order
// Butterworth ladder splits it rather than shared - sharing makes the resonance add and the pair peak
// where a single stage was flat. These are 1/(2 cos(3 pi/8)) and 1/(2 cos(pi/8)) written out, because
// cos would be a libm call on the render path; their product is 1/sqrt(2) to the last bit, which is
// what lets `q` keep its meaning at both slopes.
const BUTTERWORTH_Q: [f64; 2] = [0.5411961001461971, 1.3065629648763766];

#[derive(Clone, Copy, Debug)]
struct Filter {
    kind: u8, // 0 lowpass, 1 highpass, 2 bandpass
    cutoff: f64,
    k: f64,  // 1/q for the first stage, or the only stage
    k2: f64, // the second stage's damping; equal to k unless the slope is 24
    shape: (f64, f64, f64, f64),
    amount: f64,
    two_stage: bool, // slope 24: the same topology run a second time
    comp_gain: f64,  // 1/sqrt(q) with resonance compensation on, 1 without
}

/// The four integrator values one voice's filter carries between frames. Four rather than two
/// because a 24 dB filter is the same stage run twice, and the second run needs its own pair.
#[derive(Clone, Copy, Debug, Default)]
struct FilterState {
    ic1: f64,
    ic2: f64,
    ic1b: f64,
    ic2b: f64,
}

/// One frame of the state-variable filter, one stage or two. The states travel in `st` because a
/// two-pole filter cannot be written without carrying them; the JS side keeps the same four numbers
/// in the caller's object for the same reason.
fn filter_step(
    f: &Filter,
    input: f64,
    st: &mut FilterState,
    t: f64,
    dur: f64,
    sample_rate: f64,
    ceiling: f64,
    cutoff_base: f64,
) -> f64 {
    let env_level = envelope_at(&f.shape, t, dur);
    // `cutoff_base` is the resting cutoff: the filter's own value when nothing drives it, and the
    // automation lane's reading when something does. The envelope multiplies whichever arrives, so a
    // sweep and a pluck compose instead of overwriting each other.
    let mut cutoff = cutoff_base * (1.0 + f.amount * env_level);
    if cutoff < CUTOFF_FLOOR {
        cutoff = CUTOFF_FLOOR;
    } else if cutoff > ceiling {
        cutoff = ceiling;
    }
    let g = tan_approx((std::f64::consts::PI * cutoff) / sample_rate);
    let a1 = 1.0 / (1.0 + g * (g + f.k));
    let a2 = g * a1;
    let a3 = g * a2;
    let mut x = if f.comp_gain == 1.0 {
        input
    } else {
        input * f.comp_gain
    };
    // Stage one.
    let v3 = x - st.ic2;
    let v1 = a1 * st.ic1 + a2 * v3;
    let v2 = st.ic2 + a2 * st.ic1 + a3 * v3;
    x = match f.kind {
        0 => v2,
        1 => x - f.k * v1 - v2,
        _ => v1,
    };
    st.ic1 = 2.0 * v1 - st.ic1;
    st.ic2 = 2.0 * v2 - st.ic2;
    if f.two_stage {
        // Stage two: the same topology with its own damping and its own pair of integrators, which is
        // what makes 24 dB a Butterworth pair rather than one stage squared.
        let b1 = 1.0 / (1.0 + g * (g + f.k2));
        let b2 = g * b1;
        let b3 = g * b2;
        let w3 = x - st.ic2b;
        let w1 = b1 * st.ic1b + b2 * w3;
        let w2 = st.ic2b + b2 * st.ic1b + b3 * w3;
        x = match f.kind {
            0 => w2,
            1 => x - f.k2 * w1 - w2,
            _ => w1,
        };
        st.ic1b = 2.0 * w1 - st.ic1b;
        st.ic2b = 2.0 * w2 - st.ic2b;
    }
    x
}

/// The way `JSON.stringify` renders a value, for the refusal sentences that quote one back. Only the
/// shapes a filter field can hold are covered: a number, a string, a boolean, and null.
fn json_shown(v: Option<&Json>) -> String {
    match v {
        Some(Json::Num(n)) => format!("{n}"),
        Some(Json::Str(s)) => format!("\"{s}\""),
        Some(Json::Bool(b)) => format!("{b}"),
        _ => "null".to_string(),
    }
}

fn num_of(j: &Json, key: &str) -> Option<f64> {
    match j.get(key) {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    }
}

fn str_of(j: &Json, key: &str) -> String {
    match j.get(key) {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    }
}

fn parse_filter(spec: Option<&Json>) -> Result<Option<Filter>, String> {
    let spec = match spec {
        None | Some(Json::Null) => return Ok(None),
        Some(Json::Obj(_)) => spec.unwrap(),
        Some(_) => return Err("a filter needs { type, cutoff, q?, env? }".into()),
    };
    let type_name = str_of(spec, "type");
    let kind = match if type_name.is_empty() {
        "lowpass"
    } else {
        type_name.as_str()
    } {
        "lowpass" => 0u8,
        "highpass" => 1u8,
        "bandpass" => 2u8,
        other => return Err(format!("unknown filter \"{other}\" (lowpass, highpass, bandpass)")),
    };
    let cutoff = num_of(spec, "cutoff").unwrap_or(f64::NAN);
    if !cutoff.is_finite() || cutoff <= 0.0 {
        return Err(format!("a filter needs a positive cutoff (got {cutoff})"));
    }
    let q = match num_of(spec, "q") {
        Some(q) if q.is_finite() && q > 0.0 => q,
        _ => std::f64::consts::FRAC_1_SQRT_2,
    };
    // The slope is an order of a filter, not a number to interpolate: two poles or four. A value in
    // between is a request nothing here can answer, so it is refused where it was written, and the
    // sentence quotes the value back the way JSON.stringify would. A string is read as a number
    // first, matching `Number(spec.slope)` on the JS side, so "18" is refused as 18 by both.
    let slope_src = spec.get("slope");
    let slope = match slope_src {
        None => 12.0f64,
        Some(Json::Num(n)) => *n,
        Some(Json::Str(s)) => s.parse::<f64>().unwrap_or(f64::NAN),
        Some(Json::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(_) => 0.0,
    };
    if slope != 12.0 && slope != 24.0 {
        return Err(format!("unknown filter slope {} (12, 24)", json_shown(slope_src)));
    }
    // Resonance compensation: 1/sqrt(q), for the reason the JS reader states - half of the peak
    // taken back without flattening the passband, which is what a full 1/q would do. sqrt is
    // correctly rounded in IEEE-754, so both sides compute the same double.
    let comp_gain = if matches!(spec.get("comp"), Some(Json::Bool(true))) {
        1.0 / q.sqrt()
    } else {
        1.0
    };
    // Only finite numbers are taken from the envelope, matching the JS reader: a string in a numeric
    // slot is ignored on both sides rather than being carried into a comparison.
    let mut shape = FILTER_ENV_DEFAULT;
    let mut amount = 0.0f64;
    if let Some(Json::Obj(fields)) = spec.get("env") {
        for (k, v) in fields {
            if let Json::Num(n) = v {
                if !n.is_finite() {
                    continue;
                }
                match k.as_str() {
                    "a" => shape.0 = *n,
                    "d" => shape.1 = *n,
                    "s" => shape.2 = *n,
                    "r" => shape.3 = *n,
                    "amount" => amount = *n,
                    _ => {}
                }
            }
        }
    }
    // The damping each stage carries: one stage takes 1/q, two take the Butterworth pair scaled
    // together, so `q` stays one number with one meaning and the split only decides its shape.
    let k_single = 1.0 / q;
    let pair_scale = q / std::f64::consts::FRAC_1_SQRT_2;
    let (k_first, k_second) = if slope == 24.0 {
        (
            1.0 / (BUTTERWORTH_Q[0] * pair_scale),
            1.0 / (BUTTERWORTH_Q[1] * pair_scale),
        )
    } else {
        (k_single, k_single)
    };
    Ok(Some(Filter {
        kind,
        cutoff,
        k: k_first,
        k2: k_second,
        shape,
        amount,
        two_stage: slope == 24.0,
        comp_gain,
    }))
}

fn parse_pitch_env(spec: Option<&Json>) -> Result<Option<(f64, f64)>, String> {
    let spec = match spec {
        None | Some(Json::Null) => return Ok(None),
        Some(Json::Obj(_)) => spec.unwrap(),
        Some(_) => return Err("a pitch envelope needs { amount, time }".into()),
    };
    let amount = match num_of(spec, "amount") {
        Some(a) if a.is_finite() => a,
        _ => return Err("a pitch envelope needs a numeric amount".into()),
    };
    let time = match num_of(spec, "time") {
        Some(t) if t.is_finite() && t > 0.0 => t,
        _ => return Err("a pitch envelope needs a positive time".into()),
    };
    if amount == 0.0 {
        return Ok(None);
    }
    Ok(Some((amount, time)))
}

// ---------------------------------------------------------------- the step layer
//
// A preset whose name says `arp` or `seq` is not played as one held note: the key goes down and the
// sound repeats at a tempo. A JSON score carries no tempo, so the step is given in seconds - 0.125
// is a sixteenth at 120 BPM, which is the density those two words usually mean.
//
// This is a step, and the field is named for it. It cuts each note into equal pulses at that note's
// own pitch. There is no chord to walk, because a JSON score gives every note exactly one pitch;
// calling it an arpeggiator would promise an ordering it has nothing to order.
struct Arp {
    rate: f64,
    gate: f64,
}

fn parse_arp(spec: Option<&Json>) -> Result<Option<Arp>, String> {
    let spec = match spec {
        None | Some(Json::Null) => return Ok(None),
        Some(Json::Obj(_)) => spec.unwrap(),
        Some(_) => return Err("arp needs { rate, gate }".into()),
    };
    let rate = match num_of(spec, "rate") {
        Some(r) if r.is_finite() && r > 0.0 => r,
        Some(_) => return Err("arp.rate must be a positive number of seconds per step".into()),
        None => 0.125,
    };
    let gate = match num_of(spec, "gate") {
        Some(g) if g.is_finite() && g > 0.0 && g <= 1.0 => g,
        Some(_) => return Err("arp.gate must be above 0 and at most 1".into()),
        None => 0.5,
    };
    Ok(Some(Arp { rate, gate }))
}

/// The (start, length) pairs one note occupies once the step layer has cut it.
///
/// Two boundaries are held. The last step is shortened rather than allowed past the note it came
/// from, so a stepped note never sounds longer than the held one it replaced. And a note that fits
/// inside a single step is left whole: `gate` describes the gap between repeats, and a note with no
/// repeat has no gap to leave.
fn arp_steps(t: f64, dur: f64, arp: Option<&Arp>) -> Vec<(f64, f64)> {
    let arp = match arp {
        None => return vec![(t, dur)],
        Some(a) => a,
    };
    let count = ((dur / arp.rate).ceil() as usize).max(1);
    if count == 1 {
        return vec![(t, dur)];
    }
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let start = t + i as f64 * arp.rate;
        let left = t + dur - start;
        out.push((start, (arp.rate * arp.gate).min(left).max(0.0)));
    }
    out
}

/// A move from the previous note's pitch into this one.
///
/// This is the first thing in the renderer that outlives a single voice, and the rules are written
/// down here rather than discovered later. A glide starts when the note starts and lasts `time`
/// seconds; after that the note is at its own pitch and nothing about it differs from a note that
/// never glided. The move is even in *pitch*, not in frequency: two notes an octave apart pass
/// through the tritone at the halfway point, because that is what a slide sounds like when it is
/// played on a keyboard rather than on a signal generator.
///
/// `from` is not a parameter. It is the pitch of the note that was still sounding, which is what a
/// player pressing a key on a held note hears; a note that starts after the previous one has ended
/// glides from nothing and is left alone. That is the whole of the state: one previous pitch, used
/// only while its note is still down.
struct Glide {
    time: f64,
}

fn parse_glide(spec: Option<&Json>) -> Result<Option<Glide>, String> {
    let spec = match spec {
        None | Some(Json::Null) => return Ok(None),
        Some(Json::Obj(_)) => spec.unwrap(),
        Some(_) => return Err("glide needs { time }".into()),
    };
    let time = match num_of(spec, "time") {
        Some(t) if t.is_finite() && t > 0.0 => t,
        Some(_) => return Err("glide.time must be a positive number of seconds".into()),
        None => return Err("glide needs a time in seconds".into()),
    };
    Ok(Some(Glide { time }))
}

// ---------------------------------------------------------------- automation
//
// A lane is a named breakpoint curve in the same second-based time as the notes. Two parameters are
// carried, matching the JS reader: `cutoff` (absolute Hz, replacing the filter's resting cutoff before
// its own envelope multiplies in) and `morph` (a table position, which this side has nothing to read
// into a table because a json score carries no frame data - the lane is accepted and parked, so the
// same score renders on both sides instead of one of them refusing it).
struct Lane {
    points: Vec<(f64, f64)>,
}

impl Lane {
    /// Linear read at absolute time `t`, held before the first point and after the last.
    fn at(&self, t: f64) -> f64 {
        let first = self.points[0];
        if t <= first.0 {
            return first.1;
        }
        let last = *self.points.last().unwrap();
        if t >= last.0 {
            return last.1;
        }
        // A linear walk: a project carries a handful of points per lane, and the walk stops where a
        // search would for those counts.
        for i in 1..self.points.len() {
            let (bt, bv) = self.points[i];
            if t <= bt {
                let (at, av) = self.points[i - 1];
                let span = bt - at;
                return if span <= 0.0 { bv } else { av + (bv - av) * ((t - at) / span) };
            }
        }
        last.1
    }
}

struct Automation {
    cutoff: Lane,
}

fn parse_automation(spec: Option<&Json>) -> Result<Option<Automation>, String> {
    let lanes = match spec {
        None | Some(Json::Null) => return Ok(None),
        Some(Json::Arr(items)) => items,
        Some(_) => return Err("automation needs a list of { param, points } lanes".into()),
    };
    let mut cutoff: Option<Lane> = None;
    let mut saw_morph = false;
    let mut saw_any = false;
    for lane in lanes {
        if !matches!(lane, Json::Obj(_)) {
            return Err("an automation lane needs { param, points }".into());
        }
        let param = str_of(lane, "param");
        let known = param == "cutoff" || param == "morph";
        if !known {
            return Err(format!("unknown automation parameter \"{param}\" (cutoff, morph)"));
        }
        if param == "cutoff" && cutoff.is_some() {
            return Err(format!("automation declares \"{param}\" twice"));
        }
        if param == "morph" && saw_morph {
            return Err(format!("automation declares \"{param}\" twice"));
        }
        saw_any = true;
        let points = match lane.get("points") {
            Some(Json::Arr(p)) if !p.is_empty() => p,
            _ => return Err(format!("automation lane \"{param}\" has no points")),
        };
        let mut clean: Vec<(f64, f64)> = Vec::with_capacity(points.len());
        for p in points {
            if !matches!(p, Json::Obj(_)) {
                return Err(format!("automation lane \"{param}\" has a point without a finite t and value"));
            }
            match (num_of(p, "t"), num_of(p, "value")) {
                (Some(t), Some(v)) if t.is_finite() && v.is_finite() => clean.push((t, v)),
                _ => return Err(format!("automation lane \"{param}\" has a point without a finite t and value")),
            }
        }
        // Points must already be in time order: sorting them here would hide a lane that reads
        // backwards, and the JS reader refuses the same thing rather than repairing it.
        for i in 1..clean.len() {
            if clean[i].0 < clean[i - 1].0 {
                return Err(format!(
                    "automation lane \"{param}\" has points out of time order (t {} then {})",
                    clean[i - 1].0,
                    clean[i].0
                ));
            }
        }
        if param == "cutoff" {
            cutoff = Some(Lane { points: clean });
        } else {
            saw_morph = true;
        }
    }
    if !saw_any {
        return Ok(None);
    }
    match cutoff {
        Some(lane) => Ok(Some(Automation { cutoff: lane })),
        None => Ok(None),
    }
}

#[derive(Debug)]
pub struct SynthOut {
    pub samples: Vec<f64>,
    pub frames: usize,
    pub sample_rate: u32,
    pub notes: usize,
    pub last_end_sec: f64,
    pub peak_min: f64,
    pub peak_max: f64,
}

impl SynthOut {
    pub fn to_json(&self) -> Json {
        let mut bytes = Vec::with_capacity(self.samples.len() * 8);
        for s in &self.samples {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        let digest = md5::Md5::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect::<String>();
        Json::obj(vec![
            ("samplesMd5", Json::str(&digest)),
            ("frames", Json::int(self.frames as i64)),
            ("sampleRate", Json::int(self.sample_rate as i64)),
            ("notes", Json::int(self.notes as i64)),
            ("lastEndSec", Json::num(self.last_end_sec)),
            ("peaks", Json::obj(vec![
                ("min", Json::num(self.peak_min)),
                ("max", Json::num(self.peak_max)),
            ])),
        ])
    }
}

pub fn synthesize(score: &Json) -> Result<SynthOut, String> {
    let sample_rate = num_of(score, "sampleRate").unwrap_or(0.0);
    let sample_rate = if sample_rate > 0.0 { sample_rate as u32 } else { 44100 };
    let default_wave = str_of(score, "wave");
    let default_wave = if default_wave.is_empty() { "square".to_string() } else { default_wave };
    let adsr = match score.get("adsr") {
        Some(Json::Obj(fields)) => {
            let mut env = (0.005f64, 0.08f64, 0.7f64, 0.05f64);
            for (k, v) in fields {
                if let Json::Num(n) = v {
                    match k.as_str() {
                        "a" => env.0 = *n,
                        "d" => env.1 = *n,
                        "s" => env.2 = *n,
                        "r" => env.3 = *n,
                        _ => {}
                    }
                }
            }
            env
        }
        _ => (0.005, 0.08, 0.7, 0.05),
    };
    let default_filter = parse_filter(score.get("filter"))?;
    let default_pitch_env = parse_pitch_env(score.get("pitchEnv"))?;
    let automation = parse_automation(score.get("automation"))?;
    let arp = parse_arp(score.get("arp"))?;
    let glide = parse_glide(score.get("glide"))?;
    let notes: Vec<&Json> = match score.get("notes") {
        Some(Json::Arr(items)) => items.iter().collect(),
        _ => Vec::new(),
    };
    if notes.is_empty() {
        return Err("a score needs at least one note".into());
    }
    // Glide needs one fact no single note carries: which note was still down when this one started.
    // The notes arrive in whatever order the document wrote them, so they are ordered by onset
    // first - stably, so two notes that begin together keep their written order. A note glides from
    // the note immediately before it in that order, and only if that one had not ended yet: a gap
    // between two notes is silence, and silence is not a pitch to glide from.
    let glide_from: Vec<Option<f64>> = if glide.is_some() {
        let mut order: Vec<usize> = (0..notes.len()).collect();
        order.sort_by(|a, b| {
            let ta = num_of(notes[*a], "t").unwrap_or(0.0);
            let tb = num_of(notes[*b], "t").unwrap_or(0.0);
            ta.partial_cmp(&tb).unwrap_or(std::cmp::Ordering::Equal)
        });
        let mut from = vec![None; notes.len()];
        for w in 1..order.len() {
            let (cur, prev) = (order[w], order[w - 1]);
            let prev_end = num_of(notes[prev], "t").unwrap_or(0.0) + num_of(notes[prev], "dur").unwrap_or(0.0);
            if prev_end >= num_of(notes[cur], "t").unwrap_or(0.0) {
                from[cur] = num_of(notes[prev], "pitch");
            }
        }
        from
    } else {
        Vec::new()
    };
    // The step layer runs here, before anything else looks at a note: every field below is still
    // read from the note it came from, and only the timing has been replaced. A score without `arp`
    // gets one step per note, which is the pair it declared. Every step of one note inherits that
    // note's glide source, so an arpeggio's pulses do not glide into each other.
    let steps: Vec<(f64, f64, &Json, Option<f64>)> = notes
        .iter()
        .enumerate()
        .flat_map(|(ni, n)| {
            let t = num_of(n, "t").unwrap_or(0.0).max(0.0);
            let dur = num_of(n, "dur").unwrap_or(0.0).max(0.0);
            let from = glide_from.get(ni).copied().flatten();
            arp_steps(t, dur, arp.as_ref()).into_iter().map(move |(st, sl)| (st, sl, *n, from))
        })
        .collect();

    struct Prepared {
        t: f64,
        dur: f64,
        vel: f64,
        /// The note's own pitch in semitones, kept beside the step because a glide moves in pitch
        /// space and would have to undo `pitch_hz` to get here otherwise.
        pitch: f64,
        step: f64,
        /// The pitch this voice slides in from, and how long the slide takes. `None` when nothing was
        /// sounding when it began.
        glide: Option<(f64, f64)>,
        wave: u8, // 0 sine, 1 square, 2 saw, 3 triangle, 4 noise
        noise_state: Option<u32>,
        phase: f64,
        /// 0 none, 1 phase modulation, 2 amplitude modulation, 3 hard sync, 4 pulse-width modulation.
        /// Kept apart from `wave` because a mode runs a second oscillator, so it is not a shape at all.
        mode: u8,
        mod_ratio: f64,
        mod_index: f64,
        depth: f64,
        width: f64,
        mod_phase: f64,
        filter: Option<Filter>,
        pitch_env: Option<(f64, f64)>,
    }
    let mut end = 0.0f64;
    let mut prepared: Vec<Prepared> = Vec::with_capacity(steps.len());
    for (si, (step_t, step_dur, n, from_pitch)) in steps.iter().enumerate() {
        let t = *step_t;
        let dur = *step_dur;
        let n = *n;
        let glide_here = match (glide.as_ref(), from_pitch) {
            (Some(g), Some(from)) => Some((*from, g.time)),
            _ => None,
        };
        let pitch = match num_of(n, "pitch") {
            Some(p) if p.is_finite() => p,
            _ => return Err("every note needs a pitch".into()),
        };
        let vel = match num_of(n, "vel") {
            None => 1.0,
            Some(v) => v.max(0.0).min(1.0),
        };
        // The payload-backed voices are refused by name rather than quietly rendered as the fallback
        // wave: a note that asked for a sample or a wavetable and got a square is an audible lie.
        if n.get("sample").map(|v| !matches!(v, Json::Null)).unwrap_or(false) {
            return Err("a sampled voice needs the score's sample table, which a json score cannot carry".into());
        }
        if n.get("table").map(|v| !matches!(v, Json::Null)).unwrap_or(false) {
            return Err("a wavetable voice needs the score's frame data, which a json score cannot carry".into());
        }
        let wave_name = str_of(n, "wave");
        let wave_name = if wave_name.is_empty() { default_wave.clone() } else { wave_name };
        // The four modulated modes keep `wave` at the carrier shape and put the difference in `mode`,
        // so the render loop can share one phase advance between them. Sync's carrier is a saw and the
        // pulse mode's is a rectangle, which is what those two effects are traditionally built on.
        let (wave, mode) = match wave_name.as_str() {
            "sine" => (0u8, 0u8),
            "square" => (1u8, 0u8),
            "saw" => (2u8, 0u8),
            "triangle" => (3u8, 0u8),
            "noise" => (4u8, 0u8),
            "fm" => (0u8, 1u8),
            "am" => (0u8, 2u8),
            "sync" => (2u8, 3u8),
            "pwm" => (1u8, 4u8),
            _ => {
                let shown = if wave_name.is_empty() { default_wave.clone() } else { wave_name.clone() };
                return Err(format!("unknown wave \"{shown}\" (sine, square, saw, triangle, noise, fm, am, sync, pwm)"));
            }
        };
        // The four numbers a modulated note can carry. Each default is the value that still sounds like
        // something on its own: an octave ratio is harmonic, an index of one is a full phase cycle of
        // modulation, half depth is audible without suppressing the carrier, half width is a square.
        let mod_ratio = match num_of(n, "ratio") {
            Some(v) if v.is_finite() && v > 0.0 => v,
            _ => 2.0,
        };
        let mod_index = match num_of(n, "index") {
            Some(v) if v.is_finite() => v.max(0.0),
            _ => 1.0,
        };
        let depth = match num_of(n, "depth") {
            Some(v) if v.is_finite() => v.max(0.0).min(1.0),
            _ => 0.5,
        };
        let width = match num_of(n, "width") {
            Some(v) if v.is_finite() => v.max(0.02).min(0.98),
            _ => 0.5,
        };
        let filter = match n.get("filter") {
            None | Some(Json::Null) => default_filter,
            other => parse_filter(other)?,
        };
        let pitch_env = match n.get("pitchEnv") {
            None | Some(Json::Null) => default_pitch_env,
            other => parse_pitch_env(other)?,
        };
        let note_end = t + dur + adsr.3;
        if note_end > end {
            end = note_end;
        }
        prepared.push(Prepared {
            t,
            dur,
            vel,
            pitch,
            step: pitch_hz(pitch) / sample_rate as f64,
            glide: glide_here,
            wave,
            noise_state: if wave == 4 { Some(noise_seed(pitch, si)) } else { None },
            phase: 0.0,
            mode,
            mod_ratio,
            mod_index,
            depth,
            width,
            mod_phase: 0.0,
            filter,
            pitch_env,
        });
    }

    let frames = (end * sample_rate as f64).ceil() as usize;
    let mut samples = vec![0.0f64; frames];
    let rate = sample_rate as f64;
    let cutoff_ceiling = rate * 0.45;
    for n in prepared.iter_mut() {
        let start = (n.t * rate).floor() as usize;
        let stop = n.t + n.dur + adsr.3;
        // Filter state lives per voice, not per score: two notes of the same pitch are two filters.
        let mut st = FilterState::default();
        for i in start..frames {
            let t = i as f64 / rate;
            if t > stop {
                break;
            }
            let local = t - n.t;
            let level = envelope_at(&adsr, local, n.dur) * n.vel;
            if level == 0.0 && t > n.t + n.dur {
                continue;
            }
            // The pitch ramp is applied to the oscillator's step, so the phase stays continuous
            // across the sweep and the note never clicks when the frequency jumps at the start.
            // A glide replaces the resting frequency while it lasts and then stops existing: from
            // `time` onward `base` is the note's own step again, which is what makes a glided note
            // indistinguishable from a plain one after the slide. The pitch envelope multiplies on
            // top of either, because it is a ratio and the glide is an absolute pitch.
            let base = match n.glide {
                Some((from_pitch, window)) if local < window => {
                    let p = local / window;
                    pitch_hz(from_pitch + (n.pitch - from_pitch) * p) / rate
                }
                _ => n.step,
            };
            let step = match n.pitch_env {
                Some((amount, time)) => base * (1.0 + amount * pitch_env_at(local, time)),
                None => base,
            };
            // A modulated mode runs a second oscillator, so the master's wrap has to be known before
            // the slave's phase is written: that wrap is exactly what resets it in hard sync.
            let next_phase = n.phase + step;
            let wrapped = next_phase >= 1.0;
            let mut wv = if n.mode == 0 {
                match n.wave {
                    0 => wave_sine(n.phase),
                    1 => wave_square(n.phase),
                    2 => wave_saw(n.phase),
                    3 => wave_triangle(n.phase),
                    _ => next_noise(n.noise_state.as_mut().unwrap()) * 2.0 - 1.0,
                }
            } else {
                let out = match n.mode {
                    // Phase modulation rather than true frequency modulation: the modulator is added
                    // to the carrier's phase. The two are the same for a sine carrier and this one
                    // does not drift, which is the form every synth that ships "FM" actually uses.
                    1 => {
                        let m = (TAU * n.mod_phase).sin();
                        (TAU * (n.phase + n.mod_index * m)).sin()
                    }
                    // Ring-style amplitude modulation: the depth sets how far the gain swings, so
                    // depth 0 is the plain carrier.
                    2 => {
                        let m = 0.5 - 0.5 * (TAU * n.mod_phase).cos();
                        (TAU * n.phase).sin() * (1.0 - n.depth * m)
                    }
                    // The slave runs `mod_ratio` times faster and the master's wrap forces it back to
                    // zero. The discontinuity at that reset is the whole sound.
                    3 => 1.0 - 2.0 * n.mod_phase,
                    // A rectangle whose width is swept by the modulator.
                    _ => {
                        let w = (n.width + n.depth * 0.5 * (TAU * n.mod_phase).sin())
                            .max(0.02)
                            .min(0.98);
                        if n.phase < w {
                            1.0
                        } else {
                            -1.0
                        }
                    }
                };
                let mod_next = n.mod_phase + step * n.mod_ratio;
                n.mod_phase = if n.mode == 3 && wrapped {
                    0.0
                } else {
                    mod_next - mod_next.floor()
                };
                out
            };
            if let Some(f) = n.filter {
                let cutoff_base = match &automation {
                    Some(auto) => auto.cutoff.at(t),
                    None => f.cutoff,
                };
                wv = filter_step(&f, wv, &mut st, local, n.dur, rate, cutoff_ceiling, cutoff_base);
            }
            samples[i] += wv * level;
            n.phase = next_phase - next_phase.floor();
        }
    }

    let mut peak_min = 0.0f64;
    let mut peak_max = 0.0f64;
    for s in samples.iter_mut() {
        if *s > 1.0 {
            *s = 1.0;
        } else if *s < -1.0 {
            *s = -1.0;
        }
        if *s < peak_min {
            peak_min = *s;
        }
        if *s > peak_max {
            peak_max = *s;
        }
    }

    Ok(SynthOut {
        samples,
        frames,
        sample_rate,
        notes: prepared.len(),
        last_end_sec: end,
        peak_min,
        peak_max,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(s: &str) -> Json {
        crate::json::parse(s).unwrap()
    }

    #[test]
    fn pitch_hz_matches_the_midi_anchor() {
        assert!((pitch_hz(69.0) - 440.0).abs() < 1e-12);
        assert!((pitch_hz(81.0) - 880.0).abs() < 1e-12);
    }

    #[test]
    fn envelope_segments_are_linear() {
        let env = (0.1, 0.2, 0.7, 0.1);
        assert!((envelope_at(&env, 0.0, 10.0) - 0.0).abs() < 1e-12);
        assert!((envelope_at(&env, 0.05, 10.0) - 0.5).abs() < 1e-12);
        assert!((envelope_at(&env, 0.1, 10.0) - 1.0).abs() < 1e-12);
        assert!((envelope_at(&env, 0.5, 10.0) - 0.7).abs() < 1e-12);
    }

    #[test]
    fn pitch_env_ramps_from_the_note_frequency() {
        assert_eq!(pitch_env_at(-0.1, 0.06), 0.0);
        assert_eq!(pitch_env_at(0.0, 0.06), 0.0);
        assert!((pitch_env_at(0.03, 0.06) - 0.5).abs() < 1e-12);
        assert_eq!(pitch_env_at(0.06, 0.06), 1.0);
        assert_eq!(pitch_env_at(0.2, 0.06), 1.0);
    }

    #[test]
    fn tan_approx_agrees_with_tan_where_the_filter_lives() {
        // Up to a cutoff of fs/4 the approximant is within 0.02 percent; the filter clamps well
        // before the approximant's pole.
        for i in 1..=100 {
            let x = i as f64 / 100.0 * std::f64::consts::FRAC_PI_4;
            let rel = (tan_approx(x) - x.tan()).abs() / x.tan();
            assert!(rel < 3e-4, "x={x} rel={rel}");
        }
    }

    /// The peak of a steady sine through one filter, after the transient has settled. Two hundred
    /// periods, half of them discarded: a resonant filter rings for a while, and measuring the attack
    /// would report the ring rather than the response.
    fn steady_peak(f: &Filter, freq: f64, rate: f64) -> f64 {
        let mut st = FilterState::default();
        let total = ((rate / freq) * 200.0) as usize;
        let mut peak = 0.0f64;
        for i in 0..total {
            let x = (2.0 * std::f64::consts::PI * freq * (i as f64) / rate).sin();
            let y = filter_step(f, x, &mut st, 0.0, 1.0e9, rate, rate * 0.45, f.cutoff);
            if i > total / 2 && y.abs() > peak {
                peak = y.abs();
            }
        }
        peak
    }

    fn filter_of(json: &str) -> Result<Option<Filter>, String> {
        parse_filter(Some(&parse(json)))
    }

    #[test]
    fn a_lowpass_holds_its_dc_and_a_highpass_removes_it() {
        let f = Filter {
            kind: 0,
            cutoff: 200.0,
            k: std::f64::consts::FRAC_1_SQRT_2,
            k2: std::f64::consts::FRAC_1_SQRT_2,
            shape: FILTER_ENV_DEFAULT,
            amount: 0.0,
            two_stage: false,
            comp_gain: 1.0,
        };
        let mut st = FilterState::default();
        let mut last = 0.0;
        for _ in 0..4000 {
            last = filter_step(&f, 1.0, &mut st, 0.0, 10.0, 44100.0, 19845.0, f.cutoff);
        }
        assert!((last - 1.0).abs() < 1e-3, "lowpass dc gain {last}");
        // A 24 dB lowpass holds DC too: two stages in series each pass it unchanged.
        let f24 = Filter { two_stage: true, ..f };
        let mut st = FilterState::default();
        let mut last24 = 0.0;
        for _ in 0..4000 {
            last24 = filter_step(&f24, 1.0, &mut st, 0.0, 10.0, 44100.0, 19845.0, f24.cutoff);
        }
        assert!((last24 - 1.0).abs() < 1e-3, "two-stage lowpass dc gain {last24}");
        let hp = Filter { kind: 1, ..f };
        let mut st = FilterState::default();
        for _ in 0..4000 {
            last = filter_step(&hp, 1.0, &mut st, 0.0, 10.0, 44100.0, 19845.0, hp.cutoff);
        }
        assert!(last.abs() < 1e-3, "highpass dc gain {last}");
    }

    #[test]
    fn a_twenty_four_db_lowpass_falls_faster_than_a_twelve() {
        let rate = 44100.0;
        let base = Filter {
            kind: 0,
            cutoff: 1000.0,
            k: std::f64::consts::FRAC_1_SQRT_2,
            k2: std::f64::consts::FRAC_1_SQRT_2,
            shape: FILTER_ENV_DEFAULT,
            amount: 0.0,
            two_stage: false,
            comp_gain: 1.0,
        };
        let two = Filter {
            two_stage: true,
            k: 1.0 / BUTTERWORTH_Q[0],
            k2: 1.0 / BUTTERWORTH_Q[1],
            ..base
        };
        let p12 = steady_peak(&base, 2000.0, rate);
        let p24 = steady_peak(&two, 2000.0, rate);
        // An octave above the cutoff: one stage is a few dB down, two stages much further. The bound
        // is loose on purpose - near the corner a resonant filter's response is not its asymptote.
        assert!(p12 > p24 * 2.0, "12 dB {p12} against 24 dB {p24}");
        assert!(p24 < 0.35, "24 dB an octave above the cutoff {p24}");
    }

    #[test]
    fn resonance_compensation_takes_the_peak_from_q_to_sqrt_q() {
        let rate = 44100.0;
        let mk = |k: f64, comp: bool| Filter {
            kind: 0,
            cutoff: 1000.0,
            k,
            k2: k,
            shape: FILTER_ENV_DEFAULT,
            amount: 0.0,
            two_stage: false,
            comp_gain: if comp { 1.0 / (1.0 / k).sqrt() } else { 1.0 },
        };
        let q1_raw = steady_peak(&mk(1.0, false), 1000.0, rate);
        let q4_raw = steady_peak(&mk(0.25, false), 1000.0, rate);
        let q1_comp = steady_peak(&mk(1.0, true), 1000.0, rate);
        let q4_comp = steady_peak(&mk(0.25, true), 1000.0, rate);
        let raw_ratio = q4_raw / q1_raw;
        let comp_ratio = q4_comp / q1_comp;
        // q goes from 1 to 4: four times the peak uncompensated, and the compensation is 1/sqrt(q), so
        // the ratio halves rather than vanishing - which is what a full 1/q would have done.
        assert!(raw_ratio > 3.0, "uncompensated q=4 over q=1 {raw_ratio}");
        assert!(
            (comp_ratio / raw_ratio - 0.5).abs() < 0.06,
            "compensation halved the ratio: {comp_ratio} over {raw_ratio}"
        );
    }

    #[test]
    fn a_twenty_four_db_butterworth_is_three_db_down_at_its_cutoff() {
        let rate = 44100.0;
        let one = Filter {
            kind: 0,
            cutoff: 1000.0,
            // k is the damping, so a Butterworth Q of 1/sqrt(2) is a damping of sqrt(2). Writing
            // 1/sqrt(2) here - which the older tests do, harmlessly, because they only ask about DC
            // and the stopband - would make a filter with Q = 1.414 and read +3 dB at its cutoff.
            k: std::f64::consts::SQRT_2,
            k2: std::f64::consts::SQRT_2,
            shape: FILTER_ENV_DEFAULT,
            amount: 0.0,
            two_stage: false,
            comp_gain: 1.0,
        };
        let two = Filter {
            two_stage: true,
            k: 1.0 / BUTTERWORTH_Q[0],
            k2: 1.0 / BUTTERWORTH_Q[1],
            ..one
        };
        let p1 = steady_peak(&one, 1000.0, rate);
        let p2 = steady_peak(&two, 1000.0, rate);
        // One Butterworth stage is -3 dB at its own cutoff. Two in series would be -6 dB if they
        // shared the damping, and the whole point of splitting the Q is that the pair is -3 dB too.
        assert!((p1 - std::f64::consts::FRAC_1_SQRT_2).abs() < 0.03, "one stage at cutoff {p1}");
        assert!(
            (0.62..0.78).contains(&p2),
            "the pair should sit near -3 dB and not at -6 dB: {p2}"
        );
    }

    #[test]
    fn a_filter_slope_that_is_not_an_order_is_refused() {
        let e = filter_of(r#"{"type":"lowpass","cutoff":1000,"slope":18}"#).unwrap_err();
        assert_eq!(e, "unknown filter slope 18 (12, 24)");
        let e = filter_of(r#"{"type":"lowpass","cutoff":1000,"slope":"18"}"#).unwrap_err();
        assert_eq!(e, "unknown filter slope \"18\" (12, 24)");
        assert!(filter_of(r#"{"type":"lowpass","cutoff":1000,"slope":24}"#).unwrap().unwrap().two_stage);
        assert!(!filter_of(r#"{"type":"lowpass","cutoff":1000}"#).unwrap().unwrap().two_stage);
    }

    #[test]
    fn an_empty_score_refuses() {
        let e = synthesize(&parse(r#"{"notes":[]}"#)).unwrap_err();
        assert_eq!(e, "a score needs at least one note");
    }

    #[test]
    fn an_unknown_wave_refuses() {
        let e = synthesize(&parse(r#"{"notes":[{"t":0,"dur":0.1,"pitch":60,"wave":"warp"}]}"#)).unwrap_err();
        assert_eq!(e, "unknown wave \"warp\" (sine, square, saw, triangle, noise, fm, am, sync, pwm)");
    }

    /// A step layer is a timing change and nothing else: every pulse carries the pitch, wave and
    /// envelope of the note it came from, and the numbers below are exact because each is a sum of
    /// powers of two. 0.5 s at 0.125 s per step is four pulses of 0.0625 s.
    #[test]
    fn a_stepped_note_is_cut_into_pulses_of_its_own_pitch() {
        let score = |extra: &str| {
            parse(&format!(
                r#"{{"sampleRate":8000,"wave":"sine","adsr":{{"a":0,"d":0,"s":1,"r":0}},
                    "notes":[{{"t":0,"dur":0.5,"pitch":60}}]{extra}}}"#
            ))
        };
        let held = synthesize(&score("")).unwrap();
        let stepped = synthesize(&score(r#","arp":{"rate":0.125,"gate":0.5}"#)).unwrap();
        assert_eq!(held.notes, 1);
        assert_eq!(stepped.notes, 4, "0.5 s in 0.125 s steps is four pulses");
        assert_eq!(stepped.last_end_sec, 0.4375, "the last pulse is 0.0625 s at 0.375 s");
        assert!(stepped.frames < held.frames, "a gated pulse ends earlier than the held note, never later");
    }

    #[test]
    fn a_note_that_fits_in_one_step_is_left_whole() {
        let out = synthesize(&parse(
            r#"{"sampleRate":8000,"adsr":{"a":0,"d":0,"s":1,"r":0},"arp":{"rate":0.25,"gate":0.5},
                "notes":[{"t":0,"dur":0.1,"pitch":60}]}"#,
        ))
        .unwrap();
        assert_eq!(out.notes, 1);
        assert_eq!(out.last_end_sec, 0.1, "a note with no repeat has no gap to leave");
    }

    /// A note that runs into the next step gets a short final pulse, and it stops at the note's own
    /// end instead of rounding up to another whole step.
    #[test]
    fn a_note_just_over_a_step_ends_inside_itself() {
        let out = synthesize(&parse(
            r#"{"sampleRate":8000,"adsr":{"a":0,"d":0,"s":1,"r":0},"arp":{"rate":0.25,"gate":0.5},
                "notes":[{"t":0,"dur":0.3,"pitch":60}]}"#,
        ))
        .unwrap();
        assert_eq!(out.notes, 2);
        assert_eq!(out.last_end_sec, 0.3);
    }

    /// A glide is the one piece of state in the renderer that crosses notes, so both of its edges
    /// are pinned: it starts at the previous note's pitch, and it stops existing once its window has
    /// passed. 48 is an octave below 60, and the window below is a tenth of a second at 8 kHz.
    #[test]
    fn a_glide_starts_at_the_previous_pitch_and_arrives() {
        let score = |extra: &str| {
            parse(&format!(
                r#"{{"sampleRate":8000,"wave":"sine","adsr":{{"a":0,"d":0,"s":1,"r":0}},
                    "notes":[{{"t":0,"dur":0.1,"pitch":48}},{{"t":0.1,"dur":0.3,"pitch":60}}]{extra}}}"#
            ))
        };
        let plain = synthesize(&score("")).unwrap();
        let slid = synthesize(&score(r#","glide":{"time":0.1}"#)).unwrap();
        // The first half of the slide: a fixed 261.63 Hz voice crosses zero about 13 times in 0.05 s,
        // and one climbing semitone-wise from 130.81 Hz manages about eight.
        let head_plain = crossings(&plain.samples[800..], 400);
        let head_slid = crossings(&slid.samples[800..], 400);
        assert!(
            head_slid * 3 < head_plain * 2,
            "the glide should start about an octave low: {head_slid} against {head_plain}"
        );
        // After the window the two voices run at the same frequency. Their phases differ - a slide
        // accumulates phase a plain note never did - so the count is allowed to differ by one.
        let tail_plain = crossings(&plain.samples[3200..], 400);
        let tail_slid = crossings(&slid.samples[3200..], 400);
        assert!(
            (tail_plain as i64 - tail_slid as i64).abs() <= 1,
            "after the slide the note is at its own pitch: {tail_slid} against {tail_plain}"
        );
    }

    /// A gap between two notes is silence, and silence is not a pitch to glide from.
    #[test]
    fn a_glide_needs_a_note_that_was_still_down() {
        let score = |extra: &str| {
            parse(&format!(
                r#"{{"sampleRate":8000,"wave":"sine","adsr":{{"a":0,"d":0,"s":1,"r":0}},
                    "notes":[{{"t":0,"dur":0.05,"pitch":48}},{{"t":0.2,"dur":0.3,"pitch":60}}]{extra}}}"#
            ))
        };
        let plain = synthesize(&score("")).unwrap();
        let slid = synthesize(&score(r#","glide":{"time":0.1}"#)).unwrap();
        assert_eq!(plain.samples, slid.samples, "the first note had ended, so there was nothing to glide from");
    }

    #[test]
    fn a_glide_time_that_is_not_a_time_refuses() {
        let e = synthesize(&parse(
            r#"{"notes":[{"t":0,"dur":0.5,"pitch":60},{"t":0,"dur":0.5,"pitch":67}],"glide":{"time":0}}"#,
        ))
        .unwrap_err();
        assert_eq!(e, "glide.time must be a positive number of seconds");
        let e = synthesize(&parse(
            r#"{"notes":[{"t":0,"dur":0.5,"pitch":60}],"glide":{}}"#,
        ))
        .unwrap_err();
        assert_eq!(e, "glide needs a time in seconds");
        let e = synthesize(&parse(r#"{"notes":[{"t":0,"dur":0.5,"pitch":60}],"glide":0.1}"#)).unwrap_err();
        assert_eq!(e, "glide needs { time }");
    }

    #[test]
    fn a_step_rate_that_is_not_a_rate_refuses() {
        let e = synthesize(&parse(r#"{"notes":[{"t":0,"dur":0.5,"pitch":60}],"arp":{"rate":0}}"#)).unwrap_err();
        assert_eq!(e, "arp.rate must be a positive number of seconds per step");
        let e = synthesize(&parse(
            r#"{"notes":[{"t":0,"dur":0.5,"pitch":60}],"arp":{"rate":0.125,"gate":2}}"#,
        ))
        .unwrap_err();
        assert_eq!(e, "arp.gate must be above 0 and at most 1");
        let e = synthesize(&parse(r#"{"notes":[{"t":0,"dur":0.5,"pitch":60}],"arp":0.125}"#)).unwrap_err();
        assert_eq!(e, "arp needs { rate, gate }");
    }

    /// A4 for 0.4 seconds at 48 kHz is 176 cycles, so every count below is a multiple of that or a
    /// closed form the mode's own arithmetic predicts - never "it produced something".
    fn mode_render(body: &str) -> SynthOut {
        synthesize(&parse(&format!(
            r#"{{"sampleRate":48000,"adsr":{{"a":0,"d":0,"s":1,"r":0.001}},
                "notes":[{{"t":0,"dur":0.4,"pitch":69,"vel":1,{}}}]}}"#,
            body
        )))
        .unwrap()
    }

    fn crossings(samples: &[f64], frames: usize) -> usize {
        let mut count = 0usize;
        let mut previous = 0.0f64;
        for value in samples.iter().take(frames) {
            if previous <= 0.0 && *value > 0.0 {
                count += 1;
            }
            previous = *value;
        }
        count
    }

    #[test]
    fn hard_sync_at_an_integer_ratio_multiplies_the_crossings() {
        let base = mode_render(r#""wave":"sine""#);
        let one = mode_render(r#""wave":"sync","ratio":1"#);
        let three = mode_render(r#""wave":"sync","ratio":3"#);
        let frames = 0.4 * 48000.0;
        let frames = frames as usize;
        assert_eq!(crossings(&base.samples, frames), 176);
        assert_eq!(crossings(&one.samples, frames), 176);
        assert_eq!(crossings(&three.samples, frames), 528);
    }

    #[test]
    fn a_modulation_mode_at_zero_depth_is_the_plain_wave() {
        let sine = mode_render(r#""wave":"sine""#);
        let am = mode_render(r#""wave":"am","ratio":2,"depth":0"#);
        for (a, b) in sine.samples.iter().zip(am.samples.iter()) {
            assert_eq!(a, b, "amplitude modulation at depth 0 changed the carrier");
        }
        let square = mode_render(r#""wave":"square""#);
        let pwm = mode_render(r#""wave":"pwm","width":0.5,"depth":0"#);
        for (a, b) in square.samples.iter().zip(pwm.samples.iter()) {
            assert_eq!(a, b, "pulse-width modulation at depth 0 changed the carrier");
        }
    }

    #[test]
    fn full_depth_amplitude_modulation_at_an_octave_peaks_at_the_closed_form() {
        // With b = 2a the gain is 1 - (0.5 - 0.5 cos 2a) = cos^2 a, so the output is sin a * cos^2 a,
        // whose continuous maximum is 2/(3*sqrt(3)) at sin a = 1/sqrt(3).
        //
        // The sampled peak sits just under that, because 48 kHz does not happen to place a sample
        // exactly at that phase: the gap is 6.46e-6 here. So the assertions are three: the peak never
        // exceeds the continuous maximum, it comes within a hundredth of a percent of it, and the
        // trough mirrors it. The first one is the hard statement - any implementation breaks it if it
        // peaks above the arithmetic - and the second one is what says the sampling gap is only a gap.
        let out = mode_render(r#""wave":"am","ratio":2,"depth":1"#);
        let closed_form = 2.0 / (3.0 * 3.0f64.sqrt());
        assert!(out.peak_max <= closed_form, "peak {} exceeds the maximum {}", out.peak_max, closed_form);
        let gap = closed_form - out.peak_max;
        assert!(gap < 1e-4, "peak {} is {} below the maximum {}", out.peak_max, gap, closed_form);
        assert!((out.peak_min + out.peak_max).abs() < 1e-12, "the modulation is not symmetric");
    }

    #[test]
    fn phase_modulation_adds_sidebands_instead_of_only_shifting_the_pitch() {
        let sine = mode_render(r#""wave":"sine""#);
        let fm = mode_render(r#""wave":"fm","ratio":2,"index":1.5"#);
        let frames = (0.4 * 48000.0) as usize;
        assert!(crossings(&fm.samples, frames) > 176 * 4);
        let rms = |s: &[f64]| (s.iter().take(frames).map(|v| v * v).sum::<f64>() / frames as f64).sqrt();
        assert!(rms(&fm.samples) < rms(&sine.samples));
    }

    #[test]
    fn an_unknown_filter_and_a_bad_cutoff_refuse() {
        let e = synthesize(&parse(r#"{"notes":[{"t":0,"dur":0.1,"pitch":60}],"filter":{"type":"notch","cutoff":500}}"#)).unwrap_err();
        assert_eq!(e, "unknown filter \"notch\" (lowpass, highpass, bandpass)");
        let e = synthesize(&parse(r#"{"notes":[{"t":0,"dur":0.1,"pitch":60}],"filter":{"type":"lowpass","cutoff":0}}"#)).unwrap_err();
        assert_eq!(e, "a filter needs a positive cutoff (got 0)");
    }

    #[test]
    fn a_bad_pitch_envelope_refuses() {
        let e = synthesize(&parse(r#"{"notes":[{"t":0,"dur":0.1,"pitch":60}],"pitchEnv":{"amount":-0.5,"time":0}}"#)).unwrap_err();
        assert_eq!(e, "a pitch envelope needs a positive time");
    }

    #[test]
    fn a_payload_backed_voice_is_refused_by_name() {
        let e = synthesize(&parse(r#"{"notes":[{"t":0,"dur":0.1,"pitch":60,"sample":"kick"}]}"#)).unwrap_err();
        assert_eq!(e, "a sampled voice needs the score's sample table, which a json score cannot carry");
        let e = synthesize(&parse(r#"{"notes":[{"t":0,"dur":0.1,"pitch":60,"table":"pulse"}]}"#)).unwrap_err();
        assert_eq!(e, "a wavetable voice needs the score's frame data, which a json score cannot carry");
    }

    #[test]
    fn a_square_note_renders_within_the_unit_range() {
        let out = synthesize(&parse(r#"{"sampleRate":8000,"notes":[{"t":0,"dur":0.05,"pitch":69,"wave":"square"}],"adsr":{"a":0.001,"d":0.01,"s":0.7,"r":0.02}}"#)).unwrap();
        assert!(out.frames > 0);
        assert!(out.peak_max <= 1.0);
        assert!(out.peak_min >= -1.0);
        assert_eq!(out.notes, 1);
    }

    #[test]
    fn a_filtered_swept_note_renders_within_the_unit_range() {
        let out = synthesize(&parse(
            r#"{"sampleRate":8000,"wave":"saw","adsr":{"a":0.001,"d":0.01,"s":1,"r":0.02},"notes":[{"t":0,"dur":0.1,"pitch":45,"pitchEnv":{"amount":-0.75,"time":0.03},"filter":{"type":"lowpass","cutoff":400,"q":1.1,"env":{"amount":8,"a":0.001,"d":0.06,"s":0,"r":0.02}}}]}"#,
        ))
        .unwrap();
        assert!(out.frames > 0);
        assert!(out.peak_max <= 1.0);
        assert!(out.peak_min >= -1.0);
    }

    #[test]
    fn noise_is_seeded_per_note() {
        let a = noise_seed(60.0, 0);
        let b = noise_seed(60.0, 0);
        let c = noise_seed(61.0, 0);
        assert_eq!(a, b);
        assert_ne!(a, c);
    }

    #[test]
    fn a_lane_reads_between_its_points_and_holds_at_the_edges() {
        let lane = Lane { points: vec![(0.2, 5000.0), (0.3, 200.0)] };
        assert_eq!(lane.at(0.0), 5000.0, "before the first point it holds the first value");
        assert_eq!(lane.at(0.2), 5000.0);
        assert!((lane.at(0.25) - 2600.0).abs() < 1e-9, "halfway is halfway: {}", lane.at(0.25));
        assert_eq!(lane.at(0.3), 200.0);
        assert_eq!(lane.at(9.0), 200.0, "after the last point it holds the last value");
    }

    #[test]
    fn an_automation_lane_changes_the_render_and_its_absence_does_not() {
        let base = r#"{"sampleRate":8000,"wave":"saw","adsr":{"a":0.001,"d":0.01,"s":1,"r":0.02},"filter":{"type":"lowpass","cutoff":300,"q":0.9},"notes":[{"t":0,"dur":0.4,"pitch":57}]"#;
        let flat = synthesize(&parse(&format!("{base}}}"))).unwrap();
        let nulled = synthesize(&parse(&format!(r#"{base},"automation":null}}"#))).unwrap();
        assert_eq!(flat.frames, nulled.frames);
        assert!(
            flat.samples.iter().zip(nulled.samples.iter()).all(|(a, b)| a == b),
            "an absent automation field and an explicit null render the same bytes"
        );
        let swept = synthesize(&parse(&format!(
            r#"{base},"automation":[{{"param":"cutoff","points":[{{"t":0,"value":5000}},{{"t":0.3,"value":200}}]}}]}}"#
        )))
        .unwrap();
        assert!(
            flat.samples.iter().zip(swept.samples.iter()).any(|(a, b)| a != b),
            "a cutoff lane has to reach the filter"
        );
    }

    #[test]
    fn a_malformed_lane_is_refused_by_name() {
        let note = r#""notes":[{"t":0,"dur":0.1,"pitch":60}]"#;
        let cases: [(&str, &str); 5] = [
            (
                r#"[{"param":"gain","points":[{"t":0,"value":1}]}]"#,
                "unknown automation parameter \"gain\" (cutoff, morph)",
            ),
            (
                r#"[{"param":"cutoff","points":[]}]"#,
                "automation lane \"cutoff\" has no points",
            ),
            (
                r#"[{"param":"cutoff","points":[{"t":0.5,"value":1},{"t":0.2,"value":2}]}]"#,
                "automation lane \"cutoff\" has points out of time order (t 0.5 then 0.2)",
            ),
            (
                r#"[{"param":"cutoff","points":[{"t":0,"value":1}]},{"param":"cutoff","points":[{"t":0,"value":2}]}]"#,
                "automation declares \"cutoff\" twice",
            ),
            (
                r#"{"param":"cutoff"}"#,
                "automation needs a list of { param, points } lanes",
            ),
        ];
        for (lane, sentence) in cases {
            let score = format!(r#"{{"sampleRate":8000,{note},"automation":{lane}}}"#);
            let got = synthesize(&parse(&score)).unwrap_err();
            assert_eq!(got, sentence, "for lane {lane}");
        }
    }

    #[test]
    fn a_morph_lane_is_accepted_and_parked() {
        // This side has no table to move, so the lane must parse and then leave the render alone -
        // otherwise the same score would render here and fail here depending on who reads it.
        let lane = r#"{"param":"morph","points":[{"t":0,"value":0},{"t":0.2,"value":1}]}"#;
        let with = synthesize(&parse(&format!(
            r#"{{"sampleRate":8000,"wave":"saw","notes":[{{"t":0,"dur":0.2,"pitch":60}}],"adsr":{{"a":0.001,"d":0.01,"s":1,"r":0.02}},"automation":[{lane}]}}"#
        )))
        .unwrap();
        let without = synthesize(&parse(
            r#"{"sampleRate":8000,"wave":"saw","notes":[{"t":0,"dur":0.2,"pitch":60}],"adsr":{"a":0.001,"d":0.01,"s":1,"r":0.02}}"#,
        ))
        .unwrap();
        assert!(with.samples.iter().zip(without.samples.iter()).all(|(a, b)| a == b));
    }
}
