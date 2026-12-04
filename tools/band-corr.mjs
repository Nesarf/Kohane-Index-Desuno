#!/usr/bin/env node
// band-corr: how much left/right difference each of the five bands actually carries.
//
// The single stereo correlation number says the whole mix is too narrow, but not where the width is
// missing. That matters because a width processor is not one decision: the low end must stay centred
// (a widened kick loses its weight the moment the file is summed to mono) while everything above it
// can afford to be spread. This meter exists to pick that crossover from a measurement instead of
// from a habit.
//
// The arithmetic, per band, over the accumulated spectra:
//   mid  energy  M2 = (Pll + Prr + 2*Plr) / 4
//   side energy  S2 = (Pll + Prr - 2*Plr) / 4
//   correlation      = Plr / sqrt(Pll * Prr)
// A band whose correlation is 1.0 is the same waveform in both channels at any gain: static panning
// and a mono source both read as 1.0 here, which is the point - neither one is width.
//
// Usage:
//   node tools/band-corr.mjs <file.wav> [more.wav ...] [--frame 4096] [--max-frames 200]
import path from "node:path";
import { readWav, frameCount, stereoChannels } from "./wav.mjs";
import { BANDS, fftInPlace } from "./spectrum.mjs";

function measure(file, { frame = 4096, maxFrames = 200 } = {}) {
  const w = readWav(file);
  const total = frameCount(w);
  if (total < frame) throw new Error(`${file}: shorter than one frame`);
  const { left, right } = stereoChannels(w, total);

  const stride = Math.max(frame, Math.floor(total / maxFrames));
  const win = new Float64Array(frame);
  for (let i = 0; i < frame; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frame - 1));

  const lr = new Float64Array(frame);
  const li = new Float64Array(frame);
  const rr = new Float64Array(frame);
  const ri = new Float64Array(frame);
  const half = frame / 2;
  const binHz = w.sampleRate / frame;

  const acc = BANDS.map(() => ({ pll: 0, prr: 0, plr: 0 }));
  let frames = 0;

  for (let start = 0; start + frame <= total; start += stride) {
    for (let i = 0; i < frame; i++) {
      lr[i] = left[start + i] * win[i];
      li[i] = 0;
      rr[i] = right[start + i] * win[i];
      ri[i] = 0;
    }
    fftInPlace(lr, li);
    fftInPlace(rr, ri);
    frames++;

    for (let bi = 0; bi < BANDS.length; bi++) {
      const [, lo, hi] = BANDS[bi];
      const kLo = Math.max(1, Math.floor(lo / binHz));
      const kHi = Math.min(half - 1, Math.ceil(hi / binHz));
      const a = acc[bi];
      for (let k = kLo; k <= kHi; k++) {
        a.pll += lr[k] * lr[k] + li[k] * li[k];
        a.prr += rr[k] * rr[k] + ri[k] * ri[k];
        // Real part of L * conj(R): the only term that survives for uncorrelated channels.
        a.plr += lr[k] * rr[k] + li[k] * ri[k];
      }
    }
  }

  const rows = BANDS.map(([name, lo, hi], bi) => {
    const { pll, prr, plr } = acc[bi];
    const mid2 = (pll + prr + 2 * plr) / 4;
    const side2 = (pll + prr - 2 * plr) / 4;
    const energy = (pll + prr) / 2;
    return {
      band: name,
      lo,
      hi,
      correlation: pll > 0 && prr > 0 ? plr / Math.sqrt(pll * prr) : 0,
      sideRatio: mid2 > 0 ? side2 / mid2 : 0,
      energy,
    };
  });

  const totalEnergy = rows.reduce((s, r) => s + r.energy, 0);
  for (const r of rows) r.share = totalEnergy > 0 ? r.energy / totalEnergy : 0;

  // The whole-band figures, so this meter can be checked against ear-analyze on the same file.
  const P = acc.reduce((s, a) => ({ pll: s.pll + a.pll, prr: s.prr + a.prr, plr: s.plr + a.plr }), { pll: 0, prr: 0, plr: 0 });
  const mid2 = (P.pll + P.prr + 2 * P.plr) / 4;
  const side2 = (P.pll + P.prr - 2 * P.plr) / 4;

  return {
    file,
    frames,
    stride,
    rows,
    overall: {
      correlation: P.pll > 0 && P.prr > 0 ? P.plr / Math.sqrt(P.pll * P.prr) : 0,
      mid2,
      side2,
      sideRatio: mid2 > 0 ? side2 / mid2 : 0,
    },
  };
}

const args = process.argv.slice(2);
const files = [];
let frame = 4096;
let maxFrames = 200;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--frame") frame = Number(args[++i]);
  else if (args[i] === "--max-frames") maxFrames = Number(args[++i]);
  else files.push(args[i]);
}
if (!files.length) {
  console.error("usage: node tools/band-corr.mjs <file.wav> [more.wav ...] [--frame 4096] [--max-frames 200]");
  process.exit(1);
}

for (const file of files) {
  const r = measure(file, { frame, maxFrames });
  console.log(`${path.basename(file)}  frames ${r.frames} stride ${r.stride}`);
  console.log(`  band    range            corr   side/mid   share`);
  for (const row of r.rows) {
    const range = `${String(row.lo).padStart(5)}-${String(row.hi).padEnd(5)}`;
    console.log(
      `  ${row.band.padEnd(6)} ${range}  ${row.correlation.toFixed(3)}    ${row.sideRatio.toFixed(4)}   ${(row.share * 100).toFixed(1)}%`,
    );
  }
  console.log(
    `  overall corr ${r.overall.correlation.toFixed(3)}  side/mid ${r.overall.sideRatio.toFixed(4)}`,
  );
}
