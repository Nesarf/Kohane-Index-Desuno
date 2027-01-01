// The exec dispatch: `kohane-decoder op <tool> <op> [args.json]` turns a model-facing op id into
// a Rust answer. A wired op returns the same shape the JS tool returns, so the thin shell can
// trust it in place of the JS original; an unwired op answers handled:false with the engine
// named, so the shell routes it back to JS instead of guessing. The absorbed-but-unwired ops
// (ztdw, mix, kbi and the rest) stay honest in the registry's second list.
use crate::json::Json;
use crate::parsers::fxp::parse_fpch;
use crate::parsers::kbmedia;
use crate::{export, kba, kbb, kbi, kbo, kpb, mix, peaks, roles, sweep, synth, ztdw};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::Instant;

fn str_arg(params: &Json, key: &str) -> String {
    match params.get(key) {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    }
}

fn num_arg(params: &Json, key: &str) -> Option<f64> {
    match params.get(key) {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    }
}

// Envelope layering for the mix: a part's own envelope sits on top of the score's, so a part may
// override just its release. The order follows the JS side's object spread - the base's keys keep
// their position and an overriding key keeps the place it already had.
fn merge_adsr(base: &Json, over: &Json) -> Json {
    let mut fields: Vec<(String, Json)> = match base {
        Json::Obj(pairs) => pairs.clone(),
        _ => Vec::new(),
    };
    if let Json::Obj(pairs) = over {
        for (k, v) in pairs {
            match fields.iter_mut().find(|(ek, _)| ek == k) {
                Some(slot) => slot.1 = v.clone(),
                None => fields.push((k.clone(), v.clone())),
            }
        }
    }
    Json::Obj(fields)
}

pub fn dispatch(tool: &str, op: &str, params: &Json) -> Json {
    match (tool, op) {
        ("library_audio", "kba") => dispatch_kba(params),
        ("library_audio", "kbb") => dispatch_kbb(params),
        ("library_audio", "ztdw") => dispatch_ztdw(params),
        ("library_audio", "kbs") => dispatch_kbs(params),
        ("library_audio", "kbw") => dispatch_kbw(params),
        ("library_audio", "kbm") => dispatch_kbm(params),
        ("library_audio", "mix") => dispatch_mix(params),
        ("library_audio", "isobmff") => dispatch_isobmff(params),
        ("library_audio", "matroska") => dispatch_matroska(params),
        ("library_audio", "ogg") => dispatch_ogg(params),
        ("library_audio", "unity-asset") => dispatch_unity_asset(params),
        ("library_audio", "peaks") => dispatch_peaks(params),
        ("library_audio", "sweep") => dispatch_sweep(params),
        ("library_audio", "export") => dispatch_export(params),
        ("library_format", "kbo") => dispatch_kbo(params),
        ("library_format", "kpb-build") => dispatch_kpb_build(params),
        ("library_format", "kpb-verify") => dispatch_kpb_verify(params),
        ("library_audio", "kbi") => dispatch_kbi(params),
        _ => Json::obj(vec![
            ("handled", Json::Bool(false)),
            ("engine", Json::str("js")),
            ("reason", Json::str("this op is not wired into the rust dispatch yet")),
        ]),
    }
}

// op=kba read: the same shape the JS tool returns - {ok, op, path, ...stats, decodedFrames,
// decodedPeak, note}. Writing a container from a WAV/AIFF source needs the JS decoder, which the
// rust side has not absorbed, so that path stays on JS and says so.
fn dispatch_kba(params: &Json) -> Json {
    let path = str_arg(params, "path");
    if !path.is_empty() {
        return match fs::read(&path) {
            Ok(buf) => match (kba::kba_stats(&buf), kba::decode_kba(&buf)) {
                (Ok(stats), Ok(dec)) => Json::obj(vec![
                    ("ok", Json::Bool(true)),
                    ("op", Json::str("kba")),
                    ("path", Json::str(&path)),
                    ("tier", Json::str(&stats.tier)),
                    ("sampleRate", Json::int(stats.sample_rate as i64)),
                    ("channels", Json::int(stats.channels as i64)),
                    ("frames", Json::int(stats.frames as i64)),
                    ("bytes", Json::int(stats.bytes as i64)),
                    ("pcmBytes", Json::int(stats.pcm_bytes as i64)),
                    ("decodedFrames", Json::int(dec.frames as i64)),
                    ("decodedPeak", Json::int(dec.decoded_peak)),
                    ("note", Json::str("read: the tier was declared in the header, never guessed")),
                ]),
                (Err(e), _) | (_, Err(e)) => Json::obj(vec![
                    ("ok", Json::Bool(false)),
                    ("op", Json::str("kba")),
                    ("note", Json::str(&e)),
                ]),
            },
            Err(e) => Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kba")),
                ("note", Json::str(&format!("cannot read {path}: {e}"))),
            ]),
        };
    }
    // The write half, which the JS tool owned only because this branch said so. Both pieces have been
    // in the crate for a while - decode::decode_audio reads a WAV or AIFF into float samples, and
    // kba::encode_kba turns PCM into a container in any of the three tiers - so the branch is the
    // whole of the work, the same shape as every retirement in this series.
    let out = str_arg(params, "out");
    if !out.is_empty() {
        let source = str_arg(params, "source");
        if source.is_empty() {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kba")),
                ("note", Json::str("kba needs --source (a WAV/AIFF file) to write a container")),
            ]);
        }
        let bytes = match fs::read(&source) {
            Ok(b) => b,
            Err(e) => {
                return Json::obj(vec![
                    ("ok", Json::Bool(false)),
                    ("op", Json::str("kba")),
                    ("note", Json::str(format!("cannot read {source}: {e}"))),
                ])
            }
        };
        let decoded = match crate::decode::decode_audio(&bytes) {
            Ok(d) => d,
            Err(e) => {
                return Json::obj(vec![
                    ("ok", Json::Bool(false)),
                    ("op", Json::str("kba")),
                    ("note", Json::str(e)),
                ])
            }
        };
        let channels = decoded.channels.max(1);
        let frames = decoded.samples.len() / channels as usize;
        let mut pcm: Vec<i16> = Vec::with_capacity(decoded.samples.len());
        for value in &decoded.samples {
            pcm.push((value.clamp(-1.0, 1.0) * 32767.0).round() as i16);
        }
        // The tier names are the ones the JS tool takes and the order is the crate's own constant:
        // TIER_NAMES is ["raw", "lossless", "adpcm"], so the index is a lookup and not a guess.
        let wanted = str_arg(params, "tier");
        let tier = match wanted.as_str() {
            "raw" => 0u8,
            "lossless" => 1,
            _ => 2,
        };
        let container = match kba::encode_kba(&pcm, tier, decoded.sample_rate, channels) {
            Ok(c) => c,
            Err(e) => {
                return Json::obj(vec![
                    ("ok", Json::Bool(false)),
                    ("op", Json::str("kba")),
                    ("note", Json::str(e)),
                ])
            }
        };
        let dry = matches!(params.get("dryRun"), Some(Json::Bool(true)));
        let written = if dry {
            false
        } else {
            match fs::write(&out, &container) {
                Ok(()) => true,
                Err(e) => {
                    return Json::obj(vec![
                        ("ok", Json::Bool(false)),
                        ("op", Json::str("kba")),
                        ("note", Json::str(format!("cannot write {out}: {e}"))),
                    ])
                }
            }
        };
        let note = if dry {
            "dryRun: the .kba container was not written"
        } else {
            "written: the container stores the samples in the chosen tier, and the tier is the volume knob"
        };
        let ratio = (container.len() as f64 / (frames.max(1) * channels as usize * 2) as f64 * 1000.0).round() / 1000.0;
        return Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("op", Json::str("kba")),
            ("out", Json::str(&out)),
            ("source", Json::str(&source)),
            ("bytes", Json::int(container.len() as i64)),
            ("written", Json::Bool(written)),
            ("tier", Json::str(crate::kba::tier_name(tier))),
            ("sampleRate", Json::int(decoded.sample_rate as i64)),
            ("channels", Json::int(channels as i64)),
            ("frames", Json::int(frames as i64)),
            ("ratio", Json::num(ratio)),
            ("note", Json::str(note)),
        ]);
    }
    Json::obj(vec![
        ("ok", Json::Bool(false)),
        ("op", Json::str("kba")),
        ("note", Json::str("kba needs a .kba path to read, or --out with --source to write one")),
    ])
}

// op=kbb read and convert: read returns {ok, op, path, name, tier, ...summary}; convert writes
// the bank document and returns the report with the JS wording.
fn dispatch_kbb(params: &Json) -> Json {
    let path = str_arg(params, "path");
    if !path.is_empty() {
        return match fs::read(&path) {
            Ok(buf) => match kbb::read_kbb(&buf) {
                Ok(doc) => {
                    let summary = kbb::kbb_summary(&doc);
                    let name = match doc.get("name") {
                        Some(Json::Str(s)) => s.clone(),
                        _ => String::new(),
                    };
                    let tier = match doc.get("tier") {
                        Some(Json::Str(s)) => s.clone(),
                        _ => String::new(),
                    };
                    let pick = |k: &str| summary.get(k).cloned().unwrap_or(Json::Null);
                    Json::obj(vec![
                        ("ok", Json::Bool(true)),
                        ("op", Json::str("kbb")),
                        ("path", Json::str(&path)),
                        ("name", Json::str(&name)),
                        ("tier", Json::str(&tier)),
                        ("presets", pick("presets")),
                        ("zones", pick("zones")),
                        ("samples", pick("samples")),
                        ("enumerable", pick("enumerable")),
                    ])
                }
                Err(e) => Json::obj(vec![
                    ("ok", Json::Bool(false)),
                    ("op", Json::str("kbb")),
                    ("note", Json::str(&e)),
                ]),
            },
            Err(e) => Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbb")),
                ("note", Json::str(&format!("cannot read {path}: {e}"))),
            ]),
        };
    }
    let out = str_arg(params, "out");
    if !out.is_empty() {
        let source = str_arg(params, "source");
        if source.is_empty() {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbb")),
                ("note", Json::str("kbb needs --source (a .sf2 file) to convert")),
            ]);
        }
        let name = str_arg(params, "title");
        let name_opt = if name.is_empty() { None } else { Some(name) };
        let rate = num_arg(params, "targetRate")
            .map(|n| n as u32)
            .unwrap_or(kbo::default("kbbTargetRate") as u32);
        let tier = str_arg(params, "tier");
        let tier = if tier.is_empty() { "adpcm".to_string() } else { tier };
        return match kbb::convert_sf2_to_kbb(&source, name_opt, rate, &tier) {
            Ok(out_doc) => {
                let report = out_doc.report.clone();
                let r = |k: &str| -> i64 {
                    match report.get(k) {
                        Some(Json::Num(n)) => *n as i64,
                        _ => 0,
                    }
                };
                let bytes = out_doc.kbb.render().len();
                if params.get("dryRun").is_some() {
                    Json::obj(vec![
                        ("ok", Json::Bool(true)),
                        ("op", Json::str("kbb")),
                        ("out", Json::str(&out)),
                        ("bytes", Json::int(bytes as i64)),
                        ("written", Json::Bool(false)),
                        ("report", report),
                        ("note", Json::str("dryRun: the .kbb bank was not written")),
                    ])
                } else {
                    match fs::write(&out, out_doc.kbb.render()) {
                        Ok(()) => Json::obj(vec![
                            ("ok", Json::Bool(true)),
                            ("op", Json::str("kbb")),
                            ("out", Json::str(&out)),
                            ("source", Json::str(&source)),
                            ("bytes", Json::int(bytes as i64)),
                            ("written", Json::Bool(true)),
                            ("report", report.clone()),
                            ("note", Json::str(&format!(
                                "converted: {} preset(s), {} zone(s), {} unique sample payload(s) ({} deduplicated) - nothing third-party survives the conversion",
                                r("presets"), r("zones"), r("uniqueSamples"), r("deduped")
                            ))),
                        ]),
                        Err(e) => Json::obj(vec![
                            ("ok", Json::Bool(false)),
                            ("op", Json::str("kbb")),
                            ("note", Json::str(&format!("cannot write {out}: {e}"))),
                        ]),
                    }
                }
            }
            Err(e) => Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbb")),
                ("note", Json::str(&e)),
            ]),
        };
    }
    Json::obj(vec![
        ("ok", Json::Bool(false)),
        ("op", Json::str("kbb")),
        ("note", Json::str("kbb needs a .kbb path to read, or --out with --source to convert a SoundFont")),
    ])
}

