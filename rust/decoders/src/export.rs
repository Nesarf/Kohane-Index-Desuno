// Writing an export, and the receipt that describes it.
//
// An export is an export: the file this writes is a third-party container made for other tools to
// read, and the destination is always named by the caller because the engine does not assume any
// machine's directory layout. Nothing kohane keeps for itself is written this way - its own
// containers are the .kb family.
//
// The int16 conversion is the whole contract here. The JS side does
//
//     Math.round(Math.max(-1, Math.min(1, sample)) * 32767)
//
// for both the WAV writer and the FLAC writer, and it multiplies by 32767 rather than 32768 -
// which means a full-scale positive sample lands on 32767 and a full-scale negative one on
// -32767, never on -32768. That asymmetry is the JS side's, it is what the existing exports
// contain, and reproducing it is what makes the two writers agree. The rounding is the JS
// half-toward-positive-infinity, hence js_round rather than Rust's round.
use std::path::Path;

use crate::decode::{self, DecodedAudio};
use crate::flac::encode_flac;
use crate::peaks::js_round;

/// The vendor string the JS encoder writes into the Vorbis comment. A different string here would
/// produce a different file for the same samples, which is exactly what a byte comparison catches.
pub const FLAC_VENDOR: &str = "kohane-index-desuno";

/// Samples to interleaved int16, using the JS side's clamp, scale and rounding.
pub fn pcm16(samples: &[f32], channels: u16) -> Vec<i16> {
    let channels = channels.max(1) as usize;
    let frames = samples.len() / channels;
    let mut pcm = Vec::with_capacity(frames * channels);
    for i in 0..frames * channels {
        let v = samples[i].clamp(-1.0, 1.0) as f64;
        pcm.push(js_round(v * 32767.0) as i16);
    }
    pcm
}

/// A canonical 16-bit WAV: 44-byte header, then the PCM.
pub fn encode_wav16(samples: &[f32], sample_rate: u32, channels: u16) -> Vec<u8> {
    let pcm = pcm16(samples, channels);
    let mut out = Vec::with_capacity(44 + pcm.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + (pcm.len() * 2) as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * channels as u32 * 2).to_le_bytes());
    out.extend_from_slice(&(channels * 2).to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&((pcm.len() * 2) as u32).to_le_bytes());
    for v in &pcm {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

pub struct Exported {
    pub exported: &'static str,
    pub source_format: &'static str,
    pub sample_rate: u32,
    pub channels: u16,
    pub frames: f64,
    pub duration_sec: Option<f64>,
    pub bytes: usize,
    pub buffer: Vec<u8>,
}

/// Decode `source` and encode it as `format` ("wav" or "flac"), entirely in memory.
pub fn export(source: &str, format: &str) -> Result<Exported, String> {
    let bytes = read_source(source)?;
    export_bytes(&bytes, format)
}

/// The same export, from bytes the caller already has.
///
/// This is the shared body. A wasm caller has no path to point at, so this is the entry point that
/// exists on both sides and `export` above is the thin file-reading wrapper - one implementation,
/// which is what keeps a browser's export byte-identical to the CLI's.
pub fn export_bytes(bytes: &[u8], format: &str) -> Result<Exported, String> {
    let decoded: DecodedAudio = decode::decode_audio(bytes)?;
    let channels = decoded.channels.clamp(1, 2);
    let buffer = if format == "flac" {
        let pcm = pcm16(&decoded.samples, channels);
        encode_flac(&pcm, decoded.sample_rate, channels, FLAC_VENDOR)
    } else {
        encode_wav16(&decoded.samples, decoded.sample_rate, channels)
    };
    let duration_sec = if decoded.sample_rate == 0 {
        None
    } else {
        // Math.round((frames / rate) * 1000) / 1000
        let ms = js_round((decoded.frames / decoded.sample_rate as f64) * 1000.0);
        Some(ms / 1000.0)
    };
    Ok(Exported {
        exported: if format == "flac" { "flac" } else { "wav" },
        source_format: decoded.format,
        sample_rate: decoded.sample_rate,
        channels,
        frames: decoded.frames,
        duration_sec,
        bytes: buffer.len(),
        buffer,
    })
}

/// The source file, on a build that has a filesystem.
#[cfg(not(target_arch = "wasm32"))]
fn read_source(source: &str) -> Result<Vec<u8>, String> {
    std::fs::read(source).map_err(|e| format!("cannot read {source}: {e}"))
}

/// On wasm there is no filesystem to read `source` out of, so the refusal names the entry point
/// that does exist rather than reporting an unsupported operation.
#[cfg(target_arch = "wasm32")]
fn read_source(source: &str) -> Result<Vec<u8>, String> {
    Err(format!(
        "cannot read {source}: this build has no filesystem - pass the bytes to export_bytes"
    ))
}

/// The extension the destination names, lowercased, the way `path.extname(out)` is read on the
/// other side. A leading dot with nothing after it (a file called `.wav`) yields an empty string
/// there and None here, and both sides then fall through to the "unknown format" answer.
pub fn extension_of(out: &str) -> String {
    match Path::new(out).extension() {
        Some(ext) => ext.to_string_lossy().to_lowercase(),
        None => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_scale_samples_land_on_the_js_side_of_the_range() {
        let pcm = pcm16(&[1.0, -1.0, 0.0, 0.5], 1);
        // 32767 rather than 32768: the JS writer's scale, reproduced.
        assert_eq!(pcm, vec![32767, -32767, 0, 16384]);
    }

    #[test]
    fn rounding_is_half_toward_positive_infinity() {
        // 0.5 * 32767 = 16383.5 exactly; JS Math.round takes it up, and so does this.
        let pcm = pcm16(&[0.5, -0.5], 1);
        assert_eq!(pcm, vec![16384, -16383]);
    }

    #[test]
    fn a_wav_header_describes_the_pcm_it_carries() {
        let file = encode_wav16(&[0.0, 0.5, -0.5], 8000, 1);
        assert_eq!(&file[0..4], b"RIFF");
        assert_eq!(&file[8..16], b"WAVEfmt ");
        assert_eq!(u32::from_le_bytes([file[16], file[17], file[18], file[19]]), 16);
        assert_eq!(u16::from_le_bytes([file[22], file[23]]), 1);
        assert_eq!(u32::from_le_bytes([file[24], file[25], file[26], file[27]]), 8000);
        assert_eq!(u32::from_le_bytes([file[40], file[41], file[42], file[43]]), 6);
        assert_eq!(file.len(), 44 + 6);
    }

    #[test]
    fn the_extension_reader_lowercases_and_stops_at_the_last_dot() {
        assert_eq!(extension_of("out.WAV"), "wav");
        assert_eq!(extension_of("a.b.flac"), "flac");
        assert_eq!(extension_of("noext"), "");
        assert_eq!(extension_of(".hidden"), "");
    }
}
