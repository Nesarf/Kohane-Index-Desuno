// The kb family's JSON containers - .kbs score, .kbw wave envelope, .kbv view layout, .kbm mix.
//
// These four are the "作编混" side of the .kb family: documents Kohane stores itself in. They
// share one envelope - { format, version } with a per-family marker - and are JSON documents. The
// readers are strict about what they accept: a file that is not the container fails with the
// container's own name ("not a kohane score"), never a vague "unknown format", and a note list
// that fails shape checks is refused instead of being handed downstream.
//
// The Rust port is judged byte-exact against deps/decoders/kb-media.mjs: write output must be the
// same JSON envelope bytes, read receipts must agree field for field, and every refusal must carry
// the same sentence the JS reader raises.
use crate::json::Json;

const WAVES: [&str; 5] = ["sine", "square", "saw", "triangle", "noise"];

fn marker(kind: &str) -> &'static str {
    match kind {
        "kbs" => "kohane-score",
        "kbw" => "kohane-wave",
        "kbv" => "kohane-view",
        "kbo" => "kohane-options",
        _ => "kohane-mix",
    }
}

fn what(kind: &str) -> &'static str {
    match kind {
        "kbs" => "kohane score",
        "kbw" => "kohane wave envelope",
        "kbv" => "kohane view layout",
        "kbo" => "kohane options",
        _ => "kohane mix",
    }
}

// ---------------------------------------------------------------- shared helpers

fn is_num(j: &Json) -> bool {
    matches!(j, Json::Num(n) if n.is_finite())
}

fn num_or(j: Option<&Json>, default: f64) -> f64 {
    match j {
        Some(Json::Num(n)) if n.is_finite() => *n,
        _ => default,
    }
}

// JS String() semantics for a primitive JSON value; arrays join their elements, objects are the
// generic tag - the same shapes String() produces.
fn js_stringify(j: &Json) -> String {
    match j {
        Json::Null => "null".into(),
        Json::Bool(true) => "true".into(),
        Json::Bool(false) => "false".into(),
        Json::Num(n) => Json::Num(*n).render(),
        Json::Str(s) => s.clone(),
        Json::Arr(items) => items.iter().map(js_stringify).collect::<Vec<_>>().join(","),
        Json::Obj(_) => "[object Object]".into(),
    }
}

// Math.round(x) is round-half-up toward +infinity; the [-0.5, 0) band rounds to -0, which JSON
// then renders as 0. f64::round() is round-half-away, so the band must be handled explicitly.
fn js_round(x: f64) -> f64 {
    if (-0.5..0.0).contains(&x) {
        -0.0
    } else {
        (x + 0.5).floor()
    }
}

fn is_wave(s: &str) -> bool {
    WAVES.contains(&s)
}

// What an instrument entry may say about one part, mirroring parseInstrument in kb-media.mjs. The
// synth takes one ADSR per score, so a part's envelope cannot live on its notes - it lives in the
// score's `instruments` map. A bare string is an instrument NAME with no parameters, which is what
// the field meant before it could carry a sound; an object that asks for anything this reader does
// not honour is refused, because ignoring a field would change the sound while claiming otherwise.
fn parse_instrument(name: &str, raw: &Json) -> Result<(), String> {
    if matches!(raw, Json::Str(_)) {
        return Ok(());
    }
    let Json::Obj(fields) = raw else {
        return Err(format!(
            "not a kohane score (instruments[\"{name}\"] is neither an instrument name nor a parameter set)"
        ));
    };
    for (k, v) in fields {
        match k.as_str() {
            "wave" => {
                if matches!(v, Json::Null) {
                    continue;
                }
                if !matches!(v, Json::Str(s) if is_wave(s)) {
                    return Err(format!(
                        "not a kohane score (instruments[\"{name}\"].wave \"{}\" is not a kohane oscillator)",
                        js_stringify(v)
                    ));
                }
            }
            "adsr" => {
                if matches!(v, Json::Null) {
                    continue;
                }
                let Json::Obj(env) = v else {
                    return Err(format!("not a kohane score (instruments[\"{name}\"].adsr is not an envelope)"));
                };
                for (ek, ev) in env {
                    if !matches!(ek.as_str(), "a" | "d" | "s" | "r") {
                        return Err(format!(
                            "not a kohane score (instruments[\"{name}\"].adsr does not take \"{ek}\" - an envelope takes a, d, s, r)"
                        ));
                    }
                    if !matches!(ev, Json::Num(n) if n.is_finite() && *n >= 0.0) {
                        return Err(format!(
                            "not a kohane score (instruments[\"{name}\"].adsr.{ek} is not a non-negative number)"
                        ));
                    }
                }
            }
            "gain" => {
                if matches!(v, Json::Null) {
                    continue;
                }
                if !matches!(v, Json::Num(n) if n.is_finite() && *n >= 0.0 && *n <= 16.0) {
                    return Err(format!(
                        "not a kohane score (instruments[\"{name}\"].gain is not a level between 0 and 16)"
                    ));
                }
            }
            "pan" => {
                if matches!(v, Json::Null) {
                    continue;
                }
                if !matches!(v, Json::Num(n) if n.is_finite() && *n >= -1.0 && *n <= 1.0) {
                    return Err(format!(
                        "not a kohane score (instruments[\"{name}\"].pan is not a position between -1 and 1)"
                    ));
                }
            }
            "sampler" => {
                if matches!(v, Json::Null) {
                    continue;
                }
                if !matches!(v, Json::Str(s) if !s.is_empty()) {
                    return Err(format!("not a kohane score (instruments[\"{name}\"].sampler is not a name)"));
                }
            }
            // The three a `.kbi` recipe could already say and a part could not. Only the shape is
            // checked here: the numbers inside are checked by the synth when the part is rendered,
            // because copying the filter's cutoff and slope rules into a second place is how two
            // readers start disagreeing about what a valid filter is.
            "filter" | "arp" | "glide" => {
                if matches!(v, Json::Null) {
                    continue;
                }
                if !matches!(v, Json::Obj(_)) {
                    return Err(format!(
                        "not a kohane score (instruments[\"{name}\"].{k} is not an object)"
                    ));
                }
            }
            other => {
                return Err(format!(
                    "not a kohane score (instruments[\"{name}\"] does not take \"{other}\" - a part takes wave, adsr, gain, pan, sampler, filter, arp, glide)"
                ));
            }
        }
    }
    Ok(())
}

// JS open(): parse the envelope, then check the marker and the version, with the container's own
// name on every failure.
pub(crate) fn open<'a>(kind: &str, text: &'a str) -> Result<Json, String> {
    let w = what(kind);
    let doc = crate::json::parse(text)
        .map_err(|_| format!("not a {w} (the bytes are not the container's JSON envelope)"))?;
    let m = marker(kind);
    match &doc {
        Json::Obj(_) => {}
        _ => return Err(format!("not a {w} (missing the {m} marker)")),
    }
    match doc.get("format") {
        Some(Json::Str(f)) if f == m => {}
        _ => return Err(format!("not a {w} (missing the {m} marker)")),
    }
    match doc.get("version") {
        Some(Json::Num(v)) if *v == 1.0 => {}
        other => {
            let shown = match other {
                Some(v) => v.render(),
                None => "undefined".into(),
            };
            return Err(format!("not a {w} (unknown version {shown})"));
        }
    }
    Ok(doc)
}

