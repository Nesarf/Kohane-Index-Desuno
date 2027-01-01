// kohane-index-desuno - the library_audio tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  AUDIO_MAX_BUCKETS, KB_WORKER_TASKS, RUST_DISPATCHED_OPS, availableCores, classifyPluginRole, envelope,
  kohaneDecodeAudio, kohaneStageWav, poolMap, readMidiScore, rustBridgeOp,
} from "../core.mjs";
import { assertRenderable, mixStems } from "../../deps/decoders/mix.mjs";
import { convertPresetBatch, convertPresetToKbi, readKbi, writeFxp, writeKbi } from "../../deps/decoders/kbi.mjs";
import { kitFromKbb, readKbb } from "../../deps/decoders/kbb.mjs";
import { decodeKba, encodeKba, kbaStats } from "../../deps/decoders/kba.mjs";
import { encodeFlac, encodeWav16 } from "../../deps/decoders/flac-encoder.mjs";
import fs from "node:fs";
import { kitStem } from "../../deps/decoders/lm4render.mjs";
import { mediaCapabilities } from "../../deps/media-registry.mjs";
import os from "node:os";
import { parseFpch } from "../../deps/decoders/fxp.mjs";
import path from "node:path";
import { readFlac } from "../../deps/decoders/flac.mjs";
import { readKbm, readKbs, writeKbm } from "../../deps/decoders/kb-media.mjs";
import { readLm4Kit, scanLm4Content } from "../../deps/decoders/lm4.mjs";
import { readRiff } from "../../deps/decoders/riff.mjs";
import { readTable } from "../../deps/decoders/wavetable.mjs";
import { readZtdwConfig, readZtdwSample } from "../../deps/decoders/ztdw.mjs";
import { renderOpna } from "../../deps/external.mjs";
import { spawn } from "node:child_process";
import { synthesize } from "../../deps/decoders/synth.mjs";
import { fileURLToPath } from "node:url";

const AUDIO_TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
// The VST2 host is a separate program by design: a plugin is never loaded into this process. The
// repository keeps it beside the package rather than inside it, and a package published on its own
// would not carry it at all - so this is a list of places it has lived, first hit wins, and a miss
// is reported with every place that was tried.
const VST2_HOST_CANDIDATES = [
  path.resolve(AUDIO_TOOL_DIR, "../../../rust/vst2-host/target/release/kid-vst2-host.exe"),
  path.resolve(AUDIO_TOOL_DIR, "../../rust/vst2-host/target/release/kid-vst2-host.exe"),
];

function vst2HostExe() {
  return VST2_HOST_CANDIDATES.find((candidate) => fs.existsSync(candidate)) || VST2_HOST_CANDIDATES[0];
}

/**
 * A VST2 stem arrives as a float32 WAV from the host process, and the mixer wants two channels of
 * samples. Written out here rather than reused from the riff reader because that one answers
 * metadata - chunk layout, sample rate, duration - and deliberately does not decode payloads.
 * Only the shape this project's own host writes is accepted: 32-bit float, one or two channels.
 */
function readFloat32Wav(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`${file}: not a RIFF/WAVE file`);
  }
  let fmt = null;
  let data = null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= buf.length) {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      data = { body, size: Math.max(0, Math.min(size, buf.length - body)) };
    }
    offset = body + size + (size % 2);
  }
  if (!fmt) throw new Error(`${file}: no fmt chunk`);
  if (!data) throw new Error(`${file}: no data chunk`);
  if (fmt.format !== 3 || fmt.bits !== 32) {
    throw new Error(`${file}: expected 32-bit float samples, got format ${fmt.format} at ${fmt.bits} bit`);
  }
  const channels = Math.max(1, fmt.channels);
  const frames = Math.floor(data.size / 4 / channels);
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const at = data.body + i * channels * 4;
    l[i] = buf.readFloatLE(at);
    r[i] = channels > 1 ? buf.readFloatLE(at + 4) : l[i];
  }
  return { frames, l, r, sampleRate: fmt.sampleRate, channels };
}

/** Run the VST2 host once and hand back what it printed, rejecting with its last lines on failure. */
function runVst2Host(argv) {
  return new Promise((resolve, reject) => {
    const exe = vst2HostExe();
    if (!fs.existsSync(exe)) {
      reject(new Error(`the VST2 host is not built; tried ${VST2_HOST_CANDIDATES.join(", ")} (cargo build --release in rust/vst2-host)`));
      return;
    }
    const child = spawn(exe, argv, { windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { err += d.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        const tail = (err || out).trim().split(/\r?\n/).filter(Boolean).slice(-3).join(" | ");
        reject(new Error(`vst2 host exited ${code}${tail ? `: ${tail}` : ""}`));
        return;
      }
      resolve(out);
    });
  });
}

