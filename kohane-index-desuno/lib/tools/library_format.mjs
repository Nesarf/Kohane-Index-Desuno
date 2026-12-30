// kohane-index-desuno - the library_format tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  ANALYZER_PROVIDERS, DSH_ARTIFACTS, FILE_SIGNATURES, PLUGIN_VERSION, REPORT_MAIL_TO, TEXT_EXTENSIONS,
  ZIP_PACKAGE_FORMATS, appendLog, builtinSigConflicts, classifyPluginRole, collectDeps, collectUnidentified,
  commonPrefix, decryptSensitive, draftsDir, encryptSensitive, ensureLibrary, fileFromSealed,
  hexSig, latestReportFile, libraryDir, loadIndex, loadLocalFormats, loadPluginPack,
  localFormatsFile, makeId, normalizeLocalPack, normalizePluginPack, openSealed, parseHexSig,
  pluginKey, pluginSlug, readHeader, reportDeliveryInstructions, reportsDir, resolveDraft,
  runReportDialog, RUST_DISPATCHED_OPS, rustBridgeOp, sanitizePath, saveIndex, saveLocalFormats, savePluginPack, sealPayload,
  sealWithPassphrase, sealedFromFile, sniffFileType, unsealWithPassphrase, zipBuffer, zipReadEntry,
} from "../core.mjs";
import fs from "node:fs";
import { kbaStats } from "../../deps/decoders/kba.mjs";
import { kbbSummary, readKbb } from "../../deps/decoders/kbb.mjs";
import { readKbl } from "../../deps/decoders/kb-lycoris.mjs";
import path from "node:path";
import { readKbm, readKbv, readKbw, replayKbs } from "../../deps/decoders/kb-media.mjs";

