// Arrange Canc for sixteen orchestral parts: each instrument owns a window, and the arc is written
// into the note velocities rather than into a fader.
//
// The source and the output are two different files on purpose. The bpm, key and sampleRate come
// from the five-part original kept as canc.kbs.five-part.bak, while the arrangement is written to
// canc.kbs and canc.kbm; reading the file this script rewrites would make the second run derive
// from the first, and after that nothing could be rebuilt from the original.
//
// What stays fixed: tempo 162.5, C Mixolydian, the C -> Bb -> F chord cycle, and a 154-second score.
// The rendered wav is longer than the score because a bus or master effect extends the output past
// the longest stem by its declared tail, which is why canc.wav reports about 158 seconds.
//
// What the format can express: per-part gain and per-track gain are single numbers with no time
// axis, so a crescendo has to be carried by per-note velocity (0..1) and by parts entering and
// leaving. That is the whole reason the arc below lives in the note data.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist", "canc");
const SRC = path.join(DIST, "canc.kbs.five-part.bak");
const OUT_KBS = path.join(DIST, "canc.kbs");
const OUT_KBM = path.join(DIST, "canc.kbm");
const CHUNK_DIR = path.join(DIST, "chunks");

// The harvested Nexus chunks. A rebuild needs this tree; when a chunk is already present under
// dist/canc/chunks it is kept, so a missing harvest degrades to "unchanged" rather than to silence.
const ALL_NEXUS = "D:/DaShaoHuo/cache/tmp/all-nexus";

const original = JSON.parse(fs.readFileSync(SRC, "utf8"));
const BPM = original.bpm;
const BEAT = 60 / BPM;
const DURATION = 154;

// The chord cycle read off the original pad part: C major, Bb major, F major, one chord per beat.
// Pitch classes are absolute MIDI notes, so the voicing decisions below stay readable.
const CHORDS = [
  { name: "Cmaj", notes: [60, 64, 67, 72] },
  { name: "Bbmaj", notes: [58, 62, 65, 70] },
  { name: "Fmaj", notes: [57, 60, 65, 69] },
];

// Section levels in dB relative to the loudest passage. The shape follows the reference measurement:
// quiet opening, a first peak, a retreat that keeps the floor moving, a second peak, a quiet close.
const SECTIONS = [
  { from: 0, to: 20, db: -10 },
  { from: 20, to: 45, db: -6 },
  { from: 45, to: 75, db: 0 },
  { from: 75, to: 95, db: -5 },
  { from: 95, to: 125, db: 0 },
  { from: 125, to: 140, db: -6 },
  { from: 140, to: DURATION, db: -11 },
];

const levelAt = (t) => {
  const s = SECTIONS.find((x) => t >= x.from && t < x.to) ?? SECTIONS[SECTIONS.length - 1];
  return Math.pow(10, s.db / 20);
};

// Sixteen parts. role decides which chord tone the part plays and in which octave; enter and exit
// bound the part in seconds; trim is a per-part offset on top of the section level.
const PARTS = [
  { name: "organ",      chunk: "Organ-e6ca863d7054.chunk",            role: "root",    oct: 0,  enter: 0,   exit: 45,  trim: -2 },
  { name: "harp",       chunk: "Pluck1-0e98116413a1.chunk",           role: "arp",     oct: 1,  enter: 0,   exit: 154, trim: -3 },
  { name: "piano",      chunk: "Piano HSC I-21cba14c01aa.chunk",      role: "arp",     oct: 0,  enter: 0,   exit: 154, trim: -4 },
  { name: "cello",      chunk: "Cello-f422d696d988.chunk",            role: "bass",    oct: 0,  enter: 0,   exit: 154, trim: 0 },
  { name: "strings",    chunk: "Strings-e61d9021cf09.chunk",          role: "pad",     oct: 0,  enter: 0,   exit: 154, trim: -6 },
  { name: "bassoon",    chunk: "Bassoon-8fa186ec4c37.chunk",          role: "bass",    oct: 1,  enter: 20,  exit: 140, trim: -8 },
  { name: "violin",     chunk: "Strings S-07c74bb1c866.chunk",        role: "top",     oct: 1,  enter: 20,  exit: 140, trim: -6 },
  { name: "clarinet",   chunk: "Clarinet-69c08234f94a.chunk",         role: "inner",   oct: 1,  enter: 20,  exit: 95,  trim: -9 },
  { name: "harpsichord",chunk: "Harpsichord-a92ed13f6432.chunk",      role: "arp",     oct: 1,  enter: 20,  exit: 125, trim: -11 },
  { name: "flute",      chunk: "Flute-a6173e20f03c.chunk",            role: "melody",  oct: 2,  enter: 20,  exit: 140, trim: -3 },
  { name: "horn",       chunk: "French Horn-0884eaaf31e6.chunk",      role: "pad",     oct: 0,  enter: 45,  exit: 125, trim: -7 },
  { name: "cello2",     chunk: "Cello-f72f82a38d73.chunk",            role: "bass",    oct: 1,  enter: 45,  exit: 125, trim: -5 },
  { name: "choir",      chunk: "Choirs-d8828bbbee98.chunk",           role: "pad",     oct: 1,  enter: 45,  exit: 125, trim: -10 },
  { name: "oboe",       chunk: "Oboe-ee0827e3f042.chunk",             role: "inner",   oct: 2,  enter: 45,  exit: 125, trim: -8 },
  { name: "brass",      chunk: "Brass-26430b70cc44.chunk",            role: "root",    oct: 1,  enter: 95,  exit: 125, trim: -6 },
  { name: "whistle",    chunk: "Irish Whistle-2bd9bf65c6e1.chunk",    role: "melody",  oct: 2,  enter: 95,  exit: 154, trim: -4 },
];

