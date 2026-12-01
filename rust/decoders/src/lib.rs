// The library half of the verification brick: encoders as reusable modules, so both the CLI and
// the tests exercise the same code the JS side is cross-checked against.
pub mod adpcm;
pub mod aes;
pub mod bitwriter;
pub mod decode;
pub mod dispatch;
pub mod export;
pub mod flac;
pub mod json;
pub mod kba;
pub mod kbb;
pub mod kbi;
pub mod kbs;
pub mod kpb;
pub mod md5;
pub mod mix;
pub mod parsers;
pub mod peaks;
pub mod registry;
pub mod rng;
pub mod roles;
pub mod sha256;
pub mod sweep;
pub mod synth;
pub mod zlib;
pub mod ztdw;
pub mod wasm;
