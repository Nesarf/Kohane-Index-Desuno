// Sylenth1 preset body (.fxp), read natively and turned into a voice the synth can play.
//
// The generic envelope reader (parsers/fxp.rs) hands back a preset's parameter body as an opaque
// byte range, which is the right answer for a library index and the wrong one for a plugin whose
// layout is known. This is that layout, measured on the real corpus at D:/Sylenth1 (56,194 presets)
// and mirrored from the JS original (deps/decoders/sylenth1.mjs) slot for slot:
//
//   0     28   CcnK + FPCh envelope; u32be 243 at offset 24
//   28    30   preset name, fixed width, zero padded
//   58     2   u16le 1028 = the rest of the body minus 2
//   60     4   "1lys", the plugin id byte-reversed
//   64    12   u32le 2211, 1, 243
//   76     4   u32le, varies by preset
//   80   972   float32le[243] - the parameter values
//   1052  36   a second copy of the preset name, zero padded
//
// The first 150 floats are the plugin's named parameters in alphabetical order of their names;
// slots 150..242 are internal floats and are carried without interpretation.
//
// A Sylenth1 drum is an oscillator with a percussive envelope, a filter and a short mod envelope -
// the synth has exactly those four things, which is why a DR preset can be played instead of
// sampled. `voice_from_preset` is that translation; `role` decides the wave for the drums that are
// noise by nature, because the clap's noise sits on a different oscillator slot than every other
// noise layer in the corpus.
use std::fs;

pub const LAYOUT_BYTES: usize = 1088;
pub const FLOATS_AT: usize = 80;
pub const FLOAT_COUNT: usize = 243;
pub const NAMED_COUNT: usize = 150;
pub const NAME_AT: usize = 28;
pub const NAME_WIDTH: usize = 30;
pub const TAIL_AT: usize = 1052;
pub const TAIL_WIDTH: usize = 36;

const PLUGIN_ID: &[u8; 4] = b"syl1";

// Slot indices into the float region. The 150 named parameters are stored in alphabetical order, so
// each index is a rank in that order; every one carries its own name here so a wrong number shows up
// as a wrong value in a cross-check rather than as a silent shift.
const AMPENV_A_ATTACK: usize = 0;
const AMPENV_A_DECAY: usize = 1;
const AMPENV_A_RELEASE: usize = 2;
const AMPENV_A_SUSTAIN: usize = 3;
const FILTER_A_CUTOFF: usize = 42;
const FILTER_A_RESO: usize = 45;
const FILTER_A_TYPE: usize = 46;
const MAIN_VOLUME: usize = 68;
const MODENV1_DECAY: usize = 72;
const OSC_A1_VOLUME: usize = 91;
const OSC_A1_WAVE: usize = 92;
const OSC_A2_VOLUME: usize = 103;
const OSC_A2_WAVE: usize = 104;

// The oscillator wave slots, read against the corpus rather than against the plugin's order: 0 is
// what every noise layer sits on and 7 is what every sine body sits on; the six between them are not
// measured, so `known` says which of the two ends an index is.
const WAVE_SLOTS: [&str; 8] = ["noise", "saw", "square", "triangle", "sine", "noise", "saw", "sine"];

// Filter A Type is stored in thirds over the presets measured.
const FILTER_SLOTS: [&str; 3] = ["lowpass", "lowpass", "highpass"];

/// Roles whose sound is a burst of filtered noise whatever the preset's oscillator slots say.
pub fn is_noise_role(role: &str) -> bool {
    matches!(role, "clap" | "snare" | "hat" | "shaker" | "ride" | "crash" | "openhat")
}

pub struct Sylenth1Preset {
    pub name: String,
    pub head_name: String,
    pub tail_name: String,
    pub head76: u32,
    pub bytes: usize,
    pub values: Vec<f32>,
}

impl Sylenth1Preset {
    /// One named slot, by its rank in the alphabetical order. The caller names the rank through one
    /// of the constants above, so this never has to agree with a string.
    pub fn slot(&self, index: usize) -> f64 {
        f64::from(self.values[index])
    }

    /// The 150 named parameters in the order the preset stores them, for a caller that wants to
    /// print them without knowing which one it is looking at.
    pub fn named(&self) -> &[f32] {
        &self.values[0..NAMED_COUNT]
    }
}

pub struct Voice {
    pub wave: &'static str,
    pub adsr: [f64; 4], // attack, decay, sustain, release
    pub filter_type: &'static str,
    pub cutoff: f64,
    pub q: f64,
    pub pitch_env: Option<(f64, f64)>, // amount, time
    pub gain: f64,
}

impl Voice {
    pub fn to_json(&self, role: &str) -> crate::json::Json {
        use crate::json::Json;
        Json::obj(vec![
            ("role", Json::str(role)),
            ("wave", Json::str(self.wave)),
            (
                "adsr",
                Json::obj(vec![
                    ("a", Json::num(self.adsr[0])),
                    ("d", Json::num(self.adsr[1])),
                    ("s", Json::num(self.adsr[2])),
                    ("r", Json::num(self.adsr[3])),
                ]),
            ),
            (
                "filter",
                Json::obj(vec![
                    ("type", Json::str(self.filter_type)),
                    ("cutoff", Json::num(self.cutoff)),
                    ("q", Json::num(self.q)),
                ]),
            ),
            (
                "pitchEnv",
                match self.pitch_env {
                    Some((amount, time)) => Json::obj(vec![("amount", Json::num(amount)), ("time", Json::num(time))]),
                    None => Json::Null,
                },
            ),
            ("gain", Json::num(self.gain)),
        ])
    }
}

