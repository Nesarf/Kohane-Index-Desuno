// MP4 / ISO base media files, read natively.
//
// Ported from deps/decoders/isobmff.mjs, sentence for sentence, for the same reason matroska was: a
// reader and its port that disagree about which box they landed on report two different track lists
// from one file and neither looks wrong on its own. The rules travel with the code - values in the
// unit the format means (seconds, pixels), and every box stepped over by its own declared size, so a
// box walker that loses the thread stops rather than inventing tracks.
//
// The JS reader defines an `inTrack()` helper that nothing calls; it is not ported, because a port
// that carries dead code forward makes it look load-bearing in two languages instead of one.
//
// Stated difference from the JS side: nesting depth is capped at MAX_DEPTH and reported through
// `truncatedDepth`. The JS reader recurses until the engine stack gives out, which is a limit nobody
// chose and arrives as an exception rather than a field.
use crate::json::Json;

const MAX_DEPTH: usize = 64;
const DEFAULT_LIMIT: usize = 8 * 1024 * 1024;

const CONTAINERS: [&[u8; 4]; 8] = [b"moov", b"trak", b"mdia", b"minf", b"stbl", b"edts", b"udta", b"mvex"];

fn is_container(ty: &[u8; 4]) -> bool {
    CONTAINERS.iter().any(|c| *c == ty)
}

fn handler_name(code: &str) -> Option<&'static str> {
    match code {
        "vide" => Some("video"),
        "soun" => Some("audio"),
        "text" => Some("text"),
        "sbtl" => Some("subtitle"),
        "meta" => Some("metadata"),
        "tmcd" => Some("timecode"),
        _ => None,
    }
}

/// Four bytes as latin1, which is exactly byte-to-codepoint. from_utf8_lossy would replace anything
/// above 0x7f with a replacement character, and a codec four-character code may contain those.
fn fourcc(buf: &[u8], at: usize) -> String {
    let mut s = String::with_capacity(4);
    for i in 0..4 {
        s.push(*buf.get(at + i).unwrap_or(&0) as char);
    }
    s
}

fn u16_be(buf: &[u8], at: usize) -> u16 {
    let mut b = [0u8; 2];
    for i in 0..2 {
        b[i] = *buf.get(at + i).unwrap_or(&0);
    }
    u16::from_be_bytes(b)
}

fn u32_be(buf: &[u8], at: usize) -> u32 {
    let mut b = [0u8; 4];
    for i in 0..4 {
        b[i] = *buf.get(at + i).unwrap_or(&0);
    }
    u32::from_be_bytes(b)
}

fn u64_be(buf: &[u8], at: usize) -> u64 {
    let mut b = [0u8; 8];
    for i in 0..8 {
        b[i] = *buf.get(at + i).unwrap_or(&0);
    }
    u64::from_be_bytes(b)
}

struct IsoBox {
    ty: [u8; 4],
    body: usize,
    end: usize,
}

fn read_boxes(buf: &[u8], from: usize, to: usize, depth: usize, truncated: &mut bool, events: &mut Vec<IsoBox>) {
    let mut at = from;
    while at.saturating_add(8) <= to {
        let size32 = u32_be(buf, at);
        let mut ty = [0u8; 4];
        for i in 0..4 {
            ty[i] = *buf.get(at + 4 + i).unwrap_or(&0);
        }
        let mut header = 8usize;
        let mut size = size32 as u64;
        if size32 == 1 {
            if at + 16 > to {
                return;
            }
            size = u64_be(buf, at + 8);
            header = 16;
        } else if size32 == 0 {
            size = (to - at) as u64; // "to the end of the file"
        }
        let size_usize = match usize::try_from(size) {
            Ok(v) => v,
            Err(_) => return,
        };
        let box_end = match at.checked_add(size_usize) {
            Some(v) if size_usize >= header && v <= to => v,
            _ => return, // malformed: stop rather than invent boxes
        };
        events.push(IsoBox { ty, body: at + header, end: box_end });
        if is_container(&ty) {
            if depth >= MAX_DEPTH {
                *truncated = true;
            } else {
                read_boxes(buf, at + header, box_end, depth + 1, truncated, events);
            }
        }
        at = box_end;
    }
}

