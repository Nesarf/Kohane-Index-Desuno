// Ogg containers, read natively.
//
// Ported from deps/decoders/ogg.mjs. An Ogg file is a chain of pages, and what it carries is decided
// by the first page's payload rather than by an extension or a stream name - which is why this reader
// identifies the codec from the bytes and reports "unknown" rather than guessing from a filename.
//
// Naming note carried over from the JS side, because it is a rule about vocabulary rather than about
// this file: the format identity ("ogg") is the file's own nature and is used to read it, while
// anything KID offers is named in its own words. The read side may say what the file is; the surface
// says what we do.
//
// Stated difference from the JS side: the page walk is bounded by max_pages (default 64) exactly as
// there, and there is no recursion to cap - an Ogg chain is walked flat, which is why this reader
// needs no truncatedDepth field where the other two did.
use crate::json::Json;

const CAPTURE: &[u8] = b"OggS";
const DEFAULT_MAX_PAGES: usize = 64;

struct Codec {
    id: &'static str,
    name: &'static str,
    tag: &'static [u8],
}

const CODECS: [Codec; 6] = [
    Codec { id: "vorbis", name: "Vorbis", tag: b"\x01vorbis" },
    Codec { id: "opus", name: "Opus", tag: b"OpusHead" },
    Codec { id: "flac", name: "FLAC in Ogg", tag: b"\x7fFLAC" },
    Codec { id: "theora", name: "Theora", tag: b"\x80theora" },
    Codec { id: "skeleton", name: "Skeleton", tag: b"fishead" },
    Codec { id: "speex", name: "Speex", tag: b"Speex   " },
];

fn starts_with(buf: &[u8], at: usize, tag: &[u8]) -> bool {
    tag.iter().enumerate().all(|(i, b)| buf.get(at + i) == Some(b))
}

fn u16_le(buf: &[u8], at: usize) -> u16 {
    let mut b = [0u8; 2];
    for i in 0..2 {
        b[i] = *buf.get(at + i).unwrap_or(&0);
    }
    u16::from_le_bytes(b)
}

fn u32_le(buf: &[u8], at: usize) -> u32 {
    let mut b = [0u8; 4];
    for i in 0..4 {
        b[i] = *buf.get(at + i).unwrap_or(&0);
    }
    u32::from_le_bytes(b)
}

fn i32_le(buf: &[u8], at: usize) -> i32 {
    u32_le(buf, at) as i32
}

fn u64_le(buf: &[u8], at: usize) -> u64 {
    let mut b = [0u8; 8];
    for i in 0..8 {
        b[i] = *buf.get(at + i).unwrap_or(&0);
    }
    u64::from_le_bytes(b)
}

#[derive(Default)]
struct Stream {
    serial: u32,
    sequence_start: u32,
    granule: u64,
    codec: Option<&'static str>,
    codec_name: Option<&'static str>,
    pages: u32,
    sample_rate: Option<u32>,
    channels: Option<u8>,
    first_page_bytes: u64,
    pre_skip: Option<u16>,
    bitrate_nominal: Option<i32>,
    seen: bool,
}

struct Page {
    serial: u32,
    sequence: u32,
    granule: u64,
    bytes: u64,
    segments: u32,
    first: bool,
    continued: bool,
}

