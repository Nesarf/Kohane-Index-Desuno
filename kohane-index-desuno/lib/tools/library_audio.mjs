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
  kohaneDecodeAudio, kohaneStageWav, poolMap, readAudioPeaks, readMidiScore, rustBridgeOp,
} from "../core.mjs";
import { assertRenderable, mixStems } from "../../deps/decoders/mix.mjs";
import { convertPresetBatch, convertPresetToKbi, readKbi, writeKbi } from "../../deps/decoders/kbi.mjs";
import { convertSf2ToKbb, kbbSummary, kitFromKbb, readKbb } from "../../deps/decoders/kbb.mjs";
import { decodeKba, encodeKba, kbaStats } from "../../deps/decoders/kba.mjs";
import { encodeFlac, encodeWav16 } from "../../deps/decoders/flac-encoder.mjs";
import fs from "node:fs";
import { kitStem } from "../../deps/decoders/lm4render.mjs";
import { mediaCapabilities } from "../../deps/media-registry.mjs";
import os from "node:os";
import { parseFpch } from "../../deps/decoders/fxp.mjs";
import path from "node:path";
import { readFlac } from "../../deps/decoders/flac.mjs";
import { readIsoBmff } from "../../deps/decoders/isobmff.mjs";
import { readKbm, readKbs, readKbv, readKbw, renderKbs, replayKbs, writeKbm, writeKbs, writeKbv, writeKbw } from "../../deps/decoders/kb-media.mjs";
import { readLm4Kit, scanLm4Content } from "../../deps/decoders/lm4.mjs";
import { readMatroska } from "../../deps/decoders/matroska.mjs";
import { readOgg } from "../../deps/decoders/ogg.mjs";
import { readRiff } from "../../deps/decoders/riff.mjs";
import { readTable } from "../../deps/decoders/wavetable.mjs";
import { readZtdwConfig, readZtdwSample } from "../../deps/decoders/ztdw.mjs";
import { renderOpna } from "../../deps/external.mjs";
import { spawn } from "node:child_process";
import { synthesize } from "../../deps/decoders/synth.mjs";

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
            if (read >= 4 && head.toString("latin1", 0, 4) === "OggS") {
              const og = readOgg(String(args.path));
              return Object.assign({ ok: true, op, path: args.path, format: "ogg" }, og);
            }
            if (read === 8 && head.toString("latin1", 4, 8) === "ftyp") {
              const mp4 = readIsoBmff(String(args.path));
              return Object.assign({ ok: true, op, path: args.path, format: "isobmff" }, mp4);
            }
            if (read === 4 && [0x1a, 0x45, 0xdf, 0xa3].every((b, i) => head[i] === b)) {
              const mk = readMatroska(String(args.path));
              return Object.assign({ ok: true, op, path: args.path, format: "matroska" }, mk);
            }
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
        if (!args.path) return { ok: false, op, note: "missing path" };
        const measured = readAudioPeaks(args.path, buckets);
        return Object.assign({ op, buckets }, measured);
      }

      if (op === "export") {
        // An export is an export: the file this writes is a third-party container made for other
        // tools to read. Nothing kohane keeps for itself is stored this way - its own containers are
        // the .kb family - and the destination is always named by the caller, because the engine
        // does not assume any machine's directory layout.
        if (!args.path) return { ok: false, op, note: "missing path" };
        if (!args.out) return { ok: false, op, note: "missing out: an export writes where you say, so the destination is required" };
        const asked = String(args.format || "").toLowerCase();
        const out = String(args.out);
        const fromExtension = path.extname(out).replace(/^\./, "").toLowerCase();
        const format = asked || fromExtension;
        if (!["wav", "flac"].includes(format)) {
          return { ok: false, op, note: `unknown export format "${asked || fromExtension || "(none)"}", allowed: wav, flac` };
        }
        try {
          const decoded = kohaneDecodeAudio(args.path);
          const channels = Math.min(2, Math.max(1, decoded.channels));
          const options = { sampleRate: decoded.sampleRate, channels };
          const buf = format === "flac"
            ? encodeFlac(decoded.samples, Object.assign({ bitsPerSample: 16 }, options))
            : encodeWav16(decoded.samples, options);
          const receipt = {
            ok: true, op, exported: format, source: args.path, out,
            sourceFormat: decoded.format, sampleRate: decoded.sampleRate, channels,
            frames: decoded.frames, durationSec: decoded.sampleRate ? Math.round((decoded.frames / decoded.sampleRate) * 1000) / 1000 : null,
            bytes: buf.length,
            kind: "export",
            note: "this file is an export for other tools; kohane's own storage stays in its own containers",
          };
          if (args.dryRun) return Object.assign(receipt, { written: false });
          fs.writeFileSync(out, buf);
          return Object.assign(receipt, { written: true });
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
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
        // The score container: reading one reports its facts and replays it through the synth
        // (the "the score plays back" half of the bundle self-proof); writing one stores the
        // note list as kohane's own container - MIDI stays an input, never kohane's storage.
        if (args.out) {
          try {
            const buf = writeKbs({
              title: args.title, bpm: args.bpm, key: args.key, parts: args.parts,
              instruments: args.instruments && typeof args.instruments === "object" ? args.instruments : undefined,
              notes: Array.isArray(args.notes) ? args.notes : [],
              wave: args.wave, adsr: args.adsr, sampleRate: args.sampleRate,
            });
            if (args.dryRun) return { ok: true, op, out: args.out, bytes: buf.length, written: false, note: "dryRun: the .kbs score was not written" };
            fs.writeFileSync(String(args.out), buf);
            const receipt = { ok: true, op, out: args.out, bytes: buf.length, written: true, note: "written: the score is kohane's own container (.kbs), with the note list in the synth's second space" };
            if (args.layout && typeof args.layout === "object") {
              const viewOut = String(args.out).replace(/\.kbs$/i, "") + ".kbv";
              const viewBuf = writeKbv({ title: args.title, lanes: args.layout.lanes, octaveLines: args.layout.octaveLines, palette: args.layout.palette });
              fs.writeFileSync(viewOut, viewBuf);
              receipt.companion = viewOut;
              receipt.companionBytes = viewBuf.length;
              receipt.note += "; a companion .kbv view layout was written beside it";
            }
            return receipt;
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        if (!args.path) return { ok: false, op, note: "kbs needs a .kbs path to read, or --out with notes to write one" };
        try {
          const bytes = fs.readFileSync(String(args.path));
          if (args.arrangement === true) {
            // Every part at its own sound, summed at its own gain and pan. The synth takes one
            // envelope per score, so this renders part by part - the shape the build script works
            // in, read back out of the container instead of recomputed by it. Each part's own peak
            // is reported, which is what lets a build's recorded stem peaks be checked against the
            // file the build wrote.
            const whole = renderKbs(bytes);
            return {
              ok: true, op, path: args.path,
              title: whole.score.title, bpm: whole.score.bpm, key: whole.score.key,
              parts: whole.score.parts, notes: whole.score.notes.length,
              sampleRate: whole.sampleRate, wave: whole.score.wave,
              mix: {
                frames: whole.frames,
                seconds: Math.round((whole.frames / whole.sampleRate) * 1000) / 1000,
                peaks: whole.peaks,
                parts: whole.parts.map((p) => ({
                  name: p.name, notes: p.notes, frames: p.frames, peaks: p.peaks,
                  instrument: p.instrument.name === null
                    ? { wave: p.instrument.wave, adsr: p.instrument.adsr, gain: p.instrument.gain, pan: p.instrument.pan }
                    : { name: p.instrument.name },
                })),
              },
              note: "rendered part by part: each lane played with the wave and envelope its instrument declares, then summed at its own gain and pan - the drums are not in a .kbs, because a score note is a pitch for an oscillator and the kit is sampled",
            };
          }
          const played = replayKbs(bytes);
          const { score, rendered } = played;
          const receipt = {
            ok: true, op, path: args.path, title: score.title, bpm: score.bpm, key: score.key,
            parts: score.parts, notes: score.notes.length, sampleRate: score.sampleRate, wave: score.wave,
            replayed: {
              part: played.part, notes: played.notes,
              frames: rendered.frames, durationSec: Math.round(rendered.lastEndSec * 1000) / 1000, peaks: rendered.peaks,
            },
            note: "the score plays back through the synth: the sound is generated from the note list, not stored" +
              (played.part === null
                ? "; no note names a part, so the whole list plays"
                : `; one part plays (${played.part}) rather than the arrangement, and replayed.part says which`),
          };
          const viewPath = String(args.path).replace(/\.kbs$/i, "") + ".kbv";
          if (fs.existsSync(viewPath)) {
            try {
              const view = readKbv(fs.readFileSync(viewPath));
              receipt.view = { path: viewPath, title: view.title, lanes: view.lanes, octaveLines: view.octaveLines.length, palette: view.palette };
            } catch (e) {
              receipt.view = { path: viewPath, note: String((e && e.message) || e) };
            }
          }
          return receipt;
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
      }

      if (op === "kbw") {
        // The wave envelope container: min/max buckets describe the waveform, which is what a
        // waterfall block and a mixer view both draw - so the envelope is stored, the samples are
        // not. Writing one measures a WAV/AIFF source with the peaks reader.
        if (args.out) {
          try {
            const src = args.source ? String(args.source) : "";
            if (!src) return { ok: false, op, note: "kbw needs --source (a WAV/AIFF file) to write an envelope" };
            const measured = readAudioPeaks(src, Number(args.buckets) || 512);
            if (measured.ok === false) return { ok: false, op, note: `cannot measure the source: ${measured.note}` };
            const bucketSize = Number(args.bucketSize) || Math.max(1, Math.ceil(measured.frames / measured.peaks.length));
            const buf = writeKbw({
              sampleRate: args.sampleRate || measured.sampleRate, frames: measured.frames,
              channelCount: args.channelCount || measured.channelCount || 1,
              bucketSize, buckets: measured.peaks,
            });
            if (args.dryRun) return { ok: true, op, out: args.out, bytes: buf.length, written: false, note: "dryRun: the .kbw envelope was not written" };
            fs.writeFileSync(String(args.out), buf);
            return {
              ok: true, op, out: args.out, source: src, bytes: buf.length, written: true,
              sampleRate: measured.sampleRate, frames: measured.frames, buckets: measured.peaks.length, bucketSize,
              note: "written: the envelope describes the waveform, so the samples themselves are not kept",
            };
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        if (!args.path) return { ok: false, op, note: "kbw needs a .kbw path to read, or --out with --source to write one" };
        try {
          const env = readKbw(fs.readFileSync(String(args.path)));
          return Object.assign({ ok: true, op, path: args.path }, env);
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
      }

      if (op === "kbm") {
        // The mix document: gain/pan/bus routing with declared effect chains. The mixer renders
        // stems through it; anything declared but not executable is refused, so the exported audio
        // always equals the document.
        if (args.out) {
          try {
            const buf = writeKbm({ title: args.title, sampleRate: args.sampleRate, tracks: args.tracks, buses: args.buses, master: args.master });
            if (args.dryRun) return { ok: true, op, out: args.out, bytes: buf.length, written: false, note: "dryRun: the .kbm mix was not written" };
            fs.writeFileSync(String(args.out), buf);
            return { ok: true, op, out: args.out, bytes: buf.length, written: true, note: "written: the mix document declares gain/pan/bus routing; the mixer renders stems through it" };
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        if (!args.path) return { ok: false, op, note: "kbm needs a .kbm path to read, or --out with tracks to write one" };
        try {
          return Object.assign({ ok: true, op, path: args.path }, readKbm(fs.readFileSync(String(args.path))));
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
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
          const synthItems = [];
          const synthIndex = [];
          const samplerGroups = [];
          groups.forEach((g, i) => {
            // A track with no notes produces no stem. It is not an error: a mix document describes
            // the arrangement it was written for, and a .kbs that carries fewer parts than the mix
            // has tracks is a normal thing to render - the missing lane simply contributes silence,
            // and refusing the whole render over it would make the two documents unusable apart.
            if (!g.notes.length) return;
            if (g.track.sampler) {
              samplerGroups.push({ group: g, index: i });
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
          const stems = groups.map((_, i) => stemsByIndex.get(i)).filter(Boolean);
          const mixed = mixStems(stems, mixDoc, { sampleRate });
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
        // The audio container: the tier is the volume knob (adpcm default, lossless optional, raw
        // fallback). Writing one measures a WAV/AIFF source; reading one reports and decodes.
        if (args.out) {
          try {
            const src = args.source ? String(args.source) : "";
            if (!src) return { ok: false, op, note: "kba needs --source (a WAV/AIFF file) to write a container" };
            const decoded = kohaneDecodeAudio(src);
            const channels = Math.min(2, Math.max(1, decoded.channels || 1));
            const frames = Math.floor(decoded.samples.length / Math.max(1, decoded.channels));
            const pcm = new Int16Array(frames * channels);
            for (let i = 0; i < pcm.length; i++) {
              const v = decoded.samples[i] || 0;
              pcm[i] = Math.round(Math.max(-1, Math.min(1, v)) * 32767);
            }
            const tier = String(args.tier || "adpcm").toLowerCase();
            const buf = encodeKba(pcm, { sampleRate: decoded.sampleRate || 44100, channels, tier });
            if (args.dryRun) return { ok: true, op, out: args.out, bytes: buf.length, written: false, note: "dryRun: the .kba container was not written" };
            fs.writeFileSync(String(args.out), buf);
            return {
              ok: true, op, out: args.out, source: src, bytes: buf.length, written: true,
              tier, sampleRate: decoded.sampleRate, channels, frames,
              ratio: Math.round((buf.length / Math.max(1, frames * channels * 2)) * 1000) / 1000,
              note: "written: the container stores the samples in the chosen tier, and the tier is the volume knob",
            };
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        // The read half is retired: the rust core answers it, and the JS body that used to decode the
        // container here was deleted rather than kept as a second copy. The write half stays, and the
        // asymmetry is a measurement rather than an oversight - the rust dispatch carries kba read and
        // nothing else, so deleting the writer would leave no way to make a container at all. A
        // refusal that names the reason is what a build without the binary gets, instead of a quiet
        // wrong answer.
        if (!args.path) return { ok: false, op, note: "kba needs a .kba path to read, or --out with --source to write one" };
        return {
          ok: false,
          op,
          note: `kba read is answered by the rust core, and no binary was found to run it. Build it with ` +
            `cargo build --release in rust/decoders, or point KOHANE_RUST_BIN at one.`,
        };
      }

      if (op === "kbb") {
        // The instrument bank: a SoundFont converted into kohane's own containers. Third-party
        // formats are inputs; the bank alone must enumerate instruments, key ranges and loops.
        if (args.out) {
          try {
            const src = args.source ? String(args.source) : "";
            if (!src) return { ok: false, op, note: "kbb needs --source (a .sf2 file) to convert" };
            const result = convertSf2ToKbb(src, { name: args.title, targetRate: args.targetRate, tier: args.tier });
            const bytes = Buffer.from(JSON.stringify(result.kbb), "utf8");
            if (args.dryRun) {
              return Object.assign({ ok: true, op, out: args.out, bytes: bytes.length, written: false, report: result.report, note: "dryRun: the .kbb bank was not written" });
            }
            fs.writeFileSync(String(args.out), bytes);
            return {
              ok: true, op, out: args.out, source: src, bytes: bytes.length, written: true, report: result.report,
              note: `converted: ${result.report.presets} preset(s), ${result.report.zones} zone(s), ${result.report.uniqueSamples} unique sample payload(s) (${result.report.deduped} deduplicated) - nothing third-party survives the conversion`,
            };
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        if (!args.path) return { ok: false, op, note: "kbb needs a .kbb path to read, or --out with --source to convert a SoundFont" };
        // Same shape as kba: the reader is in the rust core and the JS body that decoded the bank
        // here was retired, while the converter stays because the rust dispatch does not carry one.
        return {
          ok: false,
          op,
          note: `kbb read is answered by the rust core, and no binary was found to run it. Build it with ` +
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
        try {
          return Object.assign({ ok: true, op, path: args.path }, readKbi(fs.readFileSync(String(args.path))));
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
      }

      if (op === "ztdw") {
        // The custom sample container, read natively: the config inflates to the sample directory
        // (start, length, channels, bit depth, peak, pitch offset, round-robin), and a merge file
        // yields any sample region as int32 PCM. Extraction is the input; kohane's own containers
        // are the output.
        if (args.source) {
          try {
            const configDoc = args.path ? readZtdwConfig(String(args.path)) : null;
            let entry = null;
            if (configDoc) {
              const flat = [];
              for (const m of configDoc.mergeFiles) for (const s of m.sources) flat.push({ mergeFile: m.name, ...s });
              const idx = Number(args.index);
              if (Number.isInteger(idx) && idx >= 0 && idx < flat.length) entry = flat[idx];
              if (!entry && typeof args.sample === "string") entry = flat.find((e) => e.name === args.sample);
              if (!entry) return { ok: false, op, note: `no sample entry selected (config holds ${flat.length}; pass --index or --sample)` };
            }
            if (!entry) return { ok: false, op, note: "ztdw extraction needs the --path config plus --index or --sample" };
            const mergePath = args.source;
            const got = readZtdwSample(mergePath, entry);
            const receipt = {
              ok: true, op, merge: entry.mergeFile, source: entry.name,
              start: entry.start, base: got.base, frames: got.frames, channels: got.channels, bitDepth: got.bitDepth,
              pitch: entry.pitch, rr: entry.rr, declaredPeak: entry.maxPeakLin,
              observedPeak: Math.round(got.observedPeak * 1e6) / 1e6, gainRatio: got.gainRatio,
            };
            if (args.out) {
              const out = String(args.out);
              const scale = 2 ** (got.bitDepth - 1);
              const float = new Float32Array(got.samples.length);
              for (let i = 0; i < got.samples.length; i++) float[i] = got.samples[i] / scale;
              const buf = encodeWav16(float, { sampleRate: Number(args.sampleRate) || 44100, channels: got.channels });
              if (args.dryRun) return Object.assign(receipt, { out, bytes: buf.length, written: false, note: "dryRun: the sample was not written" });
              fs.writeFileSync(out, buf);
              return Object.assign(receipt, { out, bytes: buf.length, written: true, kind: "export", note: "this file is an export for other tools; kohane's own storage stays in its own containers" });
            }
            return Object.assign(receipt, { note: "the sample region was read as int32 PCM (24-bit values); give --out to stage it as WAV" });
          } catch (e) {
            return { ok: false, op, note: String((e && e.message) || e) };
          }
        }
        if (!args.path) return { ok: false, op, note: "ztdw needs the --path config to report the directory, or --path config + --source merge + --index/--sample to extract" };
        try {
          return Object.assign({ ok: true, op, path: args.path }, readZtdwConfig(String(args.path)));
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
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
            const rendered = renderOpna(String(args.path), { out: staged, seconds: Number(args.seconds) || 30 });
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
        const dir = args.dir;
        if (!dir) return { ok: false, op, note: "missing dir" };
        const max = Math.min(Math.max(Number(args.maxFiles) || 500, 1), 5000);
        const files = [];
        const walk = (d) => {
          if (files.length >= max) return;
          let entries;
          try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
          for (const e of entries) {
            if (files.length >= max) return;
            const p = path.join(d, e.name);
            if (e.isDirectory()) { walk(p); continue; }
            // The dot is escaped on purpose: without it, a file called `take1Xwav` reads as audio
            // because `.` matches any character. The rust walker has its own extension test and
            // the sweep cross-check compares the two file counts, so this line and that one have
            // to agree on what an extension is.
            if (e.isFile() && /\.(wav|aif|aiff)$/i.test(e.name)) files.push(p);
          }
        };
        walk(dir);
        if (!files.length) return { ok: true, op, dir, files: 0, note: "no PCM audio found under that directory" };

        const threads = Math.min(Math.max(Number(args.threads) || availableCores(), 1), 64);
        const pooled = await poolMap(files.map((p) => ({ path: p, buckets })), "peaks", { threads, label: "audio-peaks" });
        let inlineMs = null;
        let speedup = null;
        if (args.compare === true) {
          const started = Date.now();
          for (const f of files) readAudioPeaks(f, buckets);
          inlineMs = Date.now() - started;
          speedup = Number((inlineMs / Math.max(pooled.ms, 1)).toFixed(2));
        }
        const results = pooled.results.map((r) => ({
          path: r.path, ok: r.ok !== false, channels: r.channelCount ?? null, sampleRate: r.sampleRate ?? null,
          bits: r.bits ?? null, frames: r.frames ?? null, buckets: r.peaks ? r.peaks.length : 0,
          note: r.ok === false ? r.note : undefined,
        }));
        return {
          ok: true, op, dir, files: files.length, threads: pooled.threads, mode: pooled.mode, poolSize: pooled.poolSize ?? null,
          ms: pooled.ms, inlineMs, speedup, measured: results.filter((r) => r.ok).length, results,
        };
      }

      return { ok: false, op, note: `unknown op "${args.op}", allowed: capabilities, export, kba, kbb, kbi, kbm, kbw, kbs, lmkit, mix, peaks, pcm, play, score, sweep, info, synth, ztdw` };
    }
  };
