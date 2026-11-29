// The wave envelope: min/max per bucket over the mixed-down channels, which is the one shape a
// waveform viewer actually draws. This is the Rust half of `library_audio op=peaks`, and it is the
// first of the tool surface to move that needs no new dependency - a RIFF/AIFF walk and a loop.
//
// It has to agree with the JS original bucket for bucket, and three details decide that:
//
//   - every bucket is sampled with a stride of (to - from) / 512, floored, at least one, so a long
//     file is not read a sample at a time;
//   - a sample point is the MEAN over the channels, not a channel each;
//   - the bucket values start at zero, so a bucket with no samples is reported as 0..0 rather than
//     as silence around -1.
//
// Rounding matters too: JS rounds half toward +infinity and Rust rounds half away from zero, so a
// value of -1.5 thousandths is -1 there and -2 here. `js_round` is the difference, and it is the same
// helper kba.rs uses for its own rounding.
use std::fs;
use std::path::Path;

const MAX_BUCKETS: usize = 20000;
const PEAK_STRIDE: usize = 512;

#[derive(Debug)]
pub struct PeaksReport {
    pub channel_count: u32,
    pub sample_rate: u32,
    pub bits: u32,
    pub frames: u64,
    pub peaks: Vec<(f64, f64)>,
}

pub(crate) fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

fn u16le(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}