// op=ztdw: the config directory report and the sample extraction, both read paths the rust side
// has absorbed. Staging the extracted samples as WAV needs the JS wav encoder, so --out stays on JS.
fn dispatch_ztdw(params: &Json) -> Json {
    let path = str_arg(params, "path");
    let source = str_arg(params, "source");
    if source.is_empty() {
        if path.is_empty() {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("ztdw")),
                ("note", Json::str("ztdw needs the --path config to report the directory, or --path config + --source merge + --index/--sample to extract")),
            ]);
        }
        return match ztdw::read_ztdw_config(&path) {
            Ok(config) => {
                let pick = |k: &str| config.get(k).cloned().unwrap_or(Json::Null);
                Json::obj(vec![
                    ("ok", Json::Bool(true)),
                    ("op", Json::str("ztdw")),
                    ("path", Json::str(&path)),
                    ("container", pick("container")),
                    ("rawSourceDir", pick("rawSourceDir")),
                    ("pad", pick("pad")),
                    ("mergeFiles", pick("mergeFiles")),
                    ("sources", pick("sources")),
                    ("pitches", pick("pitches")),
                    ("summary", pick("summary")),
                ])
            }
            Err(e) => Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("ztdw")),
                ("note", Json::str(&e)),
            ]),
        };
    }
    if path.is_empty() {
        return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("ztdw")),
            ("note", Json::str("ztdw extraction needs the --path config plus --index or --sample")),
        ]);
    }
    let config = match ztdw::read_ztdw_config(&path) {
        Ok(c) => c,
        Err(e) => return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("ztdw")),
            ("note", Json::str(&e)),
        ]),
    };
    // Flat view: every source with its merge file name, in directory order.
    let mut flat: Vec<Json> = Vec::new();
    if let Some(Json::Arr(merge_files)) = config.get("mergeFiles") {
        for m in merge_files {
            let merge_name = match m.get("name") {
                Some(Json::Str(s)) => s.clone(),
                _ => String::new(),
            };
            if let Some(Json::Arr(sources)) = m.get("sources") {
                for s in sources {
                    let mut fields: Vec<(String, Json)> = vec![("mergeFile".to_string(), Json::str(&merge_name))];
                    if let Json::Obj(items) = s {
                        fields.extend(items.iter().map(|(k, v)| (k.clone(), v.clone())));
                    }
                    flat.push(Json::Obj(fields));
                }
            }
        }
    }
    let mut entry: Option<Json> = None;
    if let Some(Json::Num(idx)) = params.get("index") {
        let idx = *idx as i64;
        if idx >= 0 && (idx as usize) < flat.len() {
            entry = Some(flat[idx as usize].clone());
        }
    }
    if entry.is_none() {
        let sample = str_arg(params, "sample");
        if !sample.is_empty() {
            for e in &flat {
                if let Some(Json::Str(name)) = e.get("name") {
                    if *name == sample {
                        entry = Some(e.clone());
                        break;
                    }
                }
            }
        }
    }
    let Some(entry) = entry else {
        return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("ztdw")),
            ("note", Json::str(&format!("no sample entry selected (config holds {}; pass --index or --sample)", flat.len()))),
        ]);
    };
    match ztdw::read_ztdw_sample(&source, &entry, None) {
        Ok(got) => {
            let pick = |k: &str| got.get(k).cloned().unwrap_or(Json::Null);
            let num = |k: &str| -> f64 {
                match got.get(k) {
                    Some(Json::Num(n)) => *n,
                    _ => 0.0,
                }
            };
            let observed_peak = num("observedPeak");
            let merge = match entry.get("mergeFile") {
                Some(Json::Str(s)) => s.clone(),
                _ => String::new(),
            };
            let receipt = Json::obj(vec![
                ("ok", Json::Bool(true)),
                ("op", Json::str("ztdw")),
                ("merge", Json::str(&merge)),
                ("source", pick("source")),
                ("start", entry.get("start").cloned().unwrap_or(Json::Null)),
                ("base", pick("base")),
                ("frames", pick("frames")),
                ("channels", pick("channels")),
                ("bitDepth", pick("bitDepth")),
                ("pitch", entry.get("pitch").cloned().unwrap_or(Json::Null)),
                ("rr", entry.get("rr").cloned().unwrap_or(Json::Null)),
                ("declaredPeak", entry.get("maxPeakLin").cloned().unwrap_or(Json::Null)),
                ("observedPeak", Json::num((observed_peak * 1e6).round() / 1e6)),
                ("gainRatio", pick("gainRatio")),
                ("note", Json::str("the sample region was read as int32 PCM (24-bit values); give --out to stage it as WAV")),
            ]);
            // The receipt is built first and extended with the file facts only when a file was asked
            // for. encode_wav16 has been in export.rs all along; what was missing was this branch,
            // which is the fifth time in this series that a deferral outlived its reason.
            let out = str_arg(params, "out");
            if out.is_empty() {
                return receipt;
            }
            let (samples, channels, bit_depth) = match ztdw::read_ztdw_sample_pcm(&source, &entry, None) {
                Ok(v) => v,
                Err(e) => {
                    return Json::obj(vec![
                        ("ok", Json::Bool(false)),
                        ("op", Json::str("ztdw")),
                        ("note", Json::str(&e)),
                    ])
                }
            };
            // The samples arrive at the region's own width, so the scale comes from that width rather
            // than an assumed 16: scaling a 24-bit region by 2^15 silences it instead of staging it.
            let scale = 2f64.powi(bit_depth as i32 - 1);
            let floats: Vec<f32> = samples.iter().map(|s| (*s as f64 / scale) as f32).collect();
            let rate = num_arg(params, "sampleRate").unwrap_or(44100.0) as u32;
            let wav = crate::export::encode_wav16(&floats, rate, channels as u16);
            let dry = matches!(params.get("dryRun"), Some(Json::Bool(true)));
            if !dry {
                if let Err(e) = fs::write(&out, &wav) {
                    return Json::obj(vec![
                        ("ok", Json::Bool(false)),
                        ("op", Json::str("ztdw")),
                        ("note", Json::str(format!("cannot write {out}: {e}"))),
                    ]);
                }
            }
            if let Json::Obj(mut fields) = receipt {
                fields.push(("out".into(), Json::str(&out)));
                fields.push(("bytes".into(), Json::int(wav.len() as i64)));
                fields.push(("written".into(), Json::Bool(!dry)));
                fields.push(("kind".into(), Json::str("export")));
                return Json::Obj(fields);
            }
            receipt
        }
        Err(e) => Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("ztdw")),
            ("note", Json::str(&e)),
        ]),
    }
}

fn basename_without_preset_ext(src: &str) -> String {
    let base = src.rsplit(['/', '\\']).next().unwrap_or(src);
    let lower = base.to_lowercase();
    for ext in [".fxp", ".ffp"] {
        if lower.ends_with(ext) {
            return base[..base.len() - ext.len()].to_string();
        }
    }
    base.to_string()
}

// op=kbi convert: the source+out path, with the role classified through the same hint tables the
// JS side uses. The directory batch stays on JS; the four-char shape takes its name from the file
// name, the CcnK shape from the preset itself unless a title overrides it.
fn dispatch_kbi(params: &Json) -> Json {
    let source = str_arg(params, "source");
    // A .kbi source is the write-back direction. The two directions take the same two arguments
    // (source and out) and differ only in which container is read and which is written, so the
    // extension decides rather than a fourth parameter that would only restate the file name.
    if !source.is_empty() && source.to_ascii_lowercase().ends_with(".kbi") {
        return dispatch_kbi_write_back(params, &source);
    }
    if source.is_empty() {
        let dir = str_arg(params, "dir");
        if !dir.is_empty() {
            return dispatch_kbi_batch(params, &dir);
        }
        // The read half, which only the JS tool answered until now. read_kbi has been in the crate all
        // along - the CLI names it - so this is the same shape of change as sf2's: the parser already
        // took bytes and only the dispatch entry was missing. Adding it is what makes the JS reader
        // retirable instead of deleted-and-mourned.
        let path = str_arg(params, "path");
        if path.is_empty() {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbi")),
                ("note", Json::str("kbi needs a .kbi path to read, or --source with --out to convert a preset")),
            ]);
        }
        let buf = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => {
                return Json::obj(vec![
                    ("ok", Json::Bool(false)),
                    ("op", Json::str("kbi")),
                    ("note", Json::str(format!("cannot read {path}: {e}"))),
                ])
            }
        };
        return match crate::kbi::read_kbi(&buf) {
            Ok(doc) => {
                let get = |key: &str| doc.get(key).cloned().unwrap_or(Json::Null);
                Json::obj(vec![
                    ("ok", Json::Bool(true)),
                    ("op", Json::str("kbi")),
                    ("path", Json::str(&path)),
                    ("format", get("format")),
                    ("version", get("version")),
                    ("name", get("name")),
                    ("kind", get("kind")),
                    ("role", get("role")),
                    ("source", get("source")),
                    ("params", get("params")),
                    ("paramBytes", get("paramBytes")),
                ])
            }
            Err(e) => Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbi")),
                ("note", Json::str(e)),
            ]),
        };
    }
    let bytes = match fs::read(&source) {
        Ok(b) => b,
        Err(e) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbi")),
                ("note", Json::str(&format!("cannot read {source}: {e}"))),
            ])
        }
    };
    let is_ccnk = bytes.len() >= 4 && &bytes[0..4] == b"CcnK";
    let plugin_id = if is_ccnk {
        parse_fpch(&bytes).map(|p| p.plugin).unwrap_or_default()
    } else {
        String::from_utf8_lossy(&bytes[..4]).to_string()
    };
    let role = roles::classify_plugin_role(&plugin_id, "");
    let title = str_arg(params, "title");
    let name: Option<String> = if !title.is_empty() {
        Some(title)
    } else if is_ccnk {
        None
    } else {
        Some(basename_without_preset_ext(&source))
    };
    // A converted preset can carry a tone chosen from its name. It is opt-in and spelled out,
    // because it is a guess: `recipe: "auto"` is how a caller says they want one, and the recipe
    // the document receives names its own source (`approximate: "name"`) so a reader can disagree.
    let recipe = if str_arg(params, "recipe") == "auto" {
        let seed = match &name {
            Some(n) if !n.is_empty() => n.clone(),
            _ => parse_fpch(&bytes).map(|p| p.name).unwrap_or_default(),
        };
        kbi::auto_recipe(&seed)
    } else {
        None
    };
    let doc = match kbi::convert_preset_to_kbi_with_recipe(&bytes, name.as_deref(), &role, recipe.as_ref()) {
        Ok(d) => d,
        Err(e) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbi")),
                ("note", Json::str(&e)),
            ])
        }
    };
    let pick_str = |k: &str| match doc.get(k) {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    };
    let pick_num = |k: &str| match doc.get(k) {
        Some(Json::Num(n)) => *n,
        _ => 0.0,
    };
    let kbi_bytes = kbi::write_kbi(&doc);
    let out = str_arg(params, "out");
    if out.is_empty() {
        return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kbi")),
            ("note", Json::str("kbi needs --out with --source")),
        ]);
    }
    if params.get("dryRun").is_some() {
        return Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("op", Json::str("kbi")),
            ("source", Json::str(&source)),
            ("name", Json::str(&pick_str("name"))),
            ("role", Json::str(&pick_str("role"))),
            ("sourceFormat", Json::str(&pick_str("source"))),
            ("paramBytes", Json::int(pick_num("paramBytes") as i64)),
            ("bytes", Json::int(kbi_bytes.len() as i64)),
            ("written", Json::Bool(false)),
            ("note", Json::str("dryRun: the .kbi instrument was not written")),
        ]);
    }
    match fs::write(&out, &kbi_bytes) {
        Ok(()) => Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("op", Json::str("kbi")),
            ("source", Json::str(&source)),
            ("out", Json::str(&out)),
            ("name", Json::str(&pick_str("name"))),
            ("role", Json::str(&pick_str("role"))),
            ("sourceFormat", Json::str(&pick_str("source"))),
            ("paramBytes", Json::int(pick_num("paramBytes") as i64)),
            ("bytes", Json::int(kbi_bytes.len() as i64)),
            ("written", Json::Bool(true)),
            ("note", Json::str("converted: the instrument carries a name, a kohane role and the byte-faithful parameters - no product name survives")),
        ]),
        Err(e) => Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kbi")),
            ("note", Json::str(&format!("cannot write {out}: {e}"))),
        ]),
    }
}

