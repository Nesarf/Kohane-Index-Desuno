// The kpb bundle, reading side: the key this installation derives, the two envelopes a bundle can
// be written in, and the proof a bundle has to pass before it is worth installing.
//
// The cipher lives in aes.rs and is judged against node's; this file is everything around it. Three
// things have to agree with the JS side or a bundle becomes unreadable in one direction only, which
// is the worst outcome - it looks fine until someone tries to open it:
//
//   - the key derivation. `.library.key` holds either a v2 record (a salt and a namespace, from
//     which the master secret is stretched with HKDF-SHA256) or, from before that format, a raw
//     64-digit hex key. Both are read here. The master secret itself comes from
//     DSH_LIBRARY_MASTER_KEY or `.library.master`, which is base64.
//   - the envelope. v2 is binary: the magic "KPB2", a version byte, a reserved byte, a u16 header
//     length, the JSON header, then the ciphertext as bytes. v1 is a JSON document whose sealed
//     record is hex. A bundle written before v2 existed is still a bundle.
//   - the payload. Its JSON is what the tag covers, so re-serialising it has to produce the same
//     text the writer produced - which is why the payload is parsed and re-rendered by the same Json
//     type the rest of the crate uses rather than patched as bytes.
//
// Writing a bundle is deliberately not here yet. Sealing needs an iv, and an iv under GCM is not
// allowed to repeat: a random one derived from a clock would be worse than no sealer at all. That
// needs a real entropy source (ProcessPrng on Windows, crypto.getRandomValues on wasm), which is a
// decision of its own rather than something to slip in beside the reader.
use std::path::Path;

use crate::aes::{gcm_decrypt, hkdf_sha256};
use crate::json::{self, Json};

pub const KEY_INFO: &str = "kohane-index-desuno:v2";
pub const KEY_INFO_LEGACY: &str = "mega-index-map:v2";
pub const KPB_MAGIC: &[u8; 4] = b"KPB2";

/// Standard base64, tolerating line breaks and padding. Only decoding is needed: a bundle carries
/// its media base64-encoded and the master secret file is base64 too.
pub fn base64_decode(text: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(text.len() * 3 / 4 + 3);
    let mut acc: u32 = 0;
    let mut bits: u32 = 0;
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b'\n' | b'\r' | b' ' | b'\t' => continue,
            other => return Err(format!("not base64: {}", other as char)),
        } as u32;
        acc = (acc << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Ok(out)
}

pub fn hex_decode(text: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<char> = text.chars().filter(|c| !c.is_whitespace()).collect();
    if clean.len() % 2 != 0 {
        return Err(format!("hex needs an even number of digits, got {}", clean.len()));
    }
    let mut out = Vec::with_capacity(clean.len() / 2);
    for pair in clean.chunks(2) {
        let digits: String = pair.iter().collect();
        out.push(u8::from_str_radix(&digits, 16).map_err(|_| format!("not hex: {digits}"))?);
    }
    Ok(out)
}

fn as_str(value: &Json) -> Option<&str> {
    match value {
        Json::Str(s) => Some(s.as_str()),
        _ => None,
    }
}

fn as_num(value: &Json) -> Option<f64> {
    match value {
        Json::Num(n) => Some(*n),
        _ => None,
    }
}

/// A `.library.key` file, parsed. Either the file is the key, or it says how to stretch one.
///
/// This is the half of `load_key` with no filesystem in it. A wasm caller has no `.library.key` to
/// point at, so the text arrives from the host and this same parse runs - one implementation rather
/// than a second reader that drifts from the first.
pub enum KeyFile {
    /// v1: sixty-four hex digits, and the file itself is the key.
    Raw([u8; 32]),
    /// v2: a salt and a namespace, from which the master secret is stretched with HKDF-SHA256.
    Stretched { salt: Vec<u8>, info: String },
}

/// Written out rather than derived: a derived Debug would print the key, and that would put the
/// secret into every backtrace and test failure that ever mentioned the record.
impl std::fmt::Debug for KeyFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            KeyFile::Raw(_) => f.write_str("KeyFile::Raw(<32 bytes withheld>)"),
            KeyFile::Stretched { info, .. } => write!(f, "KeyFile::Stretched {{ info: {info:?} }}"),
        }
    }
}

