// The wasm export layer: the smallest surface that proves the decoder core runs inside a
// browser-shaped runtime. Bytes cross through linear memory - the caller takes a buffer, writes,
// calls, reads the result back, releases - because that is the only channel wasm32-unknown-unknown
// offers. Nothing here touches the filesystem: the six path-reading functions in this crate compile
// on wasm32 and would panic if called, so the exports deliberately stop at byte input.
//
// The functions are C-ABI and the strings are plain ASCII hex, so a caller needs no glue beyond
// reading the module's memory.

use crate::json::Json;

/// Claim a buffer of `len` bytes for the caller to fill; returns its pointer, never null.
#[no_mangle]
pub extern "C" fn kid_buffer(len: usize) -> *mut u8 {
    let mut v: Vec<u8> = Vec::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// Release a buffer from `kid_buffer`. The length must be the one it was asked for.
#[no_mangle]
pub extern "C" fn kid_release(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe { drop(Vec::from_raw_parts(ptr, 0, len.max(1))) }
}

/// sha256 of the bytes at `ptr[0..len]`, written into `out` as 64 lowercase hex characters.
/// Returns 0 on success, 1 for a missing output pointer, 2 for a missing input pointer.
#[no_mangle]
pub extern "C" fn kid_sha256_hex(ptr: *const u8, len: usize, out: *mut u8) -> u32 {
    if out.is_null() {
        return 1;
    }
    if len > 0 && ptr.is_null() {
        return 2;
    }
    let input = if len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };
    let hex = crate::sha256::digest_hex(input);
    unsafe { std::ptr::copy_nonoverlapping(hex.as_ptr(), out, 64) };
    0
}

/// The ABI this module was built for. A caller that meets another number is talking to an older
/// build, which is worth failing loudly rather than debugging as a wrong digest.
#[no_mangle]
pub extern "C" fn kid_abi() -> u32 {
    2
}

// ---------------------------------------------------------------------------------------------
// Decoders, as bytes in and JSON out.
//
// Every answer is a JSON document, including the failures: a caller that has to distinguish "bad
// input" from "buffer too small" from "this runtime is older than the module" ends up parsing a
// string anyway, so the string is the interface and the return value is only its length.
//
// The length convention: an export writes its answer when `cap` is large enough and always returns
// the number of bytes the answer needed. A caller that passed a small buffer sees a return value
// above its cap, allocates that much and calls again. That is the shape a runtime without a
// reallocating allocator can actually use.
//
// The decoder work happens in the same functions the CLI calls - read_audio_peaks_bytes,
// kba_stats, read_kbs all take slices. Nothing here re-implements a container, because a second
// implementation for wasm would be a second thing to keep in step.

fn write_out(text: &str, out: *mut u8, cap: usize) -> usize {
    let bytes = text.as_bytes();
    if !out.is_null() && cap >= bytes.len() {
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    }
    bytes.len()
}

fn input<'a>(ptr: *const u8, len: usize) -> Option<&'a [u8]> {
    if len == 0 {
        return Some(&[]);
    }
    if ptr.is_null() {
        return None;
    }
    Some(unsafe { std::slice::from_raw_parts(ptr, len) })
}

fn peaks_answer(buf: &[u8], buckets: usize) -> String {
    match crate::peaks::read_audio_peaks_bytes(buf, buckets.max(1)) {
        Ok(r) => Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("channelCount", Json::num(r.channel_count as f64)),
            ("sampleRate", Json::num(r.sample_rate as f64)),
            ("bits", Json::num(r.bits as f64)),
            ("frames", Json::num(r.frames as f64)),
            (
                "peaks",
                Json::arr(
                    r.peaks
                        .iter()
                        .map(|(lo, hi)| Json::arr(vec![Json::num(*lo), Json::num(*hi)]))
                        .collect(),
                ),
            ),
        ])
        .render(),
        Err(note) => Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("note", Json::str(note)),
        ])
        .render(),
    }
}

fn kba_answer(buf: &[u8]) -> String {
    match crate::kba::kba_stats(buf) {
        Ok(stats) => Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("tier", Json::str(&stats.tier)),
            ("sampleRate", Json::num(stats.sample_rate as f64)),
            ("channels", Json::num(stats.channels as f64)),
            ("frames", Json::num(stats.frames as f64)),
            ("bytes", Json::num(stats.bytes as f64)),
            ("pcmBytes", Json::num(stats.pcm_bytes as f64)),
        ])
        .render(),
        Err(note) => Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("note", Json::str(note)),
        ])
        .render(),
    }
}

fn kbs_answer(buf: &[u8]) -> String {
    match crate::parsers::kbmedia::read_kbs(buf) {
        Ok(doc) => doc.render(),
        Err(note) => Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("note", Json::str(note)),
        ])
        .render(),
    }
}

