// Matroska / WebM, read natively.
//
// Ported from deps/decoders/matroska.mjs, sentence for sentence. A reader and its port that disagree
// about which element they landed on produce two different track lists from one file, and neither
// looks wrong on its own - so the rules travel with the code: values are reported in the unit the
// format means (a duration in seconds, a resolution in pixels), and every unrecognised element is
// stepped over by its own declared size. An EBML reader that guesses desynchronises and then reports
// invented tracks.
//
// Two deliberate differences from the JS side, both stated rather than hidden:
//
//   - nesting depth is capped at MAX_DEPTH. The JS reader recurses until the engine's stack gives out,
//     which is a limit nobody chose and an error that arrives as an exception; this one stops walking
//     deeper and says so through `truncatedDepth`, so a file that is absurdly nested reads as "there
//     was more and I did not go" instead of as a crash.
//   - an integer that runs past the end reads as 0 here and as NaN there, because a JS read past the
//     end of a Buffer is undefined and undefined becomes NaN through arithmetic. No file this reader
//     has met reaches that path; a cross-engine judge that wants to hold the two together should feed
//     one that does.
use crate::json::Json;

const MAX_DEPTH: usize = 64;
const DEFAULT_LIMIT: usize = 4 * 1024 * 1024;

const EBML: &[u8] = &[0x1a, 0x45, 0xdf, 0xa3];
const DOC_TYPE: &[u8] = &[0x42, 0x82];
const DOC_TYPE_VERSION: &[u8] = &[0x42, 0x87];
const SEGMENT: &[u8] = &[0x18, 0x53, 0x80, 0x67];
const INFO: &[u8] = &[0x15, 0x49, 0xa9, 0x66];
const TIMECODE_SCALE: &[u8] = &[0x2a, 0xd7, 0xb1];
const DURATION: &[u8] = &[0x44, 0x89];
const MUXING_APP: &[u8] = &[0x4d, 0x80];
const WRITING_APP: &[u8] = &[0x57, 0x41];
const TITLE: &[u8] = &[0x7b, 0xa9];
const TRACKS: &[u8] = &[0x16, 0x54, 0xae, 0x6b];
const TRACK_ENTRY: &[u8] = &[0xae];
const TRACK_NUMBER: &[u8] = &[0xd7];
const TRACK_TYPE: &[u8] = &[0x83];
const CODEC_ID: &[u8] = &[0x86];
const CODEC_NAME: &[u8] = &[0x25, 0x86, 0x88];
const DEFAULT_DURATION: &[u8] = &[0x23, 0xe3, 0x83];
const VIDEO: &[u8] = &[0xe0];
const PIXEL_WIDTH: &[u8] = &[0xb0];
const PIXEL_HEIGHT: &[u8] = &[0xba];
const AUDIO: &[u8] = &[0xe1];
const SAMPLING_FREQUENCY: &[u8] = &[0xb5];
const CHANNELS: &[u8] = &[0x9f];
const BIT_DEPTH: &[u8] = &[0x62, 0x64];
const LANGUAGE: &[u8] = &[0x22, 0xb5, 0x9c];
const NAME: &[u8] = &[0x53, 0x6e];

/// The element ids whose bodies contain other elements. A reader that visits only the top level sees
/// Info and Tracks and nothing inside them, which looks like an empty file rather than a bug.
fn is_master(id: &[u8]) -> bool {
    [EBML, SEGMENT, INFO, TRACKS, TRACK_ENTRY, VIDEO, AUDIO]
        .iter()
        .any(|m| *m == id)
}

