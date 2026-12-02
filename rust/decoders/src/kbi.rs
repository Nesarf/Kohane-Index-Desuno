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
        return Ok(Json::obj(vec![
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
        ]));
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
    Ok(Json::obj(vec![
        ("format", Json::str("kohane-instrument")),
        ("version", Json::int(1)),
        ("name", Json::str(doc_name)),
        ("kind", Json::str("preset")),
        ("role", Json::str(role)),
        ("source", Json::str("ffp")),
        ("params", Json::str(&base64(&bytes[4..]))),
        ("paramBytes", Json::int((bytes.len() - 4) as i64)),
    ]))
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
}