pub(crate) fn seal(kind: &str, body: Vec<(&str, Json)>) -> Vec<u8> {
    let mut pairs = vec![("format", Json::str(marker(kind))), ("version", Json::int(1))];
    pairs.extend(body);
    Json::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
        .render()
        .into_bytes()
}

// The name of a chain a track, bus or master points at. Empty and non-string values are not names,
// so they leave no field behind rather than writing a reference nothing can resolve.
fn chain_name(j: &Json) -> Option<String> {
    match j.get("chain") {
        Some(Json::Str(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

// The input of a write is the score/wave/view/mix object as parsed JSON; array members that are
// not the right type are dropped or defaulted exactly where the JS writer drops them.
fn clean_effect(f: &Json) -> Vec<(&'static str, Json)> {
    let kind = match f.get("kind") {
        None => "?".to_string(),
        Some(Json::Null) | Some(Json::Bool(false)) => "?".to_string(),
        Some(Json::Num(n)) if *n == 0.0 => "?".to_string(),
        Some(Json::Str(s)) if s.is_empty() => "?".to_string(),
        Some(v) => js_stringify(v),
    };
    let mut pairs = vec![("kind", Json::str(kind))];
    if let Some(Json::Str(note)) = f.get("note") {
        pairs.push(("note", Json::str(note.clone())));
    }
    // The parameter map travels with the document: an effect is a kind plus normalised 0..1 curve
    // positions, and dropping the numbers leaves a name that nothing can render. A non-finite or
    // non-numeric entry is dropped rather than written, which is what the JS writer does.
    if let Some(Json::Obj(stored)) = f.get("params") {
        let kept: Vec<(String, Json)> = stored
            .iter()
            .filter(|(_, v)| matches!(v, Json::Num(n) if n.is_finite()))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        if !kept.is_empty() {
            pairs.push(("params", Json::Obj(kept)));
        }
    }
    // A `chain` key on an effect entry has no meaning - chains hold effects, not other chains - but
    // it is carried rather than dropped, because dropping it would turn a document that names a
    // nested chain into one that names none, and the reader would then accept what the writer had
    // silently rewritten. Carried, the reader refuses it by name.
    if let Some(Json::Str(c)) = f.get("chain") {
        if !c.is_empty() {
            pairs.push(("chain", Json::str(c.clone())));
        }
    }
    pairs
}

// ---------------------------------------------------------------- .kbs score

pub fn write_kbs(input: &Json) -> Vec<u8> {
    let mut notes = match input.get("notes") {
        Some(Json::Arr(a)) => a.clone(),
        _ => vec![],
    };
    let mut parts: Vec<Json> = match input.get("parts") {
        Some(Json::Arr(a)) => a.iter().map(|e| Json::str(js_stringify(e))).collect(),
        _ => vec![],
    };
    // A part is a name a note belongs to, and the note list is the authority on which names exist:
    // a part only the notes name is added to the header in first-appearance order, so a reader can
    // never find a note in a lane the header does not name. A name in the header that no note uses
    // is kept - an empty part is a part waiting for notes.
    //
    // This writer reports nothing (it returns the bytes, not a Result), and every other field
    // falls back rather than refuses, so a part that is not a name has the field dropped from its
    // note instead of failing the write; the reader is where a malformed score is refused. The JS
    // writer does the same, which is what keeps the two byte-for-byte (design/rust-parity.md).
    for note in notes.iter_mut() {
        let Json::Obj(fields) = note else { continue };
        let Some(pos) = fields.iter().position(|(k, _)| k == "part") else {
            continue;
        };
        let name = match &fields[pos].1 {
            Json::Str(s) if !s.is_empty() => Some(s.clone()),
            _ => None,
        };
        match name {
            None => {
                fields.remove(pos);
            }
            Some(name) => {
                if !parts.iter().any(|p| matches!(p, Json::Str(e) if e == &name)) {
                    parts.push(Json::str(name));
                }
            }
        }
    }
    let instruments = match input.get("instruments") {
        Some(v @ (Json::Obj(_) | Json::Arr(_))) if !matches!(v, Json::Null) => v.clone(),
        _ => Json::Obj(vec![]),
    };
    let title = match input.get("title") {
        Some(Json::Str(s)) if !s.is_empty() => s.clone(),
        _ => "untitled score".into(),
    };
    let bpm = match input.get("bpm") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
        _ => 120.0,
    };
    let key = match input.get("key") {
        Some(Json::Str(s)) if !s.is_empty() => s.clone(),
        _ => "C".into(),
    };
    let sample_rate = match input.get("sampleRate") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
        _ => 44100.0,
    };
    let wave = match input.get("wave") {
        Some(Json::Str(s)) if is_wave(s) => s.clone(),
        _ => "square".into(),
    };
    let mut body = vec![
        ("title", Json::str(title)),
        ("bpm", Json::num(bpm)),
        ("key", Json::str(key)),
        ("sampleRate", Json::num(sample_rate)),
        ("wave", Json::str(wave)),
    ];
    match input.get("adsr") {
        Some(v @ (Json::Obj(_) | Json::Arr(_))) if !matches!(v, Json::Null) => {
            body.push(("adsr", v.clone()));
        }
        _ => {}
    }
    body.push(("parts", Json::arr(parts)));
    body.push(("instruments", instruments));
    body.push(("notes", Json::arr(notes)));
    seal("kbs", body)
}

pub fn read_kbs(buf: &[u8]) -> Result<Json, String> {
    let text = std::str::from_utf8(buf)
        .map_err(|_| "not a kohane score (the bytes are not the container's JSON envelope)".to_string())?;
    let doc = open("kbs", text)?;
    let notes = match doc.get("notes") {
        Some(Json::Arr(a)) => a.clone(),
        _ => return Err("not a kohane score (notes is not a list)".into()),
    };
    for (i, n) in notes.iter().enumerate() {
        let Json::Obj(_) = n else {
            return Err(format!("not a kohane score (note {i} is not a {{t, dur, pitch}} event)"));
        };
        let t = n.get("t");
        let dur = n.get("dur");
        let pitch = n.get("pitch");
        let bad_note = !is_num(t.unwrap_or(&Json::Null))
            || !is_num(dur.unwrap_or(&Json::Null))
            || num_or(t, 0.0) < 0.0
            || num_or(dur, 0.0) < 0.0
            || !matches!(pitch, Some(Json::Num(p)) if p.fract() == 0.0 && *p >= 0.0 && *p <= 127.0);
        if bad_note {
            return Err(format!(
                "not a kohane score (note {i} is not a {{t, dur, pitch}} event)"
            ));
        }
        if let Some(vel) = n.get("vel") {
            if !matches!(vel, Json::Num(v) if v.is_finite() && *v >= 0.0 && *v <= 1.0) {
                return Err(format!("not a kohane score (note {i} velocity is not a 0..1 level)"));
            }
        }
        if let Some(p) = n.get("part") {
            let ok = matches!(p, Json::Str(s) if !s.is_empty());
            if !ok {
                return Err(format!("not a kohane score (note {i} part is not a name)"));
            }
        }
        if let Some(w) = n.get("wave") {
            let ok = matches!(w, Json::Str(s) if is_wave(s));
            if !ok {
                return Err(format!(
                    "not a kohane score (note {i} wave \"{}\" is not a kohane oscillator)",
                    js_stringify(w)
                ));
            }
        }
    }
    let mut receipt = vec![
        ("format", Json::str(marker("kbs"))),
        ("version", Json::int(1)),
        ("title", Json::str(match doc.get("title") {
            Some(Json::Str(s)) => s.clone(),
            _ => "untitled score".into(),
        })),
        ("bpm", Json::num(match doc.get("bpm") {
            Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
            _ => 120.0,
        })),
        ("key", Json::str(match doc.get("key") {
            Some(Json::Str(s)) => s.clone(),
            _ => "C".into(),
        })),
        ("sampleRate", Json::num(match doc.get("sampleRate") {
            Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
            _ => 44100.0,
        })),
        ("wave", Json::str(match doc.get("wave") {
            Some(Json::Str(s)) if is_wave(s) => s.clone(),
            _ => "square".into(),
        })),
    ];
    match doc.get("adsr") {
        Some(v @ (Json::Obj(_) | Json::Arr(_))) if !matches!(v, Json::Null) => {
            receipt.push(("adsr", v.clone()));
        }
        _ => {}
    }
    let mut parts: Vec<Json> = match doc.get("parts") {
        Some(Json::Arr(a)) => a.iter().map(|e| Json::str(js_stringify(e))).collect(),
        _ => vec![],
    };
    // Completed from the notes, exactly as the writer does it: a hand-written score that forgets
    // to list a part still reads back with every lane named, and the JS reader agrees.
    for n in notes.iter() {
        if let Some(Json::Str(name)) = n.get("part") {
            if !name.is_empty() && !parts.iter().any(|p| matches!(p, Json::Str(e) if e == name)) {
                parts.push(Json::str(name.clone()));
            }
        }
    }
    let instruments = match doc.get("instruments") {
        Some(v @ Json::Obj(_)) if !matches!(v, Json::Null) => v.clone(),
        _ => Json::Obj(vec![]),
    };
    // Each entry is parsed here rather than at render time, so a sound the renderer could not honour
    // is refused when the score is read. An entry also names its part, so a part with a sound and no
    // notes yet is still a lane - the header is the whole set, as it is for the notes.
    if let Json::Obj(entries) = &instruments {
        for (name, raw) in entries {
            parse_instrument(name, raw)?;
            if !parts.iter().any(|p| matches!(p, Json::Str(e) if e == name)) {
                parts.push(Json::str(name.clone()));
            }
        }
    }
    receipt.push(("parts", Json::arr(parts)));
    receipt.push(("instruments", instruments));
    receipt.push(("notes", Json::arr(notes)));
    Ok(Json::Obj(
        receipt.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
    ))
}

// ---------------------------------------------------------------- .kbw wave envelope

pub fn write_kbw(input: &Json) -> Vec<u8> {
    let buckets = match input.get("buckets") {
        Some(Json::Arr(a)) => a.clone(),
        _ => vec![],
    };
    let sample_rate = match input.get("sampleRate") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
        // The table in kbo.rs is the source now, not a parallel statement of the same number. A
        // description that could drift from the thing it describes was the reason the .kbo exists.
        _ => crate::kbo::default("sampleRate"),
    };
    let frames = match input.get("frames") {
        Some(Json::Num(n)) if n.is_finite() && *n >= 0.0 => js_round(*n),
        _ => 0.0,
    };
    let channel_count = match input.get("channelCount") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => js_round(*n),
        _ => crate::kbo::default("waveChannelCount"),
    };
    let bucket_size = match input.get("bucketSize") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => js_round(*n),
        _ => crate::kbo::default("waveBucketFrames"),
    };
    seal(
        "kbw",
        vec![
            ("sampleRate", Json::num(sample_rate)),
            ("frames", Json::num(frames)),
            ("channelCount", Json::num(channel_count)),
            ("bucketSize", Json::num(bucket_size)),
            ("buckets", Json::arr(buckets)),
        ],
    )
}