fn read_fixed(buf: &[u8], at: usize, width: usize) -> String {
    let limit = (at + width).min(buf.len());
    let mut end = at;
    while end < limit && buf[end] != 0 {
        end += 1;
    }
    String::from_utf8_lossy(&buf[at..end]).to_string()
}

pub fn is_sylenth1_preset(buf: &[u8]) -> bool {
    buf.len() >= FLOATS_AT
        && &buf[0..4] == b"CcnK"
        && &buf[8..12] == b"FPCh"
        && &buf[16..20] == PLUGIN_ID
}

pub fn read_sylenth1_preset(buf: &[u8]) -> Result<Sylenth1Preset, String> {
    if !is_sylenth1_preset(buf) {
        return Err("not a Sylenth1 preset (CcnK/FPCh envelope with id syl1)".into());
    }
    let needed = FLOATS_AT + FLOAT_COUNT * 4;
    if buf.len() < needed {
        return Err(format!("truncated preset ({} bytes, the float region needs {needed})", buf.len()));
    }
    let head_name = read_fixed(buf, NAME_AT, NAME_WIDTH);
    let tail_name = read_fixed(buf, TAIL_AT, TAIL_WIDTH);
    // The head field is 30 bytes and the copy at 1052 is 36, so a long name is cut in the head only.
    let name = if tail_name.len() > head_name.len() && tail_name.starts_with(&head_name) {
        tail_name.clone()
    } else {
        head_name.clone()
    };
    let mut values = Vec::with_capacity(FLOAT_COUNT);
    for i in 0..FLOAT_COUNT {
        let at = FLOATS_AT + i * 4;
        values.push(f32::from_le_bytes([buf[at], buf[at + 1], buf[at + 2], buf[at + 3]]));
    }
    Ok(Sylenth1Preset {
        name,
        head_name,
        tail_name,
        head76: u32::from_le_bytes([buf[76], buf[77], buf[78], buf[79]]),
        bytes: buf.len(),
        values,
    })
}

pub fn read_sylenth1_file(file: &str) -> Result<Sylenth1Preset, String> {
    let buf = fs::read(file).map_err(|e| format!("cannot read {file}: {e}"))?;
    read_sylenth1_preset(&buf)
}

/// Turn the preset's slots into the four registers the synth accepts.
///
/// A normalised slot becomes seconds by 0.9: on this corpus that is what turns the kick's 0.39 into a
/// 350 ms decay. The cutoff maps the 0..1 slot onto a floor and a ceiling so a closed filter cannot
/// mute a drum the preset meant to be heard.
pub fn voice_from_preset(preset: &Sylenth1Preset, role: &str) -> Result<Voice, String> {
    let at = |index: usize| preset.slot(index);
    let seconds = |slot: f64| (slot * 0.9).max(0.0005);

    let a1 = (at(OSC_A1_WAVE) * 7.0).round() as i32;
    let a2 = (at(OSC_A2_WAVE) * 7.0).round() as i32;
    let vol_a1 = at(OSC_A1_VOLUME);
    let vol_a2 = at(OSC_A2_VOLUME);
    let wave_index = if is_noise_role(role) {
        0
    } else if vol_a2 >= vol_a1 * 0.5 && a2 != 7 {
        a2
    } else {
        a1
    };
    let wave_index = wave_index.clamp(0, 7) as usize;

    let type_index = (at(FILTER_A_TYPE) * 3.0).round().clamp(0.0, 2.0) as usize;
    let cutoff = (120.0 + at(FILTER_A_CUTOFF) * 17000.0).clamp(60.0, 18000.0);
    let reso = (0.5 + at(FILTER_A_RESO) * 12.0).max(0.5);

    let mod_decay = at(MODENV1_DECAY);

    Ok(Voice {
        wave: WAVE_SLOTS[wave_index],
        adsr: [
            seconds(at(AMPENV_A_ATTACK)),
            seconds(at(AMPENV_A_DECAY)),
            at(AMPENV_A_SUSTAIN),
            seconds(at(AMPENV_A_RELEASE)),
        ],
        filter_type: FILTER_SLOTS[type_index],
        cutoff,
        q: reso,
        // ModEnv 1 is the pitch sweep that gives a kick its thump and a snare its crack; a preset
        // that leaves it at zero gets no sweep at all rather than a sweep of zero depth.
        pitch_env: if mod_decay > 0.0 { Some((0.55, seconds(mod_decay))) } else { None },
        gain: at(MAIN_VOLUME),
    })
}

pub fn preset_to_json(preset: &Sylenth1Preset) -> crate::json::Json {
    use crate::json::Json;
    Json::obj(vec![
        ("format", Json::str("sylenth1-preset")),
        ("version", Json::int(1)),
        ("name", Json::str(preset.name.clone())),
        ("headName", Json::str(preset.head_name.clone())),
        ("tailName", Json::str(preset.tail_name.clone())),
        ("head76", Json::int(i64::from(preset.head76))),
        ("bytes", Json::int(preset.bytes as i64)),
        ("floatCount", Json::int(FLOAT_COUNT as i64)),
        ("namedCount", Json::int(NAMED_COUNT as i64)),
        (
            "values",
            Json::arr(preset.values.iter().map(|v| Json::num(f64::from(*v))).collect()),
        ),
    ])
}
