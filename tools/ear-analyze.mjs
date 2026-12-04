#!/usr/bin/env node
// ear-analyze: recompute the measurements the .ear.json files beside a reference wav already carry,
// so any wav can be held against the same ruler. Five bands, a spectral centroid, a stereo
// correlation and the RMS percentiles, all from short overlapping frames.
//
// The reference file kohane-yunooka-no-asa-v3.ear.json was produced by something that is not in this
// repository. This implementation is calibrated against it: run it on that wav and the summary
// numbers should land on the ones already recorded, which is what makes a reading of another wav
// comparable rather than merely similar-looking.
//
// Usage:
//   node tools/ear-analyze.mjs <file.wav> [more.wav ...] [--out <dir>] [--hop 4410] [--frame 1024]
import fs from "node:fs";
import path from "node:path";
import { readWav, sampler } from "./wav.mjs";

const BANDS = [
  ["sub", 20, 60],
  ["low", 60, 250],
  ["mid", 250, 2000],
  ["high", 2000, 6000],
  ["air", 6000, 20000],
];

function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const p = i + k;
        const q = p + half;
        const ur = re[p];
        const ui = im[p];
        const vr = re[q] * cr - im[q] * ci;
        const vi = re[q] * ci + im[q] * cr;
        re[p] = ur + vr;
        im[p] = ui + vi;
        re[q] = ur - vr;
        im[q] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const db = (x) => (x > 0 ? 20 * Math.log10(x) : -120);

function percentile(sorted, p) {
  if (!sorted.length) return -120;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[i];
}

function analyze(file, { frame = 1024, hop = 4410 } = {}) {
  const w = readWav(file);
  const get = sampler(w);
  const ch = w.channels;
  const totalFrames = Math.floor(w.dataSize / (w.bits / 8) / ch);
  const seconds = totalFrames / w.sampleRate;

  const win = new Float64Array(frame);
  for (let i = 0; i < frame; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frame - 1));

  const re = new Float64Array(frame);
  const im = new Float64Array(frame);
  const binHz = w.sampleRate / frame;
  const bandBins = BANDS.map(([, lo, hi]) => [Math.max(1, Math.floor(lo / binHz)), Math.min(frame / 2 - 1, Math.ceil(hi / binHz))]);

  const timeline = [];
  const rmsList = [];
  let peak = 0;
  let clipRuns = 0;
  let inClip = false;
  let corrSum = 0;
  let corrCount = 0;

  for (let start = 0; start + frame <= totalFrames; start += hop) {
    let sumL = 0;
    let sumR = 0;
    let sumLR = 0;
    for (let i = 0; i < frame; i++) {
      const l = get((start + i) * ch);
      const r = ch > 1 ? get((start + i) * ch + 1) : l;
      sumL += l * l;
      sumR += r * r;
      sumLR += l * r;
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > peak) peak = a;
      const clipped = a >= 0.999;
      if (clipped && !inClip) clipRuns++;
      inClip = clipped;
      re[i] = ((l + r) * 0.5) * win[i];
      im[i] = 0;
    }
    const rms = Math.sqrt((sumL + sumR) / (2 * frame));
    rmsList.push(db(rms));
    if (sumL > 0 && sumR > 0) {
      corrSum += sumLR / Math.sqrt(sumL * sumR);
      corrCount++;
    }

    fftInPlace(re, im);
    const half = frame / 2;
    const mag = new Float64Array(half);
    let centroidNum = 0;
    let centroidDen = 0;
    for (let k = 1; k < half; k++) {
      const m = Math.hypot(re[k], im[k]);
      mag[k] = m;
      centroidNum += k * binHz * m;
      centroidDen += m;
    }
    const bands = {};
    let bandTotal = 0;
    for (let bi = 0; bi < BANDS.length; bi++) {
      const [name] = BANDS[bi];
      const [lo, hi] = bandBins[bi];
      let e = 0;
      for (let k = lo; k <= hi; k++) e += mag[k] * mag[k];
      bands[name] = e;
      bandTotal += e;
    }
    for (const [name] of BANDS) bands[name] = bandTotal > 0 ? bands[name] / bandTotal : 0;

    timeline.push({
      rmsDb: db(rms),
      centroid: centroidDen > 0 ? centroidNum / centroidDen : 0,
      corr: sumL > 0 && sumR > 0 ? sumLR / Math.sqrt(sumL * sumR) : 0,
      bands,
    });
  }

  rmsList.sort((a, b) => a - b);
  // The mean is taken in the linear domain and converted once at the end. Averaging the per-frame
  // figures in dB weights a silent frame as heavily as a loud one, which pulls the number down: the
  // reference file records rmsMean -18.04 above its own rmsP50 -19.62, and only a linear mean does
  // that. The percentiles stay in dB because they are positions in the distribution, not an average.
  const rmsLinear = timeline.map((t) => 10 ** (t.rmsDb / 20));
  const rmsMeanDb = db(rmsLinear.reduce((a, b) => a + b, 0) / Math.max(1, rmsLinear.length));
  const sectionLen = Math.max(1, Math.round(8 / (hop / w.sampleRate)));
  const sections = [];
  for (let i = 0; i < timeline.length; i += sectionLen) {
    const slice = timeline.slice(i, i + sectionLen);
    const vals = slice.map((t) => t.rmsDb);
    sections.push({
      start: +((i * hop) / w.sampleRate).toFixed(3),
      end: +((Math.min((i + sectionLen) * hop, totalFrames)) / w.sampleRate).toFixed(3),
      rmsMean: vals.reduce((a, b) => a + b, 0) / vals.length,
      rmsMax: Math.max(...vals),
    });
  }

  return {
    file: path.basename(file),
    sampleRate: w.sampleRate,
    channels: ch,
    bits: w.bits,
    seconds: +seconds.toFixed(3),
    peakLinear: peak,
    peakDb: +db(peak).toFixed(2),
    rmsMeanDb,
    rmsP10: percentile(rmsList, 10),
    rmsP50: percentile(rmsList, 50),
    rmsP90: percentile(rmsList, 90),
    dynamicRangeDb: percentile(rmsList, 90) - percentile(rmsList, 10),
    clipRuns,
    stereoCorrMean: corrCount ? corrSum / corrCount : 0,
    centroidMean: timeline.reduce((a, t) => a + t.centroid, 0) / Math.max(1, timeline.length),
    frames: timeline.length,
    hopSeconds: hop / w.sampleRate,
    sections,
    timeline,
  };
}

