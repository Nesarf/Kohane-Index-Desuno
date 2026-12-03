// The KBI single-instrument container (deps/decoders/kbi.mjs): one patch, kohane's own words.
// What a patch IS is carried here; whose patch it was is not, so no product name survives the
// conversion. Two preset shapes convert in: the FL FPCh preset (CcnK envelope) and the plain
// four-char plugin id plus binary body (the FabFilter .ffp shape).
use crate::json::Json;
use crate::kbb::base64;
use crate::parsers::fxp::parse_fpch;

fn str_field(j: &Json, key: &str) -> String {
    match j.get(key) {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    }
}

fn js_round(x: f64) -> i64 {
    (x + 0.5).floor() as i64
}

/// Write the .kbi document. The recipe key is present only when the caller supplies an object,
/// exactly like the JS side's spread of a body whose recipe is undefined.
pub fn write_kbi(instrument: &Json) -> Vec<u8> {
    let name = str_field(instrument, "name");
    let name = if name.is_empty() { "untitled instrument" } else { &name };
    let role = str_field(instrument, "role");
    let role = if role.is_empty() { "unknown" } else { &role };
    let kind = if matches!(instrument.get("kind"), Some(Json::Str(s)) if s == "bank") {
        "bank"
    } else {
        "preset"
    };
    let source = str_field(instrument, "source");
    let source = if source.is_empty() { "preset" } else { &source };
    let params = match instrument.get("params") {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    };
    let param_bytes = match instrument.get("paramBytes") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => js_round(*n),
        _ => 0,
    };
    // These three appear only when the caller carries them, which is how the JS writer spreads a
    // body whose keys are undefined: a .kbi that arrived from a shape with no FL envelope has no
    // envelope to write down, and inventing an empty one would make it look rebuildable.
    let plugin = str_field(instrument, "plugin");
    let envelope = str_field(instrument, "envelope");
    let file_bytes = match instrument.get("fileBytes") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => js_round(*n),
        _ => 0,
    };
    let mut fields: Vec<(&str, Json)> = vec![
        ("format", Json::str("kohane-instrument")),
        ("version", Json::int(1)),
        ("name", Json::str(name)),
        ("kind", Json::str(kind)),
        ("role", Json::str(role)),
        ("source", Json::str(source)),
    ];
    if !plugin.is_empty() {
        fields.push(("plugin", Json::str(&plugin)));
    }
    if !envelope.is_empty() {
        fields.push(("envelope", Json::str(&envelope)));
    }
    if file_bytes > 0 {
        fields.push(("fileBytes", Json::int(file_bytes)));
    }
    fields.push(("params", Json::str(&params)));
    fields.push(("paramBytes", Json::int(param_bytes)));
    if matches!(instrument.get("recipe"), Some(Json::Obj(_))) {
        fields.push(("recipe", instrument.get("recipe").unwrap().clone()));
    }
    Json::obj(fields).render().into_bytes()
}

pub fn read_kbi(buf: &[u8]) -> Result<Json, String> {
    let text = match std::str::from_utf8(buf) {
        Ok(s) => s,
        Err(_) => return Err("not a kohane instrument (the bytes are not the container's JSON envelope)".into()),
    };
    let doc = match crate::json::parse(text) {
        Ok(v) => v,
        Err(_) => return Err("not a kohane instrument (the bytes are not the container's JSON envelope)".into()),
    };
    match doc.get("format") {
        Some(Json::Str(f)) if f == "kohane-instrument" => {}
        _ => return Err("not a kohane instrument (missing the kohane-instrument marker)".into()),
    }
    match doc.get("version") {
        Some(Json::Num(v)) if *v == 1.0 => {}
        _ => {
            return Err(format!(
                "not a kohane instrument (unknown version {})",
                doc.get("version").map(|v| v.render()).unwrap_or_else(|| "undefined".into())
            ))
        }
    }
    let name = match doc.get("name") {
        Some(Json::Str(s)) if !s.is_empty() => s.clone(),
        _ => return Err("not a kohane instrument (no name)".into()),
    };
    let params = match doc.get("params") {
        Some(Json::Str(s)) => s.clone(),
        _ => return Err("not a kohane instrument (params is not a payload)".into()),
    };
    let kind = if matches!(doc.get("kind"), Some(Json::Str(s)) if s == "bank") { "bank" } else { "preset" };
    let role = str_field(&doc, "role");
    let role = if role.is_empty() { "unknown" } else { &role };
    let source = str_field(&doc, "source");
    let source = if source.is_empty() { "preset" } else { &source };
    // The reader always reports these three, empty and zero when the document has none, exactly as
    // the JS side does: a shape that appears only sometimes is a shape the other engine has to guess
    // at, and the selfcheck cross-engine judge compares the two documents string for string.
    let plugin = str_field(&doc, "plugin");
    let envelope = str_field(&doc, "envelope");
    let file_bytes = match doc.get("fileBytes") {
        Some(Json::Num(n)) if n.is_finite() => *n,
        _ => 0.0,
    };
    let param_bytes = match doc.get("paramBytes") {
        Some(Json::Num(n)) if n.is_finite() => *n,
        _ => 0.0,
    };
    let mut fields: Vec<(&str, Json)> = vec![
        ("format", Json::str("kohane-instrument")),
        ("version", Json::int(1)),
        ("name", Json::str(&name)),
        ("kind", Json::str(kind)),
        ("role", Json::str(role)),
        ("source", Json::str(source)),
        ("plugin", Json::str(&plugin)),
        ("envelope", Json::str(&envelope)),
        ("params", Json::str(&params)),
        ("paramBytes", Json::num(param_bytes)),
        ("fileBytes", Json::num(file_bytes)),
    ];
    if matches!(doc.get("recipe"), Some(Json::Obj(_))) {
        fields.push(("recipe", doc.get("recipe").unwrap().clone()));
    }
    Ok(Json::obj(fields))
}

