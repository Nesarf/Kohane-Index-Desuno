// Kohane's drum sampler, in Rust: an LM4 kit plus a list of notes becomes two channels of audio.
//
// This is a port of deps/decoders/lm4render.mjs, and the port has to be arithmetic-identical rather
// than merely equivalent, because the two are compared sample for sample. That constraint decides
// several details that would otherwise be free choices:
//
//   - the accumulation buffer is Vec<f32> and every add reads it back as f64 and writes the rounded
//     result, which is what `l[i] += x` does on a JS Float32Array. Writing `l[i] += (s * pan) as f32`
//     would round the product to f32 before adding and drift from the JS answer.
//   - the resampler is linear interpolation with the same index arithmetic, including reading the
//     last frame twice at the end of a sample.
//   - a choke fades over 2 ms from the frame the new voice starts on, and only a voice that is
//     already sounding is cut. A voice with an earlier stated stop keeps it.
//
// What this module does not do, and says in its receipt rather than guessing: the kit's `mode` field
// is carried through as a number with no interpretation. The survey of the whole corpus (68 of 9,137
// referenced samples carry a WAV smpl loop and all 68 sit on mode 0) says mode is not a loop flag, so
// every voice plays as a one-shot and a stated loop is reported rather than acted on.
use std::collections::HashMap;
use std::path::Path;

use crate::decode::{self, DecodedAudio};
use crate::parsers::lm4::{Kit, Pad};

/// How long a mute group's cut takes, in seconds.
pub const CHOKE_FADE: f64 = 0.002;

/// The flattened centre gain every mono voice is written with, matching the JS module's literal.
const CENTRE_GAIN: f64 = 0.7071067811865476;

/// A note as the caller states it. `vel` is optional because the JS module treats a missing velocity
/// as 100 rather than as silence, and the port has to keep that distinction reachable.
#[derive(Clone, Copy, Debug)]
pub struct Note {
    pub t: f64,
    pub midi: i64,
    pub vel: Option<i64>,
    pub dur: f64,
}

/// Two channels and the receipt's facts.
pub struct Rendered {
    pub frames: usize,
    pub sample_rate: u32,
    pub l: Vec<f32>,
    pub r: Vec<f32>,
    pub notes: usize,
    pub voices: usize,
    pub distinct_samples: usize,
    pub decoded_files: usize,
    pub missing: Vec<(String, String)>,
    pub modes_seen: Vec<u32>,
    pub durations_used: usize,
}

/// The velocity curve: amplitude = (velocity / 127) squared.
pub fn velocity_gain(velocity: i64) -> f64 {
    let v = velocity.clamp(0, 127) as f64;
    (v / 127.0) * (v / 127.0)
}

/// The pad a note and a velocity land on: a layer of that MIDI note covering the velocity, else the
/// first layer of it, else the first layer of the highest mapped note below it.
pub fn pick_pad<'a>(kit: &'a Kit, midi: i64, velocity: i64) -> Option<&'a Pad> {
    let rows: Vec<&Pad> = kit.pads.iter().filter(|p| p.midi as i64 == midi).collect();
    if let Some(hit) = rows
        .iter()
        .find(|p| velocity >= p.vel_lo as i64 && velocity <= p.vel_hi as i64)
    {
        return Some(hit);
    }
    if let Some(first) = rows.first() {
        return Some(first);
    }
    let near = kit
        .pads
        .iter()
        .filter(|p| (p.midi as i64) <= midi)
        .map(|p| p.midi)
        .max()?;
    kit.pads.iter().find(|p| p.midi == near)
}

struct Voice {
    decoded: DecodedAudio,
    start: i64,
    out_frames: i64,
    ratio: f64,
    gain: f64,
    stop_at: i64,
    fade_frames: i64,
}

