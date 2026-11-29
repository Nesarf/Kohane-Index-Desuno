// The wasm export layer: the smallest surface that proves the decoder core runs inside a
// browser-shaped runtime. Bytes cross through linear memory - the caller takes a buffer, writes,
// calls, reads the result back, releases - because that is the only channel wasm32-unknown-unknown
// offers. Nothing here touches the filesystem: the six path-reading functions in this crate compile
// on wasm32 and would panic if called, so the exports deliberately stop at byte input.
//
// The functions are C-ABI and the strings are plain ASCII hex, so a caller needs no glue beyond
// reading the module's memory.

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
    1
}