/// Rebuild an FL preset from a .kbi document: the envelope header it arrived with, its name, its
/// body, and nothing invented.
///
/// This is the Rust half of the JS `writeFxp`, sentence for sentence, because the selfcheck
/// cross-engine judge compares the two files byte for byte. The narrow contract is that writer's:
/// two things travel as they were found rather than being recomputed - the header, because the
/// bytes at 12..15 and 20..27 are per-plugin bookkeeping this crate does not decode, and the size
/// field at offset 4, because it means `fileLen` to one engine and `fileLen - 8` to another. A
/// caller whose name or body would change the length is refused with both lengths named rather
/// than guessed at, since a wrong size field is the kind of quiet damage a preset loader reports
/// as a corrupt file much later.
pub fn write_fxp(instrument: &Json) -> Result<Vec<u8>, String> {
    let source = str_field(instrument, "source");
    if source != "fxp" && source != "fxb" {
        let named = if source.is_empty() { "an unnamed shape".to_string() } else { source };
        return Err(format!("not an FL preset (this instrument came from {named})"));
    }
    let envelope = match instrument.get("envelope") {
        Some(Json::Str(s)) if !s.is_empty() => s.clone(),
        _ => {
            return Err(
                "not an FL preset (this .kbi carries no envelope header, so the preset cannot be rebuilt)".into(),
            )
        }
    };
    let header = crate::kpb::base64_decode(&envelope)?;
    if header.len() != 28 {
        return Err(format!("not an FL preset (the envelope header is {} bytes, not 28)", header.len()));
    }
    if &header[0..4] != b"CcnK" {
        return Err("not an FL preset (the envelope header does not start with CcnK)".into());
    }
    let name_bytes = latin1(&str_field(instrument, "name"));
    let params = match instrument.get("params") {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    };
    let body = crate::kpb::base64_decode(&params)?;
    let total = header.len() + name_bytes.len() + 1 + body.len();
    let file_bytes = match instrument.get("fileBytes") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => js_round(*n) as usize,
        _ => 0,
    };
    if file_bytes > 0 && file_bytes != total {
        return Err(format!(
            "not an FL preset (this would be {total} bytes, the preset it came from was {file_bytes} - \
             the size field's meaning differs between engines, so a change in length cannot be written back here)"
        ));
    }
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(&header);
    out.extend_from_slice(&name_bytes);
    out.push(0);
    out.extend_from_slice(&body);
    Ok(out)
}

/// JavaScript's `latin1` encoding: one byte per code point, low eight bits. A name that is pure
/// ASCII comes out the same under UTF-8, so this only matters for a preset named in another
/// script - and there it matters exactly, because the judge compares bytes and a UTF-8 name would
/// be longer than the one the JS writer produced from the same string.
fn latin1(s: &str) -> Vec<u8> {
    s.chars().map(|c| (c as u32 & 0xff) as u8).collect()
}

/// Convert one preset file's bytes into a .kbi document. `name` overrides the file's own.
pub fn convert_preset_to_kbi(bytes: &[u8], name: Option<&str>, role: &str) -> Result<Json, String> {
    convert_preset_to_kbi_with_recipe(bytes, name, role, None)
}

/// The same conversion with a tone attached. The recipe is whatever the caller decided - see
/// `auto_recipe` for the name-based approximation - and it travels into the document unchanged,
/// because a document carrying a guessed tone has to say so in its own fields. A caller's memory
/// is not a place to keep that.
pub fn convert_preset_to_kbi_with_recipe(
    bytes: &[u8],
    name: Option<&str>,
    role: &str,
    recipe: Option<&Json>,
) -> Result<Json, String> {
    if bytes.len() >= 4 && &bytes[0..4] == b"CcnK" {
        let p = parse_fpch(bytes)?;
        let params = base64(&bytes[p.body_at..p.body_at + p.body_bytes]);
        let fallback = "untitled instrument";
        let doc_name = match name {
            Some(n) if !n.is_empty() => n,
            _ => {
                if p.name.is_empty() {
                    fallback
                } else {
                    &p.name
                }
            }
        };
        let mut fields = vec![
            ("format", Json::str("kohane-instrument")),
            ("version", Json::int(1)),
            ("name", Json::str(doc_name)),
            ("kind", Json::str(p.kind)),
            ("role", Json::str(role)),
            ("source", Json::str(if p.kind == "bank" { "fxb" } else { "fxp" })),
            ("params", Json::str(&params)),
            ("paramBytes", Json::int(p.body_bytes as i64)),
            // The engine id and the 28-byte header the preset arrived in. The header is carried
            // rather than reconstructed because the bytes at 12..15 and 20..27 are per-plugin
            // bookkeeping this crate does not decode, and a writer needs them to rebuild the file.
            ("plugin", Json::str(&p.plugin)),
            ("envelope", Json::str(&base64(&bytes[0..28]))),
            ("fileBytes", Json::int(bytes.len() as i64)),
        ];
        if let Some(r) = recipe {
            fields.push(("recipe", r.clone()));
        }
        return Ok(Json::obj(fields));
    }
    if bytes.len() < 5 {
        return Err("not a preset file (too short)".into());
    }
    let id = std::str::from_utf8(&bytes[0..4]).map_err(|_| "not a preset file (no four-character id)".to_string())?;
    let printable = id.chars().all(|c| ('\x20'..='\x7e').contains(&c));
    if !printable {
        return Err("not a preset file (no four-character id)".into());
    }
    let fallback = "untitled instrument";
    let doc_name = match name {
        Some(n) if !n.is_empty() => n,
        _ => fallback,
    };
    let mut fields = vec![
        ("format", Json::str("kohane-instrument")),
        ("version", Json::int(1)),
        ("name", Json::str(doc_name)),
        ("kind", Json::str("preset")),
        ("role", Json::str(role)),
        ("source", Json::str("ffp")),
        ("params", Json::str(&base64(&bytes[4..]))),
        ("paramBytes", Json::int((bytes.len() - 4) as i64)),
    ];
    if let Some(r) = recipe {
        fields.push(("recipe", r.clone()));
    }
    Ok(Json::obj(fields))
}

/// The facts a directory batch reports. Files are read and counted; nothing is written, which is
/// the JS contract this mirrors - writing is the caller's decision.
pub struct BatchFacts {
    pub files: usize,
    pub ok: usize,
    pub failed: usize,
    pub bytes: u64,
    pub param_bytes: u64,
    pub plugins: Vec<(String, usize, u64)>,
    pub failed_names: Vec<String>,
}

/// Merge an instrument's recipe into a score, so a `.kbi` can be played instead of described.
///
/// The recipe a `.kbi` carries is the same vocabulary a `.kbs` part declares - `wave`, `adsr`,
/// `gain`, `pan` - which is why this is a merge rather than a translator. What the score does not
/// say, the recipe says; what the score does say wins, because a score that named a wave meant it.
///
/// Only `wave`, `adsr`, `arp`, `filter` and `glide` travel. Those five are what
/// `synth::synthesize` reads as score-wide defaults. `gain` and `pan` in a recipe describe a part
/// inside a multi-part `.kbs`; a JSON score sets them per note or not at all, so carrying them here
/// would put a number where nothing reads it - and a default nobody reads is the kind of field that
/// later looks like it works.
///
/// `arp` is here for the reason the rule gives: the step layer reads it. Without it a preset named
/// "ARP Psycho Bass" would be played as one long note, which is not the thing the name describes.
/// `filter` is here for the same reason and was the one a listener notices first: a bass and a pad
/// that differ only in waveform still sound like the same instrument, while the lowpass is what
/// makes a bass a bass. `glide` waited a round because the renderer had no way to slide from a note
/// that was already gone - the field arrived when the renderer could answer it, not before.
pub fn merge_recipe(score: &Json, recipe: &Json) -> Json {
    let own = match score {
        Json::Obj(pairs) => pairs.clone(),
        _ => return score.clone(),
    };
    let fillable = match recipe {
        Json::Obj(pairs) => pairs.clone(),
        _ => return Json::Obj(own),
    };
    let mut merged: Vec<(String, Json)> = own.into_iter().filter(|(k, _)| k != "instrument").collect();
    for (key, value) in fillable {
        if key != "wave" && key != "adsr" && key != "arp" && key != "filter" && key != "glide" {
            continue;
        }
        if merged.iter().any(|(k, _)| *k == key) {
            continue;
        }
        merged.push((key, value));
    }
    Json::Obj(merged)
}

