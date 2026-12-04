// Read a .kbs and describe its melodic writing: what each part is made of, how far it repeats, and
// whether anything is layered. The reference projects were studied with the same questions, so the
// numbers here can be held against theirs (harvest/<slug>/orchestration.txt).
import fs from "node:fs";
import path from "node:path";

const file = process.argv[2];
if (!file) {
  console.error("usage: node tools/melody-analyze.mjs <score.kbs> [--sections N]");
  process.exit(2);
}
const score = JSON.parse(fs.readFileSync(file, "utf8"));
const notes = score.notes || [];
const parts = score.parts || [...new Set(notes.map((n) => n.part))];
const span = notes.reduce((m, n) => Math.max(m, n.t + (n.dur || 0)), 0);

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const nameOf = (p) => NOTE_NAMES[((p % 12) + 12) % 12] + (Math.floor(p / 12) - 1);
const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) : "0.0");

console.log(`\n${path.basename(file)}   parts ${parts.length}   notes ${notes.length}   span ${span.toFixed(1)} s`);

// --- 1. what each part is made of -------------------------------------------------------------
console.log("\n-- part profile");
console.log("   part        notes  lo    hi    span  median  uniq  steps/s  rest%");
const byPart = new Map(parts.map((p) => [p, []]));
for (const n of notes) {
  if (!byPart.has(n.part)) byPart.set(n.part, []);
  byPart.get(n.part).push(n);
}
const partStats = new Map();
for (const [p, ns] of byPart) {
  if (!ns.length) continue;
  ns.sort((a, b) => a.t - b.t);
  const pitches = ns.map((n) => n.pitch);
  const uniq = new Set(pitches).size;
  const durs = ns.reduce((s, n) => s + (n.dur || 0), 0);
  const rest = span > 0 ? (1 - durs / span) * 100 : 0;
  const stats = {
    n: ns.length,
    lo: Math.min(...pitches),
    hi: Math.max(...pitches),
    median: median(pitches),
    uniq,
    rest,
    density: ns.length / span,
  };
  partStats.set(p, stats);
  console.log(
    "   " + p.padEnd(11) +
    String(ns.length).padStart(5) +
    String(stats.lo).padStart(5) +
    String(stats.hi).padStart(5) +
    String(stats.hi - stats.lo).padStart(6) +
    String(stats.median).padStart(7) +
    String(uniq).padStart(6) +
    stats.density.toFixed(2).padStart(8) +
    rest.toFixed(0).padStart(6),
  );
}

// --- 2. pitch-class content ------------------------------------------------------------------
console.log("\n-- pitch classes (share of notes, %)");
console.log("   part        " + NOTE_NAMES.map((n) => n.padStart(5)).join(""));
for (const [p, ns] of byPart) {
  if (!ns.length) continue;
  const hist = new Array(12).fill(0);
  for (const n of ns) hist[((n.pitch % 12) + 12) % 12]++;
  console.log("   " + p.padEnd(12) + hist.map((h) => pct(h, ns.length).padStart(5)).join(""));
}
const allHist = new Array(12).fill(0);
for (const n of notes) allHist[((n.pitch % 12) + 12) % 12]++;
console.log("   " + "ALL".padEnd(12) + allHist.map((h) => pct(h, notes.length).padStart(5)).join(""));

// --- 3. interval shape -----------------------------------------------------------------------
console.log("\n-- melodic intervals (within a part, in time order)");
console.log("   part        steps  uni%  <=2%  <=4%  5-7%  >7%   avg|i|  biggest");
for (const [p, ns] of byPart) {
  if (ns.length < 2) continue;
  ns.sort((a, b) => a.t - b.t || a.pitch - b.pitch);
  const iv = [];
  for (let i = 1; i < ns.length; i++) {
    if (ns[i].t === ns[i - 1].t) continue;
    iv.push(ns[i].pitch - ns[i - 1].pitch);
  }
  if (!iv.length) continue;
  const abs = iv.map(Math.abs);
  const share = (f) => pct(abs.filter(f).length, abs.length);
  console.log(
    "   " + p.padEnd(12) +
    String(iv.length).padStart(5) +
    share((x) => x === 0).padStart(6) +
    share((x) => x <= 2).padStart(6) +
    share((x) => x <= 4).padStart(6) +
    share((x) => x >= 5 && x <= 7).padStart(6) +
    share((x) => x > 7).padStart(5) +
    (abs.reduce((s, x) => s + x, 0) / abs.length).toFixed(2).padStart(7) +
    String(Math.max(...abs)).padStart(8),
  );
}