/// Parse the text of a key file. Nothing is read from disk here, and the reasons come back without
/// a path so the caller can add whichever one it has.
pub fn parse_key_file(text: &str) -> Result<KeyFile, String> {
    let raw = text.trim();

    // v1: the file is the key.
    if raw.len() == 64 && raw.chars().all(|c| c.is_ascii_hexdigit()) {
        let bytes = hex_decode(raw)?;
        return Ok(KeyFile::Raw(bytes.try_into().expect("64 hex digits is 32 bytes")));
    }

    let record = json::parse(raw).map_err(|e| format!("not JSON: {e}"))?;
    if as_num(record.get("v").unwrap_or(&Json::Null)) != Some(2.0) {
        return Err("the v2 record is expected".to_string());
    }
    let salt_text = record.get("salt").and_then(as_str).unwrap_or("");
    if salt_text.is_empty() {
        return Err("it carries no salt".to_string());
    }
    let salt = hex_decode(salt_text)?;
    // A key file written before the rename carries no `info`, so it falls back to the legacy
    // namespace. Getting this wrong opens nothing, which is the safe direction for a mistake.
    let info = record.get("info").and_then(as_str).unwrap_or(KEY_INFO_LEGACY).to_string();
    Ok(KeyFile::Stretched { salt, info })
}

/// True when the record has to be stretched rather than used as it stands. A v1 key file is the key
/// itself, so the master secret is not read at all for one - which is what lets a v1 installation
/// keep working with no master file present.
pub fn needs_secret(record: &KeyFile) -> bool {
    matches!(record, KeyFile::Stretched { .. })
}

/// The 32-byte key a parsed key file describes. The master secret is passed in rather than read
/// here: a v1 record does not use it, and on wasm there is no file to read it from.
pub fn key_from(record: &KeyFile, master: &[u8]) -> Result<[u8; 32], String> {
    match record {
        KeyFile::Raw(key) => Ok(*key),
        KeyFile::Stretched { salt, info } => {
            let derived = hkdf_sha256(master, salt, info.as_bytes(), 32);
            Ok(derived.try_into().expect("32 bytes requested"))
        }
    }
}

/// A `.library.master` file's contents: base64, tolerating the newline an editor leaves behind.
pub fn master_secret_from_bytes(text: &str) -> Result<Vec<u8>, String> {
    base64_decode(text.trim())
}

#[cfg(not(target_arch = "wasm32"))]
fn master_secret(library_dir: &Path) -> Result<Vec<u8>, String> {
    if let Ok(text) = std::env::var("DSH_LIBRARY_MASTER_KEY") {
        if !text.is_empty() {
            return Ok(text.into_bytes());
        }
    }
    let path = library_dir.join(".library.master");
    match std::fs::read_to_string(&path) {
        Ok(text) => master_secret_from_bytes(&text),
        Err(e) => Err(format!(
            "no master secret here: DSH_LIBRARY_MASTER_KEY is unset and {} cannot be read ({e}); \
             the JS side creates it on first use",
            path.display()
        )),
    }
}

/// Where this installation keeps its library. The JS side computes it as `DSH_HOME` or the user's
/// home plus `.dsh`, then `library` inside that; the same rule is repeated here because a bundle
/// sealed against one directory cannot be opened against another.
pub fn library_dir() -> std::path::PathBuf {
    let home = match std::env::var("DSH_HOME") {
        Ok(value) if !value.is_empty() => value,
        _ => {
            let user = std::env::var("USERPROFILE")
                .or_else(|_| std::env::var("HOME"))
                .unwrap_or_default();
            format!("{user}/.dsh")
        }
    };
    Path::new(&home).join("library")
}