pub fn read_kbw(buf: &[u8]) -> Result<Json, String> {
    let text = std::str::from_utf8(buf).map_err(|_| {
        "not a kohane wave envelope (the bytes are not the container's JSON envelope)".to_string()
    })?;
    let doc = open("kbw", text)?;
    let buckets = match doc.get("buckets") {
        Some(Json::Arr(a)) if !a.is_empty() => a.clone(),
        _ => return Err("not a kohane wave envelope (buckets is empty)".into()),
    };
    let sample_rate = match doc.get("sampleRate") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
        _ => return Err("not a kohane wave envelope (bad sample rate)".into()),
    };
    let frames = match doc.get("frames") {
        Some(Json::Num(n)) if n.is_finite() && *n >= 0.0 => *n,
        _ => return Err("not a kohane wave envelope (bad frame count)".into()),
    };
    let bucket_size = match doc.get("bucketSize") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
        _ => return Err("not a kohane wave envelope (bad bucket size)".into()),
    };
    for (i, b) in buckets.iter().enumerate() {
        let Json::Arr(pair) = b else {
            return Err(format!(
                "not a kohane wave envelope (bucket {i} is not a [min, max] pair in -1..1)"
            ));
        };
        let (Some(lo), Some(hi)) = (pair.first(), pair.get(1)) else {
            return Err(format!(
                "not a kohane wave envelope (bucket {i} is not a [min, max] pair in -1..1)"
            ));
        };
        if pair.len() != 2
            || !is_num(lo)
            || !is_num(hi)
            || num_or(Some(lo), 0.0) > num_or(Some(hi), 0.0)
            || num_or(Some(lo), 0.0) < -1.0
            || num_or(Some(hi), 0.0) > 1.0
        {
            return Err(format!(
                "not a kohane wave envelope (bucket {i} is not a [min, max] pair in -1..1)"
            ));
        }
    }
    let channel_count = match doc.get("channelCount") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => js_round(*n),
        _ => 1.0,
    };
    let coverage = buckets.len() as f64 * bucket_size;
    let covers_all = coverage >= frames;
    let duration_sec = frames / sample_rate;
    Ok(Json::Obj(vec![
        ("format".into(), Json::str(marker("kbw"))),
        ("version".into(), Json::int(1)),
        ("sampleRate".into(), Json::num(sample_rate)),
        ("frames".into(), Json::num(frames)),
        ("channelCount".into(), Json::num(channel_count)),
        ("bucketSize".into(), Json::num(bucket_size)),
        ("buckets".into(), Json::arr(buckets)),
        ("coverage".into(), Json::num(coverage)),
        ("coversAll".into(), Json::Bool(covers_all)),
        ("durationSec".into(), Json::num(duration_sec)),
    ]))
}

// ---------------------------------------------------------------- .kbv view layout

pub fn write_kbv(input: &Json) -> Vec<u8> {
    let lanes = match input.get("lanes") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => js_round(*n),
        _ => 1.0,
    };
    let octave_lines: Vec<Json> = match input.get("octaveLines") {
        Some(Json::Arr(a)) => a
            .iter()
            .filter(|e| is_num(e))
            .map(|e| Json::num(js_round(num_or(Some(e), 0.0))))
            .collect(),
        _ => vec![],
    };
    let palette: Vec<Json> = match input.get("palette") {
        Some(Json::Arr(a)) => a
            .iter()
            .filter(|e| matches!(e, Json::Str(_)))
            .map(|e| match e {
                Json::Str(s) => Json::str(s.clone()),
                _ => unreachable!(),
            })
            .collect(),
        _ => vec![],
    };
    seal(
        "kbv",
        vec![
            ("title", Json::str(match input.get("title") {
                Some(Json::Str(s)) if !s.is_empty() => s.clone(),
                _ => "untitled view".into(),
            })),
            ("lanes", Json::num(lanes)),
            ("octaveLines", Json::arr(octave_lines)),
            ("palette", Json::arr(palette)),
        ],
    )
}