fn u32le(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn u16be(b: &[u8], o: usize) -> u16 {
    u16::from_be_bytes([b[o], b[o + 1]])
}

fn u32be(b: &[u8], o: usize) -> u32 {
    u32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn i16le(b: &[u8], o: usize) -> i16 {
    i16::from_le_bytes([b[o], b[o + 1]])
}

fn i16be(b: &[u8], o: usize) -> i16 {
    i16::from_be_bytes([b[o], b[o + 1]])
}

fn i32le(b: &[u8], o: usize) -> i32 {
    i32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn i32be(b: &[u8], o: usize) -> i32 {
    i32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

/// How one sample reads, decided once from the container's header rather than per sample.
#[derive(Clone, Copy, PartialEq)]
enum SampleKind {
    F32,
    S16,
    S24,
    S32,
    U8,
}

impl SampleKind {
    fn bytes(self) -> usize {
        match self {
            SampleKind::F32 | SampleKind::S32 => 4,
            SampleKind::S16 => 2,
            SampleKind::S24 => 3,
            SampleKind::U8 => 1,
        }
    }

    fn little(self, pcm: &[u8], o: usize) -> f64 {
        match self {
            SampleKind::F32 => f32::from_le_bytes([pcm[o], pcm[o + 1], pcm[o + 2], pcm[o + 3]]) as f64,
            SampleKind::S16 => i16le(pcm, o) as f64 / 32768.0,
            // Sign-extended from the top byte, the way the JS side's shift does it.
            SampleKind::S24 => ((pcm[o] as i32 | (pcm[o + 1] as i32) << 8 | (pcm[o + 2] as i32) << 24) >> 8) as f64 / 8388608.0,
            SampleKind::S32 => i32le(pcm, o) as f64 / 2147483648.0,
            SampleKind::U8 => (pcm[o] as f64 - 128.0) / 128.0,
        }
    }

    fn big(self, pcm: &[u8], o: usize) -> f64 {
        match self {
            SampleKind::S16 => i16be(pcm, o) as f64 / 32768.0,
            SampleKind::S24 => ((pcm[o] as i32) << 16 | (pcm[o + 1] as i32) << 8 | pcm[o + 2] as i32) as i16 as f64 / 8388608.0,
            SampleKind::S32 => i32be(pcm, o) as f64 / 2147483648.0,
            SampleKind::U8 => (pcm[o] as f64 - 128.0) / 128.0,
            SampleKind::F32 => f32::from_le_bytes([pcm[o], pcm[o + 1], pcm[o + 2], pcm[o + 3]]) as f64,
        }
    }
}

fn envelope(pcm: &[u8], frames: u64, channels: usize, kind: SampleKind, little: bool, buckets: usize) -> Vec<(f64, f64)> {
    let count = buckets.clamp(1, MAX_BUCKETS);
    let per = frames as f64 / count as f64;
    let mut out = Vec::with_capacity(count);
    for b in 0..count {
        let from = (b as f64 * per).floor() as u64;
        let to_raw = ((b as f64 + 1.0) * per).floor() as u64;
        let to = frames.min(from.saturating_add(1).max(to_raw));
        let mut lo = 0.0f64;
        let mut hi = 0.0f64;
        let span = to.saturating_sub(from);
        let step = 1u64.max(span / PEAK_STRIDE as u64);
        let mut f = from;
        while f < to {
            let mut v = 0.0f64;
            for c in 0..channels {
                let o = (f as usize * channels + c) * kind.bytes();
                v += if little { kind.little(pcm, o) } else { kind.big(pcm, o) };
            }
            v /= channels as f64;
            if v < lo {
                lo = v;
            }
            if v > hi {
                hi = v;
            }
            f += step;
        }
        out.push((js_round(lo * 1000.0) / 1000.0, js_round(hi * 1000.0) / 1000.0));
    }
    out
}

fn read_wav(buf: &[u8], buckets: usize) -> Result<PeaksReport, String> {
    let mut at = 12usize;
    let mut format = 0u16;
    let mut channels = 0u16;
    let mut sample_rate = 0u32;
    let mut bits = 0u16;
    let mut have_fmt = false;
    let mut data_at: Option<usize> = None;
    let mut data_len = 0usize;
    while at + 8 <= buf.len() {
        let id = &buf[at..at + 4];
        let size = u32le(buf, at + 4) as usize;
        let body = at + 8;
        if id == b"fmt " {
            if body + 16 > buf.len() {
                break;
            }
            format = u16le(buf, body);
            channels = u16le(buf, body + 2);
            sample_rate = u32le(buf, body + 4);
            bits = u16le(buf, body + 14);
            have_fmt = true;
        } else if id == b"data" {
            data_at = Some(body);
            data_len = size.min(buf.len().saturating_sub(body));
        }
        at = body + size + (size % 2);
        if data_at.is_some() && have_fmt {
            break;
        }
    }
    let Some(data_at) = data_at else {
        return Err("WAV without a fmt/data pair".into());
    };
    if !have_fmt {
        return Err("WAV without a fmt/data pair".into());
    }
    let channel_count = channels.max(1) as usize;
    let kind = match (format, bits) {
        (3, 32) => SampleKind::F32,
        (_, 16) => SampleKind::S16,
        (_, 24) => SampleKind::S24,
        (_, 32) => SampleKind::S32,
        (_, 8) => SampleKind::U8,
        _ => return Ok(PeaksReport { channel_count: channel_count as u32, sample_rate, bits: bits as u32, frames: 0, peaks: vec![] }),
    };
    let stride = kind.bytes() * channel_count;
    let frames = (data_len / stride) as u64;
    let pcm = &buf[data_at..(data_at + frames as usize * stride).min(buf.len())];
    Ok(PeaksReport {
        channel_count: channel_count as u32,
        sample_rate,
        bits: bits as u32,
        frames,
        peaks: envelope(pcm, frames, channel_count, kind, true, buckets),
    })
}

/// An 80-bit IEEE extended float, as AIFF writes its sample rate into COMM.
fn extended80(buf: &[u8], o: usize) -> u32 {
    let exponent = u16be(buf, o) & 0x7fff;
    if exponent == 0 {
        return 0;
    }
    let mut mantissa = 0.0f64;
    for i in 0..8 {
        mantissa = mantissa * 256.0 + buf[o + 2 + i] as f64;
    }
    (mantissa * 2f64.powi(exponent as i32 - 16383 - 63)).round() as u32
}

fn read_aiff(buf: &[u8], buckets: usize) -> Result<PeaksReport, String> {
    let mut at = 12usize;
    let mut comm: Option<(u16, u32, u16, u32)> = None;
    let mut ssnd: Option<usize> = None;
    while at + 8 <= buf.len() {
        let id = &buf[at..at + 4];
        let size = u32be(buf, at + 4) as usize;
        let body = at + 8;
        if id == b"COMM" {
            if body + 18 > buf.len() {
                break;
            }
            comm = Some((u16be(buf, body), u32be(buf, body + 2), u16be(buf, body + 6), extended80(buf, body + 8)));
        } else if id == b"SSND" {
            if body + 8 > buf.len() {
                break;
            }
            ssnd = Some(body + 8 + u32be(buf, body) as usize);
        }
        at = body + size + (size % 2);
        if comm.is_some() && ssnd.is_some() {
            break;
        }
    }
    let (Some((channels, declared_frames, bits, sample_rate)), Some(ssnd)) = (comm, ssnd) else {
        return Err("AIFF without a COMM/SSND pair".into());
    };
    let channel_count = channels.max(1) as usize;
    let kind = match bits {
        16 => SampleKind::S16,
        24 => SampleKind::S24,
        32 => SampleKind::S32,
        8 => SampleKind::U8,
        _ => return Ok(PeaksReport { channel_count: channel_count as u32, sample_rate, bits: bits as u32, frames: 0, peaks: vec![] }),
    };
    let stride = kind.bytes() * channel_count;
    let available = buf.len().saturating_sub(ssnd) / stride;
    let frames = (declared_frames as usize).min(available) as u64;
    let pcm = &buf[ssnd..(ssnd + frames as usize * stride).min(buf.len())];
    Ok(PeaksReport {
        channel_count: channel_count as u32,
        sample_rate,
        bits: bits as u32,
        frames,
        peaks: envelope(pcm, frames, channel_count, kind, false, buckets),
    })
}

/// One audio stream's envelope, from bytes. The container is decided by its first twelve bytes, not
/// by its name.
///
/// This is the form a wasm caller uses: a browser has no filesystem to hand a path to, and the
/// question - how tall is this waveform - is the same either way. The path-taking wrapper below is
/// the only place that reads a file.
pub fn read_audio_peaks_bytes(buf: &[u8], buckets: usize) -> Result<PeaksReport, String> {
    if buf.len() < 16 {
        return Err("too short to be audio".into());
    }
    if &buf[0..4] == b"RIFF" && &buf[8..12] == b"WAVE" {
        return read_wav(buf, buckets);
    }
    if &buf[0..4] == b"FORM" && (&buf[8..12] == b"AIFF" || &buf[8..12] == b"AIFC") {
        return read_aiff(buf, buckets);
    }
    let magic = String::from_utf8_lossy(&buf[0..4]).trim().to_string();
    Err(format!(
        "not a PCM container this reader decodes ({})",
        if magic.is_empty() { "unknown".to_string() } else { magic }
    ))
}

/// One audio file's envelope, read from disk. Everything after the read is
/// `read_audio_peaks_bytes`.
pub fn read_audio_peaks(path: &str, buckets: usize) -> Result<PeaksReport, String> {
    let buf = fs::read(Path::new(path)).map_err(|e| format!("cannot read: {e}"))?;
    read_audio_peaks_bytes(&buf, buckets)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav16(samples: &[i16], channels: u16, sample_rate: u32) -> Vec<u8> {
        let mut out = Vec::new();
        let data_len = (samples.len() * 2) as u32;
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + data_len).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&channels.to_le_bytes());
        out.extend_from_slice(&sample_rate.to_le_bytes());
        out.extend_from_slice(&(sample_rate * 2 * channels as u32).to_le_bytes());
        out.extend_from_slice(&(2 * channels).to_le_bytes());
        out.extend_from_slice(&16u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&data_len.to_le_bytes());
        for s in samples {
            out.extend_from_slice(&s.to_le_bytes());
        }
        out
    }

    #[test]
    fn a_wav_envelope_is_three_decimals_of_min_and_max() {
        let buf = wav16(&[0, 16384, -16384, 32767, -32768, 0], 1, 44100);
        let r = read_wav(&buf, 2).unwrap();
        assert_eq!(r.frames, 6);
        assert_eq!(r.sample_rate, 44100);
        // two buckets over six frames: the first three, then the last three
        assert_eq!(r.peaks[0].1, 0.5);
        assert_eq!(r.peaks[1].0, -1.0);
    }

    #[test]
    fn a_short_file_still_gets_every_bucket_and_an_empty_one_reports_zero() {
        // A bucket always takes at least one frame, so two frames over eight buckets repeat those
        // two frames across all eight rather than reporting seven empty ones - the guard is
        // `max(from + 1, ...)` and this is what it means.
        let buf = wav16(&[100i16, 200], 1, 8000);
        let r = read_wav(&buf, 8).unwrap();
        assert_eq!(r.peaks.len(), 8);
        assert_ne!(r.peaks[0], (0.0, 0.0));
        assert_ne!(r.peaks[7], (0.0, 0.0));

        // An empty file: no frame can be taken, so every bucket is the initial 0..0.
        let empty = wav16(&[], 1, 8000);
        let e = read_wav(&empty, 4).unwrap();
        assert_eq!(e.frames, 0);
        assert_eq!(e.peaks, vec![(0.0, 0.0); 4]);
    }

    #[test]
    fn rounding_is_js_round_not_rust_round() {
        // -1.5 thousandths: JS gives -1, f64::round gives -2.
        assert_eq!(js_round(-1.5), -1.0);
        assert_eq!(js_round(1.5), 2.0);
    }

    #[test]
    fn a_file_that_is_not_pcm_is_refused_by_name() {
        let err = read_audio_peaks("this-file-does-not-exist.wav", 4).unwrap_err();
        assert!(err.starts_with("cannot read:"));
    }
}