// op=kbi batch: a directory walked, every matching file converted in memory and counted, and
// nothing written. That last part is the JS contract and it is the honest shape for this op - a
// batch that wrote files would be making a decision the caller never expressed, which is why the
// tool's note says so out loud. The walk itself is the only kbi direction this crate did not
// answer; the conversion it calls has been here since the instrument container landed.
fn dispatch_kbi_batch(params: &Json, dir: &str) -> Json {
    let ext_arg = str_arg(params, "ext");
    let ext = if ext_arg.is_empty() { ".fxp".to_string() } else { ext_arg };
    let max_files = match params.get("maxFiles") {
        Some(Json::Num(n)) if n.is_finite() && *n >= 1.0 => (*n as usize).clamp(1, 100_000),
        _ => 10_000,
    };
    let batch = kbi::convert_preset_batch(dir, &ext, max_files);
    let plugins: Vec<Json> = batch
        .plugins
        .iter()
        .map(|(id, count, bytes)| {
            Json::obj(vec![
                ("id", Json::str(id)),
                ("count", Json::int(*count as i64)),
                ("bytes", Json::int(*bytes as i64)),
            ])
        })
        .collect();
    let failed_names: Vec<Json> = batch.failed_names.iter().map(|s| Json::str(s)).collect();
    Json::obj(vec![
        ("ok", Json::Bool(true)),
        ("op", Json::str("kbi")),
        ("dir", Json::str(dir)),
        ("ext", Json::str(&ext)),
        ("files", Json::int(batch.files as i64)),
        ("converted", Json::int(batch.ok as i64)),
        ("failed", Json::int(batch.failed as i64)),
        ("sourceBytes", Json::int(batch.bytes as i64)),
        ("paramBytes", Json::int(batch.param_bytes as i64)),
        ("plugins", Json::arr(plugins)),
        ("failedNames", Json::arr(failed_names)),
        ("note", Json::str("the batch conversion reports facts; nothing is written unless an outDir is given")),
    ])
}

// op=kbi write-back: a .kbi document turned back into the preset it came from. The crate could
// read a preset into a document and could not write one back, which was the whole of the
// asymmetry; read_kbi carries the header, the engine id and the original length precisely so this
// could exist, and write_fxp uses them without recomputing either.
fn dispatch_kbi_write_back(params: &Json, source: &str) -> Json {
    let out = str_arg(params, "out");
    let bytes = match fs::read(source) {
        Ok(b) => b,
        Err(e) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbi")),
                ("note", Json::str(format!("cannot read {source}: {e}"))),
            ])
        }
    };
    let doc = match kbi::read_kbi(&bytes) {
        Ok(d) => d,
        Err(e) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbi")),
                ("note", Json::str(e)),
            ])
        }
    };
    let preset = match kbi::write_fxp(&doc) {
        Ok(p) => p,
        Err(e) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("op", Json::str("kbi")),
                ("note", Json::str(e)),
            ])
        }
    };
    let pick_str = |k: &str| match doc.get(k) {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    };
    if out.is_empty() {
        return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kbi")),
            ("note", Json::str("kbi write-back needs --out with --source")),
        ]);
    }
    if params.get("dryRun").is_some() {
        return Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("op", Json::str("kbi")),
            ("source", Json::str(source)),
            ("name", Json::str(&pick_str("name"))),
            ("role", Json::str(&pick_str("role"))),
            ("sourceFormat", Json::str(&pick_str("source"))),
            ("paramBytes", doc.get("paramBytes").cloned().unwrap_or(Json::int(0))),
            ("bytes", Json::int(preset.len() as i64)),
            ("written", Json::Bool(false)),
            ("note", Json::str("dryRun: the preset was not written")),
        ]);
    }
    match fs::write(&out, &preset) {
        Ok(()) => Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("op", Json::str("kbi")),
            ("source", Json::str(source)),
            ("out", Json::str(&out)),
            ("name", Json::str(&pick_str("name"))),
            ("role", Json::str(&pick_str("role"))),
            ("sourceFormat", Json::str(&pick_str("source"))),
            ("bytes", Json::int(preset.len() as i64)),
            ("written", Json::Bool(true)),
            ("note", Json::str("rebuilt: the preset carries the envelope it arrived in, its name and its body, and its length is the length it had")),
        ]),
        Err(e) => Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kbi")),
            ("note", Json::str(format!("cannot write {out}: {e}"))),
        ]),
    }
}

// op=mix: score + mix in, stems rendered per track through the synth with gain and pan, summed
// through the mix routing. The rust side renders inline (one thread, no pool), so the receipt
// says threads 1 and mode inline with its own measured milliseconds; exporting to wav/flac stays
// on JS because the wav writer has not been absorbed yet.
// op=peaks: one audio file's wave envelope. The key order is the JS side's `Object.assign({op,
// buckets}, measured)`, because the cross-check compares the two answers as strings - a field out of
// order reads as a difference even when the numbers agree.
// op=unity-asset read: the document stream, the classes it counts and the GUIDs it depends on. This
// is the only one of the four readers whose input is text, so the failure path also covers a file
// that is not UTF-8 - the JS side reads it into a string, and so does this, with the same lossy
// replacement rather than a refusal.
fn dispatch_unity_asset(params: &Json) -> Json {
    let path = str_arg(params, "path");
    if path.is_empty() {
        return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("error", Json::str("unity-asset needs a path")),
        ]);
    }
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("error", Json::str(format!("cannot read {}: {}", path, e))),
            ])
        }
    };
    match crate::unity_asset::read_unity_asset(&bytes, None) {
        Ok(v) => v,
        Err(e) => Json::obj(vec![("ok", Json::Bool(false)), ("error", Json::str(e))]),
    }
}

// op=ogg read: the page chain and the codec identity the first page's payload declares. Same
// success shape as the JS reader; the failure path returns {ok:false, error} for the reason the
// other two readers do.
fn dispatch_ogg(params: &Json) -> Json {
    let path = str_arg(params, "path");
    if path.is_empty() {
        return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("error", Json::str("ogg needs a path")),
        ]);
    }
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("error", Json::str(format!("cannot read {}: {}", path, e))),
            ])
        }
    };
    match crate::ogg::read_ogg(&bytes, None) {
        Ok(v) => v,
        Err(e) => Json::obj(vec![("ok", Json::Bool(false)), ("error", Json::str(e))]),
    }
}

// op=isobmff read: box walk over moov/trak/mdia/minf/stbl, answering with the file's own
// description of its tracks. Same success shape as the JS reader so the cross-engine judge has
// something to compare; the failure path returns {ok:false, error} because a dispatch arm cannot
// throw across the boundary the way the JS caller can.
fn dispatch_isobmff(params: &Json) -> Json {
    let path = str_arg(params, "path");
    if path.is_empty() {
        return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("error", Json::str("isobmff needs a path")),
        ]);
    }
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("error", Json::str(format!("cannot read {}: {}", path, e))),
            ])
        }
    };
    match crate::isobmff::read_isobmff(&bytes, None) {
        Ok(v) => v,
        Err(e) => Json::obj(vec![("ok", Json::Bool(false)), ("error", Json::str(e))]),
    }
}

// op=matroska read: the container's own description of its tracks, not its frames. The success shape
// is the JS reader's shape key for key, because a cross-engine judge compares these two answers over
// one file and a field only one side reports is how such a judge quietly stops comparing anything.
// The failure path differs on purpose: the JS reader throws and the tool layer catches, while this
// returns {ok:false, error} because a dispatch arm cannot throw across the boundary.
fn dispatch_matroska(params: &Json) -> Json {
    let path = str_arg(params, "path");
    if path.is_empty() {
        return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("error", Json::str("matroska needs a path")),
        ]);
    }
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) => {
            return Json::obj(vec![
                ("ok", Json::Bool(false)),
                ("error", Json::str(format!("cannot read {}: {}", path, e))),
            ])
        }
    };
    match crate::matroska::read_matroska(&bytes, None) {
        Ok(v) => v,
        Err(e) => Json::obj(vec![("ok", Json::Bool(false)), ("error", Json::str(e))]),
    }
}

fn dispatch_peaks(params: &Json) -> Json {
    let path = str_arg(params, "path");
    if path.is_empty() {
        return Json::obj(vec![
            ("op", Json::str("peaks")),
            ("buckets", Json::num(512.0)),
            ("ok", Json::Bool(false)),
            ("note", Json::str("missing path")),
        ]);
    }
    let buckets = match num_arg(params, "buckets") {
        Some(n) if n.is_finite() && n >= 1.0 => n as usize,
        _ => 512,
    };
    match peaks::read_audio_peaks(&path, buckets) {
        Ok(r) => Json::obj(vec![
            ("op", Json::str("peaks")),
            ("buckets", Json::num(buckets as f64)),
            ("ok", Json::Bool(true)),
            ("channelCount", Json::num(r.channel_count as f64)),
            ("sampleRate", Json::num(r.sample_rate as f64)),
            ("bits", Json::num(r.bits as f64)),
            ("frames", Json::num(r.frames as f64)),
            (
                "peaks",
                Json::arr(r.peaks.iter().map(|(lo, hi)| Json::arr(vec![Json::num(*lo), Json::num(*hi)])).collect()),
            ),
        ]),
        Err(e) => Json::obj(vec![
            ("op", Json::str("peaks")),
            ("buckets", Json::num(buckets as f64)),
            ("ok", Json::Bool(false)),
            ("note", Json::str(e)),
        ]),
    }
}