#[derive(Default)]
struct IsoTrack {
    id: Option<u32>,
    handler: Option<String>,
    handler_code: Option<String>,
    codec: Option<String>,
    timescale: Option<u32>,
    duration_raw: Option<u64>,
    width: Option<f64>,
    height: Option<f64>,
    channels: Option<u16>,
    bits_per_sample: Option<u16>,
    sample_rate: Option<f64>,
}

fn seconds(raw: u64, timescale: u32) -> f64 {
    ((raw as f64 / timescale as f64) * 1000.0).round() / 1000.0
}

pub fn read_isobmff(buf: &[u8], limit: Option<usize>) -> Result<Json, String> {
    let limit = limit.unwrap_or(DEFAULT_LIMIT);
    if buf.len() < 8 {
        return Err("not an ISO base media file (too short for a box header)".to_string());
    }

    let mut truncated = false;
    let mut events = Vec::new();
    read_boxes(buf, 0, buf.len().min(limit), 0, &mut truncated, &mut events);

    let mut brands: Vec<Json> = Vec::new();
    let mut timescale: Option<u32> = None;
    let mut duration_raw: Option<u64> = None;
    let mut tracks: Vec<IsoTrack> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    for ev in &events {
        if seen.len() < 80 {
            seen.push(fourcc(&ev.ty, 0));
        }
        let body = ev.body;
        let end = ev.end;
        let length = end.saturating_sub(body);
        if &ev.ty == b"ftyp" {
            let major = fourcc(buf, body);
            let minor = u32_be(buf, body + 4);
            brands.push(Json::obj(vec![("major", Json::str(major)), ("minor", Json::int(minor as i64))]));
            let mut p = body + 8;
            while p + 4 <= end {
                brands.push(Json::str(fourcc(buf, p)));
                p += 4;
            }
        } else if &ev.ty == b"mvhd" {
            let version = *buf.get(body).unwrap_or(&0);
            if version == 0 {
                timescale = Some(u32_be(buf, body + 12));
                duration_raw = Some(u32_be(buf, body + 16) as u64);
            } else {
                timescale = Some(u32_be(buf, body + 20));
                duration_raw = Some(u64_be(buf, body + 24));
            }
        } else if &ev.ty == b"trak" {
            tracks.push(IsoTrack::default());
        } else if &ev.ty == b"tkhd" {
            let version = *buf.get(body).unwrap_or(&0);
            let Some(t) = tracks.last_mut() else { continue };
            t.id = Some(if version == 0 { u32_be(buf, body + 12) } else { u32_be(buf, body + 20) });
            // width and height are 16.16 fixed-point at the end of the box
            if end >= 8 {
                let width_at = end - 8;
                if width_at > body {
                    let width = u32_be(buf, width_at) as f64 / 65536.0;
                    let height = u32_be(buf, width_at + 4) as f64 / 65536.0;
                    if width != 0.0 || height != 0.0 {
                        t.width = Some(width);
                        t.height = Some(height);
                    }
                }
            }
        } else if &ev.ty == b"mdhd" {
            let version = *buf.get(body).unwrap_or(&0);
            let Some(t) = tracks.last_mut() else { continue };
            if version == 0 {
                t.timescale = Some(u32_be(buf, body + 12));
                t.duration_raw = Some(u32_be(buf, body + 16) as u64);
            } else {
                t.timescale = Some(u32_be(buf, body + 20));
                t.duration_raw = Some(u64_be(buf, body + 24));
            }
        } else if &ev.ty == b"hdlr" {
            let Some(t) = tracks.last_mut() else { continue };
            let code = fourcc(buf, body + 8);
            t.handler = Some(handler_name(&code).map(|s| s.to_string()).unwrap_or_else(|| code.clone()));
            t.handler_code = Some(code);
        } else if &ev.ty == b"stsd" {
            let Some(t) = tracks.last_mut() else { continue };
            if length < 16 {
                continue;
            }
            t.codec = Some(fourcc(buf, body + 12));
            // In stsd the entry begins at body+8, so an audio sample entry's channel count sits at
            // body+32, its sample size at body+34 and its 16.16 sample rate at body+40. Reading eight
            // bytes early lands on the entry's version/vendor fields and yields nonsense - which is
            // how the JS reader first managed to report a 48 kHz stream as 0 Hz.
            let handler = t.handler.as_deref();
            if handler == Some("audio") && length >= 44 {
                t.channels = Some(u16_be(buf, body + 32));
                t.bits_per_sample = Some(u16_be(buf, body + 34));
                t.sample_rate = Some(u32_be(buf, body + 40) as f64 / 65536.0);
            }
            if handler == Some("video") && length >= 36 {
                if t.width.unwrap_or(0.0) == 0.0 {
                    t.width = Some(u16_be(buf, body + 32) as f64);
                }
                if t.height.unwrap_or(0.0) == 0.0 {
                    t.height = Some(u16_be(buf, body + 34) as f64);
                }
            }
        }
    }

    let duration_sec = match (timescale, duration_raw) {
        (Some(ts), Some(raw)) if ts != 0 => Some(seconds(raw, ts)),
        _ => None,
    };

    let mut track_json: Vec<Json> = Vec::new();
    for t in &tracks {
        let mut f: Vec<(&str, Json)> = Vec::new();
        f.push((
            "id",
            match t.id {
                Some(v) => Json::int(v as i64),
                None => Json::Null,
            },
        ));
        f.push((
            "handler",
            match &t.handler {
                Some(v) => Json::str(v.clone()),
                None => Json::Null,
            },
        ));
        f.push((
            "codec",
            match &t.codec {
                Some(v) => Json::str(v.clone()),
                None => Json::Null,
            },
        ));
        f.push((
            "timescale",
            match t.timescale {
                Some(v) => Json::int(v as i64),
                None => Json::Null,
            },
        ));
        if let Some(w) = t.width {
            if w != 0.0 {
                f.push(("width", Json::num(w)));
            }
        }
        if let Some(h) = t.height {
            if h != 0.0 {
                f.push(("height", Json::num(h)));
            }
        }
        if let (Some(ts), Some(raw)) = (t.timescale, t.duration_raw) {
            if ts != 0 {
                f.push(("durationSec", Json::num(seconds(raw, ts))));
            }
        }
        if let Some(c) = &t.handler_code {
            f.push(("handlerCode", Json::str(c.clone())));
        }
        if let Some(c) = t.channels {
            f.push(("channels", Json::int(c as i64)));
        }
        if let Some(b) = t.bits_per_sample {
            f.push(("bitsPerSample", Json::int(b as i64)));
        }
        if let Some(r) = t.sample_rate {
            f.push(("sampleRate", Json::num(r)));
        }
        track_json.push(Json::obj(f));
    }

    // majorBrand is the first brand, read out of the brands list the walk already filled.
    let major_brand = match brands.first() {
        Some(Json::Obj(fields)) => fields
            .iter()
            .find(|(k, _)| k == "major")
            .map(|(_, v)| match v {
                Json::Str(s) => Json::str(s.clone()),
                other => other.clone(),
            })
            .unwrap_or(Json::Null),
        _ => Json::Null,
    };

    let mut out: Vec<(&str, Json)> = Vec::new();
    out.push(("container", Json::str("isobmff")));
    out.push(("brands", Json::arr(brands)));
    out.push((
        "timescale",
        match timescale {
            Some(v) => Json::int(v as i64),
            None => Json::Null,
        },
    ));
    out.push((
        "durationRaw",
        match duration_raw {
            Some(v) => Json::int(v as i64),
            None => Json::Null,
        },
    ));
    if let Some(d) = duration_sec {
        out.push(("durationSec", Json::num(d)));
    }
    out.push(("tracks", Json::arr(track_json)));
    out.push(("seen", Json::arr(seen.into_iter().map(Json::str).collect())));
    out.push(("decoded", Json::Bool(false)));
    out.push(("majorBrand", major_brand));
    out.push(("readBytes", Json::int(buf.len().min(limit) as i64)));
    out.push(("truncatedDepth", Json::Bool(truncated)));
    out.push((
        "pending",
        Json::str("samples are not decoded: this reports the file's own description of its tracks"),
    ));
    Ok(Json::obj(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A box with a one-byte size field, which is all the fixture needs: every body here is under
    /// 128 bytes, and a size of 1 would mean a 64-bit length instead.
    fn bx(ty: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&((body.len() + 8) as u32).to_be_bytes());
        out.extend_from_slice(ty);
        out.extend_from_slice(body);
        out
    }

    fn fixed16_16(v: f64) -> Vec<u8> {
        (((v * 65536.0).round()) as u32).to_be_bytes().to_vec()
    }

    /// mvhd version 0: creation 4, modification 4, timescale 4 at offset 12, duration 4 at 16.
    fn mvhd(timescale: u32, duration: u32) -> Vec<u8> {
        let mut body = vec![0u8];
        body.extend_from_slice(&[0, 0, 0]); // version + 3 flag bytes
        body.extend_from_slice(&[0u8; 8]); // creation, modification
        body.extend_from_slice(&timescale.to_be_bytes());
        body.extend_from_slice(&duration.to_be_bytes());
        body.extend_from_slice(&[0u8; 76]); // rate, volume, matrix, next id
        bx(b"mvhd", &body)
    }

    /// tkhd version 0: id at 12, then reserved, duration, reserved, layer/alt/volume/reserved, matrix,
    /// and width/height as 16.16 at the very end.
    fn tkhd(id: u32, width: f64, height: f64) -> Vec<u8> {
        let mut body = vec![0u8];
        body.extend_from_slice(&[0, 0, 0]);
        body.extend_from_slice(&[0u8; 8]); // creation, modification
        body.extend_from_slice(&id.to_be_bytes()); // offset 12
        body.extend_from_slice(&[0u8; 4]); // reserved
        body.extend_from_slice(&[0u8; 4]); // duration
        body.extend_from_slice(&[0u8; 8]); // reserved, layer, alternate group
        body.extend_from_slice(&[0u8; 4]); // volume, reserved
        body.extend_from_slice(&[0u8; 36]); // matrix
        body.extend_from_slice(&fixed16_16(width));
        body.extend_from_slice(&fixed16_16(height));
        bx(b"tkhd", &body)
    }

    fn mdhd(timescale: u32, duration: u32) -> Vec<u8> {
        let mut body = vec![0u8];
        body.extend_from_slice(&[0, 0, 0]);
        body.extend_from_slice(&[0u8; 8]);
        body.extend_from_slice(&timescale.to_be_bytes()); // offset 12
        body.extend_from_slice(&duration.to_be_bytes()); // offset 16
        body.extend_from_slice(&[0u8; 4]); // language, quality
        bx(b"mdhd", &body)
    }

    fn hdlr(code: &[u8; 4]) -> Vec<u8> {
        let mut body = vec![0u8; 8]; // version/flags, pre_defined
        body.extend_from_slice(code); // offset 8
        body.extend_from_slice(&[0u8; 12]); // reserved
        bx(b"hdlr", &body)
    }

    /// stsd: version/flags 4, entry count 4, then the sample entry whose fourcc sits at body+12. The
    /// entry layout is the format's, not this test's: after size and fourcc come 6 reserved bytes and
    /// a 2-byte data reference index, then version/revision/vendor, and only then channel count at
    /// entry+24 (body+32), sample size at entry+26 (body+34) and 16.16 rate at entry+32 (body+40).
    /// Leaving out the reserved and data-reference pair puts every one of those eight bytes early -
    /// which is the mistake the JS reader's own comment records, and this fixture made it again.
    fn stsd_audio(code: &[u8; 4], channels: u16, bits: u16, rate: f64) -> Vec<u8> {
        let mut body = vec![0u8; 8];
        let mut entry = vec![0u8; 8]; // entry size + fourcc
        entry[4..8].copy_from_slice(code);
        entry.extend_from_slice(&[0u8; 6]); // reserved
        entry.extend_from_slice(&[0u8; 2]); // data reference index
        entry.extend_from_slice(&[0u8; 8]); // version, revision, vendor
        entry.extend_from_slice(&channels.to_be_bytes()); // entry+24, body+32
        entry.extend_from_slice(&bits.to_be_bytes()); // entry+26, body+34
        entry.extend_from_slice(&[0u8; 4]); // pre_defined, reserved
        entry.extend_from_slice(&fixed16_16(rate)); // entry+32, body+40
        body.extend_from_slice(&entry);
        bx(b"stsd", &body)
    }

    fn fixture() -> Vec<u8> {
        let ftyp = bx(b"ftyp", b"isom\x00\x00\x02\x00isomiso2");
        let trak = bx(
            b"trak",
            &[
                tkhd(1, 0.0, 0.0),
                mdhd(48000, 144000),
                hdlr(b"soun"),
                bx(b"mdia", &[]),
                stsd_audio(b"mp4a", 2, 16, 48000.0),
            ]
            .concat(),
        );
        let moov = bx(b"moov", &[mvhd(1000, 3000), trak].concat());
        [ftyp, moov].concat()
    }

    #[test]
    fn an_mp4_answers_with_its_brand_rate_and_channels() {
        let out = read_isobmff(&fixture(), None).expect("the fixture is a valid box tree");
        let json = out.render();
        assert!(json.contains("\"majorBrand\":\"isom\""), "brand: {json}");
        assert!(json.contains("\"durationSec\":3"), "duration: {json}");
        assert!(json.contains("\"codec\":\"mp4a\""), "codec: {json}");
        assert!(json.contains("\"handler\":\"audio\""), "handler: {json}");
        assert!(json.contains("\"sampleRate\":48000"), "rate: {json}");
        assert!(json.contains("\"channels\":2"), "channels: {json}");
        assert!(json.contains("\"bitsPerSample\":16"), "bits: {json}");
        assert!(json.contains("\"durationSec\":3"), "track duration: {json}");
    }

    #[test]
    fn a_short_buffer_is_refused_rather_than_read_as_zero_boxes() {
        let err = read_isobmff(b"ftyp", None).unwrap_err();
        assert!(err.contains("too short"), "{err}");
    }

    #[test]
    fn a_malformed_box_stops_the_walk_instead_of_inventing_one() {
        // A box claiming 4,096 bytes inside a 16-byte buffer: the walk ends, nothing is reported.
        let mut buf = Vec::new();
        buf.extend_from_slice(&4096u32.to_be_bytes());
        buf.extend_from_slice(b"moov");
        buf.extend_from_slice(&[0u8; 8]);
        let out = read_isobmff(&buf, None).expect("the header itself is well formed");
        let json = out.render();
        assert!(json.contains("\"tracks\":[]"), "{json}");
        assert!(json.contains("\"majorBrand\":null"), "{json}");
    }

    #[test]
    fn a_64_bit_box_size_is_read_from_the_second_header_field() {
        // moov written with a 64-bit size: the size word is 1, the fourcc follows, and the real
        // length sits in the next eight bytes. The box inside it is what proves the header was
        // consumed correctly rather than read as an 8-byte box of size 1.
        let inner = mvhd(1000, 5000);
        let mut buf = Vec::new();
        buf.extend_from_slice(&1u32.to_be_bytes());
        buf.extend_from_slice(b"moov");
        buf.extend_from_slice(&((inner.len() + 16) as u64).to_be_bytes());
        buf.extend_from_slice(&inner);
        let out = read_isobmff(&buf, None).expect("a 64-bit size is legal");
        let json = out.render();
        assert!(json.contains("\"durationSec\":5"), "the mvhd inside was read through the 64-bit header: {json}");
    }
}