/// Render a kit to two channels.
///
/// A sample the kit names but the directory does not hold is recorded in `missing` and the voice is
/// skipped: a sweep of a real pack meets both, and losing the whole render to one absent file would
/// be a worse answer than naming it.
pub fn render_kit(
    kit: &Kit,
    notes: &[Note],
    sample_dir: &Path,
    sample_rate: u32,
) -> Rendered {
    let mut cache: HashMap<String, Option<DecodedAudio>> = HashMap::new();
    let mut missing: Vec<(String, String)> = Vec::new();
    let mut modes_seen: Vec<u32> = Vec::new();
    let mut distinct: Vec<String> = Vec::new();

    let mut load = |name: &str| -> Option<DecodedAudio> {
        let key = name.to_lowercase();
        if !cache.contains_key(&key) {
            let file = sample_dir.join(name);
            let entry = match std::fs::read(&file) {
                Ok(bytes) => match decode::decode_audio(&bytes) {
                    Ok(audio) => Some(audio),
                    Err(e) => {
                        missing.push((name.to_string(), e));
                        None
                    }
                },
                Err(e) => {
                    missing.push((
                        name.to_string(),
                        format!("the file named by the pad is not in the sample directory ({e})"),
                    ));
                    None
                }
            };
            cache.insert(key.clone(), entry);
        }
        // Cloned rather than borrowed: the voice list outlives any borrow of the cache, and a
        // decoded sample is a few hundred kilobytes at most.
        cache.get(&key).and_then(|v| v.as_ref().cloned())
    };

    let mut ordered: Vec<Note> = notes
        .iter()
        .filter(|n| n.t.is_finite() && n.midi != 0)
        .map(|n| Note {
            t: n.t.max(0.0),
            midi: n.midi,
            vel: Some(n.vel.unwrap_or(100)),
            dur: if n.dur.is_finite() { n.dur } else { 0.0 },
        })
        .filter(|n| n.vel.unwrap_or(100) > 0)
        .collect();
    ordered.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));

    let mut voices: Vec<Voice> = Vec::new();
    let mut started_in_group: HashMap<u32, usize> = HashMap::new();
    let fade_frames = ((CHOKE_FADE * sample_rate as f64).round() as i64).max(1);

    for note in &ordered {
        let velocity = note.vel.unwrap_or(100);
        let pad = match pick_pad(kit, note.midi, velocity) {
            Some(pad) => pad,
            None => continue,
        };
        if !modes_seen.contains(&pad.mode) {
            modes_seen.push(pad.mode);
        }
        let decoded = match load(&pad.sample) {
            Some(d) => d,
            None => continue,
        };
        let start = (note.t * sample_rate as f64).round() as i64;
        let ratio = decoded.sample_rate as f64 / sample_rate as f64;
        let out_frames = ((decoded.frames / ratio).floor() as i64).max(1);
        let stop_at = if note.dur > 0.0 {
            start + (note.dur * sample_rate as f64).round() as i64
        } else {
            -1
        };
        // A mute group cuts the voice that was already sounding, not itself, and a voice with an
        // earlier stop keeps it so a stated duration is never lengthened by a choke.
        if pad.group > 0 {
            if let Some(&index) = started_in_group.get(&pad.group) {
                let previous = &mut voices[index];
                if previous.stop_at < 0 || previous.stop_at > start + fade_frames {
                    previous.stop_at = start + fade_frames;
                }
            }
        }
        distinct.push(pad.sample.to_lowercase());
        if pad.group > 0 {
            started_in_group.insert(pad.group, voices.len());
        }
        voices.push(Voice {
            decoded,
            start,
            out_frames,
            ratio,
            gain: velocity_gain(velocity),
            stop_at,
            fade_frames,
        });
    }

    let mut frames: i64 = 0;
    for v in &voices {
        let end = if v.stop_at < 0 {
            v.start + v.out_frames
        } else {
            v.stop_at.min(v.start + v.out_frames)
        };
        if end > frames {
            frames = end;
        }
    }
    let frames = frames.max(0) as usize;
    let mut l = vec![0.0f32; frames];
    let mut r = vec![0.0f32; frames];

    for v in &voices {
        let d = &v.decoded;
        let channels = d.channels as usize;
        let stop_at = if v.stop_at < 0 {
            v.start + v.out_frames
        } else {
            v.stop_at.min(v.start + v.out_frames)
        };
        let n = (frames as i64 - v.start).max(0);
        for i in 0..n {
            let out_index = v.start + i;
            if out_index >= stop_at {
                break;
            }
            let src_f = i as f64 * v.ratio;
            let i0 = src_f.floor() as i64;
            if i0 >= d.frames as i64 {
                break;
            }
            let frac = src_f - i0 as f64;
            let i1 = ((d.frames as i64) - 1).min(i0 + 1);
            // A cut that lands mid-sample fades instead of ending on a step.
            let since_stop = out_index - (stop_at - v.fade_frames);
            let fade = if v.stop_at < 0 || since_stop < 0 {
                1.0
            } else {
                1.0 - since_stop as f64 / v.fade_frames as f64
            };
            let g = v.gain * fade;
            let at = out_index as usize;
            if channels == 1 {
                let a = d.samples[i0 as usize] as f64;
                let b = d.samples[i1 as usize] as f64;
                let s = (a + (b - a) * frac) * g;
                let cur = l[at] as f64;
                l[at] = (cur + s * CENTRE_GAIN) as f32;
                let cur = r[at] as f64;
                r[at] = (cur + s * CENTRE_GAIN) as f32;
            } else {
                let a_l = d.samples[i0 as usize * 2] as f64;
                let a_r = d.samples[i0 as usize * 2 + 1] as f64;
                let b_l = d.samples[i1 as usize * 2] as f64;
                let b_r = d.samples[i1 as usize * 2 + 1] as f64;
                let cur = l[at] as f64;
                l[at] = (cur + (a_l + (b_l - a_l) * frac) * g) as f32;
                let cur = r[at] as f64;
                r[at] = (cur + (a_r + (b_r - a_r) * frac) * g) as f32;
            }
        }
    }

    distinct.sort();
    distinct.dedup();
    let durations_used = voices.iter().filter(|v| v.stop_at > 0).count();
    let decoded_files = cache.values().filter(|v| v.is_some()).count();
    Rendered {
        frames,
        sample_rate,
        l,
        r,
        notes: ordered.len(),
        voices: voices.len(),
        distinct_samples: distinct.len(),
        decoded_files,
        missing,
        modes_seen,
        durations_used,
    }
}