// --- 4. motivic repetition -------------------------------------------------------------------
// A motive is a run of (pitch, rounded duration) pairs; repeating it is what makes a line feel
// composed rather than generated, and an absence of it is what makes it feel random instead.
console.log("\n-- repeated motives (pitch + duration, consecutive runs)");
for (const [p, ns] of byPart) {
  if (ns.length < 8) continue;
  ns.sort((a, b) => a.t - b.t || a.pitch - b.pitch);
  const seq = ns.map((n) => `${n.pitch}:${Math.round((n.dur || 0) * 100) / 100}`);
  const out = [];
  for (const n of [3, 4, 5, 6, 8]) {
    const counts = new Map();
    for (let i = 0; i + n <= seq.length; i++) {
      const k = seq.slice(i, i + n).join(",");
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    let best = 0;
    let hits = 0;
    for (const v of counts.values()) {
      if (v > 1) { hits++; best = Math.max(best, v); }
    }
    out.push(`n${n}:${hits}>${best}`);
  }
  console.log("   " + p.padEnd(12) + out.join("  ") + "   (segments repeated > 1 / most repeats)");
}

// --- 5. section variation --------------------------------------------------------------------
// The same phrase over a section change is what a listener hears as "it never moves"; measuring the
// pitch-class set per section is how that becomes a number rather than an impression.
const sections = Number((process.argv.find((a) => a.startsWith("--sections=")) || "--sections=8").split("=")[1]) || 8;
const secLen = span / sections;
console.log(`\n-- section drift (span split into ${sections} x ${secLen.toFixed(1)} s)`);
for (const [p, ns] of byPart) {
  if (ns.length < sections * 4) continue;
  const rows = [];
  for (let s = 0; s < sections; s++) {
    const lo = s * secLen;
    const hi = lo + secLen;
    const inSec = ns.filter((n) => n.t >= lo && n.t < hi);
    if (!inSec.length) { rows.push("-"); continue; }
    const set = new Set(inSec.map((n) => ((n.pitch % 12) + 12) % 12));
    rows.push(`${String(set.size)}pc/${Math.round(median(inSec.map((n) => n.pitch)))}`);
  }
  console.log("   " + p.padEnd(12) + rows.join("  "));
}

// --- 6. layering -----------------------------------------------------------------------------
// Two notes at the same instant are either a doubling (an octave, a fifth, a unison) or a chord.
// The reference projects lean on 12 and 24 semitone doublings; a piece with none of them is a piece
// whose lines are all single.
console.log("\n-- simultaneities (notes starting within 10 ms of each other)");
const EPS = 0.01;
const sorted = [...notes].sort((a, b) => a.t - b.t);
const groups = [];
let cur = null;
for (const n of sorted) {
  if (!cur || n.t - cur.t0 > EPS) { cur = { t0: n.t, items: [n] }; groups.push(cur); }
  else cur.items.push(n);
}
const poly = groups.filter((g) => g.items.length > 1);
const pairKinds = new Map();
for (const g of poly) {
  for (let i = 0; i < g.items.length; i++) {
    for (let j = i + 1; j < g.items.length; j++) {
      const d = Math.abs(g.items[i].pitch - g.items[j].pitch);
      const same = g.items[i].part === g.items[j].part;
      const key = same ? "same-part" : `${g.items[i].part}+${g.items[j].part}`;
      void key;
      const bucket = d === 0 ? "unison" : d === 12 ? "octave" : d === 24 ? "two-octaves"
        : d === 7 ? "fifth" : d === 5 ? "fourth" : d < 12 ? "other<12" : "other>12";
      pairKinds.set(bucket, (pairKinds.get(bucket) || 0) + 1);
    }
  }
}
const totalPairs = [...pairKinds.values()].reduce((a, b) => a + b, 0);
console.log("   simultaneities " + poly.length + " of " + groups.length + " events (" + pct(poly.length, groups.length) + "%)");
console.log("   max simultaneous " + Math.max(...groups.map((g) => g.items.length)));
for (const [k, v] of [...pairKinds.entries()].sort((a, b) => b[1] - a[1])) {
  console.log("   " + k.padEnd(14) + String(v).padStart(6) + "  " + pct(v, totalPairs) + "%");
}
const activeParts = Math.max(...groups.map((g) => new Set(g.items.map((n) => n.part)).size));
console.log("   max parts sounding at once " + activeParts + " of " + byPart.size);

// --- 7. registers ----------------------------------------------------------------------------
// Overlapping registers is a mix problem that no compressor fixes: two parts in the same octave are
// fighting for the same band before the mixer is ever reached.
console.log("\n-- register overlap (octave number, share of that part's notes)");
const octs = [];
for (const [p, ns] of byPart) {
  if (!ns.length) continue;
  const h = new Map();
  for (const n of ns) {
    const o = Math.floor(n.pitch / 12) - 1;
    h.set(o, (h.get(o) || 0) + 1);
  }
  const span0 = [...h.keys()];
  const lo = Math.min(...span0);
  const hi = Math.max(...span0);
  const cells = [];
  for (let o = lo; o <= hi; o++) cells.push(pct(h.get(o) || 0, ns.length).padStart(4));
  console.log("   " + p.padEnd(12) + `oct ${lo}..${hi}  ` + cells.join(""));
  octs.push({ p, lo, hi });
}
console.log("");