/// The three containers that used to open a path and nothing else.  Each parses from a slice already;
/// what they lacked was an entry point that says so, which is why a page could reach a .kba and a .kbs
/// but not a SoundFont, an .fxp or an LM4 kit.  The wrapper only adds the `ok` envelope, so a caller
/// can tell "parsed" from "refused" without inspecting the document.
fn sf2_answer(buf: &[u8]) -> String {
    match crate::parsers::sf2::parse_sf2(buf) {
        Ok(doc) => Json::obj(vec![("ok", Json::Bool(true)), ("soundfont", doc.to_json())]).render(),
        Err(note) => Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("note", Json::str(note)),
        ])
        .render(),
    }
}

fn fxp_answer(buf: &[u8]) -> String {
    match crate::parsers::fxp::parse_fpch(buf) {
        Ok(doc) => Json::obj(vec![("ok", Json::Bool(true)), ("preset", doc.to_json())]).render(),
        Err(note) => Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("note", Json::str(note)),
        ])
        .render(),
    }
}

fn lm4_answer(buf: &[u8]) -> String {
    // The LM4 kit is a text document rather than a binary container, so the bytes have to be UTF-8
    // before the parser sees them.  A file that is not is refused by name rather than lossily
    // converted: replacing invalid sequences would change the document the answer is supposed to
    // describe, and the caller would have no way to tell.
    let text = match std::str::from_utf8(buf) {
        Ok(text) => text,
        Err(error) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("note", Json::str(format!("not UTF-8: {error}"))),
            ])
            .render()
        }
    };
    match crate::parsers::lm4::parse_lm4_kit(text) {
        Ok(doc) => Json::obj(vec![("ok", Json::Bool(true)), ("kit", doc.to_json())]).render(),
        Err(note) => Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("note", Json::str(note)),
        ])
        .render(),
    }
}

/// The wave envelope of a WAV or AIFF stream the caller holds in memory.
#[no_mangle]
pub extern "C" fn kid_peaks(ptr: *const u8, len: usize, buckets: usize, out: *mut u8, cap: usize) -> usize {
    let text = match input(ptr, len) {
        Some(slice) => peaks_answer(slice, buckets),
        None => "{\"ok\":false,\"note\":\"missing input pointer\"}".to_string(),
    };
    write_out(&text, out, cap)
}

/// The header facts of a .kba container: tier, rate, channels, frames, sizes.
#[no_mangle]
pub extern "C" fn kid_kba_stats(ptr: *const u8, len: usize, out: *mut u8, cap: usize) -> usize {
    let text = match input(ptr, len) {
        Some(slice) => kba_answer(slice),
        None => "{\"ok\":false,\"note\":\"missing input pointer\"}".to_string(),
    };
    write_out(&text, out, cap)
}

/// A .kbs score as JSON, or a refusal naming what the container got wrong.
#[no_mangle]
pub extern "C" fn kid_read_kbs(ptr: *const u8, len: usize, out: *mut u8, cap: usize) -> usize {
    let text = match input(ptr, len) {
        Some(slice) => kbs_answer(slice),
        None => "{\"ok\":false,\"note\":\"missing input pointer\"}".to_string(),
    };
    write_out(&text, out, cap)
}

/// A SoundFont as JSON, from bytes.  The parser never needed a path - only its entry point asked for
/// one, which was the whole of what kept a page away from the format.
#[no_mangle]
pub extern "C" fn kid_read_sf2(ptr: *const u8, len: usize, out: *mut u8, cap: usize) -> usize {
    let text = match input(ptr, len) {
        Some(slice) => sf2_answer(slice),
        None => "{\"ok\":false,\"note\":\"missing input pointer\"}".to_string(),
    };
    write_out(&text, out, cap)
}

/// An .fxp preset as JSON, from bytes.
#[no_mangle]
pub extern "C" fn kid_read_fxp(ptr: *const u8, len: usize, out: *mut u8, cap: usize) -> usize {
    let text = match input(ptr, len) {
        Some(slice) => fxp_answer(slice),
        None => "{\"ok\":false,\"note\":\"missing input pointer\"}".to_string(),
    };
    write_out(&text, out, cap)
}

/// An LM4 kit as JSON, from its text.
#[no_mangle]
pub extern "C" fn kid_read_lm4(ptr: *const u8, len: usize, out: *mut u8, cap: usize) -> usize {
    let text = match input(ptr, len) {
        Some(slice) => lm4_answer(slice),
        None => "{\"ok\":false,\"note\":\"missing input pointer\"}".to_string(),
    };
    write_out(&text, out, cap)
}