pub fn read_kbv(buf: &[u8]) -> Result<Json, String> {
    let text = std::str::from_utf8(buf).map_err(|_| {
        "not a kohane view layout (the bytes are not the container's JSON envelope)".to_string()
    })?;
    let doc = open("kbv", text)?;
    let lanes = match doc.get("lanes") {
        Some(Json::Num(n)) if n.is_finite() && *n >= 1.0 => js_round(*n),
        _ => return Err("not a kohane view layout (lanes is not a positive count)".into()),
    };
    let palette = match doc.get("palette") {
        Some(Json::Arr(a)) => a.clone(),
        _ => return Err("not a kohane view layout (palette is not a list)".into()),
    };
    let octave_lines: Vec<Json> = match doc.get("octaveLines") {
        Some(Json::Arr(a)) => a
            .iter()
            .filter(|e| is_num(e))
            .map(|e| Json::num(js_round(num_or(Some(e), 0.0))))
            .collect(),
        _ => vec![],
    };
    Ok(Json::Obj(vec![
        ("format".into(), Json::str(marker("kbv"))),
        ("version".into(), Json::int(1)),
        ("title".into(), Json::str(match doc.get("title") {
            Some(Json::Str(s)) => s.clone(),
            _ => "untitled view".into(),
        })),
        ("lanes".into(), Json::num(lanes)),
        ("octaveLines".into(), Json::arr(octave_lines)),
        ("palette".into(), Json::arr(palette.iter().map(|e| Json::str(js_stringify(e))).collect())),
    ]))
}

// ---------------------------------------------------------------- .kbm mix

pub fn write_kbm(input: &Json) -> Vec<u8> {
    let clean_track = |t: &Json| -> Vec<(&'static str, Json)> {
        let effects: Vec<Json> = match t.get("effects") {
            Some(Json::Arr(a)) => a
                .iter()
                .map(|f| {
                    Json::Obj(
                        clean_effect(f)
                            .into_iter()
                            .map(|(k, v)| (k.to_string(), v))
                            .collect(),
                    )
                })
                .collect(),
            _ => vec![],
        };
        let mut out = vec![
            ("name", Json::str(match t.get("name") {
                Some(Json::Str(s)) if !s.is_empty() => s.clone(),
                _ => "track".into(),
            })),
            ("gain", Json::num(match t.get("gain") {
                Some(Json::Num(n)) if n.is_finite() => *n,
                _ => 1.0,
            })),
            ("pan", Json::num(match t.get("pan") {
                Some(Json::Num(n)) if n.is_finite() => n.max(-1.0).min(1.0),
                _ => 0.0,
            })),
            ("route", Json::str(match t.get("route") {
                Some(Json::Str(s)) if !s.is_empty() => s.clone(),
                _ => "master".into(),
            })),
        ];
        // A named chain runs before the inline list, and the field is written only when it is
        // declared - so a document written before chains existed keeps its bytes exactly.
        if let Some(name) = chain_name(t) {
            out.push(("chain", Json::str(name)));
        }
        out.push(("effects", Json::arr(effects)));
        // A sampler names the drumkit list the mixer plays instead of synthesising this track. The
        // field is written only when it is declared, so every mix that predates it keeps its bytes,
        // and it sits last for the same reason: JSON key order is the insertion order here.
        let sampler_kit = match t.get("sampler") {
            Some(Json::Obj(_)) => match t.get("sampler").and_then(|s| s.get("kit")) {
                Some(Json::Str(k)) if !k.is_empty() => Some(k.clone()),
                _ => None,
            },
            _ => None,
        };
        if let Some(kit) = sampler_kit {
            out.push(("sampler", Json::Obj(vec![("kit".to_string(), Json::str(kit))].into_iter().collect())));
        }
        out
    };
    let clean_bus = |b: &Json| -> Vec<(&'static str, Json)> {
        let effects: Vec<Json> = match b.get("effects") {
            Some(Json::Arr(a)) => a
                .iter()
                .map(|f| {
                    Json::Obj(
                        clean_effect(f)
                            .into_iter()
                            .map(|(k, v)| (k.to_string(), v))
                            .collect(),
                    )
                })
                .collect(),
            _ => vec![],
        };
        let mut out = vec![
            ("name", Json::str(match b.get("name") {
                Some(Json::Str(s)) if !s.is_empty() => s.clone(),
                _ => "bus".into(),
            })),
            ("gain", Json::num(match b.get("gain") {
                Some(Json::Num(n)) if n.is_finite() => *n,
                _ => 1.0,
            })),
        ];
        if let Some(name) = chain_name(b) {
            out.push(("chain", Json::str(name)));
        }
        out.push(("effects", Json::arr(effects)));
        out
    };
    let tracks: Vec<Json> = match input.get("tracks") {
        Some(Json::Arr(a)) => a
            .iter()
            .map(|t| Json::Obj(clean_track(t).into_iter().map(|(k, v)| (k.to_string(), v)).collect()))
            .collect(),
        _ => vec![],
    };
    let buses: Vec<Json> = match input.get("buses") {
        Some(Json::Arr(a)) => a
            .iter()
            .map(|b| Json::Obj(clean_bus(b).into_iter().map(|(k, v)| (k.to_string(), v)).collect()))
            .collect(),
        _ => vec![],
    };
    let master = input.get("master");
    let master_effects: Vec<Json> = match master.and_then(|m| m.get("effects")) {
        Some(Json::Arr(a)) => a
            .iter()
            .map(|f| {
                Json::Obj(
                    clean_effect(f)
                        .into_iter()
                        .map(|(k, v)| (k.to_string(), v))
                        .collect(),
                )
            })
            .collect(),
        _ => vec![],
    };
    // Named chains live at the top level and are written only when the document declares any, so a
    // mix written before this field existed is byte for byte what it was. A chain is a list of the
    // same effect objects an inline list holds - the point is that one description can be pointed at
    // from several buses rather than copied into each.
    let chains_json: Option<Json> = match input.get("chains") {
        Some(Json::Obj(map)) if !map.is_empty() => {
            let mut out: Vec<(String, Json)> = Vec::new();
            for (name, list) in map {
                let effects: Vec<Json> = match list {
                    Json::Arr(a) => a
                        .iter()
                        .map(|f| {
                            Json::Obj(
                                clean_effect(f)
                                    .into_iter()
                                    .map(|(k, v)| (k.to_string(), v))
                                    .collect(),
                            )
                        })
                        .collect(),
                    _ => vec![],
                };
                out.push((name.clone(), Json::arr(effects)));
            }
            Some(Json::Obj(out))
        }
        _ => None,
    };
    let title = match input.get("title") {
        Some(Json::Str(s)) if !s.is_empty() => s.clone(),
        _ => "untitled mix".into(),
    };
    let sample_rate = match input.get("sampleRate") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
        _ => 44100.0,
    };
    let mut master_fields: Vec<(String, Json)> = vec![(
        "gain".to_string(),
        Json::num(match master.and_then(|m| m.get("gain")) {
            Some(Json::Num(n)) if n.is_finite() => *n,
            _ => 1.0,
        }),
    )];
    if let Some(name) = master.and_then(chain_name) {
        master_fields.push(("chain".to_string(), Json::str(name)));
    }
    master_fields.push(("effects".to_string(), Json::arr(master_effects)));
    let mut fields: Vec<(&str, Json)> = vec![
        ("title", Json::str(title)),
        ("sampleRate", Json::num(sample_rate)),
        ("tracks", Json::arr(tracks)),
        ("buses", Json::arr(buses)),
        ("master", Json::Obj(master_fields)),
    ];
    if let Some(chains) = chains_json {
        fields.push(("chains", chains));
    }
    seal("kbm", fields)
}