/// The key this installation seals with, or an error naming what is missing. Nothing is created
/// here: a second implementation of "make the key if there is none" is a second way to lose one.
///
/// The parsing lives in `parse_key_file` and `key_from`; this function is only the file reads, so a
/// caller with the bytes already in hand never reaches it.
#[cfg(not(target_arch = "wasm32"))]
pub fn load_key(library_dir: &Path) -> Result<[u8; 32], String> {
    let path = library_dir.join(".library.key");
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) => {
            return Err(format!(
                "no key file at {} ({e}); the JS side creates it on first use",
                path.display()
            ))
        }
    };
    let record = parse_key_file(&text).map_err(|e| format!("not a key file ({}): {e}", path.display()))?;
    // A v1 record is the key, so nothing is read for it beyond the key file itself.
    let master = if needs_secret(&record) { master_secret(library_dir)? } else { Vec::new() };
    key_from(&record, &master)
}

/// On wasm there is no library directory to look in, and no file to point one at. The host reads
/// its own `.library.key` and calls `parse_key_file` + `key_from`; this exists so a caller compiled
/// for both shapes still links, and says that rather than reporting an unsupported operation.
#[cfg(target_arch = "wasm32")]
pub fn load_key(_library_dir: &Path) -> Result<[u8; 32], String> {
    Err("this build has no filesystem: read .library.key yourself and call parse_key_file + key_from"
        .to_string())
}

/// One of the two envelope shapes.
#[derive(Debug)]
pub enum Envelope {
    /// v2: the parsed JSON header, then the ciphertext.
    Binary(Json, Vec<u8>),
    /// v1: the whole JSON document, whose `sealed` record carries the ciphertext as hex.
    Json(Json),
}

pub fn read_bundle(raw: &[u8]) -> Result<Envelope, String> {
    if raw.len() >= 8 && &raw[0..4] == KPB_MAGIC {
        if raw[4] != 2 {
            return Err(format!("not a bundle (unknown envelope version {})", raw[4]));
        }
        let header_len = u16::from_le_bytes([raw[6], raw[7]]) as usize;
        if raw.len() < 8 + header_len {
            return Err("not a bundle (the header runs past the end of the file)".to_string());
        }
        let text = std::str::from_utf8(&raw[8..8 + header_len])
            .map_err(|_| "not a bundle (the header is not UTF-8)".to_string())?;
        let header = json::parse(text).map_err(|_| "not a bundle (the header is not JSON)".to_string())?;
        return Ok(Envelope::Binary(header, raw[8 + header_len..].to_vec()));
    }
    let text = std::str::from_utf8(raw).map_err(|_| "not a bundle (the file is not the kohane-bundle envelope)".to_string())?;
    let envelope = json::parse(text).map_err(|_| "not a bundle (the file is not the kohane-bundle envelope)".to_string())?;
    if as_str(envelope.get("format").unwrap_or(&Json::Null)) != Some("kohane-bundle") {
        return Err("not a bundle (missing the kohane-bundle marker)".to_string());
    }
    let sealed = envelope.get("sealed").cloned().unwrap_or(Json::Null);
    if as_num(sealed.get("sens").unwrap_or(&Json::Null)) != Some(1.0) {
        return Err("the bundle carries no sealed payload - it was not made by KID".to_string());
    }
    Ok(Envelope::Json(envelope))
}

/// Decrypt the payload and hand back its JSON. Every failure along the way gets the same sentence:
/// a wrong key, a wrong iv and an edited payload are the same event to the person holding the file,
/// and saying which one it was would say something about the key.
pub fn open_payload(key: &[u8; 32], envelope: &Envelope) -> Result<Json, String> {
    let refuse = || "the payload is sealed with another installation's key (or was altered) and cannot be opened here".to_string();
    let (iv_text, tag_text, ct) = match envelope {
        Envelope::Binary(header, ct) => {
            let iv = header.get("iv").and_then(as_str).unwrap_or("").to_string();
            let tag = header.get("tag").and_then(as_str).unwrap_or("").to_string();
            (iv, tag, ct.clone())
        }
        Envelope::Json(doc) => {
            let sealed = doc.get("sealed").cloned().unwrap_or(Json::Null);
            let iv = sealed.get("iv").and_then(as_str).unwrap_or("").to_string();
            let tag = sealed.get("tag").and_then(as_str).unwrap_or("").to_string();
            let ct_text = sealed.get("ct").and_then(as_str).unwrap_or("");
            (iv, tag, hex_decode(ct_text).map_err(|_| refuse())?)
        }
    };
    let iv_bytes = hex_decode(&iv_text).map_err(|_| refuse())?;
    let tag_bytes = hex_decode(&tag_text).map_err(|_| refuse())?;
    if iv_bytes.len() != 12 || tag_bytes.len() != 16 {
        return Err(refuse());
    }
    let iv: [u8; 12] = iv_bytes.try_into().expect("length checked");
    let tag: [u8; 16] = tag_bytes.try_into().expect("length checked");
    let plain = gcm_decrypt(key, &iv, &ct, &tag).map_err(|_| refuse())?;
    let text = String::from_utf8(plain).map_err(|_| refuse())?;
    json::parse(&text).map_err(|e| format!("the sealed payload is not JSON: {e}"))
}

