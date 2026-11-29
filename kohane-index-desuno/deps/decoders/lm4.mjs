// The LM4 Mark II drumkit list (.txt), read natively.
//
// LM4's drumkits are plain text: a four-line header ("vst samples," / kit name / sample folder /
// vendor), then one line per velocity layer - pad number, MIDI note, sample name, file, velocity
// range, mute group and play mode - closed by a lone "-1". The samples are referenced by file name
// inside the named folder, so a kit is fully enumerable from the text alone, which is exactly what
// KID needs to index the content: every pad, its MIDI note, its sample and its velocity layers.
import fs from "node:fs";
import path from "node:path";

const HEADER = "vst samples,";

/** The header's three lines each end with the comma that separates them, so it is punctuation
 *  rather than part of the value. Keeping it made `folder` unusable for building a path: the real
 *  directory is "Wizoo Acoustic Drums", not "Wizoo Acoustic Drums,". */
const clean = (s) => String(s == null ? "" : s).trim().replace(/,$/, "").trim();

export function parseLm4Kit(text) {
  const lines = String(text).split(/\r?\n/);
  if (lines[0].trim() !== HEADER) throw new Error("not an LM4 drumkit list (missing the 'vst samples,' header)");
  const name = clean(lines[1]);
  const folder = clean(lines[2]);
  const vendor = clean(lines[3]);
  const pads = [];
  for (let i = 4; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line === "-1") break;
    const f = line.split(",").map((s) => s.trim());
    if (f.length < 6 || !/^\d+$/.test(f[0])) continue;
    pads.push({
      pad: Number(f[0]),
      midi: Number(f[3]),
      name: f[4],
      sample: f[5],
      velLo: Number(f[6]),
      velHi: Number(f[7]),
      group: f.length > 12 ? Number(f[12]) || 0 : 0,
      mode: f.length > 13 ? Number(f[13]) || 0 : 0,
    });
  }
  if (!name) throw new Error("not an LM4 drumkit list (no kit name)");
  const midiMap = {};
  for (const p of pads) if (!(p.midi in midiMap)) midiMap[p.midi] = p.name;
  return {
    format: "lm4-drumkit", name, folder, vendor,
    pads, padCount: pads.length, samples: [...new Set(pads.map((p) => p.sample))].length,
    midiMap, midiNotes: Object.keys(midiMap).map(Number).sort((a, b) => a - b),
  };
}

export function readLm4Kit(file) {
  const kit = parseLm4Kit(fs.readFileSync(file, "utf8"));
  // The folder named in the header is relative to the kit file's own directory, not to the content
  // root: "Wizoo Acoustic/Wizoo Rock Kit.wav.txt" names "Wizoo Acoustic Drums", which sits beside
  // it. Resolving it here is the step that makes the samples reachable at all.
  const sampleDir = path.join(path.dirname(file), kit.folder);
  return Object.assign({ container: "lm4-drumkit", path: file, sampleDir }, kit);
}

/** Where each pad's sample actually is, and whether it is there. A kit is a map from MIDI note and
 *  velocity to a file; this is that map with the paths filled in. */
export function kitSamples(kit) {
  const cache = new Map();
  const out = [];
  for (const pad of kit.pads || []) {
    const key = String(pad.sample).toLowerCase();
    if (!cache.has(key)) {
      const file = path.join(kit.sampleDir, String(pad.sample));
      cache.set(key, { path: file, exists: fs.existsSync(file) });
    }
    const hit = cache.get(key);
    out.push({ pad: pad.pad, midi: pad.midi, name: pad.name, sample: pad.sample, velLo: pad.velLo, velHi: pad.velHi, group: pad.group, mode: pad.mode, path: hit.path, exists: hit.exists });
  }
  return out;
}

/** The pad a note and a velocity land on: the highest MIDI note at or below the asked one that has
 *  a layer covering the velocity. Layers are contiguous ranges, so the first match is the answer. */
export function pickPad(kit, midi, velocity = 100) {
  const rows = (kit.pads || []).filter((p) => p.midi === midi);
  const hit = rows.find((p) => velocity >= p.velLo && velocity <= p.velHi) || rows[0];
  if (hit) return hit;
  const below = (kit.pads || []).filter((p) => p.midi <= midi).map((p) => p.midi);
  if (!below.length) return null;
  const near = Math.max(...below);
  return (kit.pads || []).find((p) => p.midi === near) || null;
}

/** Walk a LM4 content directory: every drumkit list (plain and the wav-flavoured copies) with its
 *  kit name, and the sample totals underneath. Facts only - nothing is written. */
export function scanLm4Content(dir) {
  const kits = [];
  const samples = new Map();
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = d + "/" + e.name;
      if (e.isDirectory()) { walk(p); continue; }
      if (/\.(wav|aif)$/i.test(e.name)) samples.set(e.name.toLowerCase(), p);
      else if (/\.txt$/i.test(e.name)) {
        try {
          const kit = parseLm4Kit(fs.readFileSync(p, "utf8"));
          kits.push({ path: p, name: kit.name, folder: kit.folder, pads: kit.padCount, midiNotes: kit.midiNotes.length });
        } catch { /* not a drumkit list */ }
      }
    }
  };
  walk(dir);
  kits.sort((a, b) => a.name.localeCompare(b.name));
  return { dir, kits, kitCount: kits.length, sampleFiles: samples.size };
}

export const capabilities = {
  id: "lm4",
  kohaneName: "Kohane Bassline Drumkit List Reader",
  container: "lm4-drumkit",
  read: { level: "full", detail: "the drumkit list: kit name, sample folder, vendor, and every pad with its MIDI note, sample, velocity layers, mute group and play mode" },
  decode: { level: "none", detail: "the list references samples by name; the samples are plain WAV/AIFF read by the engine's own readers" },
  encode: { level: "none", detail: "writing kits is not a goal" },
  verifiedAgainst: "the selfcheck lm4 section: a synthesised kit parses pad for pad, foreign text is refused, and the real D:/LM4Mark2 content scans into kits and sample totals where present",
};
