// spectrum: the one FFT the ear analyzer and the build both use.
//
// Two callers need to answer "where does this sound sit" and they must answer it the same way, so
// the band edges and the transform live here rather than being written twice. BANDS is the contract:
// sub 20-60, low 60-250, mid 250-2000, high 2000-6000, air 6000-20000. Those edges are the ones the
// reference .ear.json files were produced with, which is why they are not up for local adjustment.

export const BANDS = [
  ["sub", 20, 60],
  ["low", 60, 250],
  ["mid", 250, 2000],
  ["high", 2000, 6000],
  ["air", 6000, 20000],
];

export const db = (x) => (x > 0 ? 20 * Math.log10(x) : -120);

export function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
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

// A mono buffer's band balance, spectral centroid and RMS, measured over evenly spaced frames.
// maxFrames exists because a stem is minutes long and its balance does not need every frame: the
// frames are spread across the whole buffer so a quiet intro and a loud drop both count.
export function bandProfile(mono, sampleRate, { frame = 1024, hop = 4410, maxFrames = 240 } = {}) {
  const total = mono.length;
  if (total < frame) return { bands: null, centroid: 0, rmsDb: -120, frames: 0 };

  const stride = maxFrames > 0 ? Math.max(hop, Math.floor(total / maxFrames)) : hop;
  const win = new Float64Array(frame);
  for (let i = 0; i < frame; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frame - 1));

  const re = new Float64Array(frame);
  const im = new Float64Array(frame);
  const binHz = sampleRate / frame;
  const edges = BANDS.map(([, lo, hi]) => [
    Math.max(1, Math.floor(lo / binHz)),
    Math.min(frame / 2 - 1, Math.ceil(hi / binHz)),
  ]);

  const sums = Object.fromEntries(BANDS.map(([name]) => [name, 0]));
  let bandTotal = 0;
  let centroidNum = 0;
  let centroidDen = 0;
  let rmsSum = 0;
  let frames = 0;

  for (let start = 0; start + frame <= total; start += stride) {
    let rmsAcc = 0;
    for (let i = 0; i < frame; i++) {
      const s = mono[start + i];
      rmsAcc += s * s;
      re[i] = s * win[i];
      im[i] = 0;
    }
    rmsSum += Math.sqrt(rmsAcc / frame);
    frames++;

    fftInPlace(re, im);
    const half = frame / 2;
    const mag = new Float64Array(half);
    for (let k = 1; k < half; k++) {
      const m = Math.hypot(re[k], im[k]);
      mag[k] = m;
      centroidNum += k * binHz * m;
      centroidDen += m;
    }
    for (let bi = 0; bi < BANDS.length; bi++) {
      const [lo, hi] = edges[bi];
      let e = 0;
      for (let k = lo; k <= hi; k++) e += mag[k] * mag[k];
      sums[BANDS[bi][0]] += e;
      bandTotal += e;
    }
  }

  const bands = {};
  for (const [name] of BANDS) bands[name] = bandTotal > 0 ? sums[name] / bandTotal : 0;
  return {
    bands,
    centroid: centroidDen > 0 ? centroidNum / centroidDen : 0,
    rmsDb: db(rmsSum / Math.max(1, frames)),
    frames,
    stride,
  };
}