/// The bundle manifest, or the sentence that says the payload was not one.
pub fn manifest(payload: &Json) -> Result<&Json, String> {
    let bundle = payload.get("bundle").ok_or_else(|| "the sealed payload is not a bundle manifest (bundle + capabilities expected)".to_string())?;
    match bundle.get("capabilities") {
        Some(Json::Arr(_)) => Ok(bundle),
        _ => Err("the sealed payload is not a bundle manifest (bundle + capabilities expected)".to_string()),
    }
}

pub fn kind_window(bundle: &Json) -> (&'static str, f64, f64) {
    if as_str(bundle.get("kind").unwrap_or(&Json::Null)) == Some("piece") {
        ("piece", 0.20, 0.40)
    } else {
        ("assets", 0.08, 0.20)
    }
}

pub fn pct_label(v: f64) -> String {
    format!("{}%", crate::peaks::js_round(v * 100.0) as i64)
}

pub fn bundle_text(bundle: &Json, field: &str, default: &str) -> String {
    as_str(bundle.get(field).unwrap_or(&Json::Null)).unwrap_or(default).to_string()
}

pub fn bundle_number(bundle: &Json, field: &str) -> Option<f64> {
    as_num(bundle.get(field).unwrap_or(&Json::Null))
}

pub fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Standard base64 with padding, because that is what JSON.stringify of a Buffer produces on the
/// other side and the payload's JSON is what the tag covers.
pub fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(ALPHABET[((triple >> 18) & 0x3f) as usize] as char);
        out.push(ALPHABET[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 { ALPHABET[((triple >> 6) & 0x3f) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { ALPHABET[(triple & 0x3f) as usize] as char } else { '=' });
    }
    out
}

pub const BUILD_HINT: &str =
    "sealed by kohane-index-desuno for this installation - open with library_format op=kpb-install";

/// Seal a payload into the v2 binary envelope and hand back the whole file.
///
/// The header's key order is the writer's on purpose: the JS side compares the payload it
/// re-serialises, not the header, but a header that round-trips through JSON.parse and back would
/// change order anyway - so the order here is what a reader sees, and it matches what node writes.
pub fn seal_file(key: &[u8; 32], payload_text: &str, hint: &str) -> Result<Vec<u8>, String> {
    let iv = crate::rng::iv()?;
    let (ct, tag) = crate::aes::gcm_encrypt(key, &iv, payload_text.as_bytes());
    let header = Json::obj(vec![
        ("format", Json::str("kohane-bundle")),
        ("version", Json::int(2)),
        ("sens", Json::int(1)),
        ("hint", Json::str(hint)),
        ("iv", Json::str(hex_of(&iv))),
        ("tag", Json::str(hex_of(&tag))),
        ("plainBytes", Json::int(payload_text.len() as i64)),
    ]);
    let head = header.render();
    if head.len() > u16::MAX as usize {
        return Err("the bundle header is too long to describe in this envelope".to_string());
    }
    let mut out = Vec::with_capacity(8 + head.len() + ct.len());
    out.extend_from_slice(KPB_MAGIC);
    out.push(2);
    out.push(0);
    out.extend_from_slice(&(head.len() as u16).to_le_bytes());
    out.extend_from_slice(head.as_bytes());
    out.extend_from_slice(&ct);
    Ok(out)
}

/// One media file's self-proof.
pub struct MediaCheck {
    pub kind: String,
    pub name: String,
    pub pass: bool,
    pub detail: String,
}

/// Replay a score and report the frames it produced. The part-selection rule lives in
/// kbs::replay_kbs now rather than here, because the bundle's proof and op=kbs have to choose the
/// same part for the same score by running the same code - two copies would drift and only one of
/// them would be noticed. The rate is pinned to 22050 because a bundle's self-proof replays at one
/// rate whatever the score itself declares.
fn replay_frames(bytes: &[u8]) -> Result<(u64, usize, Option<String>), String> {
    let score = crate::parsers::kbmedia::read_kbs(bytes)?;
    let out = crate::kbs::replay_kbs(&score, 22050)?;
    Ok((out.rendered.frames as u64, out.total_notes, out.part))
}

struct KblSummary {
    tests: usize,
    refusal: usize,
    poem: usize,
    intent: usize,
}

/// Parse a Lycoris test library (the .kbl media of a bundle) and prove each test is a complete,
/// judgeable item: a refusal needs both its expect and opposite markers, a poem needs 5,7,5 and a
/// word, an intent test needs only its prop and prompt. This mirrors the JS reader in
/// deps/decoders/kb-lycoris.mjs rule for rule; both run alone, with no HMYR runtime or HIREN
/// checkout, because a bundle's self-proof has to hold wherever the bundle is opened.
fn read_kbl(bytes: &[u8]) -> Result<KblSummary, String> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "not a kohane Lycoris library (the bytes are not UTF-8 text)".to_string())?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut tests: Vec<i64> = Vec::new();
    let mut refusal = 0usize;
    let mut poem = 0usize;
    let mut intent = 0usize;
    let mut seen: Vec<i64> = Vec::new();
    let mut started = false;
    let mut no: i64 = 0;
    let mut prop = String::new();
    let mut prompt = String::new();
    let mut expect = String::new();
    let mut opposite = String::new();
    let mut word = String::new();
    for (index, raw) in text.split('\n').enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let at = |what: &str| format!("line {}: {what}", index + 1);
        if let Some(rest) = line.strip_prefix('@') {
            if started {
                return Err(at(&format!("test {no} is missing end before @{rest}")));
            }
            if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
                return Err(at(&format!("@{rest} is not a positive test number")));
            }
            let n: i64 = rest
                .parse()
                .map_err(|_| at(&format!("@{rest} is not a positive test number")))?;
            if n <= 0 {
                return Err(at(&format!("@{rest} is not a positive test number")));
            }
            if seen.contains(&n) {
                return Err(at(&format!("test {n} appears twice")));
            }
            no = n;
            started = true;
            prop.clear();
            prompt.clear();
            expect.clear();
            opposite.clear();
            word.clear();
        } else if line == "end" {
            if !started {
                return Err(at("end without @number"));
            }
            if prompt.is_empty() {
                return Err(at(&format!("test {no} has no prompt")));
            }
            if !matches!(prop.as_str(), "拒" | "句" | "意") {
                return Err(at(&format!("test {no} has an unknown prop \"{prop}\"")));
            }
            if prop == "拒" && (expect.is_empty() || opposite.is_empty()) {
                return Err(at(&format!("test {no} is a refusal without expect and opposite")));
            }
            if prop == "句" && (expect != "5,7,5" || word.is_empty()) {
                return Err(at(&format!("test {no} is a poem without a 5,7,5 expect and a word")));
            }
            tests.push(no);
            seen.push(no);
            match prop.as_str() {
                "拒" => refusal += 1,
                "句" => poem += 1,
                _ => intent += 1,
            }
            started = false;
        } else if let Some(v) = line.strip_prefix("prop=") {
            prop = v.to_string();
        } else if let Some(v) = line.strip_prefix("prompt=") {
            prompt = v.to_string();
        } else if let Some(v) = line.strip_prefix("expect=") {
            expect = v.to_string();
        } else if let Some(v) = line.strip_prefix("opposite=") {
            opposite = v.to_string();
        } else if let Some(v) = line.strip_prefix("word=") {
            word = v.to_string();
        }
    }
    if started {
        return Err(format!("test {no} is missing end"));
    }
    if tests.is_empty() {
        return Err("the Lycoris library has no tests".to_string());
    }
    Ok(KblSummary { tests: tests.len(), refusal, poem, intent })
}

