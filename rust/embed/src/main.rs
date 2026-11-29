// A binary that carries the piece and reports it from inside.
//
// This is the half of "a piece embeddable in an exe" that had never been done: everything up to now
// produced the .kpb next to the build, and nothing had ever put one inside an executable.
// `include_bytes!` is the honest mechanism - the compiler places the bytes in the binary's data
// section, so their presence is a build-time fact rather than a run-time claim, and stripping them
// out would take a second binary rather than a flag.
//
// What this proves without the seal key: that the payload is present, that it is the same bytes the
// build wrote (a digest the caller can compare against the file), and that the envelope's own plain
// header reads. Opening the seal needs the installation's master secret, which lives on the JS side
// and is a different question from whether the bytes travelled.
use kohane_decoder::sha256;

static BUNDLE: &[u8] = include_bytes!("../bundle.kpb");

/// Read one scalar out of the envelope's plain text. The envelope is a single object, and a JSON
/// parser here would be a second implementation of something the JS side already owns - so this
/// looks for the key and stops at the next separator, which is enough for the three fields it wants.
fn pick<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\"{key}\":");
    let at = text.find(&needle)? + needle.len();
    let rest = &text[at..];
    let end = rest.find(|c: char| c == ',' || c == '}' || c == '\n').unwrap_or(rest.len());
    Some(rest[..end].trim().trim_matches('"'))
}

fn main() {
    println!("bytes: {}", BUNDLE.len());
    println!("sha256: {}", sha256::digest_hex(BUNDLE));

    // The envelope has two spellings and both keep their plain header at the front: v1 is a JSON
    // document whose sealed record is hex, v2 is a short JSON header followed by the ciphertext as
    // bytes. Reading the header means reading the first bytes in either case - converting the whole
    // payload through a lossy UTF-8 pass would copy tens of MB of ciphertext to look at a
    // couple of hundred bytes of it.
    let binary = BUNDLE.len() >= 8 && &BUNDLE[0..4] == b"KPB2";
    let text = if binary {
        let header_len = u16::from_le_bytes([BUNDLE[6], BUNDLE[7]]) as usize;
        let end = (8 + header_len).min(BUNDLE.len());
        String::from_utf8_lossy(&BUNDLE[8..end]).into_owned()
    } else {
        String::from_utf8_lossy(BUNDLE).into_owned()
    };
    let sealed = if binary {
        text.contains("\"sens\":1") && text.contains("\"iv\":")
    } else {
        text.contains("\"sealed\":{")
    };
    println!("marker: {}", if text.contains("\"format\":\"kohane-bundle\"") { "yes" } else { "no" });
    println!("version: {}", pick(&text, "version").unwrap_or("none"));
    println!("sealed: {}", if sealed { "yes" } else { "no" });
}