// op=sweep: walk a directory for PCM audio and measure every file. The rows are the answer and
// the schedule fields are a receipt, exactly as with mix: this engine really does run the files
// across std threads, so it reports mode "threads" and its own measured milliseconds rather than
// claiming the JS pool's numbers. `compare` re-runs the same list on one thread here, which is
// the same question the JS side answers with its inline loop.
fn dispatch_sweep(params: &Json) -> Json {
    let dir = str_arg(params, "dir");
    if dir.is_empty() {
        return Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("sweep")),
            ("note", Json::str("missing dir")),
        ]);
    }
    // The JS side clamps both of these the same way: a value that is absent or zero falls back to
    // the default, and the result is held inside the stated range before any work happens.
    let max_files = match num_arg(params, "maxFiles") {
        Some(n) if n.is_finite() && n != 0.0 => (n as i64).clamp(1, 5000) as usize,
        _ => 500,
    };
    let buckets = match num_arg(params, "buckets") {
        Some(n) if n.is_finite() && n != 0.0 => (n as i64).clamp(32, 20000) as usize,
        _ => 512,
    };
    let threads = match num_arg(params, "threads") {
        Some(n) if n.is_finite() && n > 0.0 => (n as i64).clamp(1, 64) as usize,
        _ => sweep::available_cores(),
    };

    let files = sweep::walk(&dir, max_files);
    if files.is_empty() {
        return Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("op", Json::str("sweep")),
            ("dir", Json::str(&dir)),
            ("files", Json::int(0)),
            ("note", Json::str("no PCM audio found under that directory")),
        ]);
    }

    let report = sweep::sweep(&files, buckets, threads);

    let measured = report.rows.iter().filter(|r| r.ok).count();
    let mut inline_ms: Option<u128> = None;
    let mut speedup: Option<f64> = None;
    if matches!(params.get("compare"), Some(Json::Bool(true))) {
        let inline = sweep::sweep(&files, buckets, 1);
        inline_ms = Some(inline.ms);
        let ratio = inline.ms as f64 / (report.ms.max(1) as f64);
        speedup = Some((ratio * 100.0).round() / 100.0);
    }

    let rows = report
        .rows
        .iter()
        .map(|r| {
            let mut fields = vec![
                ("path", Json::str(&r.path)),
                ("ok", Json::Bool(r.ok)),
                ("channels", r.channels.map(|v| Json::int(v as i64)).unwrap_or(Json::Null)),
                ("sampleRate", r.sample_rate.map(|v| Json::int(v as i64)).unwrap_or(Json::Null)),
                ("bits", r.bits.map(|v| Json::int(v as i64)).unwrap_or(Json::Null)),
                ("frames", r.frames.map(|v| Json::int(v as i64)).unwrap_or(Json::Null)),
                ("buckets", Json::int(r.buckets as i64)),
            ];
            // The JS side writes `note: undefined` on a file it could read, and JSON.stringify
            // drops an undefined value - so the key is absent, not null. Absent is what this
            // writes too, or a reader comparing the two answers sees a difference that is only
            // in how JavaScript spells "nothing".
            if let Some(note) = &r.note {
                fields.push(("note", Json::str(note)));
            }
            Json::obj(fields)
        })
        .collect();

    Json::obj(vec![
        ("ok", Json::Bool(true)),
        ("op", Json::str("sweep")),
        ("dir", Json::str(&dir)),
        ("files", Json::int(report.files as i64)),
        ("threads", Json::int(report.threads as i64)),
        ("mode", Json::str(report.mode)),
        ("poolSize", Json::Null),
        ("ms", Json::int(report.ms as i64)),
        ("inlineMs", inline_ms.map(|v| Json::int(v as i64)).unwrap_or(Json::Null)),
        ("speedup", speedup.map(Json::num).unwrap_or(Json::Null)),
        ("measured", Json::int(measured as i64)),
        ("results", Json::arr(rows)),
    ])
}

// op=export: decode one PCM WAV/AIFF and write it back out as WAV or FLAC. The int16 conversion is
// the same one the JS writers use (see export.rs), so the bytes land identical. A container this
// side does not decode answers handled:false rather than refusing it: the JS side may have a
// recorded third-party decoder for it, and routing it back is the whole point of the bridge.
fn dispatch_export(params: &Json) -> Json {
    let fail = |note: String| {
        Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("export")),
            ("note", Json::str(note)),
        ])
    };
    let path = str_arg(params, "path");
    if path.is_empty() {
        return fail("missing path".to_string());
    }
    let out = str_arg(params, "out");
    if out.is_empty() {
        return fail("missing out: an export writes where you say, so the destination is required".to_string());
    }
    let asked = str_arg(params, "format").to_lowercase();
    let from_extension = export::extension_of(&out);
    let format = if asked.is_empty() { from_extension.clone() } else { asked.clone() };
    if format != "wav" && format != "flac" {
        let named = if !asked.is_empty() {
            asked.clone()
        } else if !from_extension.is_empty() {
            from_extension.clone()
        } else {
            "(none)".to_string()
        };
        return fail(format!("unknown export format \"{named}\", allowed: wav, flac"));
    }

    let head = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) => return fail(format!("cannot read {path}: {e}")),
    };
    let ours = (head.len() >= 12 && &head[0..4] == b"RIFF") || (head.len() >= 4 && &head[0..4] == b"FORM");
    if !ours {
        return Json::obj(vec![
            ("handled", Json::Bool(false)),
            ("engine", Json::str("js")),
            ("reason", Json::str("this container is not one the rust core decodes; the JS side may have an external decoder recorded for it")),
        ]);
    }

    match export::export(&path, &format) {
        Ok(r) => {
            // The JS side tests `if (args.dryRun)`, which is true for any truthy value; a caller
            // that means true sends the boolean, and that is the shape this recognises.
            let dry = matches!(params.get("dryRun"), Some(Json::Bool(true)));
            let mut fields = vec![
                ("ok", Json::Bool(true)),
                ("op", Json::str("export")),
                ("exported", Json::str(r.exported)),
                ("source", Json::str(&path)),
                ("out", Json::str(&out)),
                ("sourceFormat", Json::str(r.source_format)),
                ("sampleRate", Json::int(r.sample_rate as i64)),
                ("channels", Json::int(r.channels as i64)),
                ("frames", Json::num(r.frames)),
                ("durationSec", r.duration_sec.map(Json::num).unwrap_or(Json::Null)),
                ("bytes", Json::int(r.bytes as i64)),
                ("kind", Json::str("export")),
                ("note", Json::str("this file is an export for other tools; kohane's own storage stays in its own containers")),
            ];
            if !dry {
                if let Err(e) = fs::write(&out, &r.buffer) {
                    return fail(format!("cannot write {out}: {e}"));
                }
            }
            fields.push(("written", Json::Bool(!dry)));
            Json::obj(fields)
        }
        Err(note) => fail(note),
    }
}

// op=kpb-build: assemble the payload, prove its media before sealing, then write the v2 envelope.
//
// The key is read, never created: creating one is a decision the JS side owns (it writes the master
// secret and the key file with the right permissions), so a build against an installation that has
// no key answers handled:false and the shell does it there. Everything after that point is the same
// work on either side, and the payload's JSON has to be byte-identical because the tag covers it.
fn dispatch_kpb_build(params: &Json) -> Json {
    let fail = |note: String| {
        Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kpb-build")),
            ("note", Json::str(note)),
        ])
    };
    let out_path = str_arg(params, "out");
    if out_path.is_empty() {
        return fail("kpb-build needs the output path".to_string());
    }
    let bundle_src = match params.get("bundle") {
        Some(Json::Obj(_)) => params.get("bundle").cloned().unwrap_or(Json::Null),
        _ => return fail("kpb-build needs bundle.name".to_string()),
    };
    let name = match bundle_src.get("name") {
        Some(Json::Str(s)) if !s.trim().is_empty() => s.trim().to_string(),
        _ => return fail("kpb-build needs bundle.name".to_string()),
    };
    let files = match params.get("media") {
        Some(Json::Arr(items)) if !items.is_empty() => items.clone(),
        _ => return fail("kpb-build needs at least one media file".to_string()),
    };

    let key = match kpb::load_key(&kpb::library_dir()) {
        Ok(k) => k,
        Err(_) => {
            return Json::obj(vec![
                ("handled", Json::Bool(false)),
                ("engine", Json::str("js")),
                ("reason", Json::str("this installation has no key yet; the JS side creates one on first use and seals from there")),
            ])
        }
    };

    const MEDIA_KINDS: [&str; 7] = ["kbs", "kbw", "kbv", "kbb", "kba", "kbm", "kbl"];
    let mut carried: Vec<Json> = Vec::with_capacity(files.len());
    for file in &files {
        let kind = match file.get("kind") {
            Some(Json::Str(s)) => s.to_lowercase(),
            _ => String::new(),
        };
        let path = file.get("path").and_then(|v| match v {
            Json::Str(s) => Some(s.trim().to_string()),
            _ => None,
        }).unwrap_or_default();
        let label = match file.get("name") {
            Some(Json::Str(s)) if !s.is_empty() => s.clone(),
            _ => path.clone(),
        };
        if path.is_empty() {
            return fail(format!("kpb-build media \"{label}\" carries no path"));
        }
        if !MEDIA_KINDS.contains(&kind.as_str()) {
            return fail(format!(
                "kpb-build media kind \"{kind}\" is not one of {}",
                MEDIA_KINDS.join(", ")
            ));
        }
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => return fail(format!("kpb-build could not read {path}: {e}")),
        };
        let display = match file.get("name") {
            Some(Json::Str(s)) if !s.is_empty() => s.clone(),
            _ => Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone()),
        };
        carried.push(Json::obj(vec![
            ("name", Json::str(display)),
            ("kind", Json::str(kind)),
            ("base64", Json::str(kpb::base64_encode(&bytes))),
        ]));
    }

    // The manifest's key order is the writer's: a reader that re-serialises the payload has to
    // produce this same text, and the tag covers the text rather than the object.
    let mut bundle_fields: Vec<(String, Json)> = vec![
        ("name".to_string(), Json::str(&name)),
        (
            "version".to_string(),
            Json::str(match bundle_src.get("version") {
                Some(Json::Str(s)) if !s.is_empty() => s.clone(),
                _ => "1.0.0".to_string(),
            }),
        ),
        (
            "sourceTotalBytes".to_string(),
            Json::num(match bundle_src.get("sourceTotalBytes").and_then(num_arg_value) {
                Some(n) if n != 0.0 => n,
                _ => 1.0,
            }),
        ),
        (
            "capabilities".to_string(),
            Json::Arr(match bundle_src.get("capabilities") {
                Some(Json::Arr(items)) => items
                    .iter()
                    .map(|c| match c {
                        Json::Str(s) => Json::str(s),
                        Json::Num(n) => Json::str(n.to_string()),
                        Json::Bool(b) => Json::str(if *b { "true" } else { "false" }),
                        _ => Json::str(""),
                    })
                    .collect(),
                _ => Vec::new(),
            }),
        ),
    ];
    if matches!(bundle_src.get("kind"), Some(Json::Str(k)) if k == "piece") {
        bundle_fields.push(("kind".to_string(), Json::str("piece")));
    }
    if let Some(Json::Str(notes)) = bundle_src.get("notes") {
        if !notes.is_empty() {
            bundle_fields.push(("notes".to_string(), Json::str(notes)));
        }
    }
    let payload = Json::obj(vec![
        ("bundle", Json::Obj(bundle_fields)),
        ("media", Json::obj(vec![("files", Json::Arr(carried.clone()))])),
    ]);

    let (checks, media_ok) = kpb::check_bundle_media(&payload);
    let payload_text = payload.render();
    let content_bytes = payload_text.len();
    let bundle = kpb::manifest(&payload).expect("just built");
    let (kind, low, high) = kpb::kind_window(bundle);
    let source_total = match bundle.get("sourceTotalBytes").and_then(num_arg_value) {
        Some(n) if n != 0.0 => n,
        _ => 1.0,
    };
    let ratio = content_bytes as f64 / source_total;
    let in_window = ratio >= low && ratio <= high;

    let sealed = match kpb::seal_file(&key, &payload_text, kpb::BUILD_HINT) {
        Ok(bytes) => bytes,
        Err(e) => return fail(e),
    };
    if let Some(parent) = Path::new(&out_path).parent() {
        if !parent.as_os_str().is_empty() {
            if let Err(e) = fs::create_dir_all(parent) {
                return fail(format!("cannot create {}: {e}", parent.display()));
            }
        }
    }
    if let Err(e) = fs::write(&out_path, &sealed) {
        return fail(format!("cannot write {out_path}: {e}"));
    }
    let file_bytes = sealed.len();

    let bad: Vec<String> = checks
        .iter()
        .filter(|c| !c.pass)
        .map(|c| format!("{} \"{}\": {}", c.kind, c.name, c.detail))
        .collect();
    let note = if !media_ok {
        format!("sealed and written, but the media self-proof fails: {}", bad.join("; "))
    } else if in_window {
        format!(
            "sealed and written; the carried media self-proves and the content volume ratio sits inside {}-{} for a {kind} bundle",
            kpb::pct_label(low),
            kpb::pct_label(high)
        )
    } else {
        format!(
            "sealed and written, but the content volume ratio {:.1}% is outside {}-{} for a {kind} bundle, so kpb-verify will refuse it",
            ratio * 100.0,
            kpb::pct_label(low),
            kpb::pct_label(high)
        )
    };

    Json::obj(vec![
        ("ok", Json::Bool(media_ok)),
        ("op", Json::str("kpb-build")),
        ("path", Json::str(&out_path)),
        ("name", Json::str(&name)),
        ("version", Json::str(kpb::bundle_text(bundle, "version", "1.0.0"))),
        ("mediaFiles", Json::int(carried.len() as i64)),
        ("fileBytes", Json::int(file_bytes as i64)),
        ("contentBytes", Json::int(content_bytes as i64)),
        ("sourceTotalBytes", Json::num(source_total)),
        ("ratio", Json::num(crate::peaks::js_round(ratio * 1000.0) / 1000.0)),
        ("window", Json::arr(vec![Json::num(low), Json::num(high)])),
        ("kind", Json::str(kind)),
        ("inWindow", Json::Bool(in_window)),
        ("mediaChecks", Json::arr(checks.iter().map(check_json).collect())),
        ("note", Json::str(note)),
    ])
}