/// The tone a preset's name suggests, when the name suggests one at all.
///
/// A converted `.fxp` carries 252 unnamed floats - its own parameters cannot be played, because
/// nobody knows which slot is the cutoff. This is the other honest answer: a documented
/// approximation chosen from the only thing the file does say, its name.
///
/// The words are the corpus's own, counted over 56,194 filenames rather than guessed: `bass` 8,306,
/// `lead` 7,985, `ld` 5,448, `pluck` 2,812, `pad` 2,787, `arp` 2,771, and the abbreviations this
/// library leans on (`bs`, `pd`, `pl`, `ba`, `ky`). The order is specific before general: a `stab`
/// is not a `pad` and a `sub` is not a `bass`.
///
/// The tone, the playing style and the filter are three lookups, because a name can ask all of them
/// and no one answer may cancel another. "ARP Psycho Bass" is a bass played as an arpeggio - the bass
/// decides the waveform, the arpeggio decides that the key repeats - and "Acid Bass" is that bass
/// through a resonant lowpass. So the recipe carries the first from `RECIPE_HINTS`, the step from
/// `STEP_WORDS` and the filter from `FILTER_HINTS`. An earlier version kept the style as a row of the
/// tone table and let the first match win, which made "ARP Psycho Bass" a held note; the judge that
/// caught it is the one in this module.
///
/// `None` when nothing matches. A default invented for a name that says nothing would be a guess
/// wearing a reading's clothes, and the `.kbi` it went into would look like it knew.
pub fn auto_recipe(name: &str) -> Option<Json> {
    let words: Vec<String> = name
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| w.len() >= 2)
        .map(str::to_string)
        .collect();
    let says = |word: &str| words.iter().any(|w| w.as_str() == word);
    let tone = RECIPE_HINTS.iter().find(|row| says(row.0));
    let step = STEP_WORDS.iter().any(|word| says(word));
    let filter = FILTER_HINTS.iter().find(|row| says(row.0));
    let glide = GLIDE_HINTS.iter().find(|row| says(row.0));
    if tone.is_none() && !step && filter.is_none() && glide.is_none() {
        return None;
    }
    // A name that named only a style, a filter or a slide still needs a tone to play. A style's
    // fallback is short and bright, because a sound that repeats is; anything else keeps the synth's
    // own default, so the one thing the recipe changed is the thing the name asked for.
    let (wave, a, d, s, r) = match tone {
        Some((_, wave, a, d, s, r)) => (*wave, *a, *d, *s, *r),
        None if step => ("square", 0.001, 0.08, 0.20, 0.05),
        None => NEUTRAL_TONE,
    };
    let mut fields: Vec<(&str, Json)> = vec![
        ("wave", Json::str(wave)),
        (
            "adsr",
            Json::obj(vec![
                ("a", Json::num(a)),
                ("d", Json::num(d)),
                ("s", Json::num(s)),
                ("r", Json::num(r)),
            ]),
        ),
    ];
    if step {
        fields.push((
            "arp",
            Json::obj(vec![("rate", Json::num(STEP_RATE)), ("gate", Json::num(0.5))]),
        ));
    }
    if let Some((_, cutoff, q)) = filter {
        fields.push((
            "filter",
            Json::obj(vec![
                ("type", Json::str("lowpass")),
                ("cutoff", Json::num(*cutoff)),
                ("q", Json::num(*q)),
            ]),
        ));
    }
    if let Some((_, time)) = glide {
        fields.push(("glide", Json::obj(vec![("time", Json::num(*time))])));
    }
    fields.push(("approximate", Json::str("name")));
    Some(Json::obj(fields))
}

/// One row per word: the word, the oscillator, the envelope's four numbers. Specific first: a
/// `stab` is not a `pad`, a `sub` is not a `bass`, and both of those are decided before the playing
/// style gets a say.
///
/// A playing style is not a row in this table. It used to be - `arp` and `seq` sat here with the
/// other words and the first match won - and that was wrong in a way a judge found: "ARP Psycho
/// Bass" matched `bass` and came out as a held note, which is the one thing that name says it is
/// not. The style and the sound answer two different questions and a name can ask both, so the
/// style lives in `STEP_WORDS` below and the two answers are merged. The rows for `arp` and `seq`
/// stay here as the fallback tone for a name that names only the style, which is what "ARP Flying
/// Saucer" is.
const RECIPE_HINTS: &[(&str, &str, f64, f64, f64, f64)] = &[
    ("sub", "sine", 0.004, 0.30, 0.85, 0.10),
    ("kick", "sine", 0.001, 0.10, 0.00, 0.05),
    ("drum", "sine", 0.001, 0.12, 0.00, 0.06),
    ("perc", "sine", 0.001, 0.12, 0.00, 0.06),
    ("stab", "saw", 0.001, 0.10, 0.00, 0.08),
    ("pluck", "triangle", 0.001, 0.25, 0.00, 0.20),
    ("plk", "triangle", 0.001, 0.25, 0.00, 0.20),
    ("pl", "triangle", 0.001, 0.25, 0.00, 0.20),
    ("bassline", "saw", 0.002, 0.15, 0.50, 0.08),
    ("bass", "saw", 0.002, 0.15, 0.50, 0.08),
    ("bs", "saw", 0.002, 0.15, 0.50, 0.08),
    ("ba", "saw", 0.002, 0.15, 0.50, 0.08),
    ("lead", "saw", 0.010, 0.20, 0.70, 0.15),
    ("ld", "saw", 0.010, 0.20, 0.70, 0.15),
    ("pad", "saw", 0.60, 0.80, 0.80, 0.90),
    ("pd", "saw", 0.60, 0.80, 0.80, 0.90),
    ("keys", "triangle", 0.005, 0.40, 0.30, 0.30),
    ("key", "triangle", 0.005, 0.40, 0.30, 0.30),
    ("ky", "triangle", 0.005, 0.40, 0.30, 0.30),
    ("chord", "square", 0.05, 0.50, 0.60, 0.40),
    ("chd", "square", 0.05, 0.50, 0.60, 0.40),
    ("arp", "square", 0.001, 0.08, 0.20, 0.05),
    ("seq", "square", 0.001, 0.08, 0.20, 0.05),
    ("sfx", "noise", 0.001, 0.30, 0.00, 0.30),
    ("fx", "noise", 0.001, 0.30, 0.00, 0.30),
];

/// The words that name a playing style rather than a sound.
///
/// Kept apart from `RECIPE_HINTS` because a name can ask both questions at once. "ARP Psycho Bass"
/// names a bass played as an arpeggio, and neither half may cancel the other: the table answers what
/// it sounds like, this answers how it is played, and a recipe carries both.
const STEP_WORDS: &[&str] = &["arp", "seq"];

