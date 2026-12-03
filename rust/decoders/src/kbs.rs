// The .kbs arrangement renderer: every part played at its own sound, then summed at its own gain
// and pan. The synth takes one envelope per score, so a score with eight voices cannot come out of
// one synthesize() call - which is exactly why the container stores an instrument per part and this
// walks the lanes. Mirrors renderKbs in deps/decoders/kb-media.mjs.
//
// The instruments have already been validated by read_kbs (parsers/kbmedia.rs refuses an unknown
// wave, a negative envelope, a gain outside 0..16 and a pan outside -1..1 by name), so this reads
// the values rather than re-checking them. A second copy of those rules here would be a second
// place for them to go stale.

use crate::json::Json;
use crate::mix::pan_coeffs;
use crate::synth;

/// One lane of the arrangement: what it was played with, how much it produced, and where it sits.
pub struct LaneOut {
    pub name: String,
    pub notes: usize,
    pub instrument_name: Option<String>,
    pub wave: Option<String>,
    pub adsr: Option<Json>,
    pub gain: f64,
    pub pan: f64,
    pub sampler: Option<String>,
    /// The three fields that used to be a `.kbi` recipe's alone. A lane that declares one is
    /// rendered with it. They stay out of the receipt's four-field instrument on purpose: wave,
    /// adsr, gain and pan are always there and always mean the same thing, while these three are
    /// optional layers whose only proof is the samples - a judge compares the render with and
    /// without one rather than reading a field back.
    pub filter: Option<Json>,
    pub arp: Option<Json>,
    pub glide: Option<Json>,
    pub frames: usize,
    pub peak_min: f64,
    pub peak_max: f64,
    pub pan_l: f64,
    pub pan_r: f64,
}

/// The whole arrangement: the lanes it was made of, the stereo sum, and that sum's own peak.
pub struct RenderOut {
    pub sample_rate: u32,
    pub frames: usize,
    pub lanes: Vec<LaneOut>,
    pub sampled: Vec<String>,
    pub left: Vec<f64>,
    pub right: Vec<f64>,
    pub peak_min: f64,
    pub peak_max: f64,
}