pub fn read_kbm(buf: &[u8]) -> Result<Json, String> {
    let text = std::str::from_utf8(buf).map_err(|_| {
        "not a kohane mix (the bytes are not the container's JSON envelope)".to_string()
    })?;
    let doc = open("kbm", text)?;
    let tracks = match doc.get("tracks") {
        Some(Json::Arr(a)) => a.clone(),
        _ => return Err("not a kohane mix (tracks is not a list)".into()),
    };
    let buses = match doc.get("buses") {
        Some(Json::Arr(a)) => a.clone(),
        _ => return Err("not a kohane mix (buses is not a list)".into()),
    };
    // Named chains: a reference has to resolve, and a chain may not point at another chain. Both
    // refusals happen here rather than at render time because a document that names nothing is a
    // document that cannot say what it sounds like, and the container is where that is knowable.
    let chains_doc = doc.get("chains");
    let chain_names: Vec<String> = match chains_doc {
        None => vec![],
        Some(Json::Obj(map)) => {
            for (name, list) in map {
                let Json::Arr(effects) = list else {
                    return Err(format!(
                        "not a kohane mix (chain \"{name}\" is not a list of effects)"
                    ));
                };
                for fx in effects {
                    if fx.get("chain").is_some() {
                        return Err(format!(
                            "not a kohane mix (chain \"{name}\" points at another chain - chains do not nest)"
                        ));
                    }
                }
            }
            map.iter().map(|(k, _)| k.clone()).collect()
        }
        _ => return Err("not a kohane mix (chains is not a map of named effect lists)".into()),
    };
    let chain_of = |holder: Option<&Json>, label: &str| -> Result<Option<String>, String> {
        match holder.and_then(|h| h.get("chain")) {
            None => Ok(None),
            Some(Json::Str(s)) if s.is_empty() => Ok(None),
            Some(Json::Str(s)) => {
                if !chain_names.contains(s) {
                    return Err(format!(
                        "not a kohane mix ({label} names unknown chain \"{s}\")"
                    ));
                }
                Ok(Some(s.clone()))
            }
            Some(_) => Err(format!("not a kohane mix ({label} chain is not a name)")),
        }
    };
    if !matches!(doc.get("master"), Some(Json::Obj(_))) {
        return Err("not a kohane mix (master is not an object)".into());
    }
    let bus_name = |b: &Json| -> String {
        match b.get("name") {
            Some(Json::Str(s)) if !s.is_empty() => s.clone(),
            Some(Json::Bool(true)) => "true".into(),
            Some(Json::Num(n)) if *n != 0.0 => Json::Num(*n).render(),
            Some(Json::Obj(_)) => "[object Object]".into(),
            Some(Json::Arr(a)) if !a.is_empty() => a.iter().map(js_stringify).collect::<Vec<_>>().join(","),
            _ => String::new(),
        }
    };
    let bus_names: Vec<String> = buses.iter().map(bus_name).collect();
    let read_gain = |v: Option<&Json>, i: usize, who: &str| -> Result<f64, String> {
        match v {
            None => Ok(1.0),
            Some(Json::Num(n)) if n.is_finite() && *n >= 0.0 => Ok(*n),
            _ => Err(format!("not a kohane mix ({who} {i} gain is not a level)")),
        }
    };
    let mut out_tracks: Vec<Json> = Vec::new();
    for (i, t) in tracks.iter().enumerate() {
        let Json::Obj(_) = t else {
            return Err(format!("not a kohane mix (track {i} is not an object)"));
        };
        let gain = read_gain(t.get("gain"), i, "track")?;
        let pan = match t.get("pan") {
            None => 0.0,
            Some(Json::Num(n)) if n.is_finite() && *n >= -1.0 && *n <= 1.0 => *n,
            _ => return Err(format!("not a kohane mix (track {i} pan is outside -1..1)")),
        };
        let route = match t.get("route") {
            Some(Json::Str(s)) if !s.is_empty() => s.clone(),
            _ => "master".into(),
        };
        if route != "master" && !bus_names.contains(&route) {
            return Err(format!(
                "not a kohane mix (track {i} routes to unknown bus \"{route}\")"
            ));
        }
        let chain = chain_of(Some(t), &format!("track {i}"))?;
        let effects = match t.get("effects") {
            Some(Json::Arr(a)) => a.clone(),
            _ => vec![],
        };
        // The sampler block is optional; when it is there it has to name a kit. Both sentences match
        // the JavaScript reader word for word, because a refusal that differs by engine is a bug.
        let sampler = match t.get("sampler") {
            None => None,
            Some(Json::Obj(_)) => match t.get("sampler").and_then(|s| s.get("kit")) {
                Some(Json::Str(k)) if !k.is_empty() => Some(k.clone()),
                _ => return Err(format!("not a kohane mix (track {i} sampler names no kit)")),
            },
            _ => return Err(format!("not a kohane mix (track {i} sampler is not an object)")),
        };
        // A vst2 block names a plugin a separate host process loads, so the path is the whole of
        // the reference. Same refusal as the sampler above: a block with no plugin would fall
        // through to the oscillator and render a different instrument without saying so.
        let vst2 = match t.get("vst2") {
            None | Some(Json::Null) => None,
            Some(Json::Obj(_)) => {
                let read_str = |key: &str| -> Option<String> {
                    match t.get("vst2").and_then(|v| v.get(key)) {
                        Some(Json::Str(s)) if !s.is_empty() => Some(s.clone()),
                        _ => None,
                    }
                };
                let plugin = read_str("plugin");
                let preset = read_str("preset");
                // A chunk is the plugin's own state as raw bytes, which is the only form some
                // plugins accept. It travels beside preset rather than replacing it: the two are
                // different formats, and dropping the field makes a track fall back to the
                // plugin's default voice while still looking configured.
                let chunk = read_str("chunk");
                match plugin {
                    Some(p) => Some((p, preset, chunk)),
                    None => return Err(format!("not a kohane mix (track {i} vst2 names no plugin)")),
                }
            }
            _ => return Err(format!("not a kohane mix (track {i} vst2 is not an object)")),
        };
        let mut fields: Vec<(String, Json)> = vec![
            ("name".into(), Json::str(match t.get("name") {
                Some(Json::Str(s)) => s.clone(),
                _ => "track".into(),
            })),
            ("gain".into(), Json::num(gain)),
            ("pan".into(), Json::num(pan)),
            ("route".into(), Json::str(route)),
        ];
        if let Some(name) = chain {
            fields.push(("chain".into(), Json::str(name)));
        }
        fields.push(("effects".into(), Json::arr(effects)));
        if let Some(kit) = sampler {
            fields.push((
                "sampler".into(),
                Json::Obj(vec![("kit".into(), Json::str(kit))].into_iter().collect()),
            ));
        }
        if let Some((plugin, preset, chunk)) = vst2 {
            let mut inner: Vec<(String, Json)> = vec![("plugin".into(), Json::str(plugin))];
            if let Some(p) = preset {
                inner.push(("preset".into(), Json::str(p)));
            }
            if let Some(c) = chunk {
                inner.push(("chunk".into(), Json::str(c)));
            }
            fields.push(("vst2".into(), Json::Obj(inner.into_iter().collect())));
        }
        out_tracks.push(Json::Obj(fields));
    }
    let mut out_buses: Vec<Json> = Vec::new();
    for (i, b) in buses.iter().enumerate() {
        let Json::Obj(_) = b else {
            return Err(format!("not a kohane mix (bus {i} is not an object)"));
        };
        let gain = read_gain(b.get("gain"), i, "bus")?;
        let chain = chain_of(Some(b), &format!("bus {i}"))?;
        let effects = match b.get("effects") {
            Some(Json::Arr(a)) => a.clone(),
            _ => vec![],
        };
        let mut fields: Vec<(String, Json)> = vec![
            ("name".into(), Json::str(match b.get("name") {
                Some(Json::Str(s)) => s.clone(),
                _ => "bus".into(),
            })),
            ("gain".into(), Json::num(gain)),
        ];
        if let Some(name) = chain {
            fields.push(("chain".into(), Json::str(name)));
        }
        fields.push(("effects".into(), Json::arr(effects)));
        out_buses.push(Json::Obj(fields));
    }
    let master = doc.get("master").unwrap();
    let master_gain = match master.get("gain") {
        None => 1.0,
        Some(Json::Num(n)) if n.is_finite() && *n >= 0.0 => *n,
        _ => return Err("not a kohane mix (master gain is not a level)".into()),
    };
    let master_chain = chain_of(Some(master), "master")?;
    let master_effects = match master.get("effects") {
        Some(Json::Arr(a)) => a.clone(),
        _ => vec![],
    };
    let mut master_fields: Vec<(String, Json)> = vec![("gain".to_string(), Json::num(master_gain))];
    if let Some(name) = master_chain {
        master_fields.push(("chain".to_string(), Json::str(name)));
    }
    master_fields.push(("effects".to_string(), Json::arr(master_effects)));
    let mut fields: Vec<(String, Json)> = vec![
        ("format".into(), Json::str(marker("kbm"))),
        ("version".into(), Json::int(1)),
        ("title".into(), Json::str(match doc.get("title") {
            Some(Json::Str(s)) => s.clone(),
            _ => "untitled mix".into(),
        })),
        ("sampleRate".into(), Json::num(match doc.get("sampleRate") {
            Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n,
            _ => 44100.0,
        })),
        ("tracks".into(), Json::arr(out_tracks)),
        ("buses".into(), Json::arr(out_buses)),
        ("master".into(), Json::Obj(master_fields)),
    ];
    // The table travels with the document: a reader that dropped it would hand back a mix whose
    // buses point at names the answer no longer defines.
    if let Some(Json::Obj(map)) = chains_doc {
        fields.push(("chains".into(), Json::Obj(map.clone())));
    }
    Ok(Json::Obj(fields))
}