// Pitch a chord tone into the octave a role wants. The chord is a set of pitch classes above its
// root, so a role picks by index and the octave shift moves the whole pick.
const voice = (chord, role, oct) => {
  const base = chord.notes;
  const pick = {
    root: [base[0]],
    bass: [base[0] - 12],
    pad: base.slice(0, 3),
    inner: [base[1], base[2]],
    top: [base[2], base[0] + 12],
    arp: [base[0], base[1], base[2], base[0] + 12],
    melody: [base[2] + 12, base[1] + 12, base[0] + 24],
  }[role];
  return pick.map((p) => p + oct * 12);
};

// A melody needs a line, not a stack: the third role above cycles through its pick so each beat
// carries one note rather than the whole chord.
const melodyNote = (chord, oct, beatIndex) => {
  const line = [chord.notes[2] + 12, chord.notes[1] + 12, chord.notes[0] + 24, chord.notes[2] + 12];
  return line[beatIndex % line.length] + oct * 12;
};

const notes = [];
const beats = Math.floor(DURATION / BEAT);

for (const part of PARTS) {
  for (let b = 0; b < beats; b++) {
    const t = b * BEAT;
    if (t < part.enter || t >= part.exit) continue;
    const chord = CHORDS[b % CHORDS.length];
    const level = levelAt(t) * Math.pow(10, part.trim / 20);
    // Within a section the level also breathes: a slow tremolo of about 1.5 dB keeps the arc from
    // being three flat plateaus.
    const breathe = Math.pow(10, (Math.sin((t / 7.5) * Math.PI * 2) * 1.5) / 20);
    const vel = Math.max(0.05, Math.min(1, 0.62 * level * breathe));

    if (part.role === "melody") {
      notes.push({ part: part.name, t: r6(t), dur: r6(BEAT), pitch: melodyNote(chord, part.oct, b), vel: r6(vel) });
    } else if (part.role === "arp") {
      const tone = chord.notes[b % chord.notes.length] + part.oct * 12;
      notes.push({ part: part.name, t: r6(t), dur: r6(BEAT / 2), pitch: tone, vel: r6(vel * 0.85) });
    } else {
      for (const pitch of voice(chord, part.role, part.oct)) {
        notes.push({ part: part.name, t: r6(t), dur: r6(BEAT), pitch, vel: r6(vel) });
      }
    }
  }
}

function r6(x) {
  return Math.round(x * 1e6) / 1e6;
}

notes.sort((a, b) => a.t - b.t || a.part.localeCompare(b.part));

const score = {
  format: "kohane-score",
  version: 1,
  title: "Canc",
  bpm: BPM,
  key: original.key,
  sampleRate: original.sampleRate,
  wave: "triangle",
  parts: PARTS.map((p) => p.name),
  instruments: Object.fromEntries(
    PARTS.map((p) => [p.name, { wave: "triangle", gain: r6(0.55 * Math.pow(10, p.trim / 20)), pan: 0 }]),
  ),
  notes,
};

fs.writeFileSync(OUT_KBS, JSON.stringify(score));