const argv = process.argv.slice(2);
const files = [];
let outDir = null;
let frameOpt = 1024;
let hopOpt = 4410;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--out") outDir = argv[++i];
  else if (a === "--frame") frameOpt = Number(argv[++i]);
  else if (a === "--hop") hopOpt = Number(argv[++i]);
  else files.push(a);
}
if (!files.length) {
  console.error(
    "usage: node tools/ear-analyze.mjs <file.wav> [more.wav ...] [--out <dir>] [--hop N] [--frame N]",
  );
  process.exit(2);
}

const opts = { frame: frameOpt, hop: hopOpt };
for (const file of files) {
  const r = analyze(file, opts);
  const target = outDir
    ? path.join(outDir, path.basename(file).replace(/\.wav$/i, "") + ".ear.json")
    : file.replace(/\.wav$/i, "") + ".ear.json";
  if (outDir) fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(target, JSON.stringify(r, null, 1), "utf8");
  const b = r.timeline.reduce(
    (acc, t) => {
      for (const k of Object.keys(acc)) acc[k] += t.bands[k] / r.timeline.length;
      return acc;
    },
    { sub: 0, low: 0, mid: 0, high: 0, air: 0 },
  );
  const pct = (x) => (x * 100).toFixed(1) + "%";
  console.log(
    `${r.file}  ${r.seconds}s  peak ${r.peakDb} dBFS  rms ${r.rmsMeanDb.toFixed(2)}  ` +
      `dyn ${r.dynamicRangeDb.toFixed(1)}  centroid ${Math.round(r.centroidMean)} Hz  ` +
      `corr ${r.stereoCorrMean.toFixed(3)}  clip ${r.clipRuns}`,
  );
  console.log(
    `  bands  sub ${pct(b.sub)}  low ${pct(b.low)}  mid ${pct(b.mid)}  high ${pct(b.high)}  air ${pct(b.air)}`,
  );
  console.log(`  wrote ${target}`);
}