pub fn read_ogg(buf: &[u8], max_pages: Option<usize>) -> Result<Json, String> {
    if !starts_with(buf, 0, CAPTURE) {
        return Err("not an Ogg stream (no OggS capture pattern)".to_string());
    }
    let max_pages = max_pages.unwrap_or(DEFAULT_MAX_PAGES);

    let mut streams: Vec<Stream> = Vec::new();
    let mut pages_out: Vec<Page> = Vec::new();
    let mut out_codec: Option<&'static str> = None;
    let mut at = 0usize;
    let mut page_count = 0usize;

    while at.saturating_add(27) <= buf.len() && page_count < max_pages {
        if !starts_with(buf, at, CAPTURE) {
            break;
        }
        // Captured in the same order the JS reader reads them, so a page that is rejected below
        // rejects at the same point rather than after a different amount of work.
        let _version = buf[at + 4];
        let header_type = buf[at + 5];
        let granule = u64_le(buf, at + 6);
        let serial = u32_le(buf, at + 14);
        let sequence = u32_le(buf, at + 18);
        let segments = buf[at + 26] as usize;
        let table_at = at + 27;
        if table_at + segments > buf.len() {
            break;
        }
        let mut payload = 0usize;
        for i in 0..segments {
            payload += buf[table_at + i] as usize;
        }
        let payload_at = table_at + segments;
        if payload_at + payload > buf.len() {
            break;
        }

        let first = header_type & 0x02 != 0; // beginning of stream
        let continued = header_type & 0x01 != 0;

        // The stream table is a linear scan rather than a map: a chain has one to three logical
        // streams, and a scan over three entries beats any hashing while keeping insertion order,
        // which is the order the JS side reports.
        let idx = match streams.iter().position(|s| s.seen && s.serial == serial) {
            Some(i) => i,
            None => {
                streams.push(Stream {
                    serial,
                    sequence_start: sequence,
                    granule,
                    codec: None,
                    codec_name: None,
                    pages: 0,
                    sample_rate: None,
                    channels: None,
                    first_page_bytes: payload as u64,
                    pre_skip: None,
                    bitrate_nominal: None,
                    seen: true,
                });
                streams.len() - 1
            }
        };
        streams[idx].pages += 1;
        streams[idx].granule = granule;

        if first && payload > 0 {
            if let Some(codec) = CODECS.iter().find(|c| starts_with(buf, payload_at, c.tag)) {
                streams[idx].codec = Some(codec.id);
                streams[idx].codec_name = Some(codec.name);
                if out_codec.is_none() {
                    out_codec = Some(codec.id);
                }
                // The identification headers both carry channels and a rate, in their own encodings.
                if codec.id == "opus" && payload >= 19 {
                    streams[idx].channels = Some(buf[payload_at + 9]);
                    streams[idx].sample_rate = Some(u32_le(buf, payload_at + 12)); // input rate; Opus decodes at 48 kHz
                    streams[idx].pre_skip = Some(u16_le(buf, payload_at + 10));
                } else if codec.id == "vorbis" && payload >= 30 {
                    streams[idx].channels = Some(buf[payload_at + 11]);
                    streams[idx].sample_rate = Some(u32_le(buf, payload_at + 12));
                    streams[idx].bitrate_nominal = Some(i32_le(buf, payload_at + 20));
                }
            }
        }

        pages_out.push(Page {
            serial,
            sequence,
            granule,
            bytes: payload as u64,
            segments: segments as u32,
            first,
            continued,
        });
        at = payload_at + payload;
        page_count += 1;
    }

    let last_granule = streams.iter().map(|s| s.granule).max().unwrap_or(0);

    let stream_json: Vec<Json> = streams
        .iter()
        .map(|s| {
            let mut f: Vec<(&str, Json)> = Vec::new();
            f.push(("serial", Json::int(s.serial as i64)));
            f.push(("sequenceStart", Json::int(s.sequence_start as i64)));
            f.push(("granule", Json::int(s.granule as i64)));
            f.push((
                "codec",
                match s.codec {
                    Some(c) => Json::str(c),
                    None => Json::Null,
                },
            ));
            f.push((
                "codecName",
                match s.codec_name {
                    Some(c) => Json::str(c),
                    None => Json::Null,
                },
            ));
            f.push(("pages", Json::int(s.pages as i64)));
            f.push((
                "sampleRate",
                match s.sample_rate {
                    Some(v) => Json::int(v as i64),
                    None => Json::Null,
                },
            ));
            f.push((
                "channels",
                match s.channels {
                    Some(v) => Json::int(v as i64),
                    None => Json::Null,
                },
            ));
            f.push(("firstPageBytes", Json::int(s.first_page_bytes as i64)));
            if let Some(v) = s.pre_skip {
                f.push(("preSkip", Json::int(v as i64)));
            }
            if let Some(v) = s.bitrate_nominal {
                f.push(("bitrateNominal", Json::int(v as i64)));
            }
            Json::obj(f)
        })
        .collect();

    let page_json: Vec<Json> = pages_out
        .iter()
        .map(|p| {
            Json::obj(vec![
                ("serial", Json::int(p.serial as i64)),
                ("sequence", Json::int(p.sequence as i64)),
                ("granule", Json::int(p.granule as i64)),
                ("bytes", Json::int(p.bytes as i64)),
                ("segments", Json::int(p.segments as i64)),
                ("first", Json::Bool(p.first)),
                ("continued", Json::Bool(p.continued)),
            ])
        })
        .collect();

    Ok(Json::obj(vec![
        ("container", Json::str("ogg")),
        ("streams", Json::arr(stream_json)),
        ("pages", Json::arr(page_json)),
        (
            "codec",
            match out_codec {
                Some(c) => Json::str(c),
                None => Json::Null,
            },
        ),
        ("decoded", Json::Bool(false)),
        ("pageCount", Json::int(page_count as i64)),
        ("readBytes", Json::int(at as i64)),
        ("lastGranule", Json::int(last_granule as i64)),
        ("truncatedProbe", Json::Bool(at < buf.len())),
        (
            "pending",
            Json::str("packets are located, not decoded and not decoded-to-samples: this reports the stream chain and its codec identity"),
        ),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One Ogg page: capture, version, header type, granule, serial, sequence, checksum, segment
    /// count, the lacing table, then the payload. The checksum is left zero - this reader locates
    /// packets and reports identity, and never verifies a page.
    fn page(header_type: u8, granule: u64, serial: u32, sequence: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(CAPTURE);
        out.push(0); // version
        out.push(header_type);
        out.extend_from_slice(&granule.to_le_bytes());
        out.extend_from_slice(&serial.to_le_bytes());
        out.extend_from_slice(&sequence.to_le_bytes());
        out.extend_from_slice(&[0u8; 4]); // crc
        // One lacing value when the payload is under 255 bytes, which every fixture here is.
        out.push(1);
        out.push(payload.len() as u8);
        out.extend_from_slice(payload);
        out
    }

    /// OpusHead: magic 8, version 1, channels 1, pre-skip 2, input rate 4, output gain 2, channel
    /// mapping family 1 - nineteen bytes, which is the length the reader's `payload >= 19` check is
    /// about. A fixture that stops after the rate is a valid-looking header three bytes short, and
    /// the reader then declines to read a rate it could see.
    fn opus_head(channels: u8, pre_skip: u16, rate: u32) -> Vec<u8> {
        let mut p = Vec::new();
        p.extend_from_slice(b"OpusHead");
        p.push(1);
        p.push(channels);
        p.extend_from_slice(&pre_skip.to_le_bytes());
        p.extend_from_slice(&rate.to_le_bytes());
        p.extend_from_slice(&[0u8; 2]); // output gain
        p.push(0); // channel mapping family
        p
    }

    #[test]
    fn an_opus_chain_answers_with_its_codec_channels_and_rate() {
        let mut buf = page(0x02, 0, 0x1234, 0, &opus_head(2, 312, 48000));
        buf.extend_from_slice(&page(0x00, 48000, 0x1234, 1, &[0xfc, 0x01, 0x02]));
        let out = read_ogg(&buf, None).expect("the fixture is a valid page chain");
        let json = out.render();
        assert!(json.contains("\"codec\":\"opus\""), "codec: {json}");
        assert!(json.contains("\"codecName\":\"Opus\""), "name: {json}");
        assert!(json.contains("\"channels\":2"), "channels: {json}");
        assert!(json.contains("\"sampleRate\":48000"), "rate: {json}");
        assert!(json.contains("\"preSkip\":312"), "pre-skip: {json}");
        assert!(json.contains("\"pageCount\":2"), "pages: {json}");
        assert!(json.contains("\"lastGranule\":48000"), "granule: {json}");
        assert!(json.contains("\"truncatedProbe\":false"), "whole file: {json}");
    }

    #[test]
    fn a_vorbis_header_is_identified_and_its_rate_read() {
        // Thirty bytes, which is the identification header's full length and the number the reader's
        // `payload >= 30` check is about: version 4, channels 1 at offset 11, rate 4 at 12, three
        // bitrates, a blocksize byte and a framing byte.
        let mut p = vec![0x01];
        p.extend_from_slice(b"vorbis");
        p.extend_from_slice(&[0u8; 4]); // version, to offset 11
        p.push(1); // channels at offset 11
        p.extend_from_slice(&44100u32.to_le_bytes()); // rate at offset 12
        p.extend_from_slice(&[0u8; 4]); // bitrate maximum at 16
        p.extend_from_slice(&(-128000i32).to_le_bytes()); // nominal at 20
        p.extend_from_slice(&[0u8; 4]); // bitrate minimum at 24
        p.push(0); // blocksize at 28
        p.push(1); // framing at 29
        let buf = page(0x02, 0, 7, 0, &p);
        let out = read_ogg(&buf, None).expect("a single-page chain");
        let json = out.render();
        assert!(json.contains("\"codec\":\"vorbis\""), "codec: {json}");
        assert!(json.contains("\"channels\":1"), "channels: {json}");
        assert!(json.contains("\"sampleRate\":44100"), "rate: {json}");
        assert!(json.contains("\"bitrateNominal\":-128000"), "bitrate: {json}");
    }

    #[test]
    fn a_file_without_the_capture_pattern_is_refused_by_name() {
        let err = read_ogg(b"RIFF....WAVEfmt ", None).unwrap_err();
        assert!(err.contains("no OggS capture pattern"), "{err}");
    }

    #[test]
    fn a_truncated_page_stops_the_walk_and_says_the_probe_was_cut() {
        let mut buf = page(0x02, 0, 1, 0, &opus_head(2, 0, 48000));
        // A second page whose declared payload runs past the end of the buffer.
        let mut second = Vec::new();
        second.extend_from_slice(CAPTURE);
        second.extend_from_slice(&[0, 0]);
        second.extend_from_slice(&0u64.to_le_bytes());
        second.extend_from_slice(&1u32.to_le_bytes());
        second.extend_from_slice(&1u32.to_le_bytes());
        second.extend_from_slice(&[0u8; 4]);
        second.push(1);
        second.push(200);
        second.extend_from_slice(&[0u8; 10]);
        buf.extend_from_slice(&second);
        let out = read_ogg(&buf, None).expect("the first page is complete");
        let json = out.render();
        assert!(json.contains("\"pageCount\":1"), "only the whole page counts: {json}");
        assert!(json.contains("\"truncatedProbe\":true"), "the tail was not read: {json}");
    }
}