/// A sixteenth of a 120 BPM bar, in seconds. The name says the sound repeats and does not say how
/// fast, so this is a choice rather than a reading, and it travels under the same `approximate`
/// stamp as the rest of the recipe.
const STEP_RATE: f64 = 0.125;

/// A word that names how the filter is set: the cutoff in Hz and the resonance as q.
///
/// Both numbers are choices, because the name says "dark" and does not say 500 Hz. The words are
/// counted over the same 56,194 filenames and only exact matches are used - `hard` 238, `acid` 198,
/// `dark` 143, `soft` 103, `warm` 64, `smooth` 46, `bright` 40. A substring count would have offered
/// `res` 915 times and `dist` 403, and both are mostly other words ("preset", "distant"), so they
/// are not here. `acid` comes first because it is the most specific thing a name can say about a
/// filter: a resonant lowpass is the whole of what that word means.
const FILTER_HINTS: &[(&str, f64, f64)] = &[
    ("acid", 600.0, 4.0),
    ("hard", 1800.0, 1.6),
    ("dark", 500.0, 0.8),
    ("soft", 900.0, 0.7),
    ("warm", 1200.0, 0.8),
    ("smooth", 2000.0, 0.6),
    ("bright", 6000.0, 0.7),
];

/// A word that names a slide into the note. The number is how long the slide takes, and it is a
/// choice: `porta` is the slowest because portamento is the word for a slide you can hear happening.
///
/// These three were refused a round earlier and the refusal was right at the time. `pitchEnv` is a
/// bend inside one note, and nothing in the renderer could slide from a note that had already ended,
/// so a `glide` recipe would have promised a state the renderer did not keep. The round that taught
/// it to read the note still sounding is the round that makes these words honest, so they arrive
/// with it rather than before it. Counted over the same 56,194 names, exact matches: `glide` 50,
/// `slide` 38, `porta` 22.
const GLIDE_HINTS: &[(&str, f64)] = &[
    ("glide", 0.08),
    ("slide", 0.10),
    ("porta", 0.15),
];

/// What a name gets when it named a filter and no sound. These are `synth::synthesize`'s own
/// defaults written down, so a recipe that says only "Dark" adds a filter to the tone the synth
/// would have used anyway instead of inventing a second one.
const NEUTRAL_TONE: (&str, f64, f64, f64, f64) = ("square", 0.005, 0.08, 0.7, 0.05);

impl BatchFacts {
    fn empty() -> Self {
        BatchFacts {
            files: 0,
            ok: 0,
            failed: 0,
            bytes: 0,
            param_bytes: 0,
            plugins: Vec::new(),
            failed_names: Vec::new(),
        }
    }
}

/// Convert every preset file under `dir`, the same walk the JS `convertPresetBatch` does: a
/// depth-first pass with a file ceiling, the extension matched case-insensitively, and at most five
/// failure reasons kept.
///
/// One shape is not reached. The JS converter reads an Apple `.aupreset` (an XML plist whose
/// `<data>` is the body), and this crate's `convert_preset_to_kbi` does not parse a plist at all.
/// Since `.aupreset` does not match the default `.fxp` extension, a `.fxp` batch never meets one; a
/// caller that names `ext: ".aupreset"` gets those files counted as failed here and as converted
/// there. Stating it beats discovering it as a wrong number.
///
/// The walk and the conversion are two steps now. The walk hands out work one file at a time and a
/// conversion is a CPU problem that wants a queue, so the files are collected first and then split
/// into contiguous blocks across `sweep::available_cores()` lanes. Collecting costs one pass over
/// the directory entries - well under a second for 56,194 files, and the batch pays for it either
/// way - and it is what lets a block be handed to a thread without sharing a mutable accumulator.
/// Nothing about the result changes with the lane count: the plugin table is sorted after the
/// merge, the failure list is filled in lane order, and a lane that panics contributes nothing
/// instead of taking the batch down with it.
pub fn convert_preset_batch(dir: &str, ext: &str, max_files: usize) -> BatchFacts {
    convert_preset_batch_lanes(dir, ext, max_files, crate::sweep::available_cores())
}

/// The same batch with the lane count supplied. It exists so a test can reach an uneven split on
/// purpose rather than by having an awkward number of cores: 25 files across 12 lanes is the shape
/// that panicked, and a judge that only ever ran on this machine's core count would have missed it.
fn convert_preset_batch_lanes(dir: &str, ext: &str, max_files: usize, cores: usize) -> BatchFacts {
    let ext_lower = ext.to_lowercase();
    let mut paths: Vec<(std::path::PathBuf, String)> = Vec::new();
    collect_presets(std::path::Path::new(dir), &ext_lower, max_files, &mut paths);

    let lanes = cores.clamp(1, 64).min(paths.len().max(1));
    let mut parts: Vec<BatchFacts> = Vec::with_capacity(lanes);
    if lanes <= 1 {
        parts.push(convert_lane(&paths, &ext_lower));
    } else {
        // A shared reference, not the String itself: `move` closures copy a reference and that is
        // what makes the same extension usable by every lane without cloning it per spawn.
        let ext_ref: &str = &ext_lower;
        let chunk = paths.len().div_ceil(lanes);
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..lanes)
                .map(|lane| {
                    // Both ends are clamped: `chunk * lanes` is at least `len` but usually larger,
                    // so the last lanes of an uneven split start past the end. Starting from a
                    // clamped index makes them empty slices instead of a panic, which is how a
                    // 29-file corpus took the whole batch down on a 12-core machine.
                    let from = (lane * chunk).min(paths.len());
                    let to = ((lane + 1) * chunk).min(paths.len());
                    let slice = &paths[from..to];
                    scope.spawn(move || convert_lane(slice, ext_ref))
                })
                .collect();
            for handle in handles {
                parts.push(handle.join().unwrap_or_else(|_| BatchFacts::empty()));
            }
        });
    }

    let mut facts = BatchFacts::empty();
    for part in parts {
        facts.files += part.files;
        facts.ok += part.ok;
        facts.failed += part.failed;
        facts.bytes += part.bytes;
        facts.param_bytes += part.param_bytes;
        for (id, count, bytes) in part.plugins {
            match facts.plugins.iter_mut().find(|p| p.0 == id) {
                Some(slot) => {
                    slot.1 += count;
                    slot.2 += bytes;
                }
                None => facts.plugins.push((id, count, bytes)),
            }
        }
        for name in part.failed_names {
            if facts.failed_names.len() < 5 {
                facts.failed_names.push(name);
            }
        }
    }
    // Ordered by count, then by id, so the table has one shape on both engines: how `read_dir` and
    // `readdirSync` interleave is the one thing the two walks cannot be made to agree on, which is
    // the same reason sweep.rs sorts before comparing.
    facts.plugins.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    facts
}