/// Render a score that read_kbs has already accepted. The lanes come out in the header's order
/// followed by any part a note names that the header does not, which is the insertion order a Map
/// gives the JS side - a receipt's `parts` is read as an order, so the order is part of the answer.
pub fn render_kbs(score: &Json) -> Result<RenderOut, String> {
    let sample_rate = match num_of(score, "sampleRate") {
        Some(n) if n > 0.0 => n as u32,
        _ => 44100,
    };
    let parts: Vec<String> = match score.get("parts") {
        Some(Json::Arr(items)) => items
            .iter()
            .filter_map(|p| match p {
                Json::Str(s) => Some(s.clone()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    };
    let fallback = parts.first().cloned().unwrap_or_else(|| "score".to_string());
    let all_notes: Vec<Json> = match score.get("notes") {
        Some(Json::Arr(items)) => items.clone(),
        _ => Vec::new(),
    };

    let mut order: Vec<String> = parts.clone();
    let mut lane_notes: Vec<Vec<Json>> = vec![Vec::new(); order.len()];
    for note in &all_notes {
        let name = match note.get("part") {
            Some(Json::Str(p)) if !p.is_empty() => p.clone(),
            _ => fallback.clone(),
        };
        let idx = match order.iter().position(|n| *n == name) {
            Some(i) => i,
            None => {
                order.push(name);
                lane_notes.push(Vec::new());
                order.len() - 1
            }
        };
        lane_notes[idx].push(note.clone());
    }

    let instruments = score.get("instruments");
    let mut lanes: Vec<LaneOut> = Vec::new();
    let mut lanes_samples: Vec<Option<Vec<f64>>> = Vec::new();
    let mut sampled: Vec<String> = Vec::new();
    let mut frames = 0usize;

    for (i, name) in order.iter().enumerate() {
        let raw = instruments.and_then(|m| match m {
            Json::Obj(_) => m.get(name),
            _ => None,
        });
        let part = instrument_of(raw);
        let instrument_name = part.name.clone();
        let wave = part.wave.clone();
        let adsr = part.adsr.clone();
        let gain = part.gain;
        let pan = part.pan;
        let sampler = part.sampler.clone();
        let (pan_l, pan_r) = pan_coeffs(pan);
        let notes_here = &lane_notes[i];

        if let Some(kit) = &sampler {
            // A sampled lane is a kit: its notes are hits keyed by MIDI number rather than pitches.
            // Playing them through the oscillator would be plausible-sounding audio with the wrong
            // instrument, so the lane is reported unrendered and the kit is named.
            sampled.push(name.clone());
            lanes.push(LaneOut {
                name: name.clone(),
                notes: notes_here.len(),
                instrument_name,
                wave,
                adsr,
                gain,
                pan,
                sampler: Some(kit.clone()),
                filter: part.filter.clone(),
                arp: part.arp.clone(),
                glide: part.glide.clone(),
                frames: 0,
                peak_min: 0.0,
                peak_max: 0.0,
                pan_l,
                pan_r,
            });
            lanes_samples.push(None);
            continue;
        }
        if notes_here.is_empty() {
            // A declared part with no notes is a silent lane, not an error: it is still reported so
            // the shape of `parts` matches the shape of the score.
            lanes.push(LaneOut {
                name: name.clone(),
                notes: 0,
                instrument_name,
                wave,
                adsr,
                gain,
                pan,
                sampler: None,
                filter: part.filter.clone(),
                arp: part.arp.clone(),
                glide: part.glide.clone(),
                frames: 0,
                peak_min: 0.0,
                peak_max: 0.0,
                pan_l,
                pan_r,
            });
            lanes_samples.push(None);
            continue;
        }

        // The synth takes a score, not a lane, so the lane's notes become one: the part field is
        // dropped because it has done its job by choosing the lane, and a note that still carried it
        // would describe a lane the sub-score does not declare.
        let bare: Vec<Json> = notes_here
            .iter()
            .map(|n| match n {
                Json::Obj(pairs) => Json::Obj(pairs.iter().filter(|(k, _)| k != "part").cloned().collect()),
                other => other.clone(),
            })
            .collect();
        let mut fields: Vec<(String, Json)> = vec![
            ("sampleRate".to_string(), Json::num(sample_rate as f64)),
            ("notes".to_string(), Json::Arr(bare)),
        ];
        // An entry that says nothing about its sound plays with the score's own wave and envelope;
        // when the score says nothing either, the synth's default applies on the other side.
        if let Some(w) = wave.clone().or_else(|| string_at(score, "wave")) {
            fields.push(("wave".to_string(), Json::str(w)));
        }
        if let Some(a) = adsr.clone().or_else(|| object_at(score, "adsr")) {
            fields.push(("adsr".to_string(), a));
        }
        // The three that used to travel only in a `.kbi` recipe. Each falls back to the score's own
        // field, which is the level the synth reads them at, so a score that states a filter once
        // applies it to every part that did not declare its own.
        if let Some(f) = part.filter.clone().or_else(|| object_at(score, "filter")) {
            fields.push(("filter".to_string(), f));
        }
        if let Some(a) = part.arp.clone().or_else(|| object_at(score, "arp")) {
            fields.push(("arp".to_string(), a));
        }
        if let Some(g) = part.glide.clone().or_else(|| object_at(score, "glide")) {
            fields.push(("glide".to_string(), g));
        }
        let rendered = synth::synthesize(&Json::Obj(fields))?;
        if rendered.frames > frames {
            frames = rendered.frames;
        }
        lanes.push(LaneOut {
            name: name.clone(),
            notes: notes_here.len(),
            instrument_name,
            wave,
            adsr,
            gain,
            pan,
            sampler: None,
            filter: part.filter.clone(),
            arp: part.arp.clone(),
            glide: part.glide.clone(),
            frames: rendered.frames,
            peak_min: rendered.peak_min,
            peak_max: rendered.peak_max,
            pan_l,
            pan_r,
        });
        lanes_samples.push(Some(rendered.samples));
    }

    let mut left = vec![0.0f64; frames];
    let mut right = vec![0.0f64; frames];
    for (i, lane) in lanes.iter().enumerate() {
        let Some(samples) = lanes_samples[i].as_ref() else { continue };
        let gl = lane.gain * lane.pan_l;
        let gr = lane.gain * lane.pan_r;
        for f in 0..lane.frames.min(samples.len()) {
            left[f] += samples[f] * gl;
            right[f] += samples[f] * gr;
        }
    }

    // The peak starts at zero on both sides, the way the JS original counts it: a stereo sum quieter
    // than silence on one channel still reports the other.
    let mut peak_min = 0.0f64;
    let mut peak_max = 0.0f64;
    for f in 0..frames {
        if left[f] < peak_min {
            peak_min = left[f];
        }
        if left[f] > peak_max {
            peak_max = left[f];
        }
        if right[f] < peak_min {
            peak_min = right[f];
        }
        if right[f] > peak_max {
            peak_max = right[f];
        }
    }

    Ok(RenderOut {
        sample_rate,
        frames,
        lanes,
        sampled,
        left,
        right,
        peak_min,
        peak_max,
    })
}

/// The score played back through the synth: one part chosen by the same rule the bundle's proof
/// already uses, or every note when no note names a part. The choice is reported rather than
/// assumed, because a score that declares parts and plays only one of them is a fact the caller has
/// to see rather than a detail it may assume away.
pub struct ReplayOut {
    pub part: Option<String>,
    pub total_notes: usize,
    pub selected_notes: usize,
    pub rendered: synth::SynthOut,
}

/// Replay a score at the sample rate the caller asks for. The rate is a parameter rather than a
/// field read here because the two callers want different answers and both are deliberate: op=kbs
/// uses the score's own rate (44100 when it declares none), while the bundle's self-proof pins
/// 22050 so a stored score replays at one rate whatever it says.
pub fn replay_kbs(score: &Json, sample_rate: u32) -> Result<ReplayOut, String> {
    let all_notes: Vec<Json> = match score.get("notes") {
        Some(Json::Arr(items)) => items.clone(),
        _ => Vec::new(),
    };
    let parts: Vec<String> = match score.get("parts") {
        Some(Json::Arr(items)) => items
            .iter()
            .filter_map(|p| match p {
                Json::Str(s) => Some(s.clone()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    };
    let named: Vec<(String, Json)> = all_notes
        .iter()
        .filter_map(|n| match n.get("part") {
            Some(Json::Str(p)) if !p.is_empty() => Some((p.clone(), n.clone())),
            _ => None,
        })
        .collect();

    // The first part the header lists that actually carries notes, falling back to the first part a
    // note names, and playing every note only when none of them are named at all.
    let (chosen, selected): (Option<String>, Vec<Json>) = if named.is_empty() {
        (None, all_notes.clone())
    } else {
        let picked = parts
            .iter()
            .find(|p| named.iter().any(|(np, _)| np == *p))
            .cloned()
            .or_else(|| named.first().map(|(np, _)| np.clone()));
        let subset: Vec<Json> = named
            .iter()
            .filter(|(np, _)| Some(np) == picked.as_ref())
            .map(|(_, n)| n.clone())
            .collect();
        (picked, subset)
    };

    // The synth takes a score, not a part, so the chosen notes become one: the part field is dropped
    // because it has done its job by being chosen, and a note that still carried it would describe a
    // lane the sub-score does not declare.
    let bare: Vec<Json> = selected
        .iter()
        .map(|n| match n {
            Json::Obj(pairs) => Json::Obj(pairs.iter().filter(|(k, _)| k != "part").cloned().collect()),
            other => other.clone(),
        })
        .collect();
    let mut fields: Vec<(String, Json)> = vec![
        ("sampleRate".to_string(), Json::num(sample_rate as f64)),
        ("notes".to_string(), Json::Arr(bare)),
    ];
    // These are the score-level sound settings the synth reads; a score that says nothing about them
    // leaves the synth's own defaults in place.
    for key in ["wave", "adsr", "filter", "pitchEnv"] {
        if let Some(value) = score.get(key) {
            fields.push((key.to_string(), value.clone()));
        }
    }
    let rendered = synth::synthesize(&Json::Obj(fields))?;
    Ok(ReplayOut {
        part: chosen,
        total_notes: all_notes.len(),
        selected_notes: selected.len(),
        rendered,
    })
}

/// What one part's instrument entry says about its sound.
///
/// This carries the same five shaping fields a `.kbi` recipe carries, because the two containers
/// were claiming one vocabulary while spelling different subsets of it: a part could name a filter
/// and had nowhere to put one. A bare string is an instrument name with no parameters, which is
/// what a patch reference looks like; an absent entry is the same as an empty one. read_kbs has
/// already refused anything malformed here, so nothing is re-validated.
struct PartSound {
    name: Option<String>,
    wave: Option<String>,
    adsr: Option<Json>,
    gain: f64,
    pan: f64,
    sampler: Option<String>,
    filter: Option<Json>,
    arp: Option<Json>,
    glide: Option<Json>,
}

fn instrument_of(raw: Option<&Json>) -> PartSound {
    let empty = PartSound {
        name: None,
        wave: None,
        adsr: None,
        gain: 1.0,
        pan: 0.0,
        sampler: None,
        filter: None,
        arp: None,
        glide: None,
    };
    match raw {
        Some(Json::Str(s)) => PartSound { name: Some(s.clone()), ..empty },
        Some(obj @ Json::Obj(_)) => PartSound {
            name: None,
            wave: string_at(obj, "wave"),
            adsr: object_at(obj, "adsr"),
            gain: num_of(obj, "gain").unwrap_or(1.0),
            pan: num_of(obj, "pan").unwrap_or(0.0),
            sampler: match obj.get("sampler") {
                Some(Json::Str(s)) if !s.is_empty() => Some(s.clone()),
                _ => None,
            },
            filter: object_at(obj, "filter"),
            arp: object_at(obj, "arp"),
            glide: object_at(obj, "glide"),
        },
        _ => empty,
    }
}

fn string_at(j: &Json, key: &str) -> Option<String> {
    match j.get(key) {
        Some(Json::Str(s)) => Some(s.clone()),
        _ => None,
    }
}

fn object_at(j: &Json, key: &str) -> Option<Json> {
    match j.get(key) {
        Some(o @ Json::Obj(_)) => Some(o.clone()),
        _ => None,
    }
}

fn num_of(j: &Json, key: &str) -> Option<f64> {
    match j.get(key) {
        Some(Json::Num(n)) if n.is_finite() => Some(*n),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    fn lane_named<'a>(out: &'a RenderOut, name: &str) -> &'a LaneOut {
        out.lanes.iter().find(|l| l.name == name).expect("a lane by that name")
    }

    /// The three a `.kbi` recipe could already carry, and a part could not. Each one has to change
    /// the samples: a field the renderer accepts and then ignores would change the document while
    /// leaving the sound alone, which is the failure this shared vocabulary exists to avoid.
    #[test]
    fn a_part_can_say_the_three_a_recipe_could() {
        let render = |inst: &str| {
            let text = format!(
                r#"{{"format":"kohane-score","version":1,"title":"shapes","bpm":120,"key":"C",
                    "sampleRate":8000,"parts":["lead"],
                    "instruments":{{"lead":{inst}}},
                    "notes":[{{"t":0,"dur":0.1,"pitch":60}},{{"t":0.1,"dur":0.3,"pitch":67}}]}}"#
            );
            render_kbs(&parse(&text).unwrap()).unwrap()
        };
        let base = render(r#"{"wave":"saw"}"#);
        assert!(base.frames > 0);
        let filtered = render(r#"{"wave":"saw","filter":{"type":"lowpass","cutoff":400,"q":1.2}}"#);
        let stepped = render(r#"{"wave":"saw","arp":{"rate":0.125,"gate":0.5}}"#);
        let glided = render(r#"{"wave":"saw","glide":{"time":0.08}}"#);
        assert_ne!(filtered.left, base.left, "a part's filter did not reach the render");
        assert_ne!(stepped.left, base.left, "a part's step did not reach the render");
        assert_ne!(glided.left, base.left, "a part's slide did not reach the render");

        // The score's own field is the level under the part's, exactly as the synth reads it, so a
        // score that states a filter once renders the same as a part that declares the same one.
        let at_score = parse(
            r#"{"format":"kohane-score","version":1,"title":"shapes","bpm":120,"key":"C",
                "sampleRate":8000,"parts":["lead"],"filter":{"type":"lowpass","cutoff":400,"q":1.2},
                "instruments":{"lead":{"wave":"saw"}},
                "notes":[{"t":0,"dur":0.1,"pitch":60},{"t":0.1,"dur":0.3,"pitch":67}]}"#,
        )
        .unwrap();
        assert_eq!(
            render_kbs(&at_score).unwrap().left,
            filtered.left,
            "the score's filter is the level below the part's"
        );
    }

    #[test]
    fn two_lanes_land_on_opposite_sides() {
        // pan=-1 gives (cos 0, sin 0) = (1, 0) and pan=+1 gives (cos pi/2, sin pi/2) = (0, 1), so a
        // lane at each extreme can be checked without knowing anything about the waveform: the left
        // channel carries the first lane and nothing of the second, and the right the reverse.
        let score = parse(
            r#"{
            "format":"kohane-score","version":1,"title":"sides","bpm":120,"key":"C",
            "sampleRate":22050,
            "parts":["left","right"],
            "instruments":{"left":{"wave":"square","gain":1,"pan":-1},"right":{"wave":"square","gain":1,"pan":1}},
            "notes":[{"t":0,"dur":0.1,"pitch":69,"part":"left"},{"t":0,"dur":0.1,"pitch":69,"part":"right"}]
        }"#,
        )
        .unwrap();
        let out = render_kbs(&score).unwrap();
        assert_eq!(out.lanes.len(), 2);
        assert!(out.sampled.is_empty());

        let left = lane_named(&out, "left");
        let right = lane_named(&out, "right");
        // Same pitch and duration, so the two lanes produce the same number of frames.
        assert_eq!(left.frames, right.frames);
        assert!(left.frames > 0);
        assert!((left.pan_l - 1.0).abs() < 1e-12, "a lane at pan -1 is all left");
        assert!(left.pan_r.abs() < 1e-12, "and nothing on the right");
        assert!(right.pan_l.abs() < 1e-12, "a lane at pan +1 has nothing on the left");
        assert!((right.pan_r - 1.0).abs() < 1e-12);

        // One full lane per channel, both playing the same shape: the sum's peak is that lane's peak.
        assert!((out.peak_max - left.peak_max).abs() < 1e-9);
        assert!((out.peak_min - left.peak_min).abs() < 1e-9);
        assert!(out.frames == left.frames);
    }

    #[test]
    fn a_sampled_lane_is_reported_unrendered_instead_of_played_as_a_pitch() {
        let score = parse(
            r#"{
            "format":"kohane-score","version":1,"title":"kit","bpm":120,"key":"C",
            "sampleRate":22050,
            "parts":["drums","lead"],
            "instruments":{"drums":{"sampler":"lm4"},"lead":{"wave":"sine"}},
            "notes":[{"t":0,"dur":0.1,"pitch":36,"part":"drums"},{"t":0,"dur":0.1,"pitch":69,"part":"lead"}]
        }"#,
        )
        .unwrap();
        let out = render_kbs(&score).unwrap();
        assert_eq!(out.sampled, vec!["drums".to_string()]);
        let drums = lane_named(&out, "drums");
        assert_eq!(drums.notes, 1);
        assert_eq!(drums.frames, 0, "a kit lane is not played through the oscillator");
        assert_eq!(drums.sampler.as_deref(), Some("lm4"));
        // The pitched lane still renders, so naming the kit does not take the arrangement with it.
        assert!(lane_named(&out, "lead").frames > 0);
    }

    #[test]
    fn a_declared_part_with_no_notes_is_a_silent_lane_that_still_appears() {
        let score = parse(
            r#"{
            "format":"kohane-score","version":1,"title":"silent","bpm":120,"key":"C",
            "sampleRate":22050,
            "parts":["pad","lead"],
            "notes":[{"t":0,"dur":0.1,"pitch":69,"part":"lead"}]
        }"#,
        )
        .unwrap();
        let out = render_kbs(&score).unwrap();
        assert_eq!(out.lanes.len(), 2, "the shape of parts matches the shape of the score");
        assert_eq!(out.lanes[0].name, "pad");
        assert_eq!(out.lanes[0].notes, 0);
        assert_eq!(out.lanes[0].frames, 0);
        assert_eq!(out.lanes[1].name, "lead");
        assert!(out.lanes[1].frames > 0);
    }

    #[test]
    fn a_note_without_a_part_lands_on_the_first_lane() {
        let score = parse(
            r#"{
            "format":"kohane-score","version":1,"title":"fallback","bpm":120,"key":"C",
            "sampleRate":22050,
            "parts":["first","second"],
            "notes":[{"t":0,"dur":0.1,"pitch":69}]
        }"#,
        )
        .unwrap();
        let out = render_kbs(&score).unwrap();
        assert_eq!(out.lanes.len(), 2);
        assert_eq!(out.lanes[0].notes, 1, "a note that names no part belongs to the first lane");
        assert!(out.lanes[0].frames > 0);
        assert_eq!(out.lanes[1].notes, 0);
    }

    #[test]
    fn a_part_the_header_does_not_declare_gets_a_lane_after_the_declared_ones() {
        // read_kbs completes the header's part list from the notes, so a score that came through the
        // container never reaches this path. It is still what a hand-assembled score sees, and the
        // order matters because a receipt's `parts` is read as an order.
        let score = parse(
            r#"{
            "format":"kohane-score","version":1,"title":"extra","bpm":120,"key":"C",
            "sampleRate":22050,
            "parts":["pad"],
            "notes":[{"t":0,"dur":0.1,"pitch":69,"part":"solo"},{"t":0,"dur":0.1,"pitch":60,"part":"pad"}]
        }"#,
        )
        .unwrap();
        let out = render_kbs(&score).unwrap();
        assert_eq!(out.lanes.len(), 2);
        assert_eq!(out.lanes[0].name, "pad");
        assert_eq!(out.lanes[1].name, "solo");
    }
}
