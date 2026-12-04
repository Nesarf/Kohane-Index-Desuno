// Audition Sylenth1 presets: render one note from each and measure it.
//
// A preset's name says what its author meant, not what it does. The reference flps were studied the
// same way - by measuring what a lane actually occupies - so this tool answers the question a name
// cannot: what band does this kick sit in, how bright is it, how fast does it decay.
//
// usage: node tools/preset-audition.mjs --dir <folder> [--pitch 36] [--dur 0.4] [--role kick]
//                                       [--match text] [--limit 60] [--sort peak|rms|cent]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = "D:/kohane-index-desuno/kohane-index-desuno";
const { readSylenth1Preset, voiceFromPreset } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/sylenth1.mjs")).href);
const { synthesize } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/synth.mjs")).href);
const { bandProfile } = await import(pathToFileURL("D:/kohane-index-desuno/tools/spectrum.mjs").href);

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf("--" + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt;
};
const dir = opt("dir", null);
const pitch = Number(opt("pitch", 36));
const dur = Number(opt("dur", 0.4));
const role = opt("role", "kick");
const limit = Number(opt("limit", 60));
const scan = Number(opt("scan", 400));
const want = opt("match", "");
const sortBy = opt("sort", "peak");
const SR = 44100;

if (!dir) {
  console.error("usage: node tools/preset-audition.mjs --dir <folder> [--pitch 36] [--dur 0.4] [--role kick] [--match text] [--limit 60] [--scan 400] [--sort peak|rms|cent]");
  process.exit(2);
}

const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.toLowerCase().endsWith(".fxp")) files.push(p);
  }
};
walk(dir);
const matched = want ? files.filter((f) => f.toLowerCase().includes(want.toLowerCase())) : files;

const rows = [];
let skipped = 0;
for (const f of matched.slice(0, scan)) {
  let voice;
  try {
    voice = voiceFromPreset(readSylenth1Preset(fs.readFileSync(f)), { role });
  } catch (e) {
    skipped += 1;
    continue;
  }
  let r;
  try {
    r = synthesize({
      sampleRate: SR,
      wave: voice.wave,
      adsr: voice.adsr,
      filter: voice.filter,
      pitchEnv: voice.pitchEnv,
      notes: [{ t: 0, dur, pitch, vel: 1 }],
    });
  } catch (e) {
    skipped += 1;
    continue;
  }
  if (!r || !r.frames) { skipped += 1; continue; }
  const mono = new Float32Array(r.frames);
  for (let i = 0; i < r.frames; i++) mono[i] = r.samples[i];
  const prof = bandProfile(mono, SR, {});
  // Decay: how long until the envelope falls below 1% of its own peak. A kick that is still loud at
  // 300 ms cannot be one of a sixteenth-note pattern, and a sub that dies at 100 ms has no floor.
  let last = 0;
  for (let i = 0; i < mono.length; i++) if (Math.abs(mono[i]) > 0.01) last = i;
  rows.push({
    name: path.basename(f, ".fxp").replace(/^Sylenth1 - /i, ""),
    file: f,
    peak: r.peaks.max,
    rms: prof.rmsDb,
    cent: prof.centroid,
    bands: prof.bands,
    decay: last / SR,
    frames: r.frames,
  });
}

rows.sort((a, b) => (sortBy === "cent" ? b.cent - a.cent : sortBy === "rms" ? b.rms - a.rms : b.peak - a.peak));
const pct = (x) => (x * 100).toFixed(1);

console.log(`\n${matched.length} presets, measured ${rows.length}${skipped ? `, ${skipped} skipped` : ""}  (pitch ${pitch}, ${dur}s, role ${role})`);
console.log("   name                          peak    rms    cent    sub    low    mid   high    air  decay");
for (const r of rows.slice(0, limit)) {
  console.log(
    "   " + r.name.slice(0, 28).padEnd(29) +
    r.peak.toFixed(3).padStart(5) +
    r.rms.toFixed(1).padStart(7) +
    Math.round(r.cent).toString().padStart(7) +
    pct(r.bands.sub).padStart(7) +
    pct(r.bands.low).padStart(7) +
    pct(r.bands.mid).padStart(6) +
    pct(r.bands.high).padStart(7) +
    pct(r.bands.air).padStart(6) +
    r.decay.toFixed(2).padStart(7),
  );
}
console.log("");