/// Every file a batch would convert, in walk order, capped at `max_files`. The cap is on the
/// collected list, which is the same set the serial walk would have tried to convert.
fn collect_presets(
    dir: &std::path::Path,
    ext: &str,
    max_files: usize,
    out: &mut Vec<(std::path::PathBuf, String)>,
) {
    if out.len() >= max_files {
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        if out.len() >= max_files {
            return;
        }
        let path = entry.path();
        let kind = match entry.file_type() {
            Ok(kind) => kind,
            Err(_) => continue,
        };
        if kind.is_dir() {
            collect_presets(&path, ext, max_files, out);
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.to_lowercase().ends_with(ext) {
            continue;
        }
        out.push((path, name));
    }
}

/// One lane's share of the batch: the conversion the serial walk used to do inline, reported as
/// facts so the merge is an addition rather than a shared-mutable-state problem.
fn convert_lane(items: &[(std::path::PathBuf, String)], ext: &str) -> BatchFacts {
    let mut facts = BatchFacts::empty();
    for (path, name) in items {
        facts.files += 1;
        match convert_one(path, name, ext) {
            Ok((plugin_id, source_bytes, param_bytes)) => {
                facts.bytes += source_bytes;
                facts.param_bytes += param_bytes;
                facts.ok += 1;
                match facts.plugins.iter_mut().find(|p| p.0 == plugin_id) {
                    Some(slot) => {
                        slot.1 += 1;
                        slot.2 += source_bytes;
                    }
                    None => facts.plugins.push((plugin_id, 1, source_bytes)),
                }
            }
            Err(message) => {
                facts.failed += 1;
                if facts.failed_names.len() < 5 {
                    facts.failed_names.push(format!("{name}: {message}"));
                }
            }
        }
    }
    facts
}

fn convert_one(path: &std::path::Path, name: &str, ext: &str) -> Result<(String, u64, u64), String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if is_xml_plist(&bytes) {
        return Err("not a preset file the crate reads (an aupreset plist needs a plist parser)".into());
    }
    let plugin_id = plugin_id_of(&bytes);
    let role = crate::roles::classify_plugin_role(&plugin_id, "");
    let stem = &name[..name.len() - ext.len()];
    let doc = convert_preset_to_kbi(&bytes, Some(stem), &role)?;
    let param_bytes = match doc.get("paramBytes") {
        Some(Json::Num(n)) => *n as u64,
        _ => 0,
    };
    Ok((plugin_id, bytes.len() as u64, param_bytes))
}

/// Is this the head of an XML plist, after any leading whitespace? The JS walker tests
/// `/^\s*<\?xml/`, and the width matters: a file this check misses falls through to the
/// four-character-id shape, whose first four bytes `<?xm` are printable ASCII, so it would convert
/// successfully under the wrong source label instead of being refused.
fn is_xml_plist(bytes: &[u8]) -> bool {
    let start = bytes.iter().position(|b| !b.is_ascii_whitespace()).unwrap_or(bytes.len());
    bytes.len() >= start + 5 && &bytes[start..start + 5] == b"<?xml"
}

