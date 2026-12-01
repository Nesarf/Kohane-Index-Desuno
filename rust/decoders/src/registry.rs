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
            rust_ops: &["kbs", "kbw", "kbm", "adpcm-encode", "flac-encode", "kba", "kbb", "kbi", "ztdw", "mix", "peaks", "sweep", "export"],
            dispatched: &["kba", "kbb", "ztdw", "kbi", "mix", "kbm", "kbw", "peaks", "sweep", "export"],
        },
        // kbv used to sit in library_audio's list above and was never an op of this tool, which is
        // the same mistake sf2/fxp/lm4 made for library_format one entry down. Nothing in lib/tools
        // answers op=="kbv": a .kbv view layout is written beside a .kbs (op=kbs takes a `layout`
        // parameter and writes the companion file), it is a media kind kpb-build seals and
        // kpb-verify proves, and the writer and reader in parsers/kbmedia.rs are reachable through
        // those two ops and through `kohane-decoder kb read|write kbv`. That makes the container
        // real and leaves the tool without an op for it - the file is the capability, not the op.
        // A judge now asserts the absence so that giving it a branch is a decision rather than a
        // quiet re-listing.
        // The three parsers sf2, fxp and lm4 used to be listed here, and they were never ops of
        // this tool: nothing in lib/tools answers op=="sf2", op=="fxp" or op=="lm4", so the entry
        // described an absorbed capability in a field that names absorbed operations. The parsers
        // are real and the wasm surface exports three of them, but rust-core and wasm are the goals
        // that record that, not this map. A registry that lists an op the tool does not have is
        // worse than a short one: it is what a later round reads before deciding nothing is left.
        ToolSurface { name: "library_format", rust_ops: &["kpb-build", "kpb-verify"], dispatched: &["kpb-build", "kpb-verify"] },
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
        // Thirteen: the fourteen it carried minus kbv, which was never an op of this tool. The
        // count is the weakest thing this judge can say, so the names carry the rest below.
        assert_eq!(audio.rust_ops.len(), 13);
        // Ten since kbw was wired, nine before it. The count moves when a branch is added, not when
        // a body is deleted - and the branch is what makes it the only answer.
        assert_eq!(audio.dispatched.len(), 10);
        let fmt = all.iter().find(|t| t.name == "library_format").unwrap();
        // This used to read `fmt.rust_ops.len() == 5`, and it passed for three rounds while three
        // of those five names were parsers that no op of this tool could reach. A count says
        // nothing about what the names mean; the assertion is about the names now.
        assert_eq!(fmt.rust_ops, &["kpb-build", "kpb-verify"]);
        assert_eq!(fmt.dispatched, &["kpb-build", "kpb-verify"]);
    }

    #[test]
    fn the_view_layout_is_not_an_op_of_library_audio() {
        // A .kbv is a companion file and a media kind, not a tool op, and this asserts the absence
        // on purpose. If a later round gives it a branch, this judge fails together with the
        // registry - which is the moment to decide whether the tool wants an op=kbv rather than to
        // widen the list quietly.
        let all = tools();
        let audio = all.iter().find(|t| t.name == "library_audio").unwrap();
        assert!(!audio.rust_ops.contains(&"kbv"));
        assert!(!audio.dispatched.contains(&"kbv"));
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