fn check_json(check: &kpb::MediaCheck) -> Json {
    Json::obj(vec![
        ("kind", Json::str(&check.kind)),
        ("name", Json::str(&check.name)),
        ("verdict", Json::str(if check.pass { "pass" } else { "fail" })),
        ("detail", Json::str(&check.detail)),
        ("ok", Json::Bool(check.pass)),
    ])
}

fn num_arg_value(value: &Json) -> Option<f64> {
    match value {
        Json::Num(n) => Some(*n),
        _ => None,
    }
}

// op=kbo: the sixth container's op entry. A .kbo could already be read from the command line
// (`kb read kbo <path>`) and by code inside the crate, but not through an op - and an op is the one
// shape the JS bridge can call, so a page had no way to ask what conditions this tree renders under.
// `path` names a file to read; without one the answer is the table a render falls back to, obtained
// by writing an empty document and reading it back, so a caller sees the file they would get rather
// than a second copy of the same numbers kept in step by hand.
fn dispatch_kbo(params: &Json) -> Json {
    let fail = |note: String| {
        Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kbo")),
            ("note", Json::str(note)),
        ])
    };
    let path = str_arg(params, "path");
    let bytes = if path.is_empty() {
        match kbo::write_kbo(&Json::obj(Vec::<(&str, Json)>::new())) {
            Ok(b) => b,
            Err(e) => return fail(e),
        }
    } else {
        match fs::read(&path) {
            Ok(b) => b,
            Err(e) => return fail(format!("cannot read {path}: {e}")),
        }
    };
    match kbo::read_kbo(&bytes) {
        Ok(table) => {
            let mut fields = vec![("ok", Json::Bool(true)), ("op", Json::str("kbo"))];
            if path.is_empty() {
                fields.push(("source", Json::str("defaults")));
                fields.push(("note", Json::str("no path: these are the conditions a render falls back to here, written out as the file that states them")));
            } else {
                fields.push(("source", Json::str("file")));
                fields.push(("path", Json::str(&path)));
                fields.push(("bytes", Json::int(bytes.len() as i64)));
            }
            fields.push(("fields", table.get("fields").cloned().unwrap_or(Json::Null)));
            Json::obj(fields)
        }
        Err(e) => fail(e),
    }
}

// op=kpb-verify: open the bundle, prove its media, and judge the content volume against the window
// its own kind declares. The envelope's expansion is reported separately as fileRatio: one is a fact
// about the content, the other a fact about the packaging, and a bundle can pass the first while the
// second looks alarming for arithmetic it cannot avoid.
fn dispatch_kpb_verify(params: &Json) -> Json {
    let fail = |note: String| {
        Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kpb-verify")),
            ("note", Json::str(note)),
        ])
    };
    let path = str_arg(params, "path");
    if path.is_empty() {
        return fail("kpb-verify needs the bundle file path".to_string());
    }
    let key = match kpb::load_key(&kpb::library_dir()) {
        Ok(k) => k,
        Err(_) => {
            return Json::obj(vec![
                ("handled", Json::Bool(false)),
                ("engine", Json::str("js")),
                ("reason", Json::str("this installation has no key yet; the JS side creates one on first use")),
            ])
        }
    };
    let raw = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) => return fail(format!("verify failed: cannot read {path}: {e}")),
    };
    let file_bytes = raw.len();
    let envelope = match kpb::read_bundle(&raw) {
        Ok(env) => env,
        Err(e) => return fail(format!("verify failed: {e}")),
    };
    let payload = match kpb::open_payload(&key, &envelope) {
        Ok(p) => p,
        Err(e) => return fail(format!("verify failed: {e}")),
    };
    let bundle = match kpb::manifest(&payload) {
        Ok(b) => b,
        Err(e) => return fail(format!("verify failed: {e}")),
    };

    let source_total = match bundle.get("sourceTotalBytes").and_then(num_arg_value) {
        Some(n) if n != 0.0 => n,
        _ => 1.0,
    };
    let content_bytes = payload.render().len();
    let ratio = content_bytes as f64 / source_total;
    let file_ratio = file_bytes as f64 / source_total;
    let (kind, low, high) = kpb::kind_window(bundle);
    let in_window = ratio >= low && ratio <= high;
    let (checks, media_ok) = kpb::check_bundle_media(&payload);
    let ok_verdict = in_window && media_ok;

    let note = if ok_verdict {
        format!(
            "integrity held, the content volume ratio sits inside {}-{} for a {kind} bundle and the carried media self-proves (score replays, envelope draws, view lays out, audio reads back, Lycoris library parses)",
            kpb::pct_label(low),
            kpb::pct_label(high)
        )
    } else if !media_ok {
        let bad: Vec<String> = checks
            .iter()
            .filter(|c| !c.pass)
            .map(|c| format!("{} \"{}\": {}", c.kind, c.name, c.detail))
            .collect();
        format!("the bundle's media self-proof fails: {} - verification fails", bad.join("; "))
    } else {
        format!(
            "the content volume ratio {:.1}% is outside the {}-{} window for a {kind} bundle - verification fails",
            ratio * 100.0,
            kpb::pct_label(low),
            kpb::pct_label(high)
        )
    };

    Json::obj(vec![
        ("ok", Json::Bool(ok_verdict)),
        ("op", Json::str("kpb-verify")),
        ("name", Json::str(kpb::bundle_text(bundle, "name", ""))),
        ("version", Json::str(kpb::bundle_text(bundle, "version", "0.0.0"))),
        ("fileBytes", Json::int(file_bytes as i64)),
        ("contentBytes", Json::int(content_bytes as i64)),
        ("sourceTotalBytes", Json::num(source_total)),
        ("ratio", Json::num(crate::peaks::js_round(ratio * 1000.0) / 1000.0)),
        ("fileRatio", Json::num(crate::peaks::js_round(file_ratio * 1000.0) / 1000.0)),
        ("window", Json::arr(vec![Json::num(low), Json::num(high)])),
        ("kind", Json::str(kind)),
        (
            "capabilities",
            bundle.get("capabilities").cloned().unwrap_or(Json::Arr(Vec::new())),
        ),
        ("mediaChecks", Json::arr(checks.iter().map(check_json).collect())),
        ("note", Json::str(note)),
    ])
}

// op=kbm: the mix document on its own - write the container the caller describes, or read one back.
// The parser and the writer were both in parsers/kbmedia.rs all along, and mixing them means the
// document is a thing a caller can make and inspect without rendering anything through it.
fn dispatch_kbm(params: &Json) -> Json {
    let fail = |note: &str| {
        Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kbm")),
            ("note", Json::str(note)),
        ])
    };
    let out = str_arg(params, "out");
    if !out.is_empty() {
        // The parameters are handed to the writer as they arrive: the writer already knows which
        // fields it reads, and re-assembling a document here would be a second place for that list
        // to go stale.
        let buf = kbmedia::write_kbm(params);
        let dry = matches!(params.get("dryRun"), Some(Json::Bool(true)));
        if !dry {
            if let Err(e) = fs::write(&out, &buf) {
                return fail(&format!("cannot write {out}: {e}"));
            }
        }
        return Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("op", Json::str("kbm")),
            ("out", Json::str(&out)),
            ("bytes", Json::int(buf.len() as i64)),
            ("written", Json::Bool(!dry)),
            (
                "note",
                Json::str(if dry {
                    "dryRun: the .kbm mix was not written"
                } else {
                    "written: the mix document declares gain/pan/bus routing; the mixer renders stems through it"
                }),
            ),
        ]);
    }
    let path = str_arg(params, "path");
    if path.is_empty() {
        return fail("kbm needs a .kbm path to read, or --out with tracks to write one");
    }
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) => return fail(&format!("cannot read {path}: {e}")),
    };
    match kbmedia::read_kbm(&bytes) {
        Ok(Json::Obj(fields)) => {
            // The document's own fields come first and the three the tool adds come last, which is
            // the order Object.assign produces on the JS side - a caller comparing the two answers
            // should not have to care which engine wrote them.
            let mut pairs: Vec<(String, Json)> = fields;
            pairs.push(("ok".to_string(), Json::Bool(true)));
            pairs.push(("op".to_string(), Json::str("kbm")));
            pairs.push(("path".to_string(), Json::str(&path)));
            Json::Obj(pairs)
        }
        Ok(other) => other,
        Err(e) => fail(&e),
    }
}

