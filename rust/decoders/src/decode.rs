// Decoding PCM audio into samples, for the export path and anything else that needs the numbers
// rather than the envelope.
//
// samples is Vec<f32> and not Vec<f64> on purpose: the JS side decodes into a Float32Array, so
// every division below is rounded to single precision before it is ever used. Carrying f64 here
// would be more precise than the thing being compared against, and the difference would show up
// as a handful of samples that round to a different int16 at the end - a worse answer that looks
// more careful.
//
// The two formats differ in ways that are the formats' fault, not this reader's: WAV stores its
// 8-bit samples unsigned around 128 while AIFF stores them signed, and an AIFF sample rate is an
// 80-bit IEEE extended float rather than a u32. Both are read as stated.
/// One decoded stream. `frames` is f64 because an AIFF reports `bytes / channels` rather than the
/// COMM chunk's declared count, so a truncated SSND gives a fractional answer - the same fraction
/// the JS receipt prints.
// Clone so a caller can hold a decoded sample without borrowing the cache it came from: the LM4 drum
// sampler decodes each file once and every voice that hits it keeps its own handle.
#[derive(Debug, Clone)]
pub struct DecodedAudio {
    pub format: &'static str,
    pub sample_rate: u32,
    pub channels: u16,
    pub bits: u16,
    pub is_float: bool,
    pub frames: f64,
    pub samples: Vec<f32>,
}

