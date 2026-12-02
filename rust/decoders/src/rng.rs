// Random bytes, from the platform, or not at all.
//
// This exists because sealing a bundle needs an iv and GCM does not tolerate a repeated one: two
// messages under the same key and iv turn the keystream into a reusable one, and the second
// ciphertext stops being an encryption. A number derived from a clock is therefore not "a bit
// weak" - it is a broken sealer that produces files that look sealed.
//
// So the contract here is deliberately narrow: fill the buffer from the operating system's source,
// and if that source cannot be reached, return an error. There is no fallback path, because a
// fallback is exactly the thing that must not exist.
//
// The crate carries no dependencies, so each platform is a few lines of its own:
//   - Windows: SystemFunction036 (RtlGenRandom) out of advapi32. ProcessPrng in bcryptprimitives
//
//     would be the modern call, but its import library is not present in every SDK - linking
//     against it fails with LNK1181 on this machine - and a randomness source that does not link
//     is not a randomness source. RtlGenRandom is the older entry point and reaches the same
//     system generator.
//   - Unix: /dev/urandom.
//   - wasm32: a C-ABI function the host supplies, matching the style of wasm.rs - a browser page
//     has crypto.getRandomValues and nothing else, so the caller has to bring it in.
//   - anything else: an error, not a guess.
#[cfg(windows)]
mod platform {
    #[link(name = "advapi32")]
    extern "system" {
        /// BOOLEAN SystemFunction036(PVOID, ULONG): non-zero on success.
        fn SystemFunction036(data: *mut u8, len: u32) -> u8;
    }

    pub fn fill(buf: &mut [u8]) -> Result<(), String> {
        if buf.is_empty() {
            return Ok(());
        }
        if buf.len() > u32::MAX as usize {
            return Err("one randomness request cannot exceed 4 GiB".to_string());
        }
        if unsafe { SystemFunction036(buf.as_mut_ptr(), buf.len() as u32) } == 0 {
            return Err("the platform refused a randomness request".to_string());
        }
        Ok(())
    }
}

#[cfg(all(unix, not(target_family = "wasm")))]
mod platform {
    use std::io::Read;

    pub fn fill(buf: &mut [u8]) -> Result<(), String> {
        if buf.is_empty() {
            return Ok(());
        }
        let mut source = std::fs::File::open("/dev/urandom")
            .map_err(|e| format!("the platform randomness source cannot be opened: {e}"))?;
        source
            .read_exact(buf)
            .map_err(|e| format!("the platform randomness source could not be read: {e}"))
    }
}

#[cfg(target_family = "wasm")]
mod platform {
    // The import module has to be named, or rust-lld treats this as an undefined symbol instead of
    // an import: wasm32-unknown-unknown resolves C symbols at link time, so without this attribute
    // `kid_random_fill` fails the link rather than becoming something the host supplies. It went
    // unnoticed until an export actually reached rng, because nothing before that kept a reference
    // to it and the linker dropped the whole path.
    #[link(wasm_import_module = "env")]
    extern "C" {
        /// Supplied by the host: fill `len` bytes at `buf` and return non-zero on success.
        fn kid_random_fill(buf: *mut u8, len: usize) -> i32;
    }

    pub fn fill(buf: &mut [u8]) -> Result<(), String> {
        if buf.is_empty() {
            return Ok(());
        }
        if unsafe { kid_random_fill(buf.as_mut_ptr(), buf.len()) } == 0 {
            return Err("the host does not provide randomness".to_string());
        }
        Ok(())
    }
}

#[cfg(not(any(windows, unix, target_family = "wasm")))]
mod platform {
    pub fn fill(_buf: &mut [u8]) -> Result<(), String> {
        Err("no randomness source is known on this platform".to_string())
    }
}

pub fn fill(buf: &mut [u8]) -> Result<(), String> {
    platform::fill(buf)
}

/// Twelve bytes for a GCM iv, which is the length every implementation takes without a hashing step.
pub fn iv() -> Result<[u8; 12], String> {
    let mut out = [0u8; 12];
    fill(&mut out)?;
    Ok(out)
}

/// Sixteen bytes for a key salt.
pub fn salt() -> Result<[u8; 16], String> {
    let mut out = [0u8; 16];
    fill(&mut out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_comes_back_full_and_not_all_zero() {
        let mut buf = [0u8; 64];
        fill(&mut buf).expect("the platform should have a source");
        // All-zero is the shape a broken source takes, so it is worth refusing even in a test.
        assert!(buf.iter().any(|b| *b != 0), "the source returned 64 zero bytes");
    }

    #[test]
    fn two_requests_do_not_agree() {
        let a = iv().expect("source");
        let b = iv().expect("source");
        assert_ne!(a, b, "two ivs came back identical, which would make GCM unsafe");
    }

    #[test]
    fn an_empty_request_is_not_an_error() {
        let mut empty: [u8; 0] = [];
        assert!(fill(&mut empty).is_ok());
    }
}