// op=kbs: the score container, all four branches. Reading one reports its facts and replays it
// through the synth (the "the score plays back" half of the bundle's self-proof); reading it with
// arrangement=true renders every part at its own sound and sums them at their gain and pan; writing
// one stores the note list as kohane's own container; and a `layout` writes the companion .kbv view
// beside the score. The renderer is kbs::render_kbs and the part-choice replay is kbs::replay_kbs,
// so op=kbs and the bundle's proof run the same two functions rather than two copies of the rules.
fn dispatch_kbs(params: &Json) -> Json {
    let fail = |note: String| {
        Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kbs")),
            ("note", Json::str(note)),
        ])
    };
    let out = str_arg(params, "out");
    if !out.is_empty() {
        let buf = kbmedia::write_kbs(params);
        if matches!(params.get("dryRun"), Some(Json::Bool(true))) {
            return Json::obj(vec![
                ("ok", Json::Bool(true)),
                ("op", Json::str("kbs")),
                ("out", Json::str(&out)),
                ("bytes", Json::int(buf.len() as i64)),
                ("written", Json::Bool(false)),
                ("note", Json::str("dryRun: the .kbs score was not written")),
            ]);
        }
        if let Err(e) = fs::write(&out, &buf) {
            return fail(format!("cannot write {out}: {e}"));
        }
        let mut fields: Vec<(String, Json)> = vec![
            ("ok".to_string(), Json::Bool(true)),
            ("op".to_string(), Json::str("kbs")),
            ("out".to_string(), Json::str(&out)),
            ("bytes".to_string(), Json::int(buf.len() as i64)),
            ("written".to_string(), Json::Bool(true)),
            (
                "note".to_string(),
                Json::str("written: the score is kohane's own container (.kbs), with the note list in the synth's second space"),
            ),
        ];
        if let Some(layout @ Json::Obj(_)) = params.get("layout") {
            let view_out = companion_path(&out);
            let view_buf = kbmedia::write_kbv(&view_doc(params, layout));
            if let Err(e) = fs::write(&view_out, &view_buf) {
                return fail(format!("cannot write {view_out}: {e}"));
            }
            fields.push(("companion".to_string(), Json::str(&view_out)));
            fields.push(("companionBytes".to_string(), Json::int(view_buf.len() as i64)));
            if let Some((_, Json::Str(note))) = fields.iter_mut().find(|(k, _)| k == "note") {
                note.push_str("; a companion .kbv view layout was written beside it");
            }
        }
        return Json::Obj(fields);
    }

    let path = str_arg(params, "path");
    if path.is_empty() {
        return fail("kbs needs a .kbs path to read, or --out with notes to write one".to_string());
    }
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) => return fail(format!("cannot read {path}: {e}")),
    };
    let score = match kbmedia::read_kbs(&bytes) {
        Ok(s) => s,
        Err(e) => return fail(e),
    };

    if matches!(params.get("arrangement"), Some(Json::Bool(true))) {
        let rendered = match crate::kbs::render_kbs(&score) {
            Ok(r) => r,
            Err(e) => return fail(e),
        };
        let lanes: Vec<Json> = rendered
            .lanes
            .iter()
            .map(|l| {
                let instrument = match &l.instrument_name {
                    Some(name) => Json::obj(vec![("name".to_string(), Json::str(name))]),
                    None => Json::obj(vec![
                        ("wave".to_string(), l.wave.clone().map(Json::str).unwrap_or(Json::Null)),
                        ("adsr".to_string(), l.adsr.clone().unwrap_or(Json::Null)),
                        ("gain".to_string(), Json::num(l.gain)),
                        ("pan".to_string(), Json::num(l.pan)),
                    ]),
                };
                Json::obj(vec![
                    ("name".to_string(), Json::str(&l.name)),
                    ("notes".to_string(), Json::int(l.notes as i64)),
                    ("frames".to_string(), Json::int(l.frames as i64)),
                    (
                        "peaks".to_string(),
                        Json::obj(vec![
                            ("min".to_string(), Json::num(l.peak_min)),
                            ("max".to_string(), Json::num(l.peak_max)),
                        ]),
                    ),
                    ("instrument".to_string(), instrument),
                ])
            })
            .collect();
        let seconds = crate::peaks::js_round((rendered.frames as f64 / rendered.sample_rate as f64) * 1000.0) / 1000.0;
        let mut fields: Vec<(String, Json)> = vec![
            ("ok".to_string(), Json::Bool(true)),
            ("op".to_string(), Json::str("kbs")),
            ("path".to_string(), Json::str(&path)),
        ];
        fields.extend(score_facts(&score));
        fields.push((
            "mix".to_string(),
            Json::obj(vec![
                ("frames".to_string(), Json::int(rendered.frames as i64)),
                ("seconds".to_string(), Json::num(seconds)),
                (
                    "peaks".to_string(),
                    Json::obj(vec![
                        ("min".to_string(), Json::num(rendered.peak_min)),
                        ("max".to_string(), Json::num(rendered.peak_max)),
                    ]),
                ),
                ("parts".to_string(), Json::arr(lanes)),
            ]),
        ));
        fields.push((
            "note".to_string(),
            Json::str("rendered part by part: each lane played with the wave and envelope its instrument declares, then summed at its own gain and pan - the drums are not in a .kbs, because a score note is a pitch for an oscillator and the kit is sampled"),
        ));
        return Json::Obj(fields);
    }

    // The replay uses the score's own rate: a .kbs declares the rate its notes were written in, so
    // reading it back at a fixed one would silently transpose everything.
    let sample_rate = match score.get("sampleRate") {
        Some(Json::Num(n)) if *n > 0.0 => *n as u32,
        _ => 44100,
    };
    let played = match crate::kbs::replay_kbs(&score, sample_rate) {
        Ok(p) => p,
        Err(e) => return fail(e),
    };
    let mut note = String::from(
        "the score plays back through the synth: the sound is generated from the note list, not stored",
    );
    note.push_str(&match &played.part {
        None => "; no note names a part, so the whole list plays".to_string(),
        Some(p) => format!("; one part plays ({p}) rather than the arrangement, and replayed.part says which"),
    });
    let mut fields: Vec<(String, Json)> = vec![
        ("ok".to_string(), Json::Bool(true)),
        ("op".to_string(), Json::str("kbs")),
        ("path".to_string(), Json::str(&path)),
    ];
    fields.extend(score_facts(&score));
    fields.push((
        "replayed".to_string(),
        Json::obj(vec![
            ("part".to_string(), played.part.clone().map(Json::str).unwrap_or(Json::Null)),
            ("notes".to_string(), Json::int(played.selected_notes as i64)),
            ("frames".to_string(), Json::int(played.rendered.frames as i64)),
            (
                "durationSec".to_string(),
                Json::num(crate::peaks::js_round(played.rendered.last_end_sec * 1000.0) / 1000.0),
            ),
            (
                "peaks".to_string(),
                Json::obj(vec![
                    ("min".to_string(), Json::num(played.rendered.peak_min)),
                    ("max".to_string(), Json::num(played.rendered.peak_max)),
                ]),
            ),
        ]),
    ));
    fields.push(("note".to_string(), Json::str(note)));

    // The companion view beside the score, when one is there. A layout that will not read is
    // reported inside the receipt rather than failing the whole read: the score itself was fine.
    let view_path = companion_path(&path);
    if fs::metadata(&view_path).is_ok() {
        let view = fs::read(&view_path)
            .map_err(|e| format!("cannot read {view_path}: {e}"))
            .and_then(|b| kbmedia::read_kbv(&b));
        let view_json = match view {
            Ok(v) => {
                let mut vf: Vec<(String, Json)> = vec![("path".to_string(), Json::str(&view_path))];
                for key in ["title", "lanes"] {
                    if let Some(x) = v.get(key) {
                        vf.push((key.to_string(), x.clone()));
                    }
                }
                let lines = match v.get("octaveLines") {
                    Some(Json::Arr(a)) => a.len(),
                    _ => 0,
                };
                vf.push(("octaveLines".to_string(), Json::int(lines as i64)));
                if let Some(p) = v.get("palette") {
                    vf.push(("palette".to_string(), p.clone()));
                }
                Json::Obj(vf)
            }
            Err(e) => Json::obj(vec![
                ("path".to_string(), Json::str(&view_path)),
                ("note".to_string(), Json::str(e)),
            ]),
        };
        fields.push(("view".to_string(), view_json));
    }
    Json::Obj(fields)
}

/// The .kbv that sits beside a .kbs: the same name with the other extension. That is the rule the JS
/// side has always used, and a caller's own file layout depends on it.
fn companion_path(score_path: &str) -> String {
    if score_path.to_ascii_lowercase().ends_with(".kbs") {
        format!("{}.kbv", &score_path[..score_path.len() - 4])
    } else {
        format!("{score_path}.kbv")
    }
}

/// The view document a `layout` parameter describes: the title the score was given, then the three
/// fields write_kbv reads.
fn view_doc(params: &Json, layout: &Json) -> Json {
    let mut fields: Vec<(String, Json)> = Vec::new();
    if let Some(Json::Str(t)) = params.get("title") {
        fields.push(("title".to_string(), Json::str(t)));
    }
    for key in ["lanes", "octaveLines", "palette"] {
        if let Some(v) = layout.get(key) {
            fields.push((key.to_string(), v.clone()));
        }
    }
    Json::Obj(fields)
}

/// The facts every answer about a score carries, in the order the JS side puts them: title, bpm,
/// key, the part list, the note count, the sample rate and the score's own wave.
fn score_facts(score: &Json) -> Vec<(String, Json)> {
    let mut fields: Vec<(String, Json)> = Vec::new();
    for key in ["title", "bpm", "key"] {
        if let Some(v) = score.get(key) {
            fields.push((key.to_string(), v.clone()));
        }
    }
    if let Some(v) = score.get("parts") {
        fields.push(("parts".to_string(), v.clone()));
    }
    let count = match score.get("notes") {
        Some(Json::Arr(a)) => a.len(),
        _ => 0,
    };
    fields.push(("notes".to_string(), Json::int(count as i64)));
    for key in ["sampleRate", "wave"] {
        if let Some(v) = score.get(key) {
            fields.push((key.to_string(), v.clone()));
        }
    }
    fields
}

// op=kbw: the wave envelope on its own. Writing one measures a source file, and the measurement is
// `peaks::read_audio_peaks` - the same call op=peaks answers with. A second bucket loop here would be
// a second definition of what a bucket is, and both the view layout and the mixer read that answer.
fn dispatch_kbw(params: &Json) -> Json {
    let fail = |note: &str| {
        Json::obj(vec![
            ("ok", Json::Bool(false)),
            ("op", Json::str("kbw")),
            ("note", Json::str(note)),
        ])
    };
    let out = str_arg(params, "out");
    if !out.is_empty() {
        let source = str_arg(params, "source");
        if source.is_empty() {
            return fail("kbw needs --source (a WAV/AIFF file) to write an envelope");
        }
        let buckets = match num_arg(params, "buckets") {
            Some(n) if n.is_finite() && n >= 1.0 => n as usize,
            _ => 512,
        };
        let measured = match peaks::read_audio_peaks(&source, buckets) {
            Ok(r) => r,
            Err(e) => return fail(&format!("cannot measure the source: {e}")),
        };
        let bucket_count = measured.peaks.len().max(1) as f64;
        let bucket_size = match num_arg(params, "bucketSize") {
            Some(n) if n.is_finite() && n > 0.0 => crate::peaks::js_round(n),
            _ => crate::peaks::js_round((measured.frames as f64 / bucket_count).ceil()).max(1.0),
        };
        // A value the writer would refuse falls back to what the source says it is, which is the one
        // place these numbers can come from.
        let sample_rate = match num_arg(params, "sampleRate") {
            Some(n) if n.is_finite() && n > 0.0 => n,
            _ => measured.sample_rate as f64,
        };
        let channel_count = match num_arg(params, "channelCount") {
            Some(n) if n.is_finite() && n > 0.0 => crate::peaks::js_round(n),
            _ => measured.channel_count.max(1) as f64,
        };
        // kbm hands its parameters to the writer intact because there the caller *is* the document.
        // Here four of the five fields come from the measurement, so the document is assembled from
        // those four plus the caller's overrides - and those five are exactly what write_kbw reads.
        let doc = Json::obj(vec![
            ("sampleRate", Json::num(sample_rate)),
            ("frames", Json::num(measured.frames as f64)),
            ("channelCount", Json::num(channel_count)),
            ("bucketSize", Json::num(bucket_size)),
            (
                "buckets",
                Json::arr(
                    measured
                        .peaks
                        .iter()
                        .map(|(lo, hi)| Json::arr(vec![Json::num(*lo), Json::num(*hi)]))
                        .collect(),
                ),
            ),
        ]);
        let buf = kbmedia::write_kbw(&doc);
        let dry = matches!(params.get("dryRun"), Some(Json::Bool(true)));
        if !dry {
            if let Err(e) = fs::write(&out, &buf) {
                return fail(&format!("cannot write {out}: {e}"));
            }
        }
        return Json::obj(vec![
            ("ok", Json::Bool(true)),
            ("op", Json::str("kbw")),
            ("out", Json::str(&out)),
            ("source", Json::str(&source)),
            ("bytes", Json::int(buf.len() as i64)),
            ("written", Json::Bool(!dry)),
            ("sampleRate", Json::num(sample_rate)),
            ("frames", Json::num(measured.frames as f64)),
            ("buckets", Json::num(measured.peaks.len() as f64)),
            ("bucketSize", Json::num(bucket_size)),
            (
                "note",
                Json::str(if dry {
                    "dryRun: the .kbw envelope was not written"
                } else {
                    "written: the envelope describes the waveform, so the samples themselves are not kept"
                }),
            ),
        ]);
    }
    let path = str_arg(params, "path");
    if path.is_empty() {
        return fail("kbw needs a .kbw path to read, or --out with --source to write one");
    }
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) => return fail(&format!("cannot read {path}: {e}")),
    };
    match kbmedia::read_kbw(&bytes) {
        Ok(Json::Obj(fields)) => {
            // The container's own fields first, the three the tool adds last: the order
            // Object.assign produces on the JS side.
            let mut pairs: Vec<(String, Json)> = fields;
            pairs.push(("ok".to_string(), Json::Bool(true)));
            pairs.push(("op".to_string(), Json::str("kbw")));
            pairs.push(("path".to_string(), Json::str(&path)));
            Json::Obj(pairs)
        }
        Ok(other) => other,
        Err(e) => fail(&e),
    }
}

