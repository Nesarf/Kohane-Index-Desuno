// The loudness curve of one or two renders, as short-term rms per window in dBFS.
//
// Two decisions are worth naming, because both were measured wrong before this tool existed.
//
// A window that is not full is not a section. A render with a reverb tail runs longer than its score,
// so the last window can be a fraction of a window holding almost nothing - and averaging that in
// pulled Canc's mean level down by 2.09 dB (31 full windows read -21.63, 32 windows with the 3.28-second
// tail read -23.72). Partial windows are listed and excluded from every summary here.
//
// The second is that this reads through tools/wav.mjs rather than opening RIFF again. A second reader
// is how a measuring tool starts disagreeing with the tools it is compared against.

import { readWav, frameCount, stereoChannels } from "./wav.mjs";

function curve(file, windowSec) {
  const w = readWav(file);
  const frames = frameCount(w);
  const { left, right } = stereoChannels(w, frames);
  const per = Math.round(windowSec * w.sampleRate);

  const windows = [];
  for (let start = 0; start < frames; start += per) {
    const end = Math.min(start + per, frames);
    let sum = 0;
    let peak = 0;
    for (let i = start; i < end; i++) {
      const a = Math.abs(left[i]);
      const b = Math.abs(right[i]);
      if (a > peak) peak = a;
      if (b > peak) peak = b;
      sum += left[i] * left[i] + right[i] * right[i];
    }
    const rms = Math.sqrt(sum / ((end - start) * 2));
    windows.push({
      sec: start / w.sampleRate,
      db: 20 * Math.log10(Math.max(rms, 1e-9)),
      peak,
      partial: end - start < per,
    });
  }
  return { w, frames, seconds: frames / w.sampleRate, windows };
}

const bar = (db, lo, hi) => {
  const width = 40;
  const t = Math.max(0, Math.min(1, (db - lo) / Math.max(hi - lo, 1e-9)));
  return "#".repeat(Math.round(t * width)).padEnd(width, ".");
};

function report(label, file, windowSec) {
  const c = curve(file, windowSec);
  const full = c.windows.filter((x) => !x.partial);
  const dbs = full.map((x) => x.db);
  const lo = Math.min(...dbs);
  const hi = Math.max(...dbs);
  const mean = dbs.reduce((a, b) => a + b, 0) / dbs.length;
  const partial = c.windows.filter((x) => x.partial);

  console.log(`\n== ${label}  ${file}`);
  console.log(
    `   ${c.w.sampleRate} Hz, ${c.w.channels} ch, ${c.w.bits} bit ${c.w.format === 3 ? "float" : "pcm"}, ` +
      `${c.seconds.toFixed(3)} s, ${full.length} full windows of ${windowSec} s` +
      (partial.length ? ` + ${partial.length} partial (excluded)` : ""),
  );
  console.log(`   quietest ${lo.toFixed(2)} dBFS   loudest ${hi.toFixed(2)} dBFS   span ${(hi - lo).toFixed(2)} dB   mean ${mean.toFixed(2)} dBFS`);
  for (const x of c.windows) {
    const tag = x.partial ? " tail" : "";
    console.log(`   ${x.sec.toFixed(0).padStart(4)}s ${x.db.toFixed(1).padStart(7)}  ${bar(x.db, lo, hi)}  peak ${x.peak.toFixed(3)}${tag}`);
  }
  return { lo, hi, span: hi - lo, mean, fullWindows: full.length };
}

// A window length is any argument that is entirely a number, so `canc2.wav` is never mistaken for one.
const args = process.argv.slice(2);
const numeric = (s) => /^\d+(\.\d+)?$/.test(s);
const windowSec = Number(args.find(numeric)) || 5;
const files = args.filter((x) => !numeric(x));

if (files.length === 0) {
  console.error("usage: node tools/loudness-curve.mjs <a.wav> [b.wav] [windowSec]");
  process.exit(2);
}

const ra = report("A", files[0], windowSec);
if (files[1]) {
  const rb = report("B", files[1], windowSec);
  console.log(`\n== difference`);
  console.log(`   span  : A ${ra.span.toFixed(2)} dB   B ${rb.span.toFixed(2)} dB`);
  console.log(`   mean  : A ${ra.mean.toFixed(2)} dBFS   B ${rb.mean.toFixed(2)} dBFS`);
  console.log(`   loudest: A ${ra.hi.toFixed(2)} dBFS   B ${rb.hi.toFixed(2)} dBFS`);
}