pub fn decode_audio(bytes: &[u8]) -> Result<DecodedAudio, String> {
    if bytes.len() >= 4 && &bytes[0..4] == b"RIFF" {
        return decode_riff(bytes);
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"FORM" {
        return decode_aiff(bytes);
    }
    // No external decoder here. The JS side falls back to a recorded third-party decoder for
    // containers it does not own; this side has no such registry, so it says so and lets the
    // bridge route the file back rather than refusing a format it might have handled.
    Err("no decoder for this container in the rust core: it reads PCM WAV and AIFF".to_string())
}

fn be_u32(b: &[u8], at: usize) -> u32 {
    u32::from_be_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

fn be_u16(b: &[u8], at: usize) -> u16 {
    u16::from_be_bytes([b[at], b[at + 1]])
}

fn le_u32(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

fn le_u16(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}

pub fn decode_riff(bytes: &[u8]) -> Result<DecodedAudio, String> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a RIFF/WAVE file".to_string());
    }
    let mut at = 12usize;
    let mut fmt: Option<(u16, u16, u32, u16)> = None;
    let mut data: Option<&[u8]> = None;
    while at + 8 <= bytes.len() {
        let size = le_u32(bytes, at + 4) as usize;
        let body = at + 8;
        match &bytes[at..at + 4] {
            b"fmt " => {
                if body + 16 > bytes.len() {
                    break;
                }
                fmt = Some((le_u16(bytes, body), le_u16(bytes, body + 2), le_u32(bytes, body + 4), le_u16(bytes, body + 14)));
            }
            b"data" => {
                let end = (body + size).min(bytes.len());
                data = Some(&bytes[body..end]);
                break;
            }
            _ => {}
        }
        at = body + size + (size % 2);
    }
    let (tag, channels, sample_rate, bits) = match (fmt, data) {
        (Some(f), Some(_)) => (f.0, f.1, f.2, f.3),
        _ => return Err("WAVE without a fmt or data chunk".to_string()),
    };
    if channels == 0 {
        return Err("WAVE without a fmt or data chunk".to_string());
    }
    let source = data.unwrap_or(&[]);
    let is_float = tag == 3;
    let width = (bits / 8) as usize;
    if width == 0 {
        return Err("WAVE without a fmt or data chunk".to_string());
    }
    let frames = source.len() / (width * channels as usize);
    let count = frames * channels as usize;
    let mut samples: Vec<f32> = Vec::with_capacity(count);
    for i in 0..count {
        let o = i * width;
        let v = if is_float && bits == 32 {
            f32::from_le_bytes([source[o], source[o + 1], source[o + 2], source[o + 3]])
        } else if bits == 8 {
            (source[o] as f32 - 128.0) / 128.0
        } else if bits == 16 {
            i16::from_le_bytes([source[o], source[o + 1]]) as f32 / 32768.0
        } else if bits == 24 {
            // Assemble the little-endian word, then sign-extend it: the shift pair is what turns
            // a 24-bit magnitude into a 32-bit signed value with the top byte as the sign.
            let raw = source[o] as i32 | ((source[o + 1] as i32) << 8) | ((source[o + 2] as i32) << 16);
            let signed = (raw << 8) >> 8;
            signed as f32 / 8388608.0
        } else if bits == 32 {
            i32::from_le_bytes([source[o], source[o + 1], source[o + 2], source[o + 3]]) as f32 / 2147483648.0
        } else {
            0.0
        };
        samples.push(v);
    }
    Ok(DecodedAudio {
        format: "wav",
        sample_rate,
        channels,
        bits,
        is_float,
        frames: frames as f64,
        samples,
    })
}

pub fn decode_aiff(bytes: &[u8]) -> Result<DecodedAudio, String> {
    if bytes.len() < 12 || &bytes[0..4] != b"FORM" {
        return Err("not an IFF/FORM file".to_string());
    }
    let kind = &bytes[8..12];
    if kind != b"AIFF" && kind != b"AIFC" {
        return Err("not an AIFF/AIFC file".to_string());
    }
    let mut at = 12usize;
    let mut channels = 0u16;
    let mut declared_frames = 0u32;
    let mut bits = 0u16;
    let mut sample_rate = 0u32;
    let mut ssnd: Option<&[u8]> = None;
    while at + 8 <= bytes.len() {
        let size = be_u32(bytes, at + 4) as usize;
        let body = at + 8;
        match &bytes[at..at + 4] {
            b"COMM" => {
                if body + 18 > bytes.len() {
                    break;
                }
                channels = be_u16(bytes, body);
                declared_frames = be_u32(bytes, body + 2);
                bits = be_u16(bytes, body + 6);
                // An 80-bit IEEE extended float: sign and exponent in the first two bytes, then a
                // 64-bit mantissa whose leading bit is explicit rather than implied.
                let exp = be_u16(bytes, body + 8) as i32;
                let mant = be_u32(bytes, body + 10) as f64 * 4294967296.0 + be_u32(bytes, body + 14) as f64;
                sample_rate = (mant * 2f64.powi((exp & 0x7fff) - 16383 - 63)).round() as u32;
            }
            b"SSND" => {
                if body + 8 > bytes.len() {
                    break;
                }
                let offset = be_u32(bytes, body) as usize;
                let start = (body + 8 + offset).min(bytes.len());
                ssnd = Some(&bytes[start..]);
                break;
            }
            _ => {}
        }
        at = body + size + (size % 2);
    }
    let source = match (ssnd, channels) {
        (Some(s), c) if c > 0 => s,
        _ => return Err("AIFF without COMM or SSND".to_string()),
    };
    let width = (bits / 8).max(1) as usize;
    let total = ((declared_frames as usize) * (channels as usize)).min(source.len() / width);
    let mut samples: Vec<f32> = Vec::with_capacity(total);
    for i in 0..total {
        let o = i * width;
        let v = if bits == 16 {
            i16::from_be_bytes([source[o], source[o + 1]]) as f32 / 32768.0
        } else if bits == 8 {
            (source[o] as i8) as f32 / 128.0
        } else if bits == 24 {
            let raw = ((source[o] as i32) << 16) | ((source[o + 1] as i32) << 8) | source[o + 2] as i32;
            let signed = (raw << 8) >> 8;
            signed as f32 / 8388608.0
        } else if bits == 32 {
            i32::from_be_bytes([source[o], source[o + 1], source[o + 2], source[o + 3]]) as f32 / 2147483648.0
        } else {
            0.0
        };
        samples.push(v);
    }
    Ok(DecodedAudio {
        format: if kind == b"AIFC" { "aifc" } else { "aiff" },
        sample_rate,
        channels,
        bits,
        is_float: false,
        // The JS side reports total/channels here rather than the COMM's declared frame count, so
        // a truncated SSND reports the frames it actually carries. It can be fractional; the
        // receipt passes it through as it is.
        frames: total as f64 / channels as f64,
        samples,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav16(channels: u16, sample_rate: u32, samples: &[i16]) -> Vec<u8> {
        let mut data = Vec::new();
        for s in samples {
            data.extend_from_slice(&s.to_le_bytes());
        }
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&channels.to_le_bytes());
        out.extend_from_slice(&sample_rate.to_le_bytes());
        out.extend_from_slice(&(sample_rate * channels as u32 * 2).to_le_bytes());
        out.extend_from_slice(&(channels * 2).to_le_bytes());
        out.extend_from_slice(&16u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&data);
        out
    }

    fn wav24_le(values: &[i32]) -> Vec<u8> {
        let mut data = Vec::new();
        for v in values {
            let b = *v as u32;
            data.push((b & 0xff) as u8);
            data.push(((b >> 8) & 0xff) as u8);
            data.push(((b >> 16) & 0xff) as u8);
        }
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&8000u32.to_le_bytes());
        out.extend_from_slice(&(8000u32 * 3).to_le_bytes());
        out.extend_from_slice(&3u16.to_le_bytes());
        out.extend_from_slice(&24u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&data);
        out
    }

    #[test]
    fn a_sixteen_bit_wave_decodes_to_its_own_samples() {
        let file = wav16(1, 8000, &[0, 16384, -16384, 32767, -32768]);
        let got = decode_riff(&file).expect("should decode");
        assert_eq!(got.format, "wav");
        assert_eq!(got.sample_rate, 8000);
        assert_eq!(got.channels, 1);
        assert_eq!(got.frames, 5.0);
        assert_eq!(got.samples[0], 0.0);
        assert_eq!(got.samples[1], 0.5);
        assert_eq!(got.samples[2], -0.5);
    }

    #[test]
    fn a_twenty_four_bit_wave_keeps_its_low_byte() {
        // The value that made this test exist: 0x00FF00 is a number whose low byte is zero and
        // whose middle byte is 0xff. A decode that dropped the low byte and shifted the high one
        // into bit 16 would report it as 0xff << 16 instead of 0xff << 8.
        let file = wav24_le(&[0x00ff00, 0x000001, -0x000001, 0x7fffff, -0x800000]);
        let got = decode_riff(&file).expect("should decode");
        assert_eq!(got.bits, 24);
        assert_eq!(got.samples[0], (0x00ff00 as f32) / 8388608.0);
        assert_eq!(got.samples[1], 1.0 / 8388608.0);
        assert_eq!(got.samples[2], -1.0 / 8388608.0);
        assert_eq!(got.samples[4], -1.0);
    }

    #[test]
    fn a_file_that_is_not_a_wave_is_refused_by_name() {
        assert_eq!(decode_audio(b"nope").unwrap_err(), "no decoder for this container in the rust core: it reads PCM WAV and AIFF");
        assert_eq!(decode_riff(b"RIFF____WAVE").unwrap_err(), "WAVE without a fmt or data chunk");
        assert_eq!(decode_aiff(b"FORM____AIFF").unwrap_err(), "AIFF without COMM or SSND");
        assert_eq!(decode_aiff(b"FORM____XXXX").unwrap_err(), "not an AIFF/AIFC file");
    }
}