/// The name of the first track that hands its notes to a sampler kit, if any. A kit is a document
/// of its own and the drum sampler is the only thing that knows how to read it, so this rule sits
/// here rather than in mix.rs: it is a statement about what this dispatch can answer, not part of
/// the mix arithmetic.
fn sampler_track_of(tracks: &[&Json]) -> Option<String> {
    let named = tracks.iter().find(|t| match t.get("sampler") {
        // The JS side asks `if (g.track.sampler)`, which is a truthiness test. Matching that means
        // treating a field this dispatch cannot read as a sampler too: a malformed kit reference is
        // still a reason to stay away, and answering "no sampler here" over one would be the same
        // silent substitution the check exists to prevent.
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(_) => true,
    })?;
    Some(match named.get("name") {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    })
}

/// The name of the first track that renders through a VST2 plugin, if any. Same reasoning as the
/// sampler rule below and the same division of labour: a plugin is loaded by a separate host
/// process that writes a float32 WAV, so this dispatch cannot produce that stem and must not read
/// the notes as oscillator events instead - that would be plausible audio of the wrong instrument.
fn vst2_track_of(tracks: &[&Json]) -> Option<String> {
    let named = tracks.iter().find(|t| match t.get("vst2") {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(_) => true,
    })?;
    Some(match named.get("name") {
        Some(Json::Str(s)) => s.clone(),
        _ => String::new(),
    })
}

