// A missing payload must not break the build. The embedding has to compile before there is a piece
// to embed - a fresh checkout has no bundle.kpb, and an empty payload that reports itself as empty is
// a better answer than a compiler error about a path nobody has written yet.
fn main() {
    let path = std::path::Path::new("bundle.kpb");
    if !path.exists() {
        std::fs::write(path, b"").expect("write the placeholder payload");
    }
    println!("cargo:rerun-if-changed=bundle.kpb");
}
