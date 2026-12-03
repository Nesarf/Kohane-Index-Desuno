// The tool-surface registry: which of KID's model-facing tools exist, which ops the Rust core has
// absorbed, and which of those the exec dispatch has actually wired. The JS thin shell reads this
// to route an op: a wired op runs in Rust, an absorbed-but-unwired op can run in Rust through the
// subcommands, and everything else stays on the JS side by default. The registry is a map, not a
// claim of completeness.
//
// The tool list mirrors lib/core.mjs TOOLS (17 entries as of this port); the rust_ops lists name
// only what this crate really implements, each verified by the selfcheck cross-check section; the
// dispatched lists name what `kohane-decoder op <tool> <op>` answers in place of the JS original.
use crate::json::Json;

pub struct ToolSurface {
    pub name: &'static str,
    pub rust_ops: &'static [&'static str],
    pub dispatched: &'static [&'static str],
}

pub fn tools() -> Vec<ToolSurface> {
    vec![
        ToolSurface { name: "library_record", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_index", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_query", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_detect", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_sniff", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_flp", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_vcs", rust_ops: &[], dispatched: &[] },
        ToolSurface {
            name: "library_audio",
            rust_ops: &["kbs", "kbw", "kbm", "kba", "kbb", "kbi", "ztdw", "mix", "peaks", "sweep", "export", "matroska", "isobmff", "ogg", "unity-asset"],
            dispatched: &["kba", "kbb", "ztdw", "kbi", "mix", "kbm", "kbw", "kbs", "peaks", "sweep", "export", "matroska", "isobmff", "ogg", "unity-asset"],
        },
        // Three names used to sit in library_audio's list above and none of them was an op of this
        // tool - the same mistake sf2/fxp/lm4 made for library_format one entry down.
        //
        // kbv: nothing in lib/tools answers op == 'kbv'. A .kbv view layout is written beside a .kbs
        // (op=kbs takes a `layout` parameter and writes the companion file), it is a media kind that
        // kpb-build seals and kpb-verify proves, and the writer and reader in parsers/kbmedia.rs are
        // reachable through those two ops and through `kohane-decoder kb read|write kbv`. The
        // container is real; the file is where it lives.
        //
        // adpcm-encode and flac-encode match nothing at all. The crate's encoder is adpcm_encode and
        // it is reached through op=kba's tier; the JS module calls itself flac-encoder and its
        // encoder is reached through op=export's format. library_audio's own refusal lists every op
        // it accepts, and neither name is in it. These were the least honest kind of entry: not a
        // capability recorded in the wrong field, but a name nothing in either language answers to.
        //
        // A judge asserts all three absences on purpose, so that giving one of them a real branch is
        // a decision someone has to make out loud rather than a quiet re-listing.
        // The three parsers sf2, fxp and lm4 used to be listed here, and they were never ops of
        // this tool: nothing in lib/tools answers op=="sf2", op=="fxp" or op=="lm4", so the entry
        // described an absorbed capability in a field that names absorbed operations. The parsers
        // are real and the wasm surface exports three of them, but rust-core and wasm are the goals
        // that record that, not this map. A registry that lists an op the tool does not have is
        // worse than a short one: it is what a later round reads before deciding nothing is left.
        // kbo is the first name added to this list since the three parsers left it, and it arrives
        // the other way round: a real op that answers from the sixth container, rather than a
        // capability listed in a field that names operations. The container could be read from the
        // command line already; what it lacked was an op, which is the only shape the JS bridge can
        // call, so a page could not ask it anything.
        ToolSurface { name: "library_format", rust_ops: &["kbo", "kpb-build", "kpb-verify"], dispatched: &["kbo", "kpb-build", "kpb-verify"] },
        ToolSurface { name: "library_plugin", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_sessions", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_decrypt", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_export", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_encoding", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_adb", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "analyze_object", rust_ops: &[], dispatched: &[] },
        ToolSurface { name: "library_environment", rust_ops: &[], dispatched: &[] },
    ]
}

pub fn render() -> String {
    let items: Vec<Json> = tools()
        .into_iter()
        .map(|t| {
            let ops: Vec<Json> = t
                .rust_ops
                .iter()
                .map(|op| {
                    Json::Obj(vec![
                        ("id".into(), Json::str(*op)),
                        ("surface".into(), Json::str(if t.dispatched.contains(op) { "rust" } else { "rust-subcommand" })),
                    ])
                })
                .collect();
            Json::Obj(vec![
                ("name".into(), Json::str(t.name)),
                ("rustOps".into(), Json::arr(ops)),
                ("dispatched".into(), Json::arr(t.dispatched.iter().map(|op| Json::str(*op)).collect())),
            ])
        })
        .collect();
    Json::Obj(vec![
        ("engine".into(), Json::str("rust-core")),
        ("tools".into(), Json::arr(items)),
    ])
    .render()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_lists_all_seventeen_tools() {
        let all = tools();
        assert_eq!(all.len(), 17);
        assert!(all.iter().any(|t| t.name == "library_audio"));
        assert!(all.iter().any(|t| t.name == "library_format"));
        assert!(all.iter().any(|t| t.name == "analyze_object"));
        let audio = all.iter().find(|t| t.name == "library_audio").unwrap();
        // Fifteen names in each list, and they are the same fifteen. This is the state the whole
        // line of work was for: nothing in library_audio is absorbed without a branch that reaches
        // it. The last four are matroska, isobmff, ogg and unity-asset, which arrived with their own
        // readers rather than being wired from ones that already existed, so the name comparison
        // below is what proves each arm is real.
        assert_eq!(audio.rust_ops.len(), 15);
        assert_eq!(audio.dispatched.len(), 15);
        // A count can be right while the lists disagree, so the judge compares the names. A name
        // added to rust_ops without a dispatch arm fails here rather than sitting unnoticed as
        // "absorbed but unwired", which is the exact failure the four rounds before this one were
        // spent removing one at a time.
        let mut absorbed: Vec<&str> = audio.rust_ops.to_vec();
        let mut wired: Vec<&str> = audio.dispatched.to_vec();
        absorbed.sort_unstable();
        wired.sort_unstable();
        assert_eq!(absorbed, wired, "library_audio has an absorbed op that no branch reaches");
        let fmt = all.iter().find(|t| t.name == "library_format").unwrap();
        // This used to read `fmt.rust_ops.len() == 5`, and it passed for three rounds while three
        // of those five names were parsers that no op of this tool could reach. A count says
        // nothing about what the names mean; the assertion is about the names now.
        assert_eq!(fmt.rust_ops, &["kbo", "kpb-build", "kpb-verify"]);
        assert_eq!(fmt.dispatched, &["kbo", "kpb-build", "kpb-verify"]);
    }

    #[test]
    fn names_that_are_not_ops_stay_out_of_the_op_lists() {
        // See the comment above library_audio's entry: kbv is a container whose file is the
        // capability, while adpcm-encode and flac-encode are names nothing in either language
        // answers to - adpcm_encode is reached through op=kba's tier, encode_flac through op=export's
        // format. All three used to sit in rust_ops.
        //
        // This asserts the absence on purpose, so a later round that wants one of them as a real op
        // has to delete this judge and write down why. That is the moment the decision should
        // happen, rather than a quiet re-listing that the next reader cannot tell from an oversight.
        let all = tools();
        let audio = all.iter().find(|t| t.name == "library_audio").unwrap();
        for name in ["kbv", "adpcm-encode", "flac-encode"] {
            assert!(!audio.rust_ops.contains(&name), "{name} is not an op of library_audio");
            assert!(!audio.dispatched.contains(&name), "{name} is not an op of library_audio");
        }
    }

    #[test]
    fn dispatched_ops_are_absorbed_ops() {
        for t in tools() {
            for op in t.dispatched {
                assert!(t.rust_ops.contains(op), "{} dispatches {} but has not absorbed it", t.name, op);
            }
        }
    }
}