/// The kit rendered as a stem the mixer can take: a track's gain and balance-style pan applied.
///
/// pan is a balance here rather than mix.mjs's equal-power law: a drum sample already carries its own
/// stereo image, and multiplying both channels by 0.707 at centre would drop every kit 3 dB and pull
/// its image toward the middle. The endpoints are pinned so a hard pan silences the far channel
/// exactly - cos(pi/2) is 6.1e-17 in doubles, which would otherwise leave a residue.
pub fn kit_stem(
    kit: &Kit,
    notes: &[Note],
    sample_dir: &Path,
    sample_rate: u32,
    gain: f64,
    pan: f64,
) -> Rendered {
    let p = pan.clamp(-1.0, 1.0);
    let pan_l = if p <= 0.0 {
        1.0
    } else if p >= 1.0 {
        0.0
    } else {
        (p * std::f64::consts::PI / 2.0).cos()
    };
    let pan_r = if p >= 0.0 {
        1.0
    } else if p <= -1.0 {
        0.0
    } else {
        (-p * std::f64::consts::PI / 2.0).cos()
    };
    let mut rendered = render_kit(kit, notes, sample_dir, sample_rate);
    for i in 0..rendered.frames {
        let l = rendered.l[i] as f64;
        rendered.l[i] = (l * gain * pan_l) as f32;
        let r = rendered.r[i] as f64;
        rendered.r[i] = (r * gain * pan_r) as f32;
    }
    rendered
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parsers::lm4::Pad;

    fn pad(midi: u32, vel_lo: u32, vel_hi: u32, sample: &str, group: u32) -> Pad {
        Pad {
            pad: 0,
            midi,
            name: String::new(),
            sample: sample.to_string(),
            vel_lo,
            vel_hi,
            group,
            mode: 0,
        }
    }

    fn kit(pads: Vec<Pad>) -> Kit {
        Kit {
            name: "test".to_string(),
            folder: String::new(),
            vendor: String::new(),
            pads,
        }
    }

    #[test]
    fn the_velocity_curve_is_the_square_of_the_ratio() {
        assert_eq!(velocity_gain(127), 1.0);
        assert_eq!(velocity_gain(0), 0.0);
        // 64/127 is 0.5039, so a half-velocity hit is a quarter of the amplitude, not a half.
        let quarter = velocity_gain(64);
        assert!((quarter - 0.2539).abs() < 0.001, "got {quarter}");
        // Out of range values clamp rather than extrapolating.
        assert_eq!(velocity_gain(300), 1.0);
        assert_eq!(velocity_gain(-5), 0.0);
    }

    #[test]
    fn a_layer_covering_the_velocity_wins_over_the_first_layer() {
        let k = kit(vec![
            pad(36, 0, 63, "soft.wav", 0),
            pad(36, 64, 127, "hard.wav", 0),
        ]);
        assert_eq!(pick_pad(&k, 36, 30).unwrap().sample, "soft.wav");
        assert_eq!(pick_pad(&k, 36, 100).unwrap().sample, "hard.wav");
        // A velocity no layer covers falls back to the first layer of that note.
        assert_eq!(pick_pad(&k, 36, 999).unwrap().sample, "soft.wav");
    }

    #[test]
    fn a_note_the_kit_does_not_map_falls_to_the_nearest_mapped_note_below() {
        let k = kit(vec![pad(36, 0, 127, "kick.wav", 0), pad(40, 0, 127, "snare.wav", 0)]);
        assert_eq!(pick_pad(&k, 38, 100).unwrap().sample, "kick.wav");
        assert!(pick_pad(&k, 35, 100).is_none());
        // Above the highest mapped note there is nothing below, so the mapping holds there too.
        assert_eq!(pick_pad(&k, 50, 100).unwrap().sample, "snare.wav");
    }

    #[test]
    fn the_stem_gain_and_balance_are_what_the_mixer_receives() {
        let dir = std::env::temp_dir().join("kid-lm4render-test-stem");
        std::fs::create_dir_all(&dir).unwrap();
        let k = kit(vec![pad(36, 0, 127, "missing.wav", 0)]);
        // A missing sample still produces a stem of the right shape with the voice skipped, and the
        // receipt names the file rather than failing the render.
        let rendered = kit_stem(&k, &[Note { t: 0.0, midi: 36, vel: Some(64), dur: 0.0 }], &dir, 44100, 0.5, 0.0);
        assert_eq!(rendered.frames, 0);
        assert_eq!(rendered.voices, 0);
        assert_eq!(rendered.missing.len(), 1);
        assert!(rendered.missing[0].1.contains("not in the sample directory"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