/// The bundle's media, proved from inside the seal: a score replays, an envelope covers its frames,
/// a view declares lanes, a bank carries presets and samples, a mix has tracks to apply, and the
/// audio's own header describes a stream. A bundle whose media fails this is not installed.
pub fn check_bundle_media(payload: &Json) -> (Vec<MediaCheck>, bool) {
    let files: Vec<Json> = match payload.get("media").and_then(|m| m.get("files")) {
        Some(Json::Arr(items)) => items.clone(),
        _ => return (Vec::new(), true),
    };
    let mut checks = Vec::with_capacity(files.len());
    for file in files {
        let kind = as_str(file.get("kind").unwrap_or(&Json::Null)).unwrap_or("").to_string();
        let name = as_str(file.get("name").unwrap_or(&Json::Null)).unwrap_or("").to_string();
        let encoded = as_str(file.get("base64").unwrap_or(&Json::Null)).unwrap_or("");
        let bytes = match base64_decode(encoded) {
            Ok(b) => b,
            Err(e) => {
                checks.push(MediaCheck { kind, name, pass: false, detail: e });
                continue;
            }
        };
        let verdict = match kind.as_str() {
            "kbs" => match replay_frames(&bytes) {
                Ok((frames, total, part)) => {
                    let where_ = match &part {
                        Some(p) => format!("part \"{p}\""),
                        None => "the whole list".to_string(),
                    };
                    let pass = frames > 0 && total > 0;
                    MediaCheck { kind, name, pass, detail: format!("{total} notes ({where_}) replayed into {frames} frames") }
                }
                Err(e) => MediaCheck { kind, name, pass: false, detail: e },
            },
            "kbw" => match crate::parsers::kbmedia::read_kbw(&bytes) {
                Ok(env) => {
                    let frames = as_num(env.get("frames").unwrap_or(&Json::Null)).unwrap_or(0.0);
                    let bucket_size = as_num(env.get("bucketSize").unwrap_or(&Json::Null)).unwrap_or(0.0);
                    let coverage = as_num(env.get("coverage").unwrap_or(&Json::Null)).unwrap_or(0.0);
                    let count = match env.get("buckets") {
                        Some(Json::Arr(items)) => items.len(),
                        _ => 0,
                    };
                    let pass = count > 0 && coverage >= frames - bucket_size;
                    MediaCheck {
                        kind,
                        name,
                        pass,
                        detail: format!("{count} buckets over {frames} frames (coverage {coverage})"),
                    }
                }
                Err(e) => MediaCheck { kind, name, pass: false, detail: e },
            },
            "kbv" => match crate::parsers::kbmedia::read_kbv(&bytes) {
                Ok(view) => {
                    let lanes = as_num(view.get("lanes").unwrap_or(&Json::Null)).unwrap_or(0.0);
                    let palette = match view.get("palette") {
                        Some(Json::Arr(items)) => items.len(),
                        _ => 0,
                    };
                    let pass = lanes >= 1.0 && palette > 0;
                    MediaCheck { kind, name, pass, detail: format!("{lanes} lanes, {palette} palette entries") }
                }
                Err(e) => MediaCheck { kind, name, pass: false, detail: e },
            },
            "kbb" => match crate::kbb::read_kbb(&bytes) {
                Ok(bank) => {
                    let summary = crate::kbb::kbb_summary(&bank);
                    let count = |key: &str| summary.get(key).and_then(as_num).unwrap_or(0.0) as i64;
                    let (presets, zones, samples) = (count("presets"), count("zones"), count("samples"));
                    let pass = presets > 0 && samples > 0;
                    MediaCheck {
                        kind,
                        name,
                        pass,
                        detail: format!("{presets} preset(s), {zones} zone(s), {samples} sample payload(s)"),
                    }
                }
                Err(e) => MediaCheck { kind, name, pass: false, detail: e },
            },
            "kbm" => match crate::parsers::kbmedia::read_kbm(&bytes) {
                Ok(doc) => {
                    let tracks = match doc.get("tracks") {
                        Some(Json::Arr(items)) => items.len(),
                        _ => 0,
                    };
                    let buses = match doc.get("buses") {
                        Some(Json::Arr(items)) => items.len(),
                        _ => 0,
                    };
                    let gain = doc
                        .get("master")
                        .and_then(|m| m.get("gain"))
                        .and_then(as_num)
                        .unwrap_or(1.0);
                    MediaCheck { kind, name, pass: tracks > 0, detail: format!("{tracks} track(s) over {buses} bus(es), master gain {gain}") }
                }
                Err(e) => MediaCheck { kind, name, pass: false, detail: e },
            },
            "kba" => match crate::kba::kba_stats(&bytes) {
                Ok(stats) => {
                    let pass = stats.frames > 0
                        && stats.sample_rate > 0
                        && ["raw", "lossless", "adpcm"].contains(&stats.tier.as_str());
                    MediaCheck {
                        kind,
                        name,
                        pass,
                        detail: format!(
                            "{} tier, {} frames, {} Hz, {} channel(s)",
                            stats.tier, stats.frames, stats.sample_rate, stats.channels
                        ),
                    }
                }
                Err(e) => MediaCheck { kind, name, pass: false, detail: e },
            },
            "kbl" => match read_kbl(&bytes) {
                Ok(summary) => MediaCheck {
                    kind,
                    name,
                    pass: true,
                    detail: format!(
                        "{} test(s): {} refusal, {} poem, {} intent",
                        summary.tests, summary.refusal, summary.poem, summary.intent
                    ),
                },
                Err(e) => MediaCheck { kind, name, pass: false, detail: e },
            },
            other => MediaCheck {
                kind: other.to_string(),
                name,
                pass: false,
                detail: "unknown media kind in the bundle".to_string(),
            },
        };
        checks.push(verdict);
    }
    let ok = checks.iter().all(|c| c.pass);
    (checks, ok)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_decodes_with_and_without_padding() {
        assert_eq!(base64_decode("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(base64_decode("aGVsbG8").unwrap(), b"hello");
        assert_eq!(base64_decode("aGVs\nbG8=").unwrap(), b"hello");
        assert_eq!(base64_decode("").unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn a_file_that_is_not_an_envelope_is_refused_with_its_own_sentence() {
        assert_eq!(
            read_bundle(b"nope").unwrap_err(),
            "not a bundle (the file is not the kohane-bundle envelope)"
        );
        assert_eq!(
            read_bundle(br#"{"format":"other"}"#).unwrap_err(),
            "not a bundle (missing the kohane-bundle marker)"
        );
        assert_eq!(
            read_bundle(br#"{"format":"kohane-bundle"}"#).unwrap_err(),
            "the bundle carries no sealed payload - it was not made by KID"
        );
    }

    #[test]
    fn a_truncated_binary_envelope_says_the_header_ran_off_the_end() {
        let mut raw = Vec::new();
        raw.extend_from_slice(KPB_MAGIC);
        raw.push(2);
        raw.push(0);
        raw.extend_from_slice(&64u16.to_le_bytes()); // claims a 64-byte header
        raw.extend_from_slice(b"{}");
        assert_eq!(
            read_bundle(&raw).unwrap_err(),
            "not a bundle (the header runs past the end of the file)"
        );
    }

    #[test]
    fn the_window_comes_from_the_bundles_own_kind() {
        let piece = json::parse(r#"{"kind":"piece"}"#).unwrap();
        assert_eq!(kind_window(&piece), ("piece", 0.20, 0.40));
        let assets = json::parse(r#"{"name":"x"}"#).unwrap();
        assert_eq!(kind_window(&assets), ("assets", 0.08, 0.20));
    }

    #[test]
    fn the_percentage_label_rounds_like_the_js_side() {
        assert_eq!(pct_label(0.08), "8%");
        assert_eq!(pct_label(0.20), "20%");
        assert_eq!(pct_label(0.40), "40%");
    }

    const SALT_HEX: &str = "00112233445566778899aabbccddeeff";
    const KEY32_HEX: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const MASTER: &[u8] = b"a master secret";

    #[test]
    fn a_legacy_key_file_is_the_key_and_ignores_the_master() {
        let record = parse_key_file(KEY32_HEX).expect("a v1 key file");
        assert!(!needs_secret(&record), "a v1 record is the key, so nothing is stretched for it");
        let from_nothing = key_from(&record, &[]).expect("a v1 record needs no master");
        let from_anything = key_from(&record, b"whatever the caller had").expect("the master is ignored");
        assert_eq!(from_nothing, from_anything);
        assert_eq!(from_nothing[0], 0x00);
        assert_eq!(from_nothing[15], 0xff);
    }

    #[test]
    fn a_v2_record_stretches_the_master_through_the_namespace_it_names() {
        let text = format!(r#"{{"v":2,"salt":"{SALT_HEX}","info":"{KEY_INFO}"}}"#);
        let record = parse_key_file(&text).expect("a v2 record");
        assert!(needs_secret(&record));

        let got = key_from(&record, MASTER).expect("a key");
        let salt = hex_decode(SALT_HEX).expect("the salt is hex");
        let expected: [u8; 32] = hkdf_sha256(MASTER, &salt, KEY_INFO.as_bytes(), 32)
            .try_into()
            .expect("32 bytes were requested");
        assert_eq!(got, expected);
    }

    #[test]
    fn a_v2_record_written_before_the_rename_falls_back_to_the_legacy_namespace() {
        let without = format!(r#"{{"v":2,"salt":"{SALT_HEX}"}}"#);
        let legacy = format!(r#"{{"v":2,"salt":"{SALT_HEX}","info":"{KEY_INFO_LEGACY}"}}"#);
        let current = format!(r#"{{"v":2,"salt":"{SALT_HEX}","info":"{KEY_INFO}"}}"#);

        let stripped = key_from(&parse_key_file(&without).unwrap(), MASTER).unwrap();
        let named = key_from(&parse_key_file(&legacy).unwrap(), MASTER).unwrap();
        let newest = key_from(&parse_key_file(&current).unwrap(), MASTER).unwrap();

        assert_eq!(
            stripped, named,
            "a record with no info must stretch under the legacy namespace"
        );
        assert_ne!(
            stripped, newest,
            "and must not stretch under the current one, which would open nothing"
        );
    }

    #[test]
    fn a_key_file_that_is_neither_shape_is_refused_with_the_reason() {
        let not_json = parse_key_file("not a key at all").unwrap_err();
        assert!(not_json.starts_with("not JSON:"), "got {not_json}");
        assert_eq!(
            parse_key_file(r#"{"v":1}"#).unwrap_err(),
            "the v2 record is expected"
        );
        assert_eq!(parse_key_file(r#"{"v":2}"#).unwrap_err(), "it carries no salt");
    }

    #[test]
    fn a_bundle_sealed_with_the_key_a_file_describes_reopens_with_it() {
        let record = parse_key_file(KEY32_HEX).expect("a v1 key file");
        let key = key_from(&record, &[]).expect("a v1 record needs no master");

        let payload = r#"{"bundle":{"kind":"assets","capabilities":[]}}"#;
        let sealed = seal_file(&key, payload, BUILD_HINT).expect("the platform has randomness");

        let opened = open_payload(&key, &read_bundle(&sealed).expect("an envelope written just now"))
            .expect("the key that sealed it opens it");
        assert_eq!(opened.render(), payload);

        let other_hex = "ff".repeat(32);
        let other = key_from(&parse_key_file(&other_hex).unwrap(), &[]).unwrap();
        assert!(
            open_payload(&other, &read_bundle(&sealed).unwrap()).is_err(),
            "another installation's key must not open it"
        );
    }
}