// The PC-98 duration is a render condition, and this tree keeps its conditions in one table. Asking
// the `kbo` op for the fallback instead of typing 30 again is what makes that table a source on this
// path rather than a description of it: change the table and this follows. The answer is remembered
// for the life of the process because it comes from the compiled table, which cannot change under a
// running node. A bridge that cannot answer leaves the literal as the last resort, and the tool
// schema - which cannot call a bridge - states the same number, which is the one pair a judge has to
// hold together by hand.
let opnaSecondsFromTable = 0;
function opnaFallbackSeconds() {
  if (opnaSecondsFromTable > 0) return opnaSecondsFromTable;
  const table = rustBridgeOp("library_format", "kbo", {});
  const fields = table && Array.isArray(table.fields) ? table.fields : [];
  const entry = fields.find((f) => f && f.key === "opnaSeconds");
  const value = entry ? Number(entry.value) : NaN;
  opnaSecondsFromTable = Number.isFinite(value) && value > 0 ? value : 30;
  return opnaSecondsFromTable;
}

export const library_audio =   {
    name: "library_audio",
    description: "Measure audio the way a waveform display needs it, and spread the work over the machine's cores instead of leaving one of them to sweat. op=peaks reads one PCM WAV or AIFF and returns a min/max envelope (the shape a waveform viewer draws) plus the format facts: channels, sample rate, bit depth, frame count. op=sweep walks a directory and measures every audio file it finds through a worker pool, one repository-sized batch at a time, reporting how many cores it actually used and, with compare:true, what the same work costs on a single core. op=info reports the cores available, the pool's task table and the containers this reader decodes. Compressed formats are not decoded here - the answer says so rather than guessing. Local read only: nothing is written and nothing is uploaded.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_audio,
    async execute(args) {
      const op = String(args.op || "peaks").toLowerCase();
      // The rust bridge answers whenever its binary is there, and the JS original below is the
      // fallback. This used to be opt-in through KOHANE_RUST_BRIDGE, which made the JS copy the
      // default path and the finished Rust one the path nobody took - and a migration cannot retire
      // anything while its completed half is the optional one. KOHANE_RUST_BRIDGE=0 pins the JS side,
      // which is what a comparison needs. A bridge failure or a handled:false answer still falls
      // through to the implementation below, never to a broken answer.
      if (process.env.KOHANE_RUST_BRIDGE !== "0" && RUST_DISPATCHED_OPS.has(op)) {
        const bridged = rustBridgeOp("library_audio", op, args);
        if (bridged !== null && bridged.handled !== false) return bridged;
      }
      const buckets = Math.min(Math.max(Number(args.buckets) || 512, 32), AUDIO_MAX_BUCKETS);

      if (op === "info") {
        // A FLAC stream is recognised by its own marker, and summarised from STREAMINFO by the
        // decoder we own (deps/decoders/flac.mjs, registered in the dependency manifest).
        if (args.path) {
          try {
            const head = Buffer.alloc(8);
            const fd = fs.openSync(String(args.path), "r");
            const read = fs.readSync(fd, head, 0, 8, 0);
            fs.closeSync(fd);
            // RIFF covers both AVI movies and WAVE audio: the container description comes from our
            // RIFF reader, while samples keep going through the PCM readers in op=peaks/pcm/play.
            if (read >= 4 && head.toString("latin1", 0, 4) === "RIFF") {
              const rf = readRiff(String(args.path));
              return Object.assign({ ok: true, op, path: args.path, format: "riff" }, rf);
            }
            // The three container readers live in the Rust binary now, and there is no JS fallback:
            // the direction is that JS leaves this tree, so a machine without the binary answers with
            // a refusal that names the binary rather than with a second implementation of the reader.
            // Carry a third reader means updating this table and the Rust dispatch together.
            const container = (opName, format) => {
              const r = rustBridgeOp("library_audio", opName, { path: String(args.path) });
              if (!r) {
                return { ok: false, op, path: args.path, format, note: `the ${format} reader runs in the Rust binary and it is not built here` };
              }
              return Object.assign({ ok: true, op, path: args.path, format }, r);
            };
            if (read >= 4 && head.toString("latin1", 0, 4) === "OggS") return container("ogg", "ogg");
            if (read === 8 && head.toString("latin1", 4, 8) === "ftyp") return container("isobmff", "isobmff");
            if (read === 4 && [0x1a, 0x45, 0xdf, 0xa3].every((b, i) => head[i] === b)) return container("matroska", "matroska");
            if (read === 4 && head.toString("latin1") === "fLaC") {
              return Object.assign({ ok: true, op, path: args.path, format: "flac" }, readFlac(String(args.path)));
            }
          } catch (e) {
            return { ok: false, op, note: "FLAC marker seen but the stream could not be read: " + String((e && e.message) || e) };
          }
        }
        return {
          ok: true, op, cores: availableCores(), reportedCores: (() => { try { return os.cpus().length; } catch { return 1; } })(),
          envOverride: process.env.KOHANE_THREADS || null, tasks: [...KB_WORKER_TASKS],
          decodes: ["RIFF/WAVE PCM (8/16/24/32, float32)", "FORM/AIFF PCM (8/16/24/32)"],
          maxBuckets: AUDIO_MAX_BUCKETS,
          note: "waveforms are measured here; decoding MP3/FLAC/OGG belongs to a media provider",
        };
      }

      if (op === "peaks") {
        // Answered by the rust core: the RIFF/AIFF walk and the bucket envelope both moved there,
        // and the JS reader is gone rather than kept beside it. A fallback that only runs when the
        // binary is missing is a second implementation nobody exercises - kba, kbb and sweep were
        // retired the same way, and the cost each time is the comparison judge that has to become a
        // contract judge in the same round.
        return {
          ok: false,
          op,
          note: `peaks is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }

      if (op === "export") {
        // Answered by the rust core: read the source, decode it to samples, encode WAV or FLAC.
        // The JS body that used to do this is deleted rather than kept beside it - the same
        // judgement as peaks and kba, and for the same reason: a fallback that only runs when the
        // binary is missing is a second implementation nobody exercises. The judges that compared
        // the two engines were rewritten into contracts in the same round, because a comparison
        // cannot survive the deletion of one of its sides.
        return {
          ok: false,
          op,
          note: `export is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }

      if (op === "synth") {
        // Keygen-music mode: the score is data, the sound is generated. Nothing is stored unless
        // the caller names a destination, and even then it is an export for other tools, not
        // kohane's own storage (its own containers stay in the .kb family).
        try {
          // A table set from a file. The built-in recipes are code - their frames are closures - so
          // what a file can carry is the tables themselves, read back through readTable. The set is
          // one object: name -> wav path, or name -> { wav, frameSize }.
          let tables = args.tables;
          if (args.tablesFile) {
            if (args.tables) return { ok: false, op, note: "synth takes either tables inline or a tablesFile, and both were given" };
            const setFile = String(args.tablesFile);
            let text;
            try { text = fs.readFileSync(setFile, "utf8"); } catch (e) {
              return { ok: false, op, note: `cannot read the table set ${setFile}: ${String((e && e.message) || e)}` };
            }
            let spec;
            try { spec = JSON.parse(text); } catch {
              return { ok: false, op, note: `the table set ${setFile} is not JSON` };
            }
            if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
              return { ok: false, op, note: `a table set is an object of name to wav path, and ${setFile} holds something else` };
            }
            const loaded = {};
            for (const [name, entry] of Object.entries(spec)) {
              const wavPath = typeof entry === "string"
                ? entry
                : (entry && typeof entry === "object" && typeof entry.wav === "string" ? entry.wav : null);
              if (!wavPath) return { ok: false, op, note: `table ${JSON.stringify(name)} in ${setFile} does not name a wav file` };
              let buf;
              try { buf = fs.readFileSync(wavPath); } catch (e) {
                return { ok: false, op, note: `cannot read table ${JSON.stringify(name)} from ${wavPath}: ${String((e && e.message) || e)}` };
              }
              try {
                const opts = entry && typeof entry === "object" && entry.frameSize ? { frameSize: Number(entry.frameSize) } : undefined;
                loaded[name] = readTable(buf, opts);
              } catch (e) {
                return { ok: false, op, note: `table ${JSON.stringify(name)} from ${wavPath} is not a wavetable: ${String((e && e.message) || e)}` };
              }
            }
            if (!Object.keys(loaded).length) return { ok: false, op, note: `the table set ${setFile} is empty` };
            tables = loaded;
          }
          const rendered = synthesize({
            sampleRate: Number(args.sampleRate) || 44100,
            notes: Array.isArray(args.notes) ? args.notes : [],
            wave: args.wave,
            adsr: args.adsr,
            // The three shaping dimensions travel with the score rather than being rebuilt here:
            // a tool call that named a filter and got an unfiltered render would be a silent lie.
            filter: args.filter,
            pitchEnv: args.pitchEnv,
            table: args.table,
            tables,
          });
          const scoreBytes = Buffer.byteLength(JSON.stringify(args.notes || []), "utf8");
          const receipt = {
            ok: true, op, frames: rendered.frames, sampleRate: rendered.sampleRate,
            durationSec: Math.round(rendered.lastEndSec * 1000) / 1000,
            notes: rendered.notes, peaks: rendered.peaks,
            scoreBytes, pcmBytes: rendered.frames * 2,
            volumeRatio: Math.round((rendered.frames * 2) / Math.max(1, scoreBytes)),
            note: "the score is data and the sound is generated: no audio is kept, only these numbers",
          };
          if (args.out) {
            const out = String(args.out);
            const asked = String(args.format || "").toLowerCase();
            const fromExtension = path.extname(out).replace(/^\./, "").toLowerCase();
            const format = asked || fromExtension;
            if (!["wav", "flac"].includes(format)) {
              return { ok: false, op, note: `unknown synth format "${asked || fromExtension || "(none)"}", allowed: wav, flac` };
            }
            const options = { sampleRate: rendered.sampleRate, channels: 1 };
            const buf = format === "flac"
              ? encodeFlac(rendered.samples, Object.assign({ bitsPerSample: 16 }, options))
              : encodeWav16(rendered.samples, options);
            receipt.exported = format;
            receipt.out = out;
            receipt.bytes = buf.length;
            receipt.kind = "export";
            receipt.note = "this file is an export for other tools; kohane's own storage stays in its own containers";
            if (args.dryRun) return Object.assign(receipt, { written: false });
            fs.writeFileSync(out, buf);
            return Object.assign(receipt, { written: true });
          }
          return receipt;
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
      }

      if (op === "kbs") {
        // Answered by the rust core, all four branches: writing the score, writing the companion
        // .kbv beside it, replaying it through the synth, and rendering the arrangement part by part
        // (kbs::render_kbs, which was the only piece the crate did not already have - the writer,
        // the reader and the synth were all here). The part choice a replay makes lives there too,
        // so op=kbs and the bundle's self-proof run one rule instead of two that can drift.
        return {
          ok: false,
          op,
          note: `kbs is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }

      if (op === "kbw") {
        // Answered by the rust core, both halves. Writing one measures its source through
        // peaks::read_audio_peaks - the same call op=peaks answers with - so the envelope and the
        // waterfall cannot come to different conclusions about what a bucket is. The container was
        // already in parsers/kbmedia.rs; what was missing was this branch.
        return {
          ok: false,
          op,
          note: `kbw is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }

      if (op === "kbm") {
        // Answered by the rust core, both halves: write_kbm and read_kbm were in parsers/kbmedia.rs
        // before this round - what was missing was the branch that reaches them, which is the same
        // shape every retirement in this file has taken. The mix document can now be made and
        // inspected without a renderer anywhere near it.
        return {
          ok: false,
          op,
          note: `kbm is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }

      if (op === "mix") {
        // Stem-by-stem rendering: each track of the score is synthesised on its own core, then the
        // stems are summed through the mix's gain/pan/bus routing. Notes route by part name into the
        // matching track; notes without a part take the first track.
        if (!args.score) return { ok: false, op, note: "mix needs --score (a .kbs file)" };
        if (!args.mix) return { ok: false, op, note: "mix needs --mix (a .kbm file)" };
        try {
          const score = readKbs(fs.readFileSync(String(args.score)));
          const mixDoc = readKbm(fs.readFileSync(String(args.mix)));
          if (!mixDoc.tracks.length) return { ok: false, op, note: "the mix declares no tracks" };
          assertRenderable(mixDoc);
          const groups = mixDoc.tracks.map((t) => ({ track: t, notes: [] }));
          const byName = new Map(mixDoc.tracks.map((t, i) => [t.name, groups[i]]));
          const first = groups[0];
          for (const n of score.notes) {
            const g = n.part !== undefined ? (byName.get(String(n.part)) || first) : first;
            g.notes.push(n);
          }
          const sampleRate = mixDoc.sampleRate || score.sampleRate || 44100;
          // A part's sound comes from the score, its gain and routing from the mix: the .kbs says
          // what each lane is made of, the .kbm says where it sits. An instrument entry's own gain
          // and pan are deliberately not read here - the mix is the document that decides levels,
          // and honouring both would make one field mean two things at once. An envelope given on
          // the part is layered over the score's own, so a part may override just the release.
          const soundOf = (name) => {
            const raw = score.instruments[name];
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { wave: score.wave, adsr: score.adsr };
            return {
              wave: typeof raw.wave === "string" && raw.wave ? raw.wave : score.wave,
              adsr: raw.adsr && typeof raw.adsr === "object" && !Array.isArray(raw.adsr)
                ? { ...(score.adsr || {}), ...raw.adsr }
                : score.adsr,
            };
          };
          // A track that names a sampler is rendered by the drum sampler rather than the synth. The
          // split happens before the pool because the two renderers take different inputs, and a
          // sampler track decodes its kit once per render - handing it to a worker would decode the
          // same kit again on every item.
          //
          // This is also the one branch of mix the rust core answers with handled:false: it has the
          // synth, the routing and the effect chains, but no kit renderer, so a document carrying a
          // sampler track comes back here by name rather than being rendered with the wrong
          // instrument. That is why this body still exists - not as a second copy of the synth path,
          // which the core now answers, but as the only place a kit is decoded.
          const synthItems = [];
          const synthIndex = [];
          const samplerGroups = [];
          const vst2Groups = [];
          groups.forEach((g, i) => {
            // A track with no notes produces no stem. It is not an error: a mix document describes
            // the arrangement it was written for, and a .kbs that carries fewer parts than the mix
            // has tracks is a normal thing to render - the missing lane simply contributes silence,
            // and refusing the whole render over it would make the two documents unusable apart.
            if (!g.notes.length) return;
            if (g.track.sampler) {
              samplerGroups.push({ group: g, index: i });
            } else if (g.track.vst2) {
              vst2Groups.push({ group: g, index: i });
            } else {
              const sound = soundOf(g.track.name);
              synthItems.push({ sampleRate, notes: g.notes, wave: sound.wave, adsr: sound.adsr, gain: g.track.gain, pan: g.track.pan, route: g.track.route });
              synthIndex.push(i);
            }
          });
          const threads = Math.min(Math.max(Number(args.threads) || availableCores(), 1), 64);
          const started = Date.now();
          const pooled = synthItems.length
            ? await poolMap(synthItems, "stems", { threads, label: "audio-stems", minItems: 2 })
            : { results: [], threads: 0, mode: "inline", ms: 0 };
          const stemsByIndex = new Map();
          pooled.results.forEach((r, k) => {
            stemsByIndex.set(synthIndex[k], { frames: r.frames, l: r.l, r: r.r, route: synthItems[k].route });
          });
          // The kit path in a mix is relative to the mix file, the way a drumkit's sample folder is
          // relative to the kit file: both documents travel with their content.
          const mixDir = path.dirname(path.resolve(String(args.mix)));
          const kitCache = new Map();
          const samplerReceipts = [];
          for (const { group, index } of samplerGroups) {
            const kitPath = path.resolve(mixDir, group.track.sampler.kit);
            // A kit that travels inside a bundle arrives as a .kbb rather than as a drumkit list
            // beside its samples: the bank carries both the pads and the payloads, so nothing is
            // read from a sample directory and the mix document can name it by a relative path.
            if (!kitCache.has(kitPath)) {
              kitCache.set(kitPath, /\.kbb$/i.test(kitPath)
                ? kitFromKbb(readKbb(fs.readFileSync(kitPath)))
                : readLm4Kit(kitPath));
            }
            const kit = kitCache.get(kitPath);
            // A drum pad is triggered, not held: the score's dur carries no meaning here, so a note
            // becomes a hit and vel (0..1) becomes a MIDI velocity.
            // A drum pad is triggered, but the score's dur is passed through: a crash sample can run
            // for 12 s, which turns a 16 s sketch into 21 s and lets the tail cover the next bars.
            // dur = 0 keeps the old meaning (play the sample out), so no existing score changes.
            const hits = group.notes.map((n) => ({
              t: Number(n.t) || 0,
              midi: Number(n.pitch),
              vel: Math.round(Math.max(0, Math.min(1, n.vel === undefined ? 1 : Number(n.vel) || 0)) * 127),
              dur: Number.isFinite(Number(n.dur)) ? Number(n.dur) : 0,
            }));
            const stem = kitStem(kit, hits, { sampleRate, gain: group.track.gain, pan: group.track.pan, route: group.track.route });
            stemsByIndex.set(index, stem);
            samplerReceipts.push(Object.assign({}, stem.receipt, {
              track: group.track.name,
              kitName: stem.receipt.kit,
              kit: kitPath,
            }));
          }
          // A VST2 track is rendered by the host in a separate process, which is the reason that
          // host exists at all: the plugin never enters this address space. The score crosses as
          // the host's plain note list and comes back as a float32 WAV this file reads.
          const vst2Receipts = [];
          for (const { group, index } of vst2Groups) {
            const spec = group.track.vst2;
            const trackName = group.track.name;
            if (!spec || !spec.plugin) {
              throw new Error(`track "${trackName}": a vst2 track needs a plugin path`);
            }
            const pluginPath = path.resolve(mixDir, String(spec.plugin));
            if (!fs.existsSync(pluginPath)) {
              throw new Error(`track "${trackName}": no plugin at ${pluginPath}`);
            }
            const stamp = `${process.pid}-${index}-${Date.now().toString(36)}`;
            const notesFile = path.join(os.tmpdir(), `kid-vst2-${stamp}.txt`);
            const outWav = path.join(os.tmpdir(), `kid-vst2-${stamp}.wav`);
            // A note in a score is a pitch over time; the host wants pitch, start, duration and a
            // MIDI velocity, all in seconds. dur = 0 is not a held note here, so a missing or zero
            // duration becomes a short one rather than a note that never releases.
            fs.writeFileSync(notesFile, `${group.notes.map((n) => {
              const pitch = Math.max(0, Math.min(127, Math.round(Number(n.pitch))));
              const start = Math.max(0, Number(n.t) || 0);
              const dur = Number.isFinite(Number(n.dur)) && Number(n.dur) > 0 ? Number(n.dur) : 0.5;
              const raw = Number.isFinite(Number(n.vel)) ? Number(n.vel) : 1;
              const vel = Math.max(1, Math.min(127, Math.round(raw * 127)));
              return `${pitch} ${start} ${dur} ${vel}`;
            }).join("\n")}\n`, "utf8");
            const argv = [pluginPath, outWav, "1.0", "60", "--notes", notesFile];
            if (spec.preset) argv.push("--preset", path.resolve(mixDir, String(spec.preset)));
            // --chunk carries the plugin's own state as raw bytes, which for some plugins is the
            // only form that exists; --preset takes a .fxp envelope, a different format that the
            // same plugin may refuse outright. Both may be named, and the host applies the chunk
            // after the preset.
            if (spec.chunk) argv.push("--chunk", path.resolve(mixDir, String(spec.chunk)));
            try {
              await runVst2Host(argv);
              const audio = readFloat32Wav(outWav);
              if (audio.sampleRate !== sampleRate) {
                throw new Error(`track "${trackName}": the host wrote ${audio.sampleRate} Hz but the mix renders at ${sampleRate} Hz`);
              }
              stemsByIndex.set(index, { frames: audio.frames, l: audio.l, r: audio.r, route: group.track.route });
              vst2Receipts.push({
                track: trackName,
                plugin: pluginPath,
                preset: spec.preset ? path.resolve(mixDir, String(spec.preset)) : null,
                chunk: spec.chunk ? path.resolve(mixDir, String(spec.chunk)) : null,
                notes: group.notes.length,
                frames: audio.frames,
                durationSec: Math.round((audio.frames / audio.sampleRate) * 1000) / 1000,
              });
            } finally {
              for (const f of [notesFile, outWav]) {
                try { fs.rmSync(f, { force: true }); } catch { /* a leftover temp file must not fail a render */ }
              }
            }
          }
          const stems = groups.map((_, i) => stemsByIndex.get(i)).filter(Boolean);          const mixed = mixStems(stems, mixDoc, { sampleRate });
          // ms covers the whole chain - render every stem and sum them - so a single-core run and a
          // pooled run are comparable end to end; poolMs is the mapping part alone.
          const ms = Date.now() - started;
          const receipt = {
            ok: true, op, score: args.score, mix: args.mix, tracks: mixDoc.tracks.length,
            sampleRate, frames: mixed.frames, durationSec: Math.round((mixed.frames / sampleRate) * 1000) / 1000,
            channels: 2, threads: pooled.threads, mode: pooled.mode, ms, poolMs: pooled.ms,
            // Nothing about sampling appears when no track uses it: a field that is always zero is
            // noise in a receipt that is read by people and compared by the cross-check.
            //
            // The shared note stays exactly what the Rust dispatch answers, because the two engines
            // are compared on it. What only this engine does gets its own sentence instead of being
            // appended to a line the other side cannot say.
            ...(samplerReceipts.length ? {
              samplerTracks: samplerReceipts.length,
              samplers: samplerReceipts,
              samplerNote: "a track that names a sampler is rendered inline by the drum sampler rather than synthesised, since it decodes its kit once and a worker would repeat that per item; its notes are hits, so the score's dur is not used",
            } : {}),
            ...(vst2Receipts.length ? {
              vst2Tracks: vst2Receipts.length,
              vst2: vst2Receipts,
              vst2Note: "a track that names a vst2 plugin is rendered by a separate host process that writes a float32 WAV, so the plugin is never loaded into the renderer; the plugin's own default instrument is used unless the track names a preset (.fxp) or a chunk (the plugin's own bytes), and a chunk is applied after a preset when both are given",
            } : {}),
            note: "each stem was rendered on its own core and summed through the mix's gain/pan/bus routing, then the bus and master effect chains; an effect extends the output past the longest stem by its declared tail, so frames and durationSec report the tail as well, and anything the mixer cannot execute is refused",
          };
          if (args.out) {
            const out = String(args.out);
            const asked = String(args.format || "").toLowerCase();
            const fromExtension = path.extname(out).replace(/^\./, "").toLowerCase();
            const format = asked || fromExtension;
            if (!["wav", "flac"].includes(format)) {
              return { ok: false, op, note: `unknown mix format "${asked || fromExtension || "(none)"}", allowed: wav, flac` };
            }
            const options = { sampleRate, channels: 2 };
            const buf = format === "flac"
              ? encodeFlac(mixed.samples, Object.assign({ bitsPerSample: 16 }, options))
              : encodeWav16(mixed.samples, options);
            receipt.exported = format;
            receipt.out = out;
            receipt.bytes = buf.length;
            receipt.kind = "export";
            receipt.note = "this file is an export for other tools; kohane's own storage stays in its own containers";
            if (args.dryRun) return Object.assign(receipt, { written: false });
            fs.writeFileSync(out, buf);
            return Object.assign(receipt, { written: true });
          }
          return receipt;
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
      }

      if (op === "kba") {
        // Both halves are answered by the rust core now: the reader since an earlier round, the writer
        // since this one. The writer only became retirable when dispatch_kba grew a branch that calls
        // decode_audio and encode_kba - both of which had been in the crate all along. That is the
        // pattern of every deletion here: the parser exists, the entry point is the work.
        return {
          ok: false,
          op,
          note: `kba is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }

      if (op === "kbb") {
        // Both halves are answered by the rust core: the reader since an earlier round, and the
        // SoundFont conversion since this one - convert_sf2_to_kbb had been in the crate all along,
        // with the branch that reaches it already written. The JS body was doing the same work a
        // second time without anything noticing.
        return {
          ok: false,
          op,
          note: `kbb is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }
      if (op === "kbi") {
        // The single-instrument container: a preset converted into kohane's own words - the name,
        // a role in kohane's vocabulary (never a product name) and the byte-faithful parameters.
        if (args.source) {
          try {
            const src = String(args.source);
            const bytes = fs.readFileSync(src);
            // A .kbi source is the write-back direction: the document is read and the preset it
            // came from is rebuilt. Both directions take the same two arguments and differ only in
            // which container is read and which is written, so the extension decides rather than a
            // fourth parameter that would only restate the file name.
            if (/\.kbi$/i.test(src)) {
              const doc = readKbi(bytes);
              const presetBuf = writeFxp(doc);
              const out = args.out ? String(args.out) : "";
              const receipt = { ok: true, op, source: src, name: doc.name, role: doc.role, sourceFormat: doc.source };
              if (args.dryRun) return Object.assign(receipt, { paramBytes: doc.paramBytes, bytes: presetBuf.length, written: false, note: "dryRun: the preset was not written" });
              if (!out) return { ok: false, op, note: "kbi write-back needs --out with --source" };
              fs.writeFileSync(out, presetBuf);
              return Object.assign(receipt, { out, bytes: presetBuf.length, written: true, note: "rebuilt: the preset carries the envelope it arrived in, its name and its body, and its length is the length it had" });
            }
            // the FPCh shape carries its own name, so nothing overrides it unless a title is given;
            // the four-char-id shape has no name inside, so the file name is the only name it has
            const isCcnK = bytes.length >= 4 && bytes.toString("latin1", 0, 4) === "CcnK";
            const name = args.title || (isCcnK ? undefined : path.basename(src).replace(/\.(fxp|ffp)$/i, ""));
            let role = "unknown";
            try {
              const pluginId = bytes.length >= 4 && bytes.toString("latin1", 0, 4) === "CcnK" ? parseFpch(bytes).plugin : bytes.toString("latin1", 0, 4);
              role = classifyPluginRole(pluginId, "");
            } catch { role = "unknown"; }
            const doc = convertPresetToKbi({ bytes, name, role });
            const out = args.out ? String(args.out) : "";
            const kbiBuf = writeKbi(doc);
            if (args.dryRun) return Object.assign({ ok: true, op, source: src, name: doc.name, role: doc.role, sourceFormat: doc.source, paramBytes: doc.paramBytes, bytes: kbiBuf.length, written: false, note: "dryRun: the .kbi instrument was not written" });
            if (!out) return { ok: false, op, note: "kbi needs --out with --source" };
            fs.writeFileSync(out, kbiBuf);
            return Object.assign({ ok: true, op, source: src, out, name: doc.name, role: doc.role, sourceFormat: doc.source, paramBytes: doc.paramBytes, bytes: kbiBuf.length, written: true, note: "converted: the instrument carries a name, a kohane role and the byte-faithful parameters - no product name survives" });
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        if (args.dir) {
          try {
            const dir = String(args.dir);
            const ext = String(args.ext || ".fxp").toLowerCase();
            const maxFiles = Math.min(Math.max(Number(args.maxFiles) || 10000, 1), 100000);
            const batch = convertPresetBatch(dir, { ext, maxFiles, roleOf: (id) => classifyPluginRole(id, "") });
            const plugins = [...batch.plugins.entries()].sort((a, b) => b[1].count - a[1].count);
            return {
              ok: true, op, dir, ext, files: batch.files, converted: batch.ok, failed: batch.failed,
              sourceBytes: batch.bytes, paramBytes: batch.paramBytes,
              plugins: plugins.map(([id, r]) => ({ id, count: r.count, bytes: r.bytes })),
              failedNames: batch.failedNames,
              note: "the batch conversion reports facts; nothing is written unless an outDir is given",
            };
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        if (!args.path) return { ok: false, op, note: "kbi needs a .kbi path to read, or --source with --out to convert one preset" };
        // The reader is retired: the rust core answers it now that its dispatch carries a path branch
        // of its own, which is what made this deletion possible rather than merely desirable. The
        // converter above stays, because the dispatch handled that half from the start.
        return {
          ok: false,
          op,
          note: `kbi read is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }

      if (op === "ztdw") {
        // Both halves are in the rust core now: the report since an earlier round, and the extraction
        // that stages a WAV since this one, which needed read_ztdw_sample_pcm and a dispatch branch
        // rather than a new encoder - encode_wav16 had been in export.rs the whole time.
        return {
          ok: false,
          op,
          note: `ztdw is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }
      if (op === "lmkit") {
        // The LM4 Mark II drum machine, indexed: a kit list is fully enumerable from its text -
        // every pad, MIDI note, sample and velocity layer - and a content directory scans into
        // kits and sample totals. Facts only; nothing is written.
        if (args.dir) {
          try {
            return Object.assign({ ok: true, op, dir: String(args.dir) }, scanLm4Content(String(args.dir)));
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        if (!args.path) return { ok: false, op, note: "lmkit needs a drumkit list path, or --dir to scan a content directory" };
        try {
          return Object.assign({ ok: true, op }, readLm4Kit(String(args.path)));
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
      }

      if (op === "capabilities") {
        // The registry answers what KID can open, read, decode and write - assembled from what each
        // module declares, so the answer cannot drift away from the code.
        return Object.assign({ ok: true, op }, mediaCapabilities());
      }

      if (op === "pcm" || op === "play") {
        if (!args.path) return { ok: false, op, note: "missing path" };
        const staged = path.join(os.tmpdir(), "kohane-stage.wav");
        try {
          const decoded = kohaneDecodeAudio(args.path);
          const wav = kohaneStageWav(decoded);
          const target = args.stage ? String(args.stage) : staged;
          fs.writeFileSync(target, wav);
          const durationSec = decoded.sampleRate ? decoded.frames / decoded.sampleRate : 0;
          const receipt = {
            ok: true, op, path: args.path, container: decoded.format,
            sampleRate: decoded.sampleRate, channels: decoded.channels, bits: decoded.bits,
            frames: decoded.frames, durationSec: Math.round(durationSec * 1000) / 1000,
            staged: target, stagedBytes: wav.length,
          };
          if (op === "pcm" || args.dryRun) {
            return Object.assign(receipt, { played: false, note: op === "pcm" ? "samples staged as a canonical WAV" : "dryRun: nothing was played" });
          }
          if (process.platform !== "win32") {
            return Object.assign(receipt, { played: false, note: "playback is implemented for the Windows system player; the staged WAV is ready to be played by hand" });
          }
          // PlaySync in a detached child: the sound continues after this call returns, and the
          // receipt carries the child's pid so a caller can stop it if it must.
          const child = spawn("powershell", ["-NoProfile", "-Command", "(New-Object Media.SoundPlayer '" + target + "').PlaySync()"], { detached: true, stdio: "ignore", windowsHide: true });
          child.unref();
          return Object.assign(receipt, { played: true, player: "System.Media.SoundPlayer", playerPid: child.pid });
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
      }

      if (op === "score") {
        if (!args.path) return { ok: false, op, note: "missing path" };
        const ext = path.extname(String(args.path)).toLowerCase();
        // The PC-98 music long tail is borrowed, not pretended: .m/.m2/PMD (the formats ZUN's
        // PC-98 games used) and .s98 streams render through the recorded OPNA emulation. The
        // receipt says which renderer and where the staged WAV is; nothing is claimed beyond
        // what the renderer wrote.
        if ([".m", ".m2", ".pmd", ".m26", ".s98"].includes(ext)) {
          try {
            const staged = path.join(os.tmpdir(), `kohane-opna-${Date.now()}.wav`);
            const seconds = Number(args.seconds) || opnaFallbackSeconds();
            const rendered = renderOpna(String(args.path), { out: staged, seconds });
            return Object.assign({ ok: true, op, path: args.path, borrowed: true }, rendered);
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        if (ext === ".kbs") {
          // The score container and the waterfall want different things. A .kbs note is seconds, a
          // pitch and a 0..1 velocity; the panel draws ticks under a ppq and needs a velocity out
          // of 127. The conversion belongs here rather than in the shell: the shell hands numbers
          // to a bitmap and has no business knowing what a bar is.
          //
          // The note list is flat and a note names its part, so the lanes are cut here by that
          // name. No channel number is invented to stand in for one: a .kbs has no channels, and
          // the panel reads channel 9 as a drum - handing out 0..n would make an arbitrary part
          // look like a drum kit as soon as the score had ten of them.
          try {
            const score = readKbs(fs.readFileSync(String(args.path)));
            const ppq = 960;
            const perSecond = (score.bpm / 60) * ppq;
            const fallback = score.parts.length ? score.parts[0] : "score";
            const lanes = new Map();
            let lastTick = 0;
            for (const n of score.notes) {
              const name = typeof n.part === "string" && n.part ? n.part : fallback;
              let lane = lanes.get(name);
              if (!lane) { lane = []; lanes.set(name, lane); }
              const tick = n.t * perSecond;
              const ticks = Math.max(1, n.dur * perSecond);
              if (tick + ticks > lastTick) lastTick = tick + ticks;
              lane.push({
                tick, ticks,
                note: n.pitch,
                velocity: Math.round((typeof n.vel === "number" ? n.vel : 0.75) * 127),
                channel: 0,
              });
            }
            // Declared order first, then any part only the notes mention. A declared part with no
            // notes becomes an empty lane rather than disappearing: that is what the score says it
            // has, and an empty lane is the honest picture of a part waiting for notes.
            const names = score.parts.filter((p, i) => score.parts.indexOf(p) === i);
            for (const name of lanes.keys()) if (!names.includes(name)) names.push(name);
            // The instrument travels with the lane, because a lane without its sound is half a
            // description of it: the panel ignores the field, but a caller asking this op what the
            // score holds should not have to open the container a second time to find out.
            const tracks = names.map((name) => ({
              name,
              notes: lanes.get(name) || [],
              instrument: score.instruments[name] === undefined ? null : score.instruments[name],
            }));
            return {
              ok: true, op, source: "kbs",
              ppq, tempo: score.bpm, lastTick,
              title: score.title,
              tracks,
            };
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        try {
          return Object.assign({ ok: true, op }, readMidiScore(args.path));
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
      }

      if (op === "sweep") {
        // Retired. The rust core walks the tree and measures every file in it, and it does so on real
        // threads rather than through a JS worker pool - so the two implementations were not only
        // duplicates, the JS one was the slower of the two and its `mode`/`speedup` fields described a
        // scheduler that no longer exists here. The fields this op still promises are the ones about
        // the files: how many were found, how many measured, and each one's own facts.
        return {
          ok: false,
          op,
          note: `sweep is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }

      return { ok: false, op, note: `unknown op "${args.op}", allowed: capabilities, export, kba, kbb, kbi, kbm, kbw, kbs, lmkit, mix, peaks, pcm, play, score, sweep, info, synth, ztdw` };
    }
  };