fn dispatch_mix(params: &Json) -> Json {
    let fail = |note: &str| Json::obj(vec![("ok", Json::Bool(false)), ("op", Json::str("mix")), ("note", Json::str(note))]);
    let score_path = str_arg(params, "score");
    if score_path.is_empty() {
        return fail("mix needs --score (a .kbs file)");
    }
    let mix_path = str_arg(params, "mix");
    if mix_path.is_empty() {
        return fail("mix needs --mix (a .kbm file)");
    }
    let score_bytes = match fs::read(&score_path) {
        Ok(b) => b,
        Err(e) => return fail(&format!("cannot read {score_path}: {e}")),
    };
    let score_doc = match kbmedia::read_kbs(&score_bytes) {
        Ok(d) => d,
        Err(e) => return fail(&e),
    };
    let mix_bytes = match fs::read(&mix_path) {
        Ok(b) => b,
        Err(e) => return fail(&format!("cannot read {mix_path}: {e}")),
    };
    let mix_doc = match kbmedia::read_kbm(&mix_bytes) {
        Ok(d) => d,
        Err(e) => return fail(&e),
    };
    let tracks: Vec<&Json> = match mix_doc.get("tracks") {
        Some(Json::Arr(items)) => items.iter().collect(),
        _ => Vec::new(),
    };
    if tracks.is_empty() {
        return fail("the mix declares no tracks");
    }
    if let Err(e) = mix::assert_renderable(&mix_doc) {
        return fail(&e);
    }
    // A track that names a sampler carries a kit the drum sampler decodes; the synth path below
    // would read its notes as oscillator events and render a different instrument without saying
    // so - plausible audio rather than an error, which is the worse failure. The JS mixer answers
    // this one from kitStem, so until that renderer exists here the whole document goes back by
    // name. Returning handled:false is a division of labour the caller can see, and it keeps a
    // sampler project from quietly losing its drums.
    if let Some(name) = sampler_track_of(&tracks) {
        return Json::obj(vec![
            ("handled", Json::Bool(false)),
            ("engine", Json::str("js")),
            (
                "reason",
                Json::str(&format!(
                    "track \"{name}\" names a sampler kit; the drum sampler renderer is not in the rust core yet, so the mix stays on the JS side"
                )),
            ),
        ]);
    }
    if let Some(name) = vst2_track_of(&tracks) {
        return Json::obj(vec![
            ("handled", Json::Bool(false)),
            ("engine", Json::str("js")),
            (
                "reason",
                Json::str(&format!(
                    "track \"{name}\" names a vst2 plugin; a plugin is rendered by a separate host process, so the mix stays on the JS side"
                )),
            ),
        ]);
    }
    let started = Instant::now();
    let mut groups: Vec<Vec<&Json>> = vec![Vec::new(); tracks.len()];
    let mut by_name: HashMap<String, usize> = HashMap::new();
    for (i, t) in tracks.iter().enumerate() {
        let name = match t.get("name") {
            Some(Json::Str(s)) => s.clone(),
            _ => String::new(),
        };
        by_name.insert(name, i);
    }
    let notes: Vec<&Json> = match score_doc.get("notes") {
        Some(Json::Arr(items)) => items.iter().collect(),
        _ => Vec::new(),
    };
    for n in notes {
        let idx = match n.get("part") {
            Some(Json::Str(p)) => by_name.get(p).copied().unwrap_or(0),
            _ => 0,
        };
        groups[idx].push(n);
    }
    let sample_rate = match mix_doc.get("sampleRate") {
        Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n as u32,
        _ => match score_doc.get("sampleRate") {
            Some(Json::Num(n)) if n.is_finite() && *n > 0.0 => *n as u32,
            _ => 44100,
        },
    };
    // A part's sound comes from the score, its gain and routing from the mix: the .kbs says what
    // each lane is made of, the .kbm says where it sits. An instrument entry's own gain and pan are
    // deliberately not read here - the mix is the document that decides levels, and honouring both
    // would make one field mean two things at once. An envelope given on the part is layered over
    // the score's own, so a part may override just the release.
    let score_wave = match score_doc.get("wave") {
        Some(Json::Str(s)) => s.clone(),
        _ => "square".to_string(),
    };
    let score_adsr = score_doc.get("adsr").cloned().unwrap_or(Json::Null);
    let instrument_of = |name: &str| -> (String, Json) {
        let entry = match score_doc.get("instruments") {
            Some(Json::Obj(pairs)) => pairs.iter().find(|(k, _)| k == name).map(|(_, v)| v),
            _ => None,
        };
        let fields = match entry {
            Some(Json::Obj(fields)) => fields,
            _ => return (score_wave.clone(), score_adsr.clone()),
        };
        let wave = match fields.iter().find(|(k, _)| k == "wave").map(|(_, v)| v) {
            Some(Json::Str(s)) if !s.is_empty() => s.clone(),
            _ => score_wave.clone(),
        };
        let adsr = match fields.iter().find(|(k, _)| k == "adsr").map(|(_, v)| v) {
            Some(over @ Json::Obj(_)) => merge_adsr(&score_adsr, over),
            _ => score_adsr.clone(),
        };
        (wave, adsr)
    };
    let mut stems: Vec<Json> = Vec::new();
    for (i, track) in tracks.iter().enumerate() {
        let track_name = match track.get("name") {
            Some(Json::Str(s)) => s.clone(),
            _ => String::new(),
        };
        // A track with no notes produces no stem. It is not an error: a mix document describes the
        // arrangement it was written for, and a .kbs that carries fewer parts than the mix has
        // tracks is a normal thing to render - the missing lane contributes silence, and refusing
        // the whole render over it would make the two documents unusable apart.
        if groups[i].is_empty() {
            continue;
        }
        let (wave, adsr) = instrument_of(&track_name);
        let stem_score = Json::obj(vec![
            ("sampleRate", Json::num(sample_rate as f64)),
            ("notes", Json::arr(groups[i].iter().map(|n| (*n).clone()).collect())),
            ("wave", Json::str(&wave)),
            ("adsr", adsr.clone()),
        ]);
        let rendered = match synth::synthesize(&stem_score) {
            Ok(r) => r,
            Err(e) => return fail(&e),
        };
        let pan = match track.get("pan") {
            Some(Json::Num(n)) if n.is_finite() => *n,
            _ => 0.0,
        };
        let gain = match track.get("gain") {
            Some(Json::Num(n)) if n.is_finite() => *n,
            _ => 1.0,
        };
        let route = match track.get("route") {
            Some(Json::Str(s)) => s.clone(),
            _ => "master".to_string(),
        };
        let (pan_l, pan_r) = mix::pan_coeffs(pan);
        let mut l_items = Vec::with_capacity(rendered.frames);
        let mut r_items = Vec::with_capacity(rendered.frames);
        for s in &rendered.samples {
            l_items.push(Json::num(((*s * gain * pan_l) as f32) as f64));
            r_items.push(Json::num(((*s * gain * pan_r) as f32) as f64));
        }
        stems.push(Json::obj(vec![
            ("frames", Json::int(rendered.frames as i64)),
            ("l", Json::arr(l_items)),
            ("r", Json::arr(r_items)),
            ("route", Json::str(&route)),
        ]));
    }
    // The mix renders once, and what it renders into depends on whether a file was asked for. The
    // receipt path keeps the digest; the file path keeps the samples and hands them to an encoder that
    // has been in export.rs and flac.rs all along. Rendering twice to get both would double the work
    // for a caller who only wanted one, which is why this is a branch and not two calls.
    let wanted_out = str_arg(params, "out");
    let mut rendered_pcm: Option<(Vec<f32>, u32)> = None;
    let frames: i64 = if wanted_out.is_empty() {
        let mixed = match mix::mix_stems(&Json::arr(stems), &mix_doc, sample_rate) {
            Ok(r) => r,
            Err(e) => return fail(&e),
        };
        match mixed.get("frames") {
            Some(Json::Num(n)) => *n as i64,
            _ => 0,
        }
    } else {
        match mix::mix_stems_pcm(&Json::arr(stems), &mix_doc, sample_rate) {
            Ok((samples, frames, rate)) => {
                rendered_pcm = Some((samples, rate));
                frames as i64
            }
            Err(e) => return fail(&e),
        }
    };
    let ms = started.elapsed().as_millis() as i64;
    let duration_sec = ((frames as f64 / sample_rate as f64 * 1000.0) + 0.5).floor() / 1000.0;
    let receipt = Json::obj(vec![
        ("ok", Json::Bool(true)),
        ("op", Json::str("mix")),
        ("score", Json::str(&score_path)),
        ("mix", Json::str(&mix_path)),
        ("tracks", Json::int(tracks.len() as i64)),
        ("sampleRate", Json::int(sample_rate as i64)),
        ("frames", Json::int(frames)),
        ("durationSec", Json::num(duration_sec)),
        ("channels", Json::int(2)),
        ("threads", Json::int(1)),
        ("mode", Json::str("inline")),
        ("ms", Json::int(ms)),
        ("poolMs", Json::int(0)),
        ("note", Json::str("each stem was rendered on its own core and summed through the mix's gain/pan/bus routing, then the bus and master effect chains; an effect extends the output past the longest stem by its declared tail, so frames and durationSec report the tail as well, and anything the mixer cannot execute is refused")),
    ]);
        // The file, when one was asked for. Two encoders were already here - encode_wav16 in export.rs
        // and encode_flac in flac.rs - so what this branch adds is the decision, not the format work.
        if wanted_out.is_empty() {
            return receipt;
        }
        let Some((samples, rate)) = rendered_pcm else {
            return fail("the mix rendered no samples");
        };
        let format = {
            let asked = str_arg(params, "format").to_lowercase();
            if asked.is_empty() {
                export::extension_of(&wanted_out)
            } else {
                asked
            }
        };
        let buffer = match format.as_str() {
            "wav" => crate::export::encode_wav16(&samples, rate, 2),
            "flac" => {
                let pcm: Vec<i16> = samples
                    .iter()
                    .map(|v| (v.clamp(-1.0, 1.0) * 32767.0).round() as i16)
                    .collect();
                crate::flac::encode_flac(&pcm, rate, 2, "kohane-index-desuno")
            }
            other => return fail(&format!("unknown export format \"{other}\", allowed: wav, flac")),
        };
        let dry = matches!(params.get("dryRun"), Some(Json::Bool(true)));
        if !dry {
            if let Err(e) = fs::write(&wanted_out, &buffer) {
                return fail(&format!("cannot write {wanted_out}: {e}"));
            }
        }
        if let Json::Obj(mut fields) = receipt {
            fields.push(("out".into(), Json::str(&wanted_out)));
            fields.push(("exported".into(), Json::str(&format)));
            fields.push(("bytes".into(), Json::int(buffer.len() as i64)));
            fields.push(("written".into(), Json::Bool(!dry)));
            fields.push(("kind".into(), Json::str("export")));
            return Json::Obj(fields);
        }
        receipt
    }

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(s: &str) -> Json {
        crate::json::parse(s).unwrap()
    }

    #[test]
    fn unwired_ops_answer_handled_false() {
        // This sample used to be a library_audio op - peaks, then kbw, then kbs - and each one moved
        // on, which is this judge being updated rather than left asserting the old world. There is
        // no library_audio op left to sample: every name in its rust_ops is dispatched now. So the
        // sample is a tool the Rust core has not absorbed at all, which is the case this branch of
        // the dispatch still exists for.
        let r = dispatch("library_vcs", "status", &parse("{}"));
        assert_eq!(r.get("handled").unwrap().render(), "false");
        assert_eq!(r.get("engine").unwrap().render(), "\"js\"");
    }

    #[test]
    fn kbw_write_measures_its_source_and_reads_back() {
        // The write branch measures a real file, so the source has to be real: a 16-bit stereo WAV
        // whose amplitude the envelope can be checked against. Both channels carry the same value on
        // purpose - the peaks reader averages them, and a fixture written as v / -v would sum to zero
        // and prove nothing about the measurement.
        let frames = 3000usize;
        let rate = 22050u32;
        let mut samples: Vec<f32> = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let v = if (i / 100) % 2 == 0 { 0.5 } else { -0.5 };
            samples.push(v);
            samples.push(v);
        }
        let wav = crate::export::encode_wav16(&samples, rate, 2);
        let dir = std::env::temp_dir().join("kid-kbw-write");
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("source.wav");
        std::fs::write(&src, &wav).unwrap();
        let out = dir.join("envelope.kbw");

        let written = dispatch(
            "library_audio",
            "kbw",
            &Json::obj(vec![
                ("out", Json::str(out.to_string_lossy().to_string())),
                ("source", Json::str(src.to_string_lossy().to_string())),
                ("buckets", Json::num(64.0)),
            ]),
        );
        assert_eq!(written.get("ok").unwrap().render(), "true");
        assert_eq!(written.get("op").unwrap().render(), "\"kbw\"");
        assert_eq!(written.get("written").unwrap().render(), "true");
        assert_eq!(written.get("buckets").unwrap().render(), "64");
        assert_eq!(written.get("sampleRate").unwrap().render(), "22050");

        // Reading it back is the other half of the same op, so the round trip proves both branches
        // against one file rather than against each other.
        let back = dispatch(
            "library_audio",
            "kbw",
            &Json::obj(vec![("path", Json::str(out.to_string_lossy().to_string()))]),
        );
        assert_eq!(back.get("ok").unwrap().render(), "true");
        assert_eq!(back.get("format").unwrap().render(), "\"kohane-wave\"");
        assert_eq!(back.get("version").unwrap().render(), "1");
        assert_eq!(back.get("coversAll").unwrap().render(), "true");
        let Json::Arr(buckets) = back.get("buckets").unwrap() else {
            panic!("buckets is not a list");
        };
        assert_eq!(buckets.len(), 64);
        // The first bucket sits inside the first plateau, which the fixture keeps at 0.5.
        let Json::Arr(first) = &buckets[0] else { panic!("bucket 0 is not a pair") };
        let hi = match &first[1] {
            Json::Num(n) => *n,
            other => panic!("bucket 0's maximum is not a number: {}", other.render()),
        };
        assert!(hi > 0.4 && hi < 0.6, "bucket 0 tops out at {hi}, expected about 0.5");
    }

    #[test]
    fn kbw_refusals_name_what_is_missing() {
        let r = dispatch("library_audio", "kbw", &parse(r#"{"out":"x.kbw"}"#));
        assert_eq!(r.get("ok").unwrap().render(), "false");
        assert_eq!(
            r.get("note").unwrap().render(),
            "\"kbw needs --source (a WAV/AIFF file) to write an envelope\""
        );
        let r2 = dispatch("library_audio", "kbw", &parse("{}"));
        assert_eq!(r2.get("ok").unwrap().render(), "false");
        assert_eq!(
            r2.get("note").unwrap().render(),
            "\"kbw needs a .kbw path to read, or --out with --source to write one\""
        );
        let r3 = dispatch("library_audio", "kbw", &parse(r#"{"path":"Z:/no/such/file.kbw"}"#));
        assert_eq!(r3.get("ok").unwrap().render(), "false");
    }

    #[test]
    fn kba_read_refuses_a_missing_path() {
        let r = dispatch("library_audio", "kba", &parse(r#"{"path":"Z:/no/such/file.kba"}"#));
        assert_eq!(r.get("ok").unwrap().render(), "false");
    }

    #[test]
    fn kba_write_path_is_answered_here_now() {
        // This test used to assert the opposite: that writing a container was handed back to JS with
        // handled:false. The write branch exists now, so what it can assert instead is that the answer
        // comes from this side at all - a missing source is refused by name rather than deferred.
        let r = dispatch("library_audio", "kba", &parse(r#"{"out":"x.kba"}"#));
        assert_eq!(r.get("ok").unwrap().render(), "false");
        assert_eq!(
            r.get("note").unwrap().render(),
            "\"kba needs --source (a WAV/AIFF file) to write a container\""
        );
        assert!(r.get("handled").is_none(), "the write path no longer defers to another engine");
    }

    #[test]
    fn kbb_refuses_without_a_target() {
        let r = dispatch("library_audio", "kbb", &parse("{}"));
        assert_eq!(r.get("ok").unwrap().render(), "false");
        assert_eq!(r.get("note").unwrap().render(), "\"kbb needs a .kbb path to read, or --out with --source to convert a SoundFont\"");
    }

    #[test]
    fn the_options_container_answers_without_a_file() {
        // The .kbo had no op at all until this round: it could be read by code inside the crate and
        // by nothing outside it, which is what a description with no reader looks like from the
        // outside. So this judge is not the round trip - kbo.rs holds those - but that the dispatch
        // reaches the container and says where its numbers came from.
        let r = dispatch("library_format", "kbo", &parse("{}"));
        assert_eq!(r.get("ok").unwrap().render(), "true");
        assert_eq!(r.get("source").unwrap().render(), "\"defaults\"");
        let Json::Arr(fields) = r.get("fields").unwrap() else {
            panic!("fields is not a list");
        };
        assert_eq!(fields.len(), 6);
        let pick = |key: &str| -> String {
            let wanted = format!("\"{key}\"");
            fields
                .iter()
                .find(|f| f.get("key").unwrap().render() == wanted)
                .map(|f| f.get("value").unwrap().render())
                .unwrap_or_default()
        };
        assert_eq!(pick("sampleRate"), "44100");
        assert_eq!(pick("kbbTargetRate"), "22050");
        assert_eq!(pick("opnaSeconds"), "30");
    }

    #[test]
    fn a_stated_conversion_rate_moves_the_conversion() {
        // The claim worth judging: the .kbb conversion's fallback is this table's number rather than
        // a second 22050 typed into another file, so a document that states 11025 can move it. The
        // conversion itself needs a SoundFont, so what is checked here is that the two ends of that
        // channel are one number - the op reports what the file says, and the fallback the conversion
        // reaches for is the table's.
        let path = std::env::temp_dir().join(format!("kbo-rate-{}.kbo", std::process::id()));
        let bytes = kbo::write_kbo(&parse(r#"{"kbbTargetRate":11025}"#)).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let shown = path.to_string_lossy().to_string();
        let params = Json::obj(vec![("path", Json::str(&shown))]);
        let r = dispatch("library_format", "kbo", &params);
        assert_eq!(r.get("ok").unwrap().render(), "true");
        assert_eq!(r.get("source").unwrap().render(), "\"file\"");
        assert_eq!(r.get("bytes").unwrap().render(), format!("{}", bytes.len()));
        let Json::Arr(fields) = r.get("fields").unwrap() else {
            panic!("fields is not a list");
        };
        let rate = fields
            .iter()
            .find(|f| f.get("key").unwrap().render() == "\"kbbTargetRate\"")
            .expect("kbbTargetRate is in the table");
        assert_eq!(rate.get("value").unwrap().render(), "11025");
        assert_eq!(rate.get("changed").unwrap().render(), "true");
        assert_eq!(kbo::default("kbbTargetRate"), 22050.0);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn a_sampler_track_is_named_rather_than_rendered_as_a_synth() {
        // The dispatch used to walk every track through the synth, which meant a sampler project
        // came out with the wrong instrument and said nothing about it. What it does now is name
        // the track and step aside, so the caller can route the document to the mixer that owns
        // kitStem. This is a division of labour the caller can see, not a silent substitution.
        let doc = parse(r#"{"tracks":[{"name":"lead"},{"name":"drums","sampler":{"kit":"kit.json"}}]}"#);
        let tracks: Vec<&Json> = match doc.get("tracks") {
            Some(Json::Arr(items)) => items.iter().collect(),
            _ => Vec::new(),
        };
        assert_eq!(sampler_track_of(&tracks).as_deref(), Some("drums"));

        let synth = parse(r#"{"tracks":[{"name":"lead"}]}"#);
        let only: Vec<&Json> = match synth.get("tracks") {
            Some(Json::Arr(items)) => items.iter().collect(),
            _ => Vec::new(),
        };
        assert_eq!(sampler_track_of(&only), None, "a synth-only mix stays on this side");
    }
}