/// The id a batch's plugin table is keyed by, decided the way the JS walker decides it: the FL
/// envelope reports its own engine id, an XML body reports the literal `aupreset` (the JS side
/// decodes three four-character words out of the plist; this crate does not read it, and the id
/// only reaches the report), and anything else is its own first four bytes.
fn plugin_id_of(bytes: &[u8]) -> String {
    if bytes.len() >= 4 && &bytes[0..4] == b"CcnK" {
        return parse_fpch(bytes).map(|p| p.plugin).unwrap_or_default();
    }
    if is_xml_plist(bytes) {
        return "aupreset".into();
    }
    if bytes.len() >= 4 {
        return String::from_utf8_lossy(&bytes[0..4]).to_string();
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(s: &str) -> Json {
        crate::json::parse(s).unwrap()
    }

    #[test]
    fn write_round_trips_through_read() {
        let doc = parse(r#"{"name":"saw lead","kind":"preset","role":"lead","params":"AAAA","paramBytes":3}"#);
        let bytes = write_kbi(&doc);
        let back = read_kbi(&bytes).unwrap();
        assert_eq!(back.get("name").unwrap().render(), "\"saw lead\"");
        assert_eq!(back.get("role").unwrap().render(), "\"lead\"");
        assert_eq!(back.get("paramBytes").unwrap().render(), "3");
    }

    #[test]
    fn recipe_appears_only_when_given() {
        let no_recipe = parse(r#"{"name":"x","params":""}"#);
        let bytes = write_kbi(&no_recipe);
        assert!(!String::from_utf8_lossy(&bytes).contains("recipe"));
        let with_recipe = parse(r#"{"name":"x","params":"","recipe":{"a":1}}"#);
        let bytes = write_kbi(&with_recipe);
        assert!(String::from_utf8_lossy(&bytes).contains("\"recipe\":{\"a\":1}"));
    }

    #[test]
    fn a_recipe_fills_only_what_the_score_leaves_out() {
        let recipe = parse(
            r#"{"wave":"saw","adsr":{"a":0.1,"d":0.2,"s":0.5,"r":0.3},"gain":2,"pan":-1}"#,
        );
        let score = parse(r#"{"wave":"square","instrument":"x.kbi","notes":[{"t":0,"dur":1,"pitch":60}]}"#);
        let merged = merge_recipe(&score, &recipe);
        assert_eq!(
            merged.get("wave").unwrap().render(),
            "\"square\"",
            "a score that named a wave meant it"
        );
        assert!(
            merged.get("adsr").is_some(),
            "the envelope the score does not name comes from the recipe"
        );
        assert!(
            merged.get("gain").is_none(),
            "gain is per note in a json score, so the recipe's does not travel"
        );
        assert!(merged.get("pan").is_none());
        assert!(
            merged.get("instrument").is_none(),
            "the reference itself is not carried into the score it points at"
        );
        assert!(merged.get("notes").is_some(), "everything the score said stays");
    }

    /// The step is the one thing a score cannot infer for itself, so it has to travel - and travel
    /// under the same rule as the rest: the score wins where it speaks.
    #[test]
    fn a_recipe_carries_its_step_into_the_score() {
        let recipe = parse(r#"{"wave":"square","arp":{"rate":0.125,"gate":0.5},"approximate":"name"}"#);
        let score = parse(r#"{"instrument":"x.kbi","notes":[{"t":0,"dur":0.5,"pitch":60}]}"#);
        let merged = merge_recipe(&score, &recipe);
        assert!(
            matches!(merged.get("arp"), Some(Json::Obj(_))),
            "the step layer needs a step to read, and only the recipe has one"
        );
        assert!(
            merged.get("approximate").is_none(),
            "the stamp describes where the tone came from, so it stays in the instrument"
        );

        let own = parse(r#"{"arp":{"rate":0.25},"notes":[{"t":0,"dur":0.5,"pitch":60}]}"#);
        let kept = merge_recipe(&own, &recipe);
        match kept.get("arp") {
            Some(Json::Obj(fields)) => {
                assert_eq!(fields.len(), 1, "the score's own step replaced the recipe's");
            }
            other => panic!("the score's arp should survive the merge, got {other:?}"),
        }
    }

    /// The filter travels under the same rule as the rest: the recipe fills what the score leaves
    /// out, and the score wins where it speaks.
    #[test]
    fn a_recipe_carries_its_filter_into_the_score() {
        let recipe = parse(r#"{"wave":"saw","filter":{"type":"lowpass","cutoff":600,"q":4}}"#);
        let score = parse(r#"{"instrument":"x.kbi","notes":[{"t":0,"dur":0.5,"pitch":60}]}"#);
        let merged = merge_recipe(&score, &recipe);
        assert!(
            matches!(merged.get("filter"), Some(Json::Obj(_))),
            "a filter the score does not name comes from the instrument"
        );

        let own = parse(
            r#"{"filter":{"type":"highpass","cutoff":4000},"notes":[{"t":0,"dur":0.5,"pitch":60}]}"#,
        );
        let kept = merge_recipe(&own, &recipe);
        match kept.get("filter") {
            Some(Json::Obj(fields)) => {
                assert_eq!(fields.len(), 2, "the score's own filter replaced the recipe's");
                assert!(fields.iter().any(|(k, v)| k == "type" && v.render() == "\"highpass\""));
            }
            other => panic!("the score's filter should survive the merge, got {other:?}"),
        }
    }

    /// The glide travels under the same rule, and it is the last of the five that do.
    #[test]
    fn a_recipe_carries_its_glide_into_the_score() {
        let recipe = parse(r#"{"wave":"saw","glide":{"time":0.08}}"#);
        let score = parse(r#"{"instrument":"x.kbi","notes":[{"t":0,"dur":0.5,"pitch":60}]}"#);
        let merged = merge_recipe(&score, &recipe);
        assert!(
            matches!(merged.get("glide"), Some(Json::Obj(_))),
            "a slide the score does not name comes from the instrument"
        );

        let own = parse(r#"{"glide":{"time":0.3},"notes":[{"t":0,"dur":0.5,"pitch":60}]}"#);
        let kept = merge_recipe(&own, &recipe);
        match kept.get("glide") {
            Some(Json::Obj(fields)) => {
                assert!(fields.iter().any(|(k, v)| k == "time" && matches!(v, Json::Num(n) if *n == 0.3)));
            }
            other => panic!("the score's own glide should survive the merge, got {other:?}"),
        }
    }

    #[test]
    fn a_name_suggests_a_tone_and_only_when_it_does() {
        let bass = auto_recipe("ARP Psycho Bass").expect("the bass word decides the waveform");
        assert_eq!(bass.get("wave").unwrap().render(), "\"saw\"");
        assert_eq!(
            bass.get("approximate").unwrap().render(),
            "\"name\"",
            "the recipe says where it came from, so a reader can disagree with it"
        );
        assert!(
            matches!(bass.get("arp"), Some(Json::Obj(_))),
            "the style and the sound are two answers, and this name asks both"
        );

        let arp = auto_recipe("ARP Flying Saucer").expect("an arp with no other word is an arp");
        assert_eq!(arp.get("wave").unwrap().render(), "\"square\"");
        assert!(
            matches!(arp.get("arp"), Some(Json::Obj(_))),
            "a word that names a playing style also says the sound repeats"
        );

        let plain = auto_recipe("Deep Bass").expect("a bass with no style word is still a bass");
        assert_eq!(plain.get("wave").unwrap().render(), "\"saw\"");
        assert!(
            plain.get("arp").is_none(),
            "a name that asked only for a sound gets no step it did not ask for"
        );

        // A filter is a third question a name can ask, and it stacks on the sound rather than
        // replacing it: this is a saw bass through a resonant lowpass.
        let acid = auto_recipe("Acid Bass").expect("acid is a filter word and bass is a sound word");
        assert_eq!(acid.get("wave").unwrap().render(), "\"saw\"", "the bass still decides the waveform");
        assert!(acid.get("arp").is_none(), "acid names a filter, not a playing style");
        match acid.get("filter") {
            Some(Json::Obj(fields)) => {
                assert_eq!(fields.len(), 3, "type, cutoff and q");
                assert!(fields.iter().any(|(k, v)| k == "cutoff" && matches!(v, Json::Num(n) if *n == 600.0)));
                assert!(fields.iter().any(|(k, v)| k == "q" && matches!(v, Json::Num(n) if *n == 4.0)));
            }
            other => panic!("an acid bass should carry a filter, got {other:?}"),
        }

        // The slide arrives with the renderer that can perform it: the three words refused a round
        // earlier are in the table now, and a name that says "glide" gets a real one.
        let glided = auto_recipe("Glide Bass").expect("glide is a move and bass is a sound");
        assert_eq!(glided.get("wave").unwrap().render(), "\"saw\"");
        match glided.get("glide") {
            Some(Json::Obj(fields)) => {
                assert_eq!(fields.len(), 1);
                assert!(fields.iter().any(|(k, v)| k == "time" && matches!(v, Json::Num(n) if *n == 0.08)));
            }
            other => panic!("a glide bass should carry a glide, got {other:?}"),
        }
        assert!(glided.get("arp").is_none(), "sliding into a note is not repeating it");

        // A filter word with no sound word keeps the synth's own tone, so the filter is the only
        // thing the recipe chose.
        let dark = auto_recipe("Dark").expect("dark is a filter word on its own");
        assert_eq!(dark.get("wave").unwrap().render(), "\"square\"");
        assert!(matches!(dark.get("filter"), Some(Json::Obj(_))));
        assert!(dark.get("arp").is_none(), "a filter word says nothing about repeating");

        let pad = auto_recipe("Pad 7").expect("a pad is a pad");
        assert!(pad.get("filter").is_none(), "a name that named no filter gets none");

        let sub = auto_recipe("Deep Sub").expect("sub is checked before the bass family");
        assert_eq!(sub.get("wave").unwrap().render(), "\"sine\"");

        assert!(
            auto_recipe("=_ Endonyx Presets _=").is_none(),
            "a name that says nothing gets no guess at all"
        );
        assert!(auto_recipe("LD 01").is_some(), "this library leans on abbreviations, and they count");
        assert!(auto_recipe("").is_none());
    }

    #[test]
    fn read_refuses_with_the_js_sentences() {
        let e = read_kbi(b"nope").unwrap_err();
        assert_eq!(e, "not a kohane instrument (the bytes are not the container's JSON envelope)");
        let e = read_kbi(br#"{"format":"nope"}"#).unwrap_err();
        assert_eq!(e, "not a kohane instrument (missing the kohane-instrument marker)");
        let e = read_kbi(br#"{"format":"kohane-instrument","version":9}"#).unwrap_err();
        assert_eq!(e, "not a kohane instrument (unknown version 9)");
        let e = read_kbi(br#"{"format":"kohane-instrument","version":1}"#).unwrap_err();
        assert_eq!(e, "not a kohane instrument (no name)");
        let e = read_kbi(br#"{"format":"kohane-instrument","version":1,"name":"x"}"#).unwrap_err();
        assert_eq!(e, "not a kohane instrument (params is not a payload)");
    }

    #[test]
    fn four_char_shape_converts_with_the_ffp_source() {
        let mut bytes = b"FfFp".to_vec();
        bytes.extend_from_slice(&[1, 2, 3, 4, 5]);
        let doc = convert_preset_to_kbi(&bytes, Some("my patch"), "fx").unwrap();
        assert_eq!(doc.get("name").unwrap().render(), "\"my patch\"");
        assert_eq!(doc.get("source").unwrap().render(), "\"ffp\"");
        assert_eq!(doc.get("paramBytes").unwrap().render(), "5");
        assert_eq!(doc.get("params").unwrap().render(), "\"AQIDBAU=\"");
    }

    #[test]
    fn bad_shapes_refuse() {
        let e = convert_preset_to_kbi(b"abc", None, "unknown").unwrap_err();
        assert_eq!(e, "not a preset file (too short)");
        let e = convert_preset_to_kbi(b"\x00\x01\x02\x03\x04", None, "unknown").unwrap_err();
        assert_eq!(e, "not a preset file (no four-character id)");
    }

    /// A 28-byte FL envelope header shaped like a real Sylenth1 one: CcnK, a size field, FPCh, a
    /// version, the engine id and two more fields this crate carries without decoding.
    ///
    /// `envelope_size` is the number `parse_fpch` turns into the body length as
    /// `envelope_size + 8 - bodyAt`, so a fixture built for the round trip has to carry
    /// `wholeFileLen - 8` here or the body comes out empty.
    fn header_with_size(envelope_size: u32) -> Vec<u8> {
        let mut h = b"CcnK".to_vec();
        h.extend_from_slice(&envelope_size.to_be_bytes());
        h.extend_from_slice(b"FPCh");
        h.extend_from_slice(&[0, 0, 0, 1]);
        h.extend_from_slice(b"syl1");
        h.extend_from_slice(&[0, 0, 0, 1]);
        h.extend_from_slice(&[0, 0, 0, 0xf3]);
        h
    }

    fn header() -> Vec<u8> {
        header_with_size(8)
    }

    fn preset_doc(name: &str, params: &str, file_bytes: i64) -> Json {
        Json::obj(vec![
            ("source", Json::str("fxp")),
            ("name", Json::str(name)),
            ("params", Json::str(params)),
            ("envelope", Json::str(&base64(&header()))),
            ("fileBytes", Json::int(file_bytes)),
        ])
    }

    #[test]
    fn write_fxp_rebuilds_the_header_the_name_and_the_body() {
        let doc = preset_doc("saw", "AQID", 35);
        let out = write_fxp(&doc).unwrap();
        assert_eq!(out.len(), 35);
        assert_eq!(&out[0..28], &header()[..]);
        assert_eq!(&out[28..31], b"saw");
        assert_eq!(out[31], 0);
        assert_eq!(&out[32..35], &[1, 2, 3]);
    }

    #[test]
    fn write_fxp_refuses_a_length_it_would_change() {
        let doc = preset_doc("saw", "AQID", 36);
        let e = write_fxp(&doc).unwrap_err();
        assert_eq!(
            e,
            "not an FL preset (this would be 35 bytes, the preset it came from was 36 - \
             the size field's meaning differs between engines, so a change in length cannot be written back here)"
        );
    }

    #[test]
    fn write_fxp_refuses_a_shape_it_cannot_rebuild() {
        let no_source = Json::obj(vec![("name", Json::str("x"))]);
        assert_eq!(
            write_fxp(&no_source).unwrap_err(),
            "not an FL preset (this instrument came from an unnamed shape)"
        );
        let ffp = Json::obj(vec![("source", Json::str("ffp"))]);
        assert_eq!(write_fxp(&ffp).unwrap_err(), "not an FL preset (this instrument came from ffp)");
        let no_envelope = Json::obj(vec![("source", Json::str("fxp"))]);
        assert_eq!(
            write_fxp(&no_envelope).unwrap_err(),
            "not an FL preset (this .kbi carries no envelope header, so the preset cannot be rebuilt)"
        );
        let mut short = header();
        short.pop();
        let bad = Json::obj(vec![
            ("source", Json::str("fxp")),
            ("envelope", Json::str(&base64(&short))),
        ]);
        assert_eq!(write_fxp(&bad).unwrap_err(), "not an FL preset (the envelope header is 27 bytes, not 28)");
        let mut wrong = header();
        wrong[0] = b'X';
        let bad = Json::obj(vec![
            ("source", Json::str("fxp")),
            ("envelope", Json::str(&base64(&wrong))),
        ]);
        assert_eq!(write_fxp(&bad).unwrap_err(), "not an FL preset (the envelope header does not start with CcnK)");
    }

    /// The round trip the write-back exists for: preset bytes in, document, preset bytes out.
    #[test]
    fn a_preset_survives_the_document_and_back() {
        // 28 header + 8 name + 1 NUL + 5 body = 42 bytes, and the size field is that minus 8.
        let mut original = header_with_size(34);
        original.extend_from_slice(b"my patch");
        original.push(0);
        original.extend_from_slice(&[7, 8, 9, 10, 11]);
        assert_eq!(original.len(), 42);

        let doc = convert_preset_to_kbi(&original, None, "lead").unwrap();
        assert_eq!(doc.get("paramBytes").unwrap().render(), "5");
        let rebuilt = write_fxp(&doc).unwrap();
        assert_eq!(rebuilt, original);
    }

    /// A name in another script travels as JavaScript's latin1 wrote it, not as UTF-8 would.
    #[test]
    fn a_non_ascii_name_uses_the_js_latin1_width() {
        // U+97F3 has low eight bits 0xF3, so the JS writer emits one byte where UTF-8 emits three.
        let doc = preset_doc("音", "AQID", 28 + 1 + 1 + 3);
        let out = write_fxp(&doc).unwrap();
        assert_eq!(out.len(), 33);
        assert_eq!(out[28], 0xf3);
    }

    /// A scratch directory that cleans itself up, so a failing assertion leaves nothing behind.
    struct Scratch(std::path::PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kid-kbi-{}-{}", tag, std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
        fn path(&self) -> &str {
            self.0.to_str().unwrap()
        }
        fn write(&self, name: &str, bytes: &[u8]) {
            std::fs::write(self.0.join(name), bytes).unwrap();
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_batch_counts_what_it_converts_and_what_it_cannot() {
        let dir = Scratch::new("batch");
        // 28 header + 4 name + 1 NUL + 5 body = 38 bytes, and the size field is that minus 8.
        let mut good = header_with_size(30);
        good.extend_from_slice(b"good");
        good.push(0);
        good.extend_from_slice(&[1, 2, 3, 4, 5]);
        dir.write("good.fxp", &good);

        let mut ffp = b"FfFp".to_vec();
        ffp.extend_from_slice(&[9, 8, 7]);
        dir.write("ffp.fxp", &ffp);

        dir.write("short.fxp", b"ab");
        dir.write("skip.txt", b"not a preset");

        let facts = convert_preset_batch(dir.path(), ".fxp", 100);
        assert_eq!(facts.files, 3, "the extension filter counts three files, not the .txt");
        assert_eq!(facts.ok, 2);
        assert_eq!(facts.failed, 1);
        assert_eq!(facts.failed_names.len(), 1);
        assert!(facts.failed_names[0].starts_with("short.fxp: "), "{}", facts.failed_names[0]);
        assert_eq!(facts.bytes, good.len() as u64 + ffp.len() as u64, "bytes counts what converted");
        assert_eq!(facts.param_bytes, 5 + 3);
        let syl = facts.plugins.iter().find(|p| p.0 == "syl1").expect("the FL engine id is in the table");
        assert_eq!(syl.1, 1);
        assert_eq!(syl.1 + facts.plugins.iter().find(|p| p.0 == "FfFp").unwrap().1, 2);
    }

    #[test]
    fn a_batch_stops_at_the_file_ceiling() {
        let dir = Scratch::new("ceiling");
        for i in 0..5 {
            dir.write(&format!("p{i}.fxp"), b"ab");
        }
        let facts = convert_preset_batch(dir.path(), ".fxp", 2);
        assert_eq!(facts.files, 2, "the ceiling bounds the walk, not just the successes");
        assert_eq!(facts.ok + facts.failed, 2);
    }

    #[test]
    fn a_batch_survives_a_split_that_does_not_divide() {
        // 25 files across 12 lanes is a chunk of 3, so lanes 9 to 11 begin at 27, 30 and 33 - past
        // the end. The first version indexed `&paths[from..to]` with an unclamped `from` and
        // panicked here, which took the whole batch down: the selfcheck's Sylenth1 judge (29 files
        // on a 12-core machine) reported a null receipt and exit status 101, and the 128-file
        // Serum corpus passed only because its count happened to divide.
        let dir = Scratch::new("uneven");
        for i in 0..25 {
            dir.write(&format!("p{i:02}.fxp"), b"FfFp\x09\x08\x07");
        }
        let facts = convert_preset_batch_lanes(dir.path(), ".fxp", 100, 12);
        assert_eq!(facts.files, 25, "every file is visited once, however the lanes fall");
        assert_eq!(facts.ok + facts.failed, 25);
        assert_eq!(facts.ok, 25, "the four-char shape converts, so none of these is a failure");
    }

    #[test]
    fn a_batch_reports_an_aupreset_as_a_shape_it_does_not_read() {
        let dir = Scratch::new("aupreset");
        dir.write("pad.aupreset", b"<?xml version=\"1.0\"?><plist></plist>");
        let facts = convert_preset_batch(dir.path(), ".aupreset", 100);
        assert_eq!(facts.files, 1);
        assert_eq!(facts.ok, 0);
        assert_eq!(facts.failed, 1);
        assert!(
            facts.failed_names[0].contains("aupreset plist needs a plist parser"),
            "{}",
            facts.failed_names[0]
        );
    }

    /// Not a judge: a measurement. Runs the whole batch over a real library so the crate's own cost
    /// can be read without the CLI's process start counted in, and splits that cost three ways: the
    /// walk with nothing but the read, the same walk with the conversion, and the role lookup on its
    /// own. Without the first phase there is no way to say whether a batch is slow at reading or at
    /// thinking, and "make it parallel" is the wrong answer to an IO-bound walk.
    ///
    /// Ignored by default and pointed at this machine's corpus through KBI_BENCH_DIR, because it
    /// needs a library the repository does not carry. The numbers it prints belong in
    /// design/batch-scale.md; nothing here asserts on a duration, since a slow machine is not a bug.
    #[test]
    #[ignore]
    fn bench_a_real_corpus() {
        let dir = std::env::var("KBI_BENCH_DIR").unwrap_or_else(|_| "D:\\Sylenth1".to_string());

        // The first pass over a library this size is a disk problem: measured cold, 56,194 files
        // took 397 seconds to read and 6.9 seconds to read and convert, because the second pass was
        // the one that found them in the cache. A phase measured before the cache is warm says
        // nothing about the other phases, so one full pass is paid first and thrown away.
        let t_warm = std::time::Instant::now();
        let (warm_files, _) = read_only_walk(std::path::Path::new(&dir), ".fxp");
        let warming = t_warm.elapsed();
        println!("bench: warm pass over {} files took {:?} (cold, discarded)", warm_files, warming);

        let t0 = std::time::Instant::now();
        let (read_files, read_bytes) = read_only_walk(std::path::Path::new(&dir), ".fxp");
        let reading = t0.elapsed();

        let t1 = std::time::Instant::now();
        let facts = convert_preset_batch(&dir, ".fxp", 200_000);
        let full = t1.elapsed();

        let runs = facts.ok.max(1);
        let t2 = std::time::Instant::now();
        let mut sink = 0usize;
        for _ in 0..runs {
            sink += crate::roles::classify_plugin_role("syl1", "").len();
        }
        let roles = t2.elapsed();

        println!(
            "bench: one-lane read of {} files ({} bytes) in {:?} ({:?} per file) - the floor a serial walk pays",
            read_files, read_bytes, reading, reading / read_files.max(1) as u32
        );
        let lanes = crate::sweep::available_cores();
        println!(
            "bench: walk+convert {} files in {:?} ({:?} per file) across up to {} lanes",
            facts.ok, full, full / runs as u32, lanes
        );
        println!(
            "bench: the batch against that one-lane floor is x{:.2}",
            reading.as_secs_f64() / full.as_secs_f64().max(1e-9)
        );
        println!(
            "bench: {} role lookups in {:?} ({:?} per file)",
            runs, roles, roles / runs as u32
        );
        assert!(sink > 0, "the lookup loop must not be optimised away");
    }

    /// The walk with the read and nothing else. Two things are deliberately not counted as
    /// "the read": the extension test and the directory entries, which a real batch pays once
    /// either way, so this phase is a floor rather than a competing implementation.
    fn read_only_walk(dir: &std::path::Path, ext: &str) -> (usize, u64) {
        fn go(path: &std::path::Path, ext: &str, files: &mut usize, bytes: &mut u64) {
            let entries = match std::fs::read_dir(path) {
                Ok(entries) => entries,
                Err(_) => return,
            };
            for entry in entries.flatten() {
                let child = entry.path();
                match entry.file_type() {
                    Ok(kind) if kind.is_dir() => go(&child, ext, files, bytes),
                    Ok(_) => {
                        let name = entry.file_name().to_string_lossy().to_string();
                        if name.to_lowercase().ends_with(ext) {
                            if let Ok(buf) = std::fs::read(&child) {
                                *files += 1;
                                *bytes += buf.len() as u64;
                            }
                        }
                    }
                    Err(_) => {}
                }
            }
        }
        let mut files = 0usize;
        let mut bytes = 0u64;
        go(dir, ext, &mut files, &mut bytes);
        (files, bytes)
    }
}