// ---------------------------------------------------------------- registry face

fn capability(id: &str, kohane_name: &str, container: &str, read: &str, decode: &str, encode: &str, verified: &str) -> Json {
    Json::Obj(vec![
        ("id".into(), Json::str(id)),
        ("kohaneName".into(), Json::str(kohane_name)),
        ("container".into(), Json::str(container)),
        ("read".into(), Json::Obj(vec![("level".into(), Json::str("full")), ("detail".into(), Json::str(read))])),
        ("decode".into(), Json::Obj(vec![("level".into(), Json::str("none")), ("detail".into(), Json::str(decode))])),
        ("encode".into(), Json::Obj(vec![("level".into(), Json::str("full")), ("detail".into(), Json::str(encode))])),
        ("verifiedAgainst".into(), Json::str(verified)),
    ])
}

pub fn capabilities() -> Json {
    Json::arr(vec![
        capability(
            "kbs",
            "Kohane Bassline Score",
            "kbs",
            "the score document: title, tempo, key, parts, instruments and the note list - note events in the synth's second space, so a read score replays directly",
            "a score is data, not audio: the sound is generated by the synth, and the .kbw envelope describes any rendered waveform",
            "writes the .kbs score document",
            "the selfcheck kpb media section: write/read round trip, replay frame counts, tampered-score refusal, and the bundle self-proof",
        ),
        capability(
            "kbw",
            "Kohane Bassline Wave",
            "kbw",
            "the waveform envelope document: sample rate, frame count, bucket size and the min/max bucket pairs - enough to draw the waveform",
            "the envelope describes audio, it does not carry samples",
            "writes the .kbw envelope document from min/max buckets",
            "the selfcheck kpb media section: write/read round trip, bucket coverage against the declared frame count",
        ),
        capability(
            "kbv",
            "Kohane Bassline View",
            "kbv",
            "the waterfall layout document: title, lane count, octave lines and the palette",
            "a layout has no samples",
            "writes the .kbv layout document",
            "the selfcheck kpb media section: write/read round trip, lane and palette checks",
        ),
        capability(
            "kbm",
            "Kohane Bassline Mix",
            "kbm",
            "the mix document: tracks with gain/pan/route, buses with gain, master gain, and the declared effect chains",
            "a mix is instructions, not audio: the mixer renders stems through it (deps/decoders/mix.mjs)",
            "writes the .kbm mix document",
            "the selfcheck kpb mix (stage 4) section: write/read round trip, route validation against declared buses, and the mixer's own verified judges",
        ),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn obj(items: Vec<(&str, Json)>) -> Json {
        Json::Obj(items.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }

    #[test]
    fn kbs_round_trip_and_refusals() {
        let score = obj(vec![
            ("title", Json::str("test")),
            ("bpm", Json::num(150.0)),
            ("notes", Json::arr(vec![
                obj(vec![("t", Json::num(0.0)), ("dur", Json::num(0.5)), ("pitch", Json::int(60))]),
                obj(vec![("t", Json::num(0.5)), ("dur", Json::num(0.25)), ("pitch", Json::int(64)), ("vel", Json::num(0.8)), ("wave", Json::str("saw"))]),
            ])),
            ("adsr", obj(vec![("a", Json::num(0.01)), ("r", Json::num(0.2))])),
            ("parts", Json::arr(vec![Json::str("lead"), Json::str("bass")])),
        ]);
        let bytes = write_kbs(&score);
        let back = read_kbs(&bytes).unwrap();
        assert_eq!(back.get("title").unwrap().render(), "\"test\"");
        assert_eq!(back.get("bpm").unwrap().render(), "150");
        assert_eq!(back.get("notes").unwrap().render(), "[{\"t\":0,\"dur\":0.5,\"pitch\":60},{\"t\":0.5,\"dur\":0.25,\"pitch\":64,\"vel\":0.8,\"wave\":\"saw\"}]");
        assert_eq!(back.get("adsr").unwrap().render(), "{\"a\":0.01,\"r\":0.2}");
        assert_eq!(back.get("parts").unwrap().render(), "[\"lead\",\"bass\"]");

        // a note with pitch out of range is refused with the container's own name
        let bad = obj(vec![("notes", Json::arr(vec![
            obj(vec![("t", Json::num(0.0)), ("dur", Json::num(0.5)), ("pitch", Json::int(200))]),
        ]))]);
        let err = read_kbs(&write_kbs(&bad)).unwrap_err();
        assert_eq!(err, "not a kohane score (note 0 is not a {t, dur, pitch} event)");

        // a non-container fails with the marker sentence, not a parse error
        let err2 = read_kbs(br#"{"format":"other","version":1,"notes":[]}"#).unwrap_err();
        assert_eq!(err2, "not a kohane score (missing the kohane-score marker)");
        let err3 = read_kbs(b"not json at all").unwrap_err();
        assert_eq!(err3, "not a kohane score (the bytes are not the container's JSON envelope)");
    }

    #[test]
    fn kbs_parts_are_named_by_the_notes() {
        // A part only the notes name joins the header in first-appearance order, so a reader can
        // never find a note in a lane the header does not name.
        let score = obj(vec![
            ("parts", Json::arr(vec![])),
            ("notes", Json::arr(vec![
                obj(vec![("t", Json::num(0.0)), ("dur", Json::num(0.5)), ("pitch", Json::int(60)), ("part", Json::str("lead"))]),
                obj(vec![("t", Json::num(0.5)), ("dur", Json::num(0.5)), ("pitch", Json::int(40)), ("part", Json::str("bass"))]),
            ])),
        ]);
        let back = read_kbs(&write_kbs(&score)).unwrap();
        assert_eq!(back.get("parts").unwrap().render(), "[\"lead\",\"bass\"]");

        // A part that is not a name is dropped from its note rather than failing the write - this
        // writer has no Result to fail with, and every other field falls back the same way - while
        // the note itself still lands.
        let bad = obj(vec![("notes", Json::arr(vec![
            obj(vec![("t", Json::num(0.0)), ("dur", Json::num(0.5)), ("pitch", Json::int(60)), ("part", Json::num(5.0))]),
        ]))]);
        let dropped = read_kbs(&write_kbs(&bad)).unwrap();
        assert_eq!(dropped.get("notes").unwrap().render(), "[{\"t\":0,\"dur\":0.5,\"pitch\":60}]");

        // The reader is where a malformed score is refused, with the container's own name.
        let hand = br#"{"format":"kohane-score","version":1,"notes":[{"t":0,"dur":0.5,"pitch":60,"part":5}]}"#;
        assert_eq!(read_kbs(hand).unwrap_err(), "not a kohane score (note 0 part is not a name)");

        // A hand-written score that omits the header still reads back with every lane named.
        let headerless = br#"{"format":"kohane-score","version":1,"notes":[{"t":0,"dur":0.5,"pitch":60,"part":"pad"}]}"#;
        assert_eq!(read_kbs(headerless).unwrap().get("parts").unwrap().render(), "[\"pad\"]");
    }

    #[test]
    fn kbs_instrument_entries_are_parsed_or_refused() {
        // An entry names its part, so a part that has a sound and no notes yet is still a lane.
        let score = obj(vec![
            ("parts", Json::arr(vec![])),
            ("notes", Json::arr(vec![])),
            ("instruments", obj(vec![
                ("pad", obj(vec![("wave", Json::str("saw")), ("gain", Json::num(0.5)), ("pan", Json::num(-0.25))])),
                ("named", Json::str("sd90-synth")),
            ])),
        ]);
        let back = read_kbs(&write_kbs(&score)).unwrap();
        assert_eq!(back.get("parts").unwrap().render(), "[\"pad\",\"named\"]");

        // A sound the renderer could not honour is refused when the score is read.
        let bad = |inst: Json| -> String {
            read_kbs(&write_kbs(&obj(vec![
                ("notes", Json::arr(vec![])),
                ("instruments", obj(vec![("a", inst)])),
            ])))
            .unwrap_err()
        };
        assert_eq!(
            bad(obj(vec![("wave", Json::str("flute"))])),
            "not a kohane score (instruments[\"a\"].wave \"flute\" is not a kohane oscillator)"
        );
        assert_eq!(
            bad(obj(vec![("pan", Json::num(2.0))])),
            "not a kohane score (instruments[\"a\"].pan is not a position between -1 and 1)"
        );
        assert_eq!(
            bad(obj(vec![("gain", Json::num(-1.0))])),
            "not a kohane score (instruments[\"a\"].gain is not a level between 0 and 16)"
        );
        assert_eq!(
            bad(obj(vec![("adsr", obj(vec![("a", Json::num(-1.0))]))])),
            "not a kohane score (instruments[\"a\"].adsr.a is not a non-negative number)"
        );
        assert_eq!(
            bad(obj(vec![("room", Json::num(1.0))])),
            "not a kohane score (instruments[\"a\"] does not take \"room\" - a part takes wave, adsr, gain, pan, sampler, filter, arp, glide)"
        );
        assert_eq!(
            bad(Json::num(7.0)),
            "not a kohane score (instruments[\"a\"] is neither an instrument name nor a parameter set)"
        );

        // The three a `.kbi` recipe could already say. Only the shape is held here; the numbers
        // inside belong to the synth, which is the one place that knows what a valid filter is.
        for key in ["filter", "arp", "glide"] {
            assert_eq!(
                bad(obj(vec![(key, Json::num(1.0))])),
                format!("not a kohane score (instruments[\"a\"].{key} is not an object)")
            );
            // Null means the same as absent, which is the rule every other optional field follows.
            let nulled = read_kbs(&write_kbs(&obj(vec![
                ("notes", Json::arr(vec![])),
                ("instruments", obj(vec![("a", obj(vec![(key, Json::Null)]))])),
            ])));
            assert!(nulled.is_ok(), "a null {key} should read as no {key}");
        }
        let carried = obj(vec![
            ("notes", Json::arr(vec![])),
            (
                "instruments",
                obj(vec![(
                    "a",
                    obj(vec![
                        ("filter", obj(vec![("type", Json::str("lowpass")), ("cutoff", Json::num(400.0))])),
                        ("arp", obj(vec![("rate", Json::num(0.125))])),
                        ("glide", obj(vec![("time", Json::num(0.08))])),
                    ]),
                )]),
            ),
        ]);
        assert_eq!(read_kbs(&write_kbs(&carried)).unwrap().get("parts").unwrap().render(), "[\"a\"]");

        // `sampler` marks a lane the oscillator cannot make; it is a name, not a path, and a
        // non-name is refused like any other field.
        let sampled = obj(vec![
            ("notes", Json::arr(vec![])),
            ("instruments", obj(vec![("drums", obj(vec![("sampler", Json::str("lm4"))]))])),
        ]);
        assert_eq!(read_kbs(&write_kbs(&sampled)).unwrap().get("parts").unwrap().render(), "[\"drums\"]");
        assert_eq!(
            bad(obj(vec![("sampler", Json::num(3.0))])),
            "not a kohane score (instruments[\"a\"].sampler is not a name)"
        );
    }

    #[test]
    fn kbw_coverage_and_refusals() {
        let wave = obj(vec![
            ("sampleRate", Json::int(44100)),
            ("frames", Json::int(1024)),
            ("bucketSize", Json::int(512)),
            ("buckets", Json::arr(vec![
                Json::arr(vec![Json::num(-0.5), Json::num(0.5)]),
                Json::arr(vec![Json::num(0.0), Json::num(1.0)]),
            ])),
        ]);
        let bytes = write_kbw(&wave);
        let back = read_kbw(&bytes).unwrap();
        assert_eq!(back.get("coverage").unwrap().render(), "1024");
        assert_eq!(back.get("coversAll").unwrap().render(), "true");
        assert_eq!(back.get("durationSec").unwrap().render(), "0.023219954648526078");

        let empty = obj(vec![]);
        let err = read_kbw(&write_kbw(&empty)).unwrap_err();
        assert_eq!(err, "not a kohane wave envelope (buckets is empty)");
    }

    #[test]
    fn kbv_defaults() {
        let view = obj(vec![
            ("lanes", Json::num(3.5)),
            ("palette", Json::arr(vec![Json::str("#fff"), Json::str("#000")])),
            ("octaveLines", Json::arr(vec![Json::int(0), Json::int(12), Json::num(-0.25)])),
        ]);
        let back = read_kbv(&write_kbv(&view)).unwrap();
        assert_eq!(back.get("lanes").unwrap().render(), "4");
        assert_eq!(back.get("octaveLines").unwrap().render(), "[0,12,0]");
    }

    #[test]
    fn kbm_route_validation() {
        let mix = obj(vec![
            ("title", Json::str("song mix")),
            ("buses", Json::arr(vec![obj(vec![("name", Json::str("reverb"))])])),
            ("tracks", Json::arr(vec![
                obj(vec![("name", Json::str("drums")), ("gain", Json::num(0.8)), ("pan", Json::num(2.0)), ("route", Json::str("reverb")), ("effects", Json::arr(vec![obj(vec![("kind", Json::str("eq")), ("note", Json::str("low shelf"))])]))]),
            ])),
        ]);
        let bytes = write_kbm(&mix);
        let back = read_kbm(&bytes).unwrap();
        let tracks = back.get("tracks").unwrap().render();
        assert_eq!(tracks, "[{\"name\":\"drums\",\"gain\":0.8,\"pan\":1,\"route\":\"reverb\",\"effects\":[{\"kind\":\"eq\",\"note\":\"low shelf\"}]}]");

        // An effect's parameters are the numbers that make it renderable, so they travel with the
        // document. Before this, a declared reverb round-tripped as a kind name with no settings.
        let with_params = obj(vec![
            ("buses", Json::arr(vec![obj(vec![
                ("name", Json::str("fx")),
                ("effects", Json::arr(vec![
                    obj(vec![
                        ("kind", Json::str("reverb")),
                        ("params", obj(vec![("roomSize", Json::num(0.75)), ("mix", Json::num(0.3))])),
                    ]),
                    obj(vec![("kind", Json::str("delay"))]),
                ])),
            ])])),
        ]);
        let back = read_kbm(&write_kbm(&with_params)).unwrap();
        assert_eq!(
            back.get("buses").unwrap().render(),
            "[{\"name\":\"fx\",\"gain\":1,\"effects\":[{\"kind\":\"reverb\",\"params\":{\"roomSize\":0.75,\"mix\":0.3}},{\"kind\":\"delay\"}]}]"
        );

        // a route to an undeclared bus is refused with the bus's name in the sentence
        let bad = obj(vec![("tracks", Json::arr(vec![
            obj(vec![("route", Json::str("missing"))]),
        ]))]);
        let err = read_kbm(&write_kbm(&bad)).unwrap_err();
        assert_eq!(err, "not a kohane mix (track 0 routes to unknown bus \"missing\")");

        let err2 = read_kbm(br#"{"format":"kohane-mix","version":2,"tracks":[],"buses":[],"master":{}}"#).unwrap_err();
        assert_eq!(err2, "not a kohane mix (unknown version 2)");
    }

    #[test]
    fn kbm_named_chains() {
        // A chain is written once and pointed at from two buses. The container records the table and
        // the reference and expands neither: expansion is a render's business, and a document that
        // expanded would no longer be the document that was written.
        let mix = obj(vec![
            (
                "chains",
                obj(vec![(
                    "space",
                    Json::arr(vec![
                        obj(vec![
                            ("kind", Json::str("reverb")),
                            ("params", obj(vec![("roomSize", Json::num(0.7))])),
                        ]),
                        obj(vec![("kind", Json::str("delay"))]),
                    ]),
                )]),
            ),
            (
                "buses",
                Json::arr(vec![
                    obj(vec![("name", Json::str("a")), ("chain", Json::str("space"))]),
                    obj(vec![
                        ("name", Json::str("b")),
                        ("gain", Json::num(0.5)),
                        ("chain", Json::str("space")),
                    ]),
                ]),
            ),
        ]);
        let back = read_kbm(&write_kbm(&mix)).unwrap();
        assert_eq!(
            back.get("chains").unwrap().render(),
            "{\"space\":[{\"kind\":\"reverb\",\"params\":{\"roomSize\":0.7}},{\"kind\":\"delay\"}]}"
        );
        assert_eq!(
            back.get("buses").unwrap().render(),
            "[{\"name\":\"a\",\"gain\":1,\"chain\":\"space\",\"effects\":[]},{\"name\":\"b\",\"gain\":0.5,\"chain\":\"space\",\"effects\":[]}]"
        );

        // A reference to a name the document does not declare is refused by name, with the holder.
        let dangling = obj(vec![(
            "buses",
            Json::arr(vec![obj(vec![("name", Json::str("a")), ("chain", Json::str("ghost"))])]),
        )]);
        let err = read_kbm(&write_kbm(&dangling)).unwrap_err();
        assert_eq!(err, "not a kohane mix (bus 0 names unknown chain \"ghost\")");

        // A chain may not point at another chain, and the writer carries the key rather than
        // dropping it - dropping it would flatten the document and the reader would then accept
        // what the writer had silently rewritten.
        let nested = obj(vec![(
            "chains",
            obj(vec![
                (
                    "outer",
                    Json::arr(vec![obj(vec![
                        ("kind", Json::str("reverb")),
                        ("chain", Json::str("inner")),
                    ])]),
                ),
                ("inner", Json::arr(vec![])),
            ]),
        )]);
        let err = read_kbm(&write_kbm(&nested)).unwrap_err();
        assert_eq!(
            err,
            "not a kohane mix (chain \"outer\" points at another chain - chains do not nest)"
        );

        // The master takes one too, and its reference sits before its own inline list.
        let on_master = obj(vec![
            (
                "chains",
                obj(vec![("glue", Json::arr(vec![obj(vec![("kind", Json::str("delay"))])]))]),
            ),
            ("master", obj(vec![("chain", Json::str("glue")), ("gain", Json::num(0.9))])),
        ]);
        let back = read_kbm(&write_kbm(&on_master)).unwrap();
        assert_eq!(
            back.get("master").unwrap().render(),
            "{\"gain\":0.9,\"chain\":\"glue\",\"effects\":[]}"
        );

        // A document that declares no chain keeps its bytes: the field is absent, not empty.
        let plain = obj(vec![("buses", Json::arr(vec![obj(vec![("name", Json::str("a"))])]))]);
        let text = String::from_utf8(write_kbm(&plain)).unwrap();
        assert!(!text.contains("chains"), "{text}");
        assert!(!text.contains("\"chain\""), "{text}");
    }

    #[test]
    fn capabilities_report_four_containers() {
        let caps = capabilities();
        let Json::Arr(items) = caps else { panic!("not an array") };
        assert_eq!(items.len(), 4);
        assert_eq!(items[0].get("id").unwrap().render(), "\"kbs\"");
        assert_eq!(items[3].get("id").unwrap().render(), "\"kbm\"");
    }
}