// The mix document mirrors the part list one to one: sixteen tracks, each naming its own chunk.
const PAN = {
  organ: 0, harp: -0.3, piano: 0.16, cello: 0.06, strings: -0.18, bassoon: 0.22, violin: -0.1,
  clarinet: 0.28, harpsichord: -0.34, flute: 0.08, horn: 0.3, cello2: -0.06, choir: 0.4, oboe: -0.24,
  brass: 0.2, whistle: -0.12,
};
const GAIN = {
  organ: 0.3, harp: 0.24, piano: 0.3, cello: 0.4, strings: 0.34, bassoon: 0.3, violin: 0.3,
  clarinet: 0.26, harpsichord: 0.2, flute: 0.4, horn: 0.28, cello2: 0.24, choir: 0.2, oboe: 0.24,
  brass: 0.26, whistle: 0.36,
};
// 0.48. At 0.32 the render peaked at 0.643005 with a mean short-term level about 3.5 dB under the
// reference, so the master wants roughly 1.5x. Scaling the finished render is exact here because a
// master gain is a linear multiply: 1.5x puts the peak at 0.9645 and the mean at -18.1 dBFS against
// the reference's -17.8, and the section contrast stays at 8.4 dB.
//
// Not higher, and not with the compressor. Above about 1.7x the compressor engages and the contrast
// collapses to 6.4 dB - it collects the peaks, but the peaks are what the two plateaus are made of,
// so a louder master there is bought with the arc this arrangement exists to carry. 0.5 clipped at
// 0.999969 before the sixteenth part existed; 0.48 leaves 0.31 dB of headroom, which is enough for a
// render that is deterministic but not enough for a further raise without a limiter this build
// does not have.
const MASTER_GAIN = 0.48;
const mix = {
  format: "kohane-mix",
  version: 1,
  title: "Canc - the mix",
  sampleRate: original.sampleRate,
  tracks: PARTS.map((p) => ({
    name: p.name,
    gain: GAIN[p.name],
    pan: PAN[p.name],
    route: "body",
    effects: [],
    vst2: { plugin: "C:/Program Files/VSTPlugIns/Nexus 3/Nexus3.4.4.dll", chunk: `chunks/${p.name}.chunk` },
  })),
  buses: [
    { name: "body", gain: 0.9, effects: [{ kind: "eq", params: { lowFreq: 0.32, lowGain: 0.4, midFreq: 0.4, midGain: 0.45, midQ: 0.3, highFreq: 0.66, highGain: 0.5 } }] },
    { name: "air", gain: 0.78, effects: [{ kind: "reverb", params: { roomSize: 0.58, damping: 0.55, width: 1, preDelay: 0.05, mix: 0.26 } }] },
  ],
  master: { gain: MASTER_GAIN, effects: [{ kind: "reverb", params: { roomSize: 0.3, damping: 0.7, width: 0.8, preDelay: 0.02, mix: 0.08 } }] },
};

fs.writeFileSync(OUT_KBM, JSON.stringify(mix));

// Copy the sixteen chunks into the project so the mix document resolves.
fs.mkdirSync(CHUNK_DIR, { recursive: true });
const copied = [];
const kept = [];
for (const p of PARTS) {
  const from = path.join(ALL_NEXUS, p.chunk);
  const to = path.join(CHUNK_DIR, `${p.name}.chunk`);
  if (!fs.existsSync(from)) {
    if (fs.existsSync(to)) kept.push(`${p.name} (kept, source harvest missing)`);
    else console.log(`MISSING  ${p.chunk}`);
    continue;
  }
  fs.copyFileSync(from, to);
  copied.push(`${p.name} <- ${p.chunk} (${fs.statSync(to).size} B)`);
}

console.log(`source  : ${path.relative(ROOT, SRC)} (${original.notes.length} notes, bpm ${BPM})`);
console.log(`parts   : ${PARTS.length}`);
console.log(`notes   : ${notes.length}`);
console.log(`beats   : ${beats}  beat ${BEAT.toFixed(6)} s  score ${(beats * BEAT).toFixed(2)} s`);
console.log(`sections: ${SECTIONS.map((s) => `${s.from}-${s.to}s ${s.db}dB`).join(", ")}`);
console.log(`master  : ${MASTER_GAIN}`);
console.log(`chunks  : ${copied.length} copied, ${kept.length} kept`);
for (const c of copied) console.log(`  ${c}`);
for (const c of kept) console.log(`  ${c}`);

console.log("per part:");
for (const p of PARTS) {
  const ns = notes.filter((n) => n.part === p.name);
  const vel = ns.map((n) => n.vel);
  console.log(
    `  ${p.name.padEnd(12)} ${String(ns.length).padStart(5)} notes  vel ${Math.min(...vel).toFixed(2)}-${Math.max(...vel).toFixed(2)}` +
      `  window ${p.enter}-${p.exit}s`,
  );
}