/// The id as lowercase hex, which is how the dispatch below names things. Byte slices compare fine,
/// but a String key survives being pushed into an event list.
fn key(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

struct Vint {
    value: u64,
    length: usize,
    unknown: bool,
}

/// Read a variable-length integer: the length is coded in the leading zero bits of the first byte.
fn vint(buf: &[u8], at: usize, keep_marker: bool) -> Result<Vint, String> {
    if at >= buf.len() {
        return Err("ran off the end while reading a variable-length integer".to_string());
    }
    let first = buf[at];
    if first == 0 {
        return Err("a variable-length integer of length zero is not valid here".to_string());
    }
    let mut length = 1usize;
    let mut mask: u32 = 0x80;
    while mask != 0 && (first as u32 & mask) == 0 {
        length += 1;
        mask >>= 1;
    }
    if at + length > buf.len() {
        return Err("a variable-length integer runs past the end of the file".to_string());
    }
    let mut value: u64 = if keep_marker {
        first as u64
    } else {
        (first & (0xffu8 >> length)) as u64
    };
    for i in 1..length {
        value = value * 256 + buf[at + i] as u64;
    }
    let unknown = !keep_marker && value == (1u64 << (7 * length)) - 1;
    Ok(Vint { value, length, unknown })
}

fn uint(buf: &[u8], at: usize, length: usize) -> u64 {
    let mut value: u64 = 0;
    for i in 0..length {
        value = value * 256 + *buf.get(at + i).unwrap_or(&0) as u64;
    }
    value
}

fn float64(buf: &[u8], at: usize, length: usize) -> f64 {
    match length {
        4 if at + 4 <= buf.len() => {
            let mut b = [0u8; 4];
            b.copy_from_slice(&buf[at..at + 4]);
            f32::from_be_bytes(b) as f64
        }
        8 if at + 8 <= buf.len() => {
            let mut b = [0u8; 8];
            b.copy_from_slice(&buf[at..at + 8]);
            f64::from_be_bytes(b)
        }
        _ => f64::NAN,
    }
}

fn text(buf: &[u8], at: usize, length: usize) -> String {
    let end = at.saturating_add(length).min(buf.len());
    if at >= end {
        return String::new();
    }
    String::from_utf8_lossy(&buf[at..end])
        .trim_end_matches('\0')
        .to_string()
}

struct Event {
    id: String,
    body: usize,
    end: usize,
}

/// Walk the element tree, pushing one event per element before descending into a master. The order is
/// the JS reader's order, and it matters: a track's own fields arrive after its TrackEntry event, so
/// the pass below fills the track that is currently open.
fn walk(buf: &[u8], from: usize, to: usize, depth: usize, truncated: &mut bool, events: &mut Vec<Event>) {
    let mut at = from;
    while at < to {
        let id = match vint(buf, at, true) {
            Ok(v) => v,
            Err(_) => return,
        };
        let size = match vint(buf, at + id.length, false) {
            Ok(v) => v,
            Err(_) => return,
        };
        let body = at + id.length + size.length;
        let end = if size.unknown {
            to
        } else {
            body.saturating_add(size.value as usize).min(to).min(buf.len())
        };
        let id_key = key(&buf[at..(at + id.length).min(buf.len())]);
        events.push(Event { id: id_key.clone(), body, end });
        if is_master(&buf[at..(at + id.length).min(buf.len())]) && body < end {
            if depth >= MAX_DEPTH {
                *truncated = true;
            } else {
                walk(buf, body, end, depth + 1, truncated, events);
            }
        }
        at = if size.unknown { to } else { end };
    }
}

struct Track {
    number: Option<u64>,
    type_code: Option<u64>,
    codec: Option<String>,
    codec_name: Option<String>,
    name: Option<String>,
    width: Option<u64>,
    height: Option<u64>,
    sample_rate: Option<f64>,
    channels: Option<u64>,
    bits: Option<u64>,
}

fn track_type_name(code: Option<u64>) -> String {
    match code {
        Some(1) => "video".to_string(),
        Some(2) => "audio".to_string(),
        Some(3) => "complex".to_string(),
        Some(16) => "logo".to_string(),
        Some(17) => "subtitle".to_string(),
        Some(18) => "buttons".to_string(),
        Some(32) => "control".to_string(),
        Some(other) => format!("unknown({})", other),
        None => "unknown(undefined)".to_string(),
    }
}

pub fn read_matroska(buf: &[u8], limit: Option<usize>) -> Result<Json, String> {
    let limit = limit.unwrap_or(DEFAULT_LIMIT);
    let first = vint(buf, 0, true)?;
    if first.value != 0x1a45dfa3 {
        return Err("not an EBML stream (no EBML header)".to_string());
    }

    let mut truncated = false;
    let mut events = Vec::new();
    walk(buf, 0, buf.len().min(limit), 0, &mut truncated, &mut events);

    let mut doc_type: Option<String> = None;
    let mut doc_type_version: Option<u64> = None;
    let mut timecode_scale: Option<u64> = None;
    let mut duration_raw: Option<f64> = None;
    let mut muxing_app: Option<String> = None;
    let mut writing_app: Option<String> = None;
    let mut title: Option<String> = None;
    let mut tracks: Vec<Track> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    for ev in &events {
        let body = ev.body;
        let length = ev.end.saturating_sub(body);
        if seen.len() < 60 {
            seen.push(format!("{}@{}+{}", ev.id, body, length));
        }
        let id = ev.id.as_str();
        let matches = |want: &[u8]| key(want) == id;
        if matches(DOC_TYPE) {
            doc_type = Some(text(buf, body, length));
        } else if matches(DOC_TYPE_VERSION) {
            doc_type_version = Some(uint(buf, body, length));
        } else if matches(TIMECODE_SCALE) {
            timecode_scale = Some(uint(buf, body, length));
        } else if matches(DURATION) {
            duration_raw = Some(float64(buf, body, length));
        } else if matches(MUXING_APP) {
            muxing_app = Some(text(buf, body, length));
        } else if matches(WRITING_APP) {
            writing_app = Some(text(buf, body, length));
        } else if matches(TITLE) {
            title = Some(text(buf, body, length));
        } else if matches(TRACK_ENTRY) {
            tracks.push(Track {
                number: None,
                type_code: None,
                codec: None,
                codec_name: None,
                name: None,
                width: None,
                height: None,
                sample_rate: None,
                channels: None,
                bits: None,
            });
        } else if matches(TRACK_NUMBER) {
            if let Some(t) = tracks.last_mut() {
                t.number = Some(uint(buf, body, length));
            }
        } else if matches(TRACK_TYPE) {
            if let Some(t) = tracks.last_mut() {
                t.type_code = Some(uint(buf, body, length));
            }
        } else if matches(CODEC_ID) {
            if let Some(t) = tracks.last_mut() {
                t.codec = Some(text(buf, body, length));
            }
        } else if matches(CODEC_NAME) {
            if let Some(t) = tracks.last_mut() {
                if t.codec_name.is_none() {
                    t.codec_name = Some(text(buf, body, length));
                }
            }
        } else if matches(PIXEL_WIDTH) {
            if let Some(t) = tracks.last_mut() {
                t.width = Some(uint(buf, body, length));
            }
        } else if matches(PIXEL_HEIGHT) {
            if let Some(t) = tracks.last_mut() {
                t.height = Some(uint(buf, body, length));
            }
        } else if matches(SAMPLING_FREQUENCY) {
            if let Some(t) = tracks.last_mut() {
                t.sample_rate = Some(float64(buf, body, length));
            }
        } else if matches(CHANNELS) {
            if let Some(t) = tracks.last_mut() {
                t.channels = Some(uint(buf, body, length));
            }
        } else if matches(BIT_DEPTH) {
            if let Some(t) = tracks.last_mut() {
                t.bits = Some(uint(buf, body, length));
            }
        } else if matches(NAME) {
            if let Some(t) = tracks.last_mut() {
                if t.name.is_none() {
                    t.name = Some(text(buf, body, length));
                }
            }
        } else if matches(DEFAULT_DURATION) || matches(LANGUAGE) {
            // Known ids this reader does not report. They are named here so the next reader knows the
            // absence is a decision rather than an oversight.
        }
    }

    // The scale defaults to 1 ms in nanoseconds. Rounding to three decimals is the JS side's choice
    // and it travels: a duration that reads 2.5 there must read 2.5 here.
    let scale = timecode_scale.unwrap_or(1_000_000);
    let duration_sec = duration_raw.and_then(|raw| {
        if raw.is_finite() {
            Some(((raw * scale as f64 / 1e9) * 1000.0).round() / 1000.0)
        } else {
            None
        }
    });

    let mut track_json: Vec<Json> = Vec::new();
    for t in &tracks {
        let mut fields: Vec<(&str, Json)> = Vec::new();
        fields.push((
            "number",
            match t.number {
                Some(n) => Json::int(n as i64),
                None => Json::Null,
            },
        ));
        fields.push(("type", Json::str(track_type_name(t.type_code))));
        fields.push((
            "codec",
            match &t.codec {
                Some(c) => Json::str(c.clone()),
                None => Json::Null,
            },
        ));
        fields.push((
            "codecName",
            match &t.codec_name {
                Some(c) => Json::str(c.clone()),
                None => Json::Null,
            },
        ));
        fields.push((
            "name",
            match &t.name {
                Some(n) => Json::str(n.clone()),
                None => Json::Null,
            },
        ));
        if t.width.unwrap_or(0) != 0 || t.height.unwrap_or(0) != 0 {
            if let Some(w) = t.width {
                fields.push(("width", Json::int(w as i64)));
            }
            if let Some(h) = t.height {
                fields.push(("height", Json::int(h as i64)));
            }
        }
        if t.sample_rate.map(|r| r != 0.0).unwrap_or(false) || t.channels.unwrap_or(0) != 0 {
            if let Some(r) = t.sample_rate {
                fields.push(("sampleRate", Json::num(r)));
            }
            if let Some(c) = t.channels {
                fields.push(("channels", Json::int(c as i64)));
            }
            if let Some(b) = t.bits {
                fields.push(("bits", Json::int(b as i64)));
            }
        }
        track_json.push(Json::obj(fields));
    }

    let mut info: Vec<(&str, Json)> = Vec::new();
    if let Some(v) = timecode_scale {
        info.push(("timecodeScaleNs", Json::int(v as i64)));
    }
    if let Some(v) = duration_raw {
        info.push(("durationRaw", Json::num(v)));
    }
    if let Some(v) = duration_sec {
        info.push(("durationSec", Json::num(v)));
    }
    if let Some(v) = muxing_app {
        info.push(("muxingApp", Json::str(v)));
    }
    if let Some(v) = writing_app {
        info.push(("writingApp", Json::str(v)));
    }
    if let Some(v) = title {
        info.push(("title", Json::str(v)));
    }

    let mut out: Vec<(&str, Json)> = Vec::new();
    out.push(("container", Json::str("matroska")));
    out.push((
        "docType",
        match doc_type {
            Some(d) => Json::str(d),
            None => Json::Null,
        },
    ));
    out.push((
        "docTypeVersion",
        match doc_type_version {
            Some(v) => Json::int(v as i64),
            None => Json::Null,
        },
    ));
    out.push(("info", Json::obj(info)));
    out.push(("tracks", Json::arr(track_json)));
    out.push(("decoded", Json::Bool(false)));
    out.push(("seen", Json::arr(seen.into_iter().map(Json::str).collect())));
    out.push(("readBytes", Json::int(buf.len().min(limit) as i64)));
    out.push(("truncatedDepth", Json::Bool(truncated)));
    out.push((
        "pending",
        Json::str("frames are not decoded: this reports the container's own description of its tracks"),
    ));
    Ok(Json::obj(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A minimal EBML document: header, then a Segment holding Info with a duration and one audio
    /// track. Built by hand so the test carries its own evidence rather than depending on a file on
    /// this machine.
    fn fixture() -> Vec<u8> {
        fn el(id: &[u8], body: &[u8]) -> Vec<u8> {
            let mut out = id.to_vec();
            // Sizes here are small enough to write as a one-byte vint with the marker kept.
            out.push(0x80 | body.len() as u8);
            out.extend_from_slice(body);
            out
        }
        let doc_type = el(DOC_TYPE, b"webm");
        let version = el(DOC_TYPE_VERSION, &[4]);
        let scale = el(TIMECODE_SCALE, &[0x0f, 0x42, 0x40]); // 1,000,000
        // Duration is in TimecodeScale units, so 2500 ms is written as 2500.0 and the scale turns it
        // into 2.5 s. Writing 2.5 here instead reads as 2.5 ms - which is what this fixture did first,
        // and the round to three decimals made it visible as 0.003 rather than silently close.
        let duration = el(DURATION, &2500.0f64.to_be_bytes());
        let info = el(INFO, &[scale, duration].concat());
        let track_number = el(TRACK_NUMBER, &[1]);
        let track_type = el(TRACK_TYPE, &[2]);
        let codec = el(CODEC_ID, b"A_OPUS");
        let audio = el(AUDIO, &[el(SAMPLING_FREQUENCY, &48000.0f64.to_be_bytes()), el(CHANNELS, &[2])].concat());
        let entry = el(TRACK_ENTRY, &[track_number, track_type, codec, audio].concat());
        let tracks = el(TRACKS, &entry);
        let segment = el(SEGMENT, &[info, tracks].concat());
        let header = el(EBML, &[doc_type, version].concat());
        [header, segment].concat()
    }

    #[test]
    fn a_webm_answers_with_its_doc_type_and_its_one_audio_track() {
        let out = read_matroska(&fixture(), None).expect("the fixture is a valid EBML stream");
        let json = out.render();
        assert!(json.contains("\"docType\":\"webm\""), "docType: {json}");
        assert!(json.contains("\"durationSec\":2.5"), "duration: {json}");
        assert!(json.contains("\"codec\":\"A_OPUS\""), "codec: {json}");
        assert!(json.contains("\"type\":\"audio\""), "type: {json}");
        assert!(json.contains("\"sampleRate\":48000"), "rate: {json}");
        assert!(json.contains("\"channels\":2"), "channels: {json}");
        assert!(json.contains("\"decoded\":false"), "decoded: {json}");
    }

    #[test]
    fn a_file_that_is_not_ebml_is_refused_by_name() {
        let err = read_matroska(b"RIFF....WAVE", None).unwrap_err();
        assert_eq!(err, "not an EBML stream (no EBML header)");
    }

    #[test]
    fn an_empty_buffer_is_refused_rather_than_read_as_zero_tracks() {
        let err = read_matroska(&[], None).unwrap_err();
        assert!(err.contains("ran off the end"), "{err}");
    }

    #[test]
    fn a_master_element_whose_body_is_tiny_does_not_recurse() {
        // EBML header with a declared size of zero: the event is recorded, nothing is descended into.
        let buf = vec![0x1a, 0x45, 0xdf, 0xa3, 0x80];
        let out = read_matroska(&buf, None).expect("header only");
        let json = out.render();
        assert!(json.contains("\"tracks\":[]"), "{json}");
    }
}