export const library_format =   {
    name: "library_format",
    description: "Inspect and extend this installation's format library. op=list shows the local pack and the last report date; op=scan proposes file types the library cannot identify in a directory; op=learn registers a magic signature intersected from explicit sample files; op=add registers a signature, a plain-text extension, or a name rule by hand; op=remove drops a local entry; op=analyzer-add registers a user-defined analyzer (an external command plus an argv template containing {path}) that analyze_object runs for matching extensions or file names, and op=analyzer-remove drops one - built-in analyzers always run first, so a local one extends coverage but never shadows them; op=deps reports which formats reference which other formats (extensions only; DLL names opt-in); op=draft writes a reviewable checklist of candidates (optionally keeping the raw context locally, encrypted); op=report builds a small contribution archive from a directory or from selected draft items, and op=deliver shows such an archive in the platform's own window (a native dialog with a preview and Send by e-mail / Save a copy / Open folder / Delete buttons) so the USER decides whether it ever leaves the machine - pass headless:true on hosts without a desktop to get manual instructions instead. Paths are omitted by default, sanitised when requested, or sealed under a passphrase you hold (op=unseal reopens it). Built-ins are always matched first and conflicts are refused unless confirm:true. Scanning alone never learns anything and this tool performs no network I/O.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_format,
    async execute(args) {
      const op = String(args.op || "").toLowerCase();
      // The rust bridge, on the same terms as library_audio's: a wired op answers from the rust
      // Rust first when its binary is there, JS as the fallback - the same default the audio tool
      // took this round, and for the same reason: an opt-in bridge makes the finished half optional.
      // KOHANE_RUST_BRIDGE=0 pins this side. A bridge failure or a handled:false answer falls through
      // to the implementation below, and nothing is ever half-answered. The two kpb ops are wired; an
      // installation with no key yet answers handled:false so the JS side creates one here, because
      // that is the side that owns the decision.
      if (process.env.KOHANE_RUST_BRIDGE !== "0" && RUST_DISPATCHED_OPS.has(op)) {
        const bridged = rustBridgeOp("library_format", op, args);
        if (bridged !== null && bridged.handled !== false) return bridged;
      }
      // The sixth container has no JS implementation on purpose: it was added in Rust, and writing a
      // JS copy first would create the second implementation this tree keeps retiring. So when the
      // bridge cannot answer, this branch says that instead of falling through to the unknown-op
      // list at the end of this function, which would report a real op as a misspelled one.
      if (op === "kbo") {
        return {
          ok: false,
          op,
          note: "op=kbo reads the .kbo render conditions, which have no JS copy - the container was added in Rust, and the rust binary is either not on this machine or did not answer",
        };
      }
      const packFile = localFormatsFile();
      const builtin = { signatures: FILE_SIGNATURES.length, textExtensions: TEXT_EXTENSIONS.length, zipPackages: Object.keys(ZIP_PACKAGE_FORMATS).length, dshArtifacts: DSH_ARTIFACTS.length };
      const summary = (p) => ({
        formats: p.formats.map((f) => ({ format: f.format, type: f.type, sig: hexSig(f.sig), bytes: f.sig.length, ext: f.ext, note: f.note })),
        textExtensions: p.textExtensions,
        nameRules: p.nameRules.map((r) => ({ re: String(r.re), role: r.role, expect: r.expect })),
        analyzers: (p.analyzers || []).map((a) => ({ name: a.name, kind: a.kind, exts: a.exts, matchName: a.matchName, exe: a.exe, args: a.args, parse: a.parse, timeoutMs: a.timeoutMs, note: a.note })),
        updatedAt: p.updatedAt,
      });
      const pack = loadLocalFormats();

      // ---- the kohane format family in one view ----
  // kb: every .kb member the engine knows, how it is recognised (magic or structure), and whether
  // an analyzer interprets it. Described by the same tables that recognise the members, never by a
  // separate hand-written list that could drift out of sync.
  function kbFamily() {
    const members = FILE_SIGNATURES
      .filter((s) => String(s.format || "").startsWith("kb-"))
      .map((s) => ({
        format: s.format,
        type: s.type,
        sig: Array.isArray(s.sig) ? s.sig.map((b) => b.toString(16).padStart(2, "0")).join(" ") : null,
        recognition: "magic",
        note: s.note,
        analyzer: (ANALYZER_PROVIDERS.find((a) => String(a.kind || "") === s.format) || {}).name || null,
      }));
    members.push({
      format: "kb-envelope",
      type: "audio",
      sig: null,
      recognition: "structure",
      note: "envelope state (u32-led float table); extension fnv/env plus structural bounds, no magic",
      analyzer: null,
    });
    members.sort((a, b) => String(a.format).localeCompare(String(b.format)));
    return {
      family: "kb",
      members,
      count: members.length,
      note: "kohane's own containers, in one view: third-party formats are read as input and produced only as exports; the .kb family is what kohane stores itself in",
    };
  }

  if (op === "kb") return Object.assign({ ok: true, op }, kbFamily());

  // ---- the KPB bundle face: kpb-install / kpb-list / kpb-verify / kpb-remove -------------
  // A bundle is kohane's sealed DLC: the payload is encrypted with this installation's master
  // key, so a bare .kpb outside KID fails with "missing the key", not "unknown format" - and the
  // plain header says exactly that. Installing mounts the bundle's declared capabilities into
  // the local directory (law 5: machine differences live in the local table); removing
  // unmounts them and the directory is exactly as it was.
  if (op.startsWith("kpb-")) {
    // The containers a bundle can carry, which is also the list checkBundleMedia can prove. A
    // kind outside it would be written into a seal that nothing self-proves, so build refuses it.
    // kbl is the Lycoris test library: the non-music child a bundle can carry, proved by parsing
    // its tests (a refusal needs both markers, a poem needs 5,7,5 and a word) rather than replayed.
    const MEDIA_KINDS = new Set(["kbs", "kbw", "kbv", "kbb", "kba", "kbm", "kbl"]);
    // One place renders a window into the sentences, so build and verify cannot describe the same
    // policy with different numbers.
    const pctLabel = (v) => `${Math.round(v * 100)}%`;
    const kpbInstallFile = () => path.join(libraryDir(), "kpb-installs.json");
    const loadKpbInstalls = () => {
      try { return JSON.parse(fs.readFileSync(kpbInstallFile(), "utf8")); } catch { return { installs: [] }; }
    };
    const saveKpbInstalls = (d) => {
      ensureLibrary();
      fs.writeFileSync(kpbInstallFile(), JSON.stringify(d, null, 2), "utf8");
    };
    const readKpb = (file) => {
      const raw = fs.readFileSync(file);
      // Two envelopes, both read: v2 is the binary one (a JSON header, then the ciphertext as bytes),
      // v1 is the JSON document whose sealed record is hex. A bundle written before this existed is
      // still a bundle, and refusing it would make the format's own history unreadable.
      const binary = sealedFromFile(raw);
      if (binary) {
        let payload;
        try {
          payload = openSealed(binary.header, binary.ct);
        } catch (e) {
          throw new Error("the payload is sealed with another installation's key (or was altered) and cannot be opened here");
        }
        if (!payload || !payload.bundle || !Array.isArray(payload.bundle.capabilities)) {
          throw new Error("the sealed payload is not a bundle manifest (bundle + capabilities expected)");
        }
        return { envelope: binary.header, payload, fileBytes: raw.length, mediaChecks: checkBundleMedia(payload) };
      }
      let envelope;
      try { envelope = JSON.parse(raw.toString("utf8")); } catch { throw new Error("not a bundle (the file is not the kohane-bundle envelope)"); }
      if (!envelope || envelope.format !== "kohane-bundle") throw new Error("not a bundle (missing the kohane-bundle marker)");
      if (!envelope.sealed || envelope.sealed.sens !== 1) throw new Error("the bundle carries no sealed payload - it was not made by KID");
      let payload;
      try {
        payload = decryptSensitive(envelope.sealed);
      } catch (e) {
        throw new Error("the payload is sealed with another installation's key and cannot be opened here: " + String((e && e.message) || e));
      }
      if (payload && payload.__decryptError) {
        // decryptSensitive swallows the underlying failure into this sentinel; the bundle must
        // say the design's own words - a bare bundle outside KID fails on the key, not on format.
        throw new Error("the payload is sealed with another installation's key (or was altered) and cannot be opened here");
      }
      if (!payload || !payload.bundle || !Array.isArray(payload.bundle.capabilities)) {
        throw new Error("the sealed payload is not a bundle manifest (bundle + capabilities expected)");
      }
      return { envelope, payload, fileBytes: fs.statSync(file).size, mediaChecks: checkBundleMedia(payload) };
    };

    // The bundle's own media, self-proved inside the seal: a .kbs score replays through the synth,
    // a .kbw envelope covers its declared frames, a .kbv view carries lanes. A bundle whose media
    // fails its own proof is not installed and does not verify - the stage-3 acceptance.
    const checkBundleMedia = (payload) => {
      const media = payload && payload.media;
      const checks = [];
      if (!media || !Array.isArray(media.files)) return { checks, ok: true, note: "no media carried - nothing to self-prove" };
      for (const f of media.files) {
        const fail = (detail) => { checks.push({ kind: String(f.kind || ""), name: String(f.name || ""), verdict: "fail", detail, ok: false }); };
        try {
          const bytes = Buffer.from(String(f.base64 || ""), "base64");
          if (f.kind === "kbs") {
            const played = replayKbs(bytes, { sampleRate: 22050 });
            const okPlay = played.rendered.frames > 0 && played.score.notes.length > 0;
            const where = played.part === null ? "the whole list" : `part "${played.part}"`;
            checks.push({ kind: "kbs", name: f.name, verdict: okPlay ? "pass" : "fail", detail: `${played.notes} of ${played.score.notes.length} notes (${where}) replayed into ${played.rendered.frames} frames`, ok: okPlay });
          } else if (f.kind === "kbw") {
            const env = readKbw(bytes);
            const okDraw = env.buckets.length > 0 && env.coverage >= env.frames - env.bucketSize;
            checks.push({ kind: "kbw", name: f.name, verdict: okDraw ? "pass" : "fail", detail: `${env.buckets.length} buckets over ${env.frames} frames (coverage ${env.coverage})`, ok: okDraw });
          } else if (f.kind === "kbv") {
            const view = readKbv(bytes);
            const okView = view.lanes >= 1 && view.palette.length > 0;
            checks.push({ kind: "kbv", name: f.name, verdict: okView ? "pass" : "fail", detail: `${view.lanes} lanes, ${view.palette.length} palette entries`, ok: okView });
          } else if (f.kind === "kbb") {
            const bank = readKbb(bytes);
            const sum = kbbSummary(bank);
            const okBank = sum.presets > 0 && sum.samples > 0;
            checks.push({ kind: "kbb", name: f.name, verdict: okBank ? "pass" : "fail", detail: `${sum.presets} preset(s), ${sum.zones} zone(s), ${sum.samples} sample payload(s)`, ok: okBank });
          } else if (f.kind === "kbm") {
            // The mix document. readKbm already refuses a track that routes to a bus the document
            // does not declare, so a successful read carries that invariant; what the check adds is
            // that there is something in it to apply.
            const mixDoc = readKbm(bytes);
            const okMix = mixDoc.tracks.length > 0;
            checks.push({ kind: "kbm", name: f.name, verdict: okMix ? "pass" : "fail", detail: `${mixDoc.tracks.length} track(s) over ${mixDoc.buses.length} bus(es), master gain ${mixDoc.master.gain}`, ok: okMix });
          } else if (f.kind === "kba") {
            // The audio itself. Its header is enough to tell a real payload from a truncated one, and
            // decoding the whole thing on every verify would make the proof something nobody runs -
            // which is the opposite of what a self-proof is for.
            const st = kbaStats(bytes);
            const okAudio = st.frames > 0 && st.sampleRate > 0 && ["raw", "lossless", "adpcm"].includes(st.tier);
            checks.push({ kind: "kba", name: f.name, verdict: okAudio ? "pass" : "fail", detail: `${st.tier} tier, ${st.frames} frames, ${st.sampleRate} Hz, ${st.channels} channel(s)`, ok: okAudio });
          } else if (f.kind === "kbl") {
            // The Lycoris child. readKbl refuses a malformed test with the line it was on, so a
            // library that reaches this branch has one or more complete, judgeable tests.
            const lib = readKbl(bytes);
            const okLib = lib.tests.length > 0;
            checks.push({ kind: "kbl", name: f.name, verdict: okLib ? "pass" : "fail", detail: lib.summary, ok: okLib });
          } else {
            fail("unknown media kind in the bundle");
          }
        } catch (e) {
          fail(String((e && e.message) || e));
        }
      }
      return { checks, ok: checks.every((c) => c.ok) };
    };

    if (op === "kpb-install") {
      if (!args.path) return { ok: false, op, note: "kpb-install needs the bundle file path" };
      let kpb;
      try { kpb = readKpb(String(args.path)); } catch (e) {
        return { ok: false, op, note: `install failed: ${String((e && e.message) || e)}` };
      }
      const { bundle } = kpb.payload;
      if (kpb.mediaChecks && kpb.mediaChecks.ok === false) {
        const bad = kpb.mediaChecks.checks.filter((c) => !c.ok);
        return { ok: false, op, mediaChecks: kpb.mediaChecks.checks, note: `install failed: the bundle's media self-proof fails (${bad.map((c) => `${c.kind} "${c.name}": ${c.detail}`).join("; ")})` };
      }
      const contentBytes = Buffer.byteLength(JSON.stringify(kpb.payload), "utf8");
      const ratio = contentBytes / Math.max(1, Number(bundle.sourceTotalBytes) || 1);
      const installs = loadKpbInstalls();
      if (installs.installs.some((i) => i.name === bundle.name)) {
        return { ok: false, op, note: `"${bundle.name}" is already installed (remove it first)` };
      }
      // mount the capabilities into the local directory, one by one
      const mounted = [];
      const failed = [];
      const pack0 = loadPluginPack();
      let pack = normalizePluginPack(pack0);
      for (const word of bundle.capabilities) {
        const role = classifyPluginRole(String(word), "");
        const localName = `kpb:${pluginSlug(word)}`;
        if (pack.entries.some((e) => pluginKey(e.localName) === pluginKey(localName))) { mounted.push(word); continue; }
        pack.entries.push({ localName, capability: String(word), name: "", role, kind: "capability", localCategory: "", localVersion: null, localFile: "", origin: "kpb", note: `from bundle ${bundle.name}`, updatedAt: null });
        mounted.push(word);
      }
      savePluginPack(pack);
      installs.installs.push({
        name: String(bundle.name), version: String(bundle.version || "0.0.0"),
        path: String(args.path), installedAt: new Date().toISOString(),
        capabilities: mounted, failed, fileBytes: kpb.fileBytes,
        sourceTotalBytes: Number(bundle.sourceTotalBytes) || null, ratio: Math.round(ratio * 1000) / 1000,
      });
      saveKpbInstalls(installs);
      appendLog({ op: "kpb-install", type: "kpb", name: bundle.name, source: "local", disposition: null, detail: `${mounted.length} capability(ies) mounted` });
      return { ok: true, op, name: bundle.name, version: bundle.version, mounted, ratio: Math.round(ratio * 1000) / 1000, note: "installed: the bundle's capabilities are now part of the local directory" };
    }

    if (op === "kpb-list") {
      const installs = loadKpbInstalls();
      return {
        ok: true, op, installs: installs.installs.map((i) => ({
          name: i.name, version: i.version, path: i.path, installedAt: i.installedAt,
          capabilities: i.capabilities, ratio: i.ratio,
        })),
        count: installs.installs.length,
        note: installs.installs.length ? "" : "no bundle installed",
      };
    }

    if (op === "kpb-verify") {
      if (!args.path) return { ok: false, op, note: "kpb-verify needs the bundle file path" };
      let kpb;
      try { kpb = readKpb(String(args.path)); } catch (e) {
        return { ok: false, op, note: `verify failed: ${String((e && e.message) || e)}` };
      }
      const { bundle } = kpb.payload;
      const sourceTotal = Number(bundle.sourceTotalBytes) || 1;
      // The volume policy judges the CONTENT the bundle carries against its source - that is what
      // "kohane 化后" measures. The sealed envelope's own expansion (base64 media, hex ciphertext)
      // is reported as fileRatio, a fact about the packaging rather than a fact about the content.
      const contentBytes = Buffer.byteLength(JSON.stringify(kpb.payload), "utf8");
      const ratio = contentBytes / sourceTotal;
      const fileRatio = kpb.fileBytes / sourceTotal;
      // The volume policy is a hard window, not a target: below the floor means content is missing,
      // above the ceiling means the slimming did not happen - both fail verification. Which window
      // applies is the bundle's own kind, and a bundle that does not say is measured as an assets
      // bundle, which is what every bundle written before kind existed is.
      const kind = bundle.kind === "piece" ? "piece" : "assets";
      const window = kind === "piece" ? [0.20, 0.40] : [0.08, 0.20];
      const inWindow = ratio >= window[0] && ratio <= window[1];
      const mediaOk = !kpb.mediaChecks || kpb.mediaChecks.ok === true;
      const okVerdict = inWindow && mediaOk;
      let note;
      if (okVerdict) note = `integrity held, the content volume ratio sits inside ${pctLabel(window[0])}-${pctLabel(window[1])} for a ${kind} bundle and the carried media self-proves (score replays, envelope draws, view lays out, audio reads back, Lycoris library parses)`;
      else if (!mediaOk) note = `the bundle's media self-proof fails: ${kpb.mediaChecks.checks.filter((c) => !c.ok).map((c) => `${c.kind} "${c.name}": ${c.detail}`).join("; ")} - verification fails`;
      else note = `the content volume ratio ${(ratio * 100).toFixed(1)}% is outside the ${pctLabel(window[0])}-${pctLabel(window[1])} window for a ${kind} bundle - verification fails`;
      return {
        ok: okVerdict, op, name: bundle.name, version: bundle.version,
        fileBytes: kpb.fileBytes, contentBytes, sourceTotalBytes: bundle.sourceTotalBytes,
        ratio: Math.round(ratio * 1000) / 1000, fileRatio: Math.round(fileRatio * 1000) / 1000, window, kind,
        capabilities: bundle.capabilities,
        mediaChecks: kpb.mediaChecks ? kpb.mediaChecks.checks : [],
        note,
      };
    }

    if (op === "kpb-build") {
      // The reading side has been here since stage 1; this is the writing side, and it lives here
      // because a bundle is sealed with this installation's master secret, which nothing outside this
      // file can reach. It takes the containers as PATHS rather than as inline base64, so a producer
      // writes the containers first and hands over what it already wrote.
      const outPath = String(args.out || "").trim();
      if (!outPath) return { ok: false, op, note: "kpb-build needs the output path" };
      const src = args.bundle && typeof args.bundle === "object" ? args.bundle : null;
      if (!src || !String(src.name || "").trim()) return { ok: false, op, note: "kpb-build needs bundle.name" };
      const files = Array.isArray(args.media) ? args.media : [];
      if (!files.length) return { ok: false, op, note: "kpb-build needs at least one media file" };
      const carried = [];
      for (const f of files) {
        const kind = String((f && f.kind) || "").toLowerCase();
        const file = String((f && f.path) || "").trim();
        const label = String((f && f.name) || file);
        if (!file) return { ok: false, op, note: `kpb-build media "${label}" carries no path` };
        if (!MEDIA_KINDS.has(kind)) return { ok: false, op, note: `kpb-build media kind "${kind}" is not one of ${[...MEDIA_KINDS].join(", ")}` };
        let bytes;
        try { bytes = fs.readFileSync(file); } catch (e) {
          return { ok: false, op, note: `kpb-build could not read ${file}: ${String((e && e.message) || e)}` };
        }
        carried.push({ name: String((f && f.name) || path.basename(file)), kind, base64: bytes.toString("base64") });
      }
      const payload = {
        bundle: {
          name: String(src.name).trim(),
          version: String(src.version || "1.0.0"),
          sourceTotalBytes: Number(src.sourceTotalBytes) || 1,
          capabilities: Array.isArray(src.capabilities) ? src.capabilities.map(String) : [],
          ...(src.kind === "piece" ? { kind: "piece" } : {}),
          ...(src.notes ? { notes: String(src.notes) } : {}),
        },
        media: { files: carried },
      };
      // The reader's own proof, run before sealing: a producer that cannot pass it would otherwise
      // write a bundle that install refuses, and the refusal would arrive one step too late.
      const checks = checkBundleMedia(payload);
      const contentBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
      const sourceTotal = Number(payload.bundle.sourceTotalBytes) || 1;
      const ratio = contentBytes / sourceTotal;
      // Two policies, because a piece and an assets bundle are measured against different floors. An
      // assets bundle exists to slim third-party material and the 8-20% window is that claim. A piece
      // carries audio packed by the ADPCM tier, where 4 bits for a 16-bit source is 25% before base64
      // widens it to about 33% - the assets window would refuse every piece for arithmetic it cannot
      // avoid. So a piece's window is a floor that catches a dropped payload and a ceiling that
      // catches an uncompressed one.
      const kind = payload.bundle.kind === "piece" ? "piece" : "assets";
      const window = kind === "piece" ? [0.20, 0.40] : [0.08, 0.20];
      const inWindow = ratio >= window[0] && ratio <= window[1];
      // The envelope is binary: hex is two characters to a byte, and on a payload of tens of MB
      // that doubling is the whole format's cost. `ratio` is unaffected - it is content over source,
      // and what the envelope changes is fileBytes.
      const sealed = sealPayload(payload, "sealed by kohane-index-desuno for this installation - open with library_format op=kpb-install");
      const bytes = fileFromSealed(sealed.header, sealed.ct);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, bytes);
      const fileBytes = bytes.length;
      appendLog({ op: "kpb-build", type: "kpb", name: payload.bundle.name, source: "local", disposition: null, detail: `${carried.length} media file(s), ${fileBytes} bytes` });
      // The window is reported, not enforced here: building and verifying answer different questions.
      // A bundle written outside the window is a true statement about a piece whose arithmetic does
      // not fit the assets policy, and verify is where that gets said.
      let note;
      if (!checks.ok) {
        note = `sealed and written, but the media self-proof fails: ${checks.checks.filter((c) => !c.ok).map((c) => `${c.kind} "${c.name}": ${c.detail}`).join("; ")}`;
      } else if (inWindow) {
        note = `sealed and written; the carried media self-proves and the content volume ratio sits inside ${pctLabel(window[0])}-${pctLabel(window[1])} for a ${kind} bundle`;
      } else {
        note = `sealed and written, but the content volume ratio ${(ratio * 100).toFixed(1)}% is outside ${pctLabel(window[0])}-${pctLabel(window[1])} for a ${kind} bundle, so kpb-verify will refuse it`;
      }
      return {
        ok: checks.ok, op, path: outPath, name: payload.bundle.name, version: payload.bundle.version,
        mediaFiles: carried.length, fileBytes, contentBytes, sourceTotalBytes: payload.bundle.sourceTotalBytes,
        ratio: Math.round(ratio * 1000) / 1000, window, kind, inWindow,
        mediaChecks: checks.checks, note,
      };
    }

    if (op === "kpb-remove") {
      const name = String(args.name || "").trim();
      if (!name) return { ok: false, op, note: "kpb-remove needs the bundle name" };
      const installs = loadKpbInstalls();
      const found = installs.installs.find((i) => i.name === name);
      if (!found) return { ok: false, op, note: `no bundle named "${name}" is installed` };
      // unmount only the capabilities this bundle mounted, leaving everything else untouched
      const keys = new Set((found.capabilities || []).map((w) => pluginKey(`kpb:${pluginSlug(w)}`)));
      const pack = normalizePluginPack(loadPluginPack());
      const before = pack.entries.length;
      pack.entries = pack.entries.filter((e) => !keys.has(pluginKey(e.localName)));
      savePluginPack(pack);
      installs.installs = installs.installs.filter((i) => i.name !== name);
      saveKpbInstalls(installs);
      appendLog({ op: "kpb-remove", type: "kpb", name, source: "local", disposition: null, detail: `${before - pack.entries.length} capability(ies) unmounted` });
      return { ok: true, op, name, unmounted: before - pack.entries.length, note: "removed: the local directory is exactly as it was before the install" };
    }

    return { ok: false, op, note: `unknown kpb op "${args.op}"` };
  }

  if (op === "list") {
        // Report cadence is a *reminder for the user*, never an automatic send.
        let lastReport = null;
        const at = (ms) => ({ at: new Date(ms).toISOString(), daysSince: Math.floor((Date.now() - ms) / 86400000) });
        try {
          const recs = loadIndex().objects.filter((o) => Array.isArray(o.tags) && o.tags.includes("format-report"));
          recs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
          if (recs.length) {
            const t = Date.parse(recs[0].createdAt) || Date.now();
            lastReport = { file: recs[0].path || null, name: recs[0].name || null, ...at(t) };
          }
        } catch {}
        if (!lastReport) {
          try {
            const zips = fs.readdirSync(reportsDir()).filter((f) => f.endsWith(".zip")).sort();
            if (zips.length) {
              const newest = path.join(reportsDir(), zips[zips.length - 1]);
              lastReport = { file: newest, name: zips[zips.length - 1], ...at(fs.statSync(newest).mtimeMs) };
            }
          } catch {}
        }
        if (lastReport) lastReport.reminderDue = lastReport.daysSince >= 60;
        const hint = lastReport && lastReport.reminderDue
          ? ` - it has been ${lastReport.daysSince} days since the last format report; run op=report if you want to contribute again`
          : " - op=report builds a local format report you can choose to send (nothing is uploaded automatically)";
        return { ok: true, op, file: packFile, builtin, local: summary(pack), lastReport, note: (fs.existsSync(packFile) ? "local pack loaded" : "no local pack yet (add/learn creates it)") + hint };
      }

      if (op === "scan") {
        if (!args.dir) return { ok: false, op, note: "scan needs dir", scanned: 0, unidentified: [] };
        const { scanned, groups } = collectUnidentified(args.dir, args.maxFiles || 1000, 3, true);
        const unidentified = [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 25).map((g) => {
          const prefix = commonPrefix(g.heads);
          const suggestion = prefix.slice(0, 8);
          return {
            ext: g.ext, count: g.count, sampleCount: g.sampleCount, samples: g.samples,
            commonPrefix: prefix.length ? hexSig(prefix) : null,
            prefixBytes: prefix.length,
            suggestedSig: suggestion.length ? hexSig(suggestion) : null,
            conflicts: suggestion.length >= 2 ? builtinSigConflicts(suggestion) : [],
          };
        });
        return { ok: true, op, file: packFile, builtin, scanned, unidentified, note: `${unidentified.length} unidentified type(s) proposed; nothing was learned - call op=learn with samples to register one` };
      }

      // ---- draft: a checklist of candidates the user reviews before anything is built ----
      if (op === "draft") {
        if (!args.dir) return { ok: false, op, note: "draft needs dir", scanned: 0, unidentified: [] };
        const pathMode = ["none", "dirs", "full"].includes(String(args.pathDetail || "").toLowerCase()) ? String(args.pathDetail).toLowerCase() : "none";
        const depth = Math.min(Math.max(parseInt(args.depth, 10) || 3, 1), 8);
        const excl = (Array.isArray(args.excludeDir) ? args.excludeDir : []).map(String);
        const { scanned, groups } = collectUnidentified(args.dir, args.maxFiles || 1500, 6, true);
        const items = [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 200).map((g, i) => {
          const prefix = commonPrefix(g.heads);
          const suggestion = prefix.slice(0, 8);
          return {
            id: `f${i + 1}`,
            ext: g.ext, count: g.count, sampleCount: g.sampleCount,
            commonPrefix: prefix.length ? hexSig(prefix) : null,
            prefixBytes: prefix.length,
            suggestedSig: suggestion.length ? hexSig(suggestion) : null,
            conflicts: suggestion.length >= 2 ? builtinSigConflicts(suggestion) : [],
            dirs: pathMode === "none" ? [] : [...new Set(g.samples.map((s) => sanitizePath(s, "dirs", depth, excl)))].slice(0, 4),
            samplePaths: pathMode === "full" ? g.samples.map((s) => sanitizePath(s, "full", depth, excl)) : [],
          };
        });
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        const draft = { version: 1, createdAt: new Date().toISOString(), source: args.dir, localOnly: "this draft file stays on this machine: it keeps the raw source path so a later op=report can re-scan for dependencies - share the archive, not the draft", scanned, pathDetail: pathMode, depth, excluded: excl, deps: args.deps !== false, items };
        const draftFile = args.out || path.join(draftsDir(), `draft-${stamp}.json`);
        fs.mkdirSync(path.dirname(draftFile), { recursive: true });
        fs.writeFileSync(draftFile, JSON.stringify(draft, null, 2), "utf8");
        let keptLocalId = null;
        if (args.keepLocal) {
          // Preserve the RAW (unredacted) context locally, encrypted with this install's
          // library key: nothing is lost, and only this machine can open it.
          const raw = { draft, rawSamples: [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 200).map((g, i) => ({ id: `f${i + 1}`, ext: g.ext, count: g.count, samples: g.samples })) };
          const index = loadIndex();
          const id = makeId("knowledge", "local", `format-draft-${stamp}`);
          index.objects.push({
            id, type: "knowledge", name: `format draft (raw, encrypted) ${stamp}`, source: "local",
            description: `Unredacted format-draft context: ${items.length} unidentified type(s) with raw sample paths; encrypted with this install's library key - open with library_decrypt`,
            tags: ["format-draft", "local", "format"], summary: `kohane-index-desuno ${PLUGIN_VERSION}`, sensitive: true,
            createdAt: new Date().toISOString(), __content: encryptSensitive(raw),
          });
          index.generatedAt = new Date().toISOString();
          saveIndex(index);
          keptLocalId = id;
        }
        return {
          ok: true, op, file: draftFile, scanned, unidentifiedCount: items.length, keptLocalId,
          entries: items.slice(0, 60).map((it) => ({ name: it.id, ext: it.ext, count: it.count })),
          preview: items.slice(0, 40).map((it) => `${it.id.padEnd(5)} .${it.ext.padEnd(9)} x${String(it.count).padEnd(6)} prefix=${it.commonPrefix ?? "(none)"}${it.dirs.length ? "  dirs=" + it.dirs.join(", ") : ""}`).join("\n"),
          note: `draft written locally: ${items.length} candidate(s), nothing sent - review, then op=report draft=${path.basename(draftFile)} include=<ids|all>${keptLocalId ? `; raw context kept encrypted as ${keptLocalId}` : ""}`,
        };
      }

      // ---- deps: which formats reference which other formats (no paths, opt-in DLL names) ----
      if (op === "deps") {
        if (!args.dir) return { ok: false, op, note: "deps needs dir" };
        const r = collectDeps(args.dir, args.maxFiles || 2000, !!args.names);
        return {
          ok: true, op, scanned: r.scanned, unidentifiedCount: r.inspected,
          deps: r.edges, dllNames: args.names ? r.dllNames : [],
          preview: r.edges.slice(0, 40).map((e) => `${e.from} -> ${e.to}  x${e.count}`).join("\n"),
          note: `${r.edges.length} format relationship(s) from ${r.inspected} inspected file(s): extensions only${args.names ? ", plus DLL names (treat as user-level)" : ""}`,
        };
      }

      // ---- unseal: reopen a sealed layer locally with the user's own passphrase ----
      if (op === "unseal") {
        const file = args.file || args.path;
        if (!file || !fs.existsSync(file)) return { ok: false, op, note: "unseal needs file=<sealed archive>" };
        if (!args.passphrase) return { ok: false, op, note: "unseal needs passphrase (the one you sealed with)" };
        const entry = zipReadEntry(fs.readFileSync(file), "sealed.json");
        if (!entry) return { ok: false, op, note: "that archive has no sealed layer" };
        const plain = unsealWithPassphrase(args.passphrase, JSON.parse(entry.toString("utf8")));
        if (plain.__unsealError) return { ok: false, op, note: "wrong passphrase (or the sealed layer is corrupted)" };
        return { ok: true, op, file, preview: JSON.stringify(plain, null, 2).split("\n").slice(0, 40).join("\n"), note: "sealed layer opened locally; nothing left this machine" };
      }

      // ---- report: build a small, inspectable contribution archive (local, no network) ----
      if (op === "report") {
        let pathMode = ["none", "dirs", "full"].includes(String(args.pathDetail || "").toLowerCase()) ? String(args.pathDetail).toLowerCase() : "none";
        let depth = Math.min(Math.max(parseInt(args.depth, 10) || 3, 1), 8);
        let excl = (Array.isArray(args.excludeDir) ? args.excludeDir : []).map(String);
        let items, scanned, sourceDir = args.dir || null, prefDeps = true, fromDraft = null;
        if (args.draft) {
          const dp = resolveDraft(args.draft);
          if (!dp) return { ok: false, op, note: `draft not found: ${args.draft}` };
          const d = JSON.parse(fs.readFileSync(dp, "utf8"));
          fromDraft = dp;
          sourceDir = d.source || sourceDir;
          scanned = d.scanned || 0;
          prefDeps = d.deps !== false;
          // The draft already recorded how much path detail the user chose - keep it unless
          // this call overrides it explicitly.
          if (!args.pathDetail && ["none", "dirs", "full"].includes(String(d.pathDetail || ""))) pathMode = String(d.pathDetail);
          if (args.depth === undefined && d.depth) depth = Math.min(Math.max(parseInt(d.depth, 10) || 3, 1), 8);
          if (!args.excludeDir && Array.isArray(d.excluded) && d.excluded.length) excl = d.excluded.map(String);
          const want = Array.isArray(args.include) ? args.include.map(String) : String(args.include || "").split(",").map((s) => s.trim()).filter(Boolean);
          if (!want.length && args.includeAll !== true) {
            // Nothing preselected: return the checklist instead of quietly taking everything.
            return {
              ok: false, op, file: dp, unidentifiedCount: d.items.length,
              preview: d.items.slice(0, 40).map((it) => `${it.id.padEnd(5)} .${it.ext.padEnd(9)} x${String(it.count).padEnd(6)} prefix=${it.commonPrefix ?? "(none)"}`).join("\n"),
              note: "draft loaded - nothing was written. Choose what to include: include=[\"f1\",\"f3\"] (or includeAll:true), then run again",
            };
          }
          const all = want.includes("all") || args.includeAll === true;
          items = all ? d.items : d.items.filter((it) => want.includes(it.id));
          if (!items.length) return { ok: false, op, file: dp, note: "no matching ids in that draft (use include=f1,f3 or includeAll:true)" };
        } else {
          if (!args.dir) return { ok: false, op, note: "report needs dir (or draft)", scanned: 0, unidentified: [] };
          const fresh = collectUnidentified(args.dir, args.maxFiles || 1500, 6, pathMode !== "none");
          scanned = fresh.scanned;
          items = [...fresh.groups.values()].sort((a, b) => b.count - a.count).slice(0, 200).map((g, i) => {
            const prefix = commonPrefix(g.heads);
            const suggestion = prefix.slice(0, 8);
            return {
              id: `f${i + 1}`,
              ext: g.ext, count: g.count, sampleCount: g.sampleCount,
              commonPrefix: prefix.length ? hexSig(prefix) : null,
              prefixBytes: prefix.length,
              suggestedSig: suggestion.length ? hexSig(suggestion) : null,
              conflicts: suggestion.length >= 2 ? builtinSigConflicts(suggestion) : [],
              dirs: pathMode === "none" ? [] : [...new Set(g.samples.map((s) => sanitizePath(s, "dirs", depth, excl)))].slice(0, 4),
              samplePaths: pathMode === "full" ? g.samples.map((s) => sanitizePath(s, "full", depth, excl)) : [],
            };
          });
        }
        const unidentified = items.map((it) => ({
          ext: it.ext, count: it.count, sampleCount: it.sampleCount,
          commonPrefix: it.commonPrefix, prefixBytes: it.prefixBytes, suggestedSig: it.suggestedSig, conflicts: it.conflicts,
        }));
        // User-level fields: paths, and DLL names when asked for. Everything else is format knowledge.
        const userLevel = {};
        if (pathMode !== "none") {
          const dirs = [...new Set(items.flatMap((it) => it.dirs || []))].slice(0, 300);
          if (dirs.length) userLevel.dirs = dirs;
          if (pathMode === "full") {
            const sp = items.flatMap((it) => it.samplePaths || []).slice(0, 300);
            if (sp.length) userLevel.samplePaths = sp;
          }
        }
        const depsOn = args.deps !== undefined ? !!args.deps : prefDeps;
        let depsData = null;
        if (depsOn && sourceDir) {
          const dd = collectDeps(sourceDir, args.maxFiles || 1500, !!args.names);
          depsData = { edges: dd.edges.slice(0, 200), inspected: dd.inspected, dllCount: dd.dllNames.length };
          if (args.names && dd.dllNames.length) userLevel.dllNames = dd.dllNames;
        }
        const report = {
          report: "kohane-index-desuno format report",
          reportVersion: 2,
          plugin: "kohane-index-desuno",
          pluginVersion: PLUGIN_VERSION,
          generatedAt: new Date().toISOString(),
          pathDetail: pathMode,
          fromDraft: fromDraft ? path.basename(fromDraft) : null,
          privacy: "Collected: file extensions, magic-byte prefixes, counts, format->format relationships, plugin version, local pack entries (no notes). NOT collected: file contents and credentials. Directory information is user-level and controlled by you: omitted at pathDetail=none (default), sanitised with ...<drive>/<home>/<user>/<host>/<uuid>/<date>... placeholders at dirs (directory names only) or full (also sample file names), or sealed under your own passphrase. DLL names are user-level and opt-in.",
          scannedFiles: scanned,
          builtin,
          localPack: {
            formats: pack.formats.map((f) => ({ format: f.format, type: f.type, sig: hexSig(f.sig), ext: f.ext })),
            textExtensions: pack.textExtensions,
            nameRules: pack.nameRules.map((r) => ({ role: r.role, expect: r.expect })),
          },
          deps: depsData,
          unidentified,
        };
        const extraFiles = [];
        if (args.seal && Object.keys(userLevel).length) {
          const fieldCount = Object.values(userLevel).reduce((n, v) => n + v.length, 0);
          report.sealed = { fields: fieldCount, layers: Object.keys(userLevel), kdf: "hkdf-sha256/aes-256-gcm", howToOpen: "library_format op=unseal file=<this archive> passphrase=<yours>" };
          extraFiles.push({ name: "sealed.json", data: JSON.stringify(sealWithPassphrase(args.seal, { userLevel }), null, 2) });
        } else if (Object.keys(userLevel).length) {
          Object.assign(report, userLevel);
        }
        const manifest = [
          `${report.report} - v${report.reportVersion}`,
          `plugin       : ${report.plugin} ${report.pluginVersion}`,
          `generated at : ${report.generatedAt}`,
          `files scanned: ${scanned}`,
          `unidentified : ${unidentified.length} type(s)`,
          `path detail  : ${pathMode}${pathMode === "dirs" ? " (directory names only, sanitised: <drive>/<home>/<user>/<host>/<uuid>/<date>)" : pathMode === "full" ? " (sanitised paths incl. sample file names)" : " (no directory information at all)"}`,
          `dependencies : ${depsData ? `${depsData.edges.length} format relationship(s) - format names only` : "not collected"}`,
          report.sealed ? `sealed layer : ${report.sealed.fields} field(s) - sealed with YOUR passphrase, openable only by you (see below)` : null,
          "",
          "Contents of this archive:",
          "  report.json  - machine-readable summary (extensions, magic prefixes, counts, dependencies)",
          "  manifest.txt - this human-readable summary",
          report.sealed ? "  sealed.json  - AES-256-GCM layer you can reopen with op=unseal; cannot be read without your passphrase" : null,
          "",
          args.seal ? "Your passphrase protects the user-level layer, so you can share the archive without sharing paths." : "NOT included, by design: file names, file contents, user name, host name, credentials.",
          pathMode === "none" ? "You chose paths=none, so no directory information is present at all." : "Directory information present is sanitised, but please read it before sending.",
          "",
          "How to send it (manual - your decision, after reading this):",
          `  to     : ${REPORT_MAIL_TO}`,
          `  subject: [format report] kohane-index-desuno ${report.pluginVersion}`,
          "  attach : this .zip",
          "  (or upload it yourself, e.g. gigafile.nu, and send the link)",
          "",
          "This plugin performs no network I/O for reports: nothing was uploaded or e-mailed for you.",
          "",
          "Top unidentified types:",
          ...unidentified.slice(0, 40).map((u) => `  .${u.ext}  x${String(u.count).padEnd(6)} samples=${u.sampleCount}  prefix=${u.commonPrefix ?? "(none)"}`),
          ...(depsData && depsData.edges.length ? ["", "Format relationships (top 20):", ...depsData.edges.slice(0, 20).map((e) => `  ${e.from} -> ${e.to}  x${e.count}`)] : []),
        ].filter((l) => l !== null).join("\n");
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        const outFile = args.out || path.join(reportsDir(), `format-report-${stamp}.zip`);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        const reportJson = JSON.stringify(report, null, 2);
        // manifest gets a UTF-8 BOM so plain Windows tools (Notepad, mail preview) show it correctly.
        const buf = zipBuffer([{ name: "report.json", data: reportJson }, { name: "manifest.txt", data: "\uFEFF" + manifest }, ...extraFiles]);
        fs.writeFileSync(outFile, buf);
        // Record the produced archive in the Library (so library_query and the cadence
        // reminder can find it no matter where it was written).
        const index = loadIndex();
        const obj = {
          id: makeId("file", "local", `format-report-${stamp}`),
          type: "file",
          name: `format report ${stamp}`,
          source: "local",
          path: outFile,
          description: `Format-library contribution archive: ${unidentified.length} unidentified type(s) out of ${scanned} scanned file(s); extensions, magic prefixes and format relationships; paths=${pathMode}${report.sealed ? `, ${report.sealed.fields} user-level field(s) sealed` : ""}; built locally, not sent`,
          tags: ["format-report", "local", "format"],
          summary: `kohane-index-desuno ${PLUGIN_VERSION}, ${buf.length} bytes`,
          createdAt: new Date().toISOString(),
        };
        index.objects.push(obj);
        index.generatedAt = obj.createdAt;
        saveIndex(index);
        appendLog({ op: "format-report", type: "format", name: null, source: "local", disposition: null, detail: `report written locally: ${unidentified.length} unidentified type(s), paths=${pathMode}${report.sealed ? ", sealed" : ""}, ${buf.length} bytes (not sent)` });
        // Optional: hand the archive to the user in a native window right away (their choice,
        // never an automatic send).
        let delivery = null;
        if (args.ui && args.headless !== true) {
          const d = await runReportDialog(outFile, { autoCloseMs: parseInt(args.autoCloseMs, 10) || 0, selfTest: !!args.selfTest });
          delivery = { action: d.action, savedTo: d.savedTo, gui: d.gui, note: d.note || "the user chose what to do with the archive" };
          appendLog({ op: "format-deliver", type: "format", name: null, source: "local", disposition: null, detail: `delivery dialog: action=${d.action}` });
        }
        return {
          ok: true, op, file: outFile, bytes: buf.length, scanned, unidentifiedCount: unidentified.length,
          pathDetail: pathMode,
          deps: depsData ? depsData.edges : [],
          dllNames: args.names ? userLevel.dllNames || [] : [],
          sealed: report.sealed || null,
          entries: [
            { name: "report.json", bytes: Buffer.byteLength(reportJson) },
            { name: "manifest.txt", bytes: Buffer.byteLength(manifest) },
            ...extraFiles.map((f) => ({ name: f.name, bytes: Buffer.byteLength(f.data) })),
          ],
          mail: { to: REPORT_MAIL_TO, subject: `[format report] kohane-index-desuno ${PLUGIN_VERSION}`, attachment: outFile },
          delivery,
          preview: manifest.split("\n").slice(0, 28).join("\n"),
          note: `report written locally (${buf.length} bytes, ${unidentified.length} unidentified type(s), paths=${pathMode}${report.sealed ? `, ${report.sealed.fields} field(s) sealed with your passphrase` : ""}) - nothing was uploaded; ${delivery ? `the delivery dialog returned action=${delivery.action}` : "review manifest.txt, then send it yourself if you choose to"}`,
        };
      }

      // ---- deliver: show the report in a native window so the user decides what happens ----
      if (op === "deliver") {
        const file = args.file ? String(args.file) : latestReportFile();
        if (!file) return { ok: false, op, note: "no report archive found; run op=report first", steps: [] };
        if (!fs.existsSync(file)) return { ok: false, op, note: `report not found: ${file}`, steps: [] };
        const instructions = reportDeliveryInstructions(file);
        if (args.headless) {
          return { ok: true, op, file, headless: true, gui: false, action: "instructions", ...instructions };
        }
        const d = await runReportDialog(file, { autoCloseMs: parseInt(args.autoCloseMs, 10) || 0, selfTest: !!args.selfTest });
        appendLog({ op: "format-deliver", type: "format", name: null, source: "local", disposition: null, detail: `delivery dialog: action=${d.action}${d.gui ? "" : " (no GUI available)"}` });
        const done = ["email", "save", "delete", "close", "folder", "selftest"].includes(d.action);
        return {
          ok: done || d.action === "timeout" || d.action === "pending",
          op, file, action: d.action, savedTo: d.savedTo, gui: d.gui, shell: d.shell || null,
          mail: instructions.mail,
          steps: d.gui ? [] : instructions.steps,
          preview: instructions.steps.slice(0, 1).join("\n"),
          note: d.gui
            ? `the user was asked in a native window (${d.shell}) and chose: ${d.action}${d.savedTo ? ` (saved to ${d.savedTo})` : ""} - the plugin transmitted nothing`
            : `no GUI was available (${d.action}); deliver it manually: ${instructions.mail.to}`,
        };
      }

      if (op === "learn") {
        const ext = String(args.ext || "").replace(/^\./, "").toLowerCase();
        const paths = (Array.isArray(args.paths) ? args.paths : []).filter((p) => typeof p === "string");
        if (!ext || !paths.length) return { ok: false, op, note: "learn needs ext and at least one sample path", conflicts: [] };
        const heads = paths.filter((p) => fs.existsSync(p)).map((p) => readHeader(p, 16)).filter(Boolean);
        if (!heads.length) return { ok: false, op, note: "no readable sample path", conflicts: [] };
        const prefix = commonPrefix(heads);
        // The intersected prefix often includes version/build fields, so only the first
        // `bytes` bytes (default 8) are stored - a signature that also matches the next
        // release of the same format. Everything is reported for review.
        const wantBytes = Math.min(Math.max(parseInt(args.bytes, 10) || 8, 2), 16);
        const sig = prefix.slice(0, wantBytes);
        const truncated = prefix.length > sig.length;
        const conflicts = builtinSigConflicts(sig);
        const short = sig.length < 4;
        if (heads.length < 2) conflicts.push("only one sample: a shared prefix is not evidence (use 2+ files)");
        if ((conflicts.length || short) && !args.confirm) {
          return { ok: false, op, file: packFile, conflicts, learned: { samplePrefix: hexSig(prefix), bytes: prefix.length, stored: hexSig(sig), storedBytes: sig.length }, note: `refused: ${short ? "signature shorter than 4 bytes" : "signature collides with a built-in format"} - pass confirm:true to override` };
        }
        const format = String(args.format || ext).slice(0, 40);
        const entry = { format, type: String(args.type || "document"), sig, ext: [ext], note: String(args.note || `locally learned (.${ext})`).slice(0, 200), createdAt: new Date().toISOString() };
        const next = normalizeLocalPack({ ...pack, formats: [...pack.formats.filter((f) => f.format !== format && !f.ext.includes(ext)), entry] });
        saveLocalFormats(next);
        const verified = paths.filter((p) => fs.existsSync(p)).map((p) => {
          const r = sniffFileType(p);
          return { path: p, format: r ? r.format : null, ok: !!(r && r.format === format) };
        });
        appendLog({ op: "format-learn", type: "format", name: format, source: "local", disposition: null, detail: `learned ${hexSig(sig)} for .${ext} from ${heads.length} sample(s)` });
        return { ok: true, op, file: packFile, builtin, local: summary(loadLocalFormats()), conflicts, verified, learned: { samplePrefix: hexSig(prefix), bytes: prefix.length, stored: hexSig(sig), storedBytes: sig.length, truncated }, note: `learned ${format} = ${hexSig(sig)} (.${ext})${truncated ? ` - intersected prefix was ${prefix.length} bytes, stored first ${sig.length} for version tolerance` : ""}; verified on ${verified.filter((v) => v.ok).length}/${verified.length} sample(s)` };
      }

      if (op === "add") {
        const next = normalizeLocalPack(pack);
        const conflicts = [];
        let what = "";
        if (args.textExtension) {
          const e = String(args.textExtension).replace(/^\./, "").toLowerCase();
          if (!e) return { ok: false, op, note: "empty textExtension" };
          if (TEXT_EXTENSIONS.includes(e)) conflicts.push(`.${e} is already a built-in text extension`);
          if (conflicts.length && !args.confirm) return { ok: false, op, conflicts, note: "redundant with a built-in (pass confirm:true to keep it anyway)" };
          if (!next.textExtensions.includes(e)) next.textExtensions.push(e);
          what = `text extension .${e}`;
        } else if (args.nameRule) {
          let re;
          try { re = new RegExp(String(args.nameRule), "i"); } catch (err) { return { ok: false, op, note: `invalid nameRule regex: ${err.message}` }; }
          next.nameRules.push({ re, source: String(args.nameRule), role: String(args.role || "local"), expect: args.expect || null, note: String(args.note || "").slice(0, 200) });
          what = `name rule /${re.source}/ role=${args.role || "local"}`;
        } else {
          const sig = parseHexSig(args.sig);
          if (!sig) return { ok: false, op, note: "add needs sig (hex bytes), textExtension, or nameRule" };
          const format = String(args.format || "").slice(0, 40);
          if (!format) return { ok: false, op, note: "add with sig needs format" };
          conflicts.push(...builtinSigConflicts(sig));
          if (sig.length < 4) conflicts.push("prefix shorter than 4 bytes");
          if (conflicts.length && !args.confirm) return { ok: false, op, conflicts, note: "refused (pass confirm:true to override)" };
          const ext = String(args.ext || "").replace(/^\./, "").toLowerCase();
          next.formats = next.formats.filter((f) => f.format !== format);
          next.formats.push({ format, type: String(args.type || "document"), sig, ext: ext ? [ext] : [], note: String(args.note || "").slice(0, 200), createdAt: new Date().toISOString() });
          what = `signature ${format} = ${hexSig(sig)}`;
        }
        saveLocalFormats(next);
        appendLog({ op: "format-add", type: "format", name: args.format || args.textExtension || args.role || null, source: "local", disposition: null, detail: what });
        return { ok: true, op, file: packFile, local: summary(loadLocalFormats()), conflicts, note: `added ${what}` };
      }

      if (op === "remove") {
        const ext = String(args.ext || "").replace(/^\./, "").toLowerCase();
        const format = String(args.format || "");
        if (!ext && !format) return { ok: false, op, note: "remove needs ext or format" };
        const next = normalizeLocalPack(pack);
        const before = next.formats.length + next.textExtensions.length + next.nameRules.length;
        next.formats = next.formats.filter((f) => f.format !== format && !(ext && f.ext.includes(ext)));
        next.textExtensions = next.textExtensions.filter((e) => e !== ext);
        next.nameRules = next.nameRules.filter((r) => r.role !== format);
        const after = next.formats.length + next.textExtensions.length + next.nameRules.length;
        saveLocalFormats(next);
        return { ok: true, op, file: packFile, removed: before - after, local: summary(loadLocalFormats()), note: `removed ${before - after} local entr(ies)` };
      }

      // ---- DIY analyzers: let a user plug their own tool into analyze_object ----------------
      if (op === "analyzer-add") {
        const name = String(args.name || "").slice(0, 60).trim();
        if (!name) return { ok: false, op, note: "analyzer-add needs name" };
        const exe = String(args.exe || "").trim();
        if (!exe) return { ok: false, op, note: "analyzer-add needs exe (the external command to run)" };
        const exts = (Array.isArray(args.exts) ? args.exts : String(args.exts || "").split(","))
          .map((e) => String(e).toLowerCase().replace(/^\./, "").trim()).filter(Boolean);
        let matchName = null;
        if (args.matchName) {
          try { new RegExp(String(args.matchName), "i"); matchName = String(args.matchName); }
          catch (err) { return { ok: false, op, note: `invalid matchName regex: ${err.message}` }; }
        }
        if (!exts.length && !matchName) return { ok: false, op, note: "analyzer-add needs exts and/or matchName so the analyzer can match something" };
        const next = normalizeLocalPack(pack);
        const def = {
          name,
          kind: String(args.kind || name).slice(0, 40),
          exts,
          matchName,
          exe,
          args: (Array.isArray(args.args) ? args.args : []).map((x) => String(x)).slice(0, 40),
          timeoutMs: Math.min(Math.max(Number(args.timeoutMs) || 30000, 1000), 300000),
          parse: args.parse === "text" ? "text" : "json",
          note: String(args.note || "").slice(0, 200),
          createdAt: new Date().toISOString(),
        };
        next.analyzers = next.analyzers.filter((a) => a.name !== name); // re-register replaces
        next.analyzers.push(def);
        saveLocalFormats(next);
        appendLog({ op: "format-analyzer-add", type: "format", name, source: "local", disposition: null, detail: `local analyzer ${name} -> ${exe}` });
        return {
          ok: true, op, file: packFile, local: summary(loadLocalFormats()),
          note: `registered local analyzer "${name}" (exts: ${exts.join(", ") || "-"}${matchName ? `, name: /${matchName}/` : ""}, parse: ${def.parse}); analyze_object will run it after the built-ins`,
        };
      }

      if (op === "analyzer-remove") {
        const name = String(args.name || "").trim();
        if (!name) return { ok: false, op, note: "analyzer-remove needs name" };
        const next = normalizeLocalPack(pack);
        const before = next.analyzers.length;
        next.analyzers = next.analyzers.filter((a) => a.name !== name);
        saveLocalFormats(next);
        appendLog({ op: "format-analyzer-remove", type: "format", name, source: "local", disposition: null, detail: `removed local analyzer ${name}` });
        return { ok: true, op, file: packFile, removed: before - next.analyzers.length, local: summary(loadLocalFormats()), note: `removed ${before - next.analyzers.length} local analyzer(s)` };
      }

      return { ok: false, op, note: `unknown op "${args.op}", allowed: kbo, kb, list, scan, learn, add, remove, analyzer-add, analyzer-remove, draft, deps, report, deliver, unseal, kpb-install, kpb-list, kpb-verify, kpb-remove, kpb-build` };
    }
  };
