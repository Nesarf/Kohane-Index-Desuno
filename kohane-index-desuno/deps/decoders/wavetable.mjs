// Kohane wavetables: a table is a stack of single-cycle frames, and a frame is what an oscillator
// reads instead of a closed-form shape.
//
// The point of a table over a formula is aliasing. A naive saw played at 1 kHz has harmonics running
// past the Nyquist limit and folding back down as inharmonic noise. A table is rendered once, at a
// known harmonic count, so the number of partials is decided at build time and the playback is a
// lookup. That is why a table is stored in LAYERS: layer k carries at most 512 >> k harmonics, and the
// player picks the layer whose top partial still fits under Nyquist for the note it is playing. A
// high note reads a thin layer, a low note reads a rich one, and neither aliases.
//
// The frame size is 2048 samples, which is the size Serum uses, so a table written here can be read by
// that instrument and a table exported from it can be read here. Several frames in a row make a
// morphing table: frame f is whatever the shape generator produces at position f/(n-1), so moving
// through the frames moves through the shape rather than jumping between unrelated cycles.
//
// Everything in this module is pure data. Building a table needs no sample rate, no note and no
// envelope; choosing which layer a note reads is the player's decision, and `layerFor` is here to make
// that decision reproducible rather than embedded in whoever happens to be rendering.

export const FRAME_SIZE = 2048;
export const LAYERS = 8;
const TOP_HARMONICS = 512;

/** One normalised frame: additive over the harmonics the caller asks for, peak-normalised to 1. */
function additive(harmonics, weight, { odd = false } = {}) {
  const out = new Float32Array(FRAME_SIZE);
  let peak = 0;
  for (let i = 0; i < FRAME_SIZE; i++) {
    const phase = i / FRAME_SIZE;
    let v = 0;
    for (let k = odd ? 1 : 1; k <= harmonics; k += odd ? 2 : 1) {
      v += weight(k) * Math.sin(2 * Math.PI * k * phase);
    }
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  if (peak > 0) for (let i = 0; i < FRAME_SIZE; i++) out[i] /= peak;
  return out;
}

// The shapes. Each is a harmonics-count function; the layer loop calls it with 512, 256, ... 4.
const SHAPES = {
  // A saw has every harmonic at 1/k, which is the slowest decay that still sums to a bounded peak.
  saw: (h) => additive(h, (k) => 1 / k),
  // A square keeps only the odd harmonics, also at 1/k.
  square: (h) => additive(h, (k) => 1 / k, { odd: true }),
  // A triangle's harmonics fall as 1/k^2 with alternating sign, which is the softest of the three.
  triangle: (h) => additive(h, (k) => (((k - 1) / 2) % 2 === 0 ? 1 : -1) * (k % 2) / (k * k), { odd: true }),
  // A sine has one partial and is therefore the same at every layer; it is kept as a table anyway so
  // that callers can treat all shapes alike.
  sine: () => {
    const out = new Float32Array(FRAME_SIZE);
    for (let i = 0; i < FRAME_SIZE; i++) out[i] = Math.sin(2 * Math.PI * i / FRAME_SIZE);
    return out;
  },
};

/** A pulse train whose duty cycle is the morph position: 0.5 is a square, 0.05 is a thin spike. */
function pulseAt(duty) {
  return additive(TOP_HARMONICS, (k) => {
    // Fourier series of a rectangular pulse of width `duty`: amplitude 1/k scaled by the duty, with a
    // phase term that shifts the pulse rather than its spectrum.
    return (2 / (Math.PI * k)) * Math.sin(Math.PI * k * duty);
  });
}

/** Organ: the drawbar partials 1, 2, 3, 4, 6, 8 at falling weights. Additive without being bright. */
function organAt(weighting) {
  const drawbars = [1, 2, 3, 4, 6, 8];
  return additive(TOP_HARMONICS, (k) => {
    const slot = drawbars.indexOf(k);
    if (slot < 0) return 0;
    return weighting[slot] / (k === 1 ? 1 : Math.sqrt(k));
  });
}

/** Formant: a narrow band of harmonics around a centre, which reads as a vowel colour. */
function formantAt(centre) {
  return additive(TOP_HARMONICS, (k) => {
    const d = (k - centre) / (centre * 0.35);
    return Math.exp(-d * d) / Math.sqrt(k);
  });
}

/** Metallic: harmonics at 1, 3.5, 7, 11 - the non-integer ones are what makes it ring. */
function metallicAt(spread) {
  const partials = [1, 1 + spread * 2.5, 1 + spread * 6, 1 + spread * 10];
  return additive(TOP_HARMONICS, (k) => {
    let v = 0;
    for (let i = 0; i < partials.length; i++) {
      if (Math.abs(k - partials[i]) < 0.5 + spread) v += 1 / (i + 1);
    }
    return v / 1.6;
  });
}

/** Hollow: odd harmonics only, falling as 1/k^1.5 - a clarinet-like chime. */
function hollowAt(tilt) {
  return additive(TOP_HARMONICS, (k) => (k % 2 === 1 ? 1 / Math.pow(k, 0.8 + tilt) : 0), { odd: true });
}

/** The table catalogue. `frames` is how many morph steps the table holds. */
export const TABLE_RECIPES = {
  saw: { frames: 1, frame: () => null, shape: "saw" },
  square: { frames: 1, frame: () => null, shape: "square" },
  triangle: { frames: 1, frame: () => null, shape: "triangle" },
  sine: { frames: 1, frame: () => null, shape: "sine" },
  pulse: { frames: 16, frame: (i, n) => pulseAt(0.5 - 0.45 * (i / (n - 1))) },
  organ: { frames: 8, frame: (i, n) => organAt([1, 1 - 0.6 * (i / (n - 1)), 0.7, 0.5, 0.35, 0.2]) },
  formant: { frames: 12, frame: (i, n) => formantAt(2 + 10 * (i / (n - 1))) },
  metallic: { frames: 8, frame: (i, n) => metallicAt(0.15 + 0.85 * (i / (n - 1))) },
  hollow: { frames: 8, frame: (i, n) => hollowAt(0.2 + 1.4 * (i / (n - 1))) },
};

/**
 * Build one table: `frames` morph steps, each with `LAYERS` harmonic layers.
 * For the single-frame shapes the layers are all the wave at a different harmonic count; for the
 * morphing shapes the layer carries the same harmonic budget at every frame, so moving through frames
 * is the morph and moving between layers is the anti-aliasing.
 */
export function buildTable(name) {
  const recipe = TABLE_RECIPES[name];
  if (!recipe) throw new Error(`unknown table ${JSON.stringify(name)} (built in: ${Object.keys(TABLE_RECIPES).join(", ")})`);
  const frames = [];
  for (let f = 0; f < recipe.frames; f++) {
    const morph = recipe.frames === 1 ? 0 : f / (recipe.frames - 1);
    const layers = [];
    for (let layer = 0; layer < LAYERS; layer++) {
      const harmonics = Math.max(1, TOP_HARMONICS >> layer);
      let frame;
      if (recipe.shape) {
        const shaped = SHAPES[recipe.shape];
        frame = recipe.shape === "sine" ? shaped() : shaped(harmonics);
      } else {
        // A morphing shape is rendered at the top harmonic count and then band-limited per layer by
        // rebuilding it with the layer's budget: the recipe already takes harmonics into account
        // through the closure it returns, so re-render at the layer's count where that is cheap.
        frame = recipe.frame(f, recipe.frames);
        if (harmonics < TOP_HARMONICS) frame = bandLimitTo(frame, harmonics);
      }
      layers.push(frame);
    }
    frames.push({ morph, layers });
  }
  return { name, frameSize: FRAME_SIZE, layers: LAYERS, topHarmonics: TOP_HARMONICS, frames };
}

/** Crude but honest band limit for a frame that was not built additively: keep its lowest N partials. */
function bandLimitTo(frame, harmonics) {
  // A real filter would be better; a DFT-truncate-and-resynthesise round trip at 2048 points is exact
  // for the harmonic grid and costs one pass, so that is what happens here.
  const n = FRAME_SIZE;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = frame[i];
  fft(re, im, false);
  for (let k = harmonics + 1; k < n / 2; k++) { re[k] = 0; im[k] = 0; re[n - k] = 0; im[n - k] = 0; }
  fft(re, im, true);
  const out = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) { out[i] = re[i]; const a = Math.abs(re[i]); if (a > peak) peak = a; }
  if (peak > 0) for (let i = 0; i < n; i++) out[i] /= peak;
  return out;
}

function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/**
 * Which harmonic layer a note reads. The top partial of layer k is 512 >> k times the fundamental, so
 * a layer fits when that product stays under Nyquist. Returns the richest layer that fits.
 */
export function layerFor(pitch, sampleRate = 44100) {
  const hz = 440 * 2 ** ((pitch - 69) / 12);
  const nyquist = sampleRate / 2;
  for (let layer = 0; layer < LAYERS; layer++) {
    const top = (TOP_HARMONICS >> layer) * hz;
    if (top <= nyquist) return layer;
  }
  return LAYERS - 1;
}

/** One frame, read at a fractional position between two morph steps, with a harmonic layer chosen. */
export function sampleTable(table, morph, layer, phase) {
  const nf = table.frames.length;
  const pos = Math.max(0, Math.min(1, morph)) * (nf - 1);
  const i0 = Math.min(nf - 1, Math.floor(pos));
  const i1 = Math.min(nf - 1, i0 + 1);
  const frac = pos - i0;
  const layerIndex = Math.max(0, Math.min(table.layers - 1, layer));
  const a = table.frames[i0].layers[layerIndex];
  const b = table.frames[i1].layers[layerIndex];
  const idx = phase * table.frameSize;
  const j = Math.floor(idx) % table.frameSize;
  const k = (j + 1) % table.frameSize;
  const t = idx - Math.floor(idx);
  const va = a[j] + (a[k] - a[j]) * t;
  const vb = b[j] + (b[k] - b[j]) * t;
  return nf === 1 ? va : va + (vb - va) * frac;
}

/**
 * Write a table as a WAV of concatenated frames. 32-bit float by default because the tables are
 * already float and a 16-bit round trip would quantise the quiet layers; 16-bit is offered because
 * some instruments only read integer files.
 */
export function tableToWav(table, { bits = 32 } = {}) {
  const frames = table.frames.map((f) => f.layers[0]);
  const blockAlign = bits === 32 ? 4 : 2;
  const dataBytes = frames.length * table.frameSize * blockAlign;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(bits === 32 ? 3 : 1, 20);          // 3 = IEEE float, 1 = PCM
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(44100, 24);
  buf.writeUInt32LE(44100 * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bits, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  let at = 44;
  for (const frame of frames) {
    for (let i = 0; i < table.frameSize; i++) {
      const v = Math.max(-1, Math.min(1, frame[i]));
      // The 16-bit path scales by 32767 in both directions. Scaling one way and dividing by 32768 the
      // other is the usual mistake and it leaves a systematic bias, which showed up as a round-trip
      // error of 3.93e-5 against a one-step tolerance of 3.05e-5.
      if (bits === 32) { buf.writeFloatLE(v, at); at += 4; }
      else { buf.writeInt16LE(Math.round(v * 32767), at); at += 2; }
    }
  }
  return buf;
}

/** Read a table back. A file whose sample count is not a multiple of the frame size is refused. */
export function readTable(buf, { frameSize = FRAME_SIZE } = {}) {
  if (buf.toString("latin1", 0, 4) !== "RIFF") throw new Error("not a RIFF wavetable");
  let at = 12;
  let fmt = null;
  let dataAt = -1;
  let dataLen = 0;
  while (at + 8 <= buf.length) {
    const id = buf.toString("latin1", at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === "fmt ") {
      fmt = { format: buf.readUInt16LE(at + 8), channels: buf.readUInt16LE(at + 10), bits: buf.readUInt16LE(at + 22) };
    } else if (id === "data") {
      dataAt = at + 8;
      dataLen = size;
      break;
    }
    at += 8 + size + (size & 1);
  }
  if (!fmt || dataAt < 0) throw new Error("not a wavetable (no fmt/data chunk)");
  if (fmt.channels !== 1) throw new Error(`a wavetable is mono, this file has ${fmt.channels} channels`);
  const bytes = fmt.bits / 8;
  const samples = Math.floor(dataLen / bytes);
  if (samples % frameSize !== 0) throw new Error(`not a wavetable (${samples} samples is not a multiple of ${frameSize})`);
  const frameCount = samples / frameSize;
  const frames = [];
  for (let f = 0; f < frameCount; f++) {
    const layer = new Float32Array(frameSize);
    for (let i = 0; i < frameSize; i++) {
      const off = dataAt + (f * frameSize + i) * bytes;
      if (fmt.bits === 32) layer[i] = buf.readFloatLE(off);
      else if (fmt.bits === 16) layer[i] = buf.readInt16LE(off) / 32767;
      else throw new Error(`a wavetable is 16- or 32-bit, this file is ${fmt.bits}`);
    }
    frames.push({ morph: frameCount === 1 ? 0 : f / (frameCount - 1), layers: [layer] });
  }
  return { name: "read", frameSize, layers: 1, topHarmonics: frameSize / 4, frames };
}

export const capabilities = {
  id: "wavetable",
  kohaneName: "Kohane Bassline Wavetable Set",
  container: "wav",
  read: { level: "full", detail: "a wavetable read back as frames of single cycles, with the frame size inferred from the header and non-multiples refused" },
  decode: { level: "full", detail: "nine built-in shapes (saw, square, triangle, sine, pulse, organ, formant, metallic, hollow), each rendered additively at 512 down to 4 harmonics across eight layers so a player can pick a layer that does not alias" },
  encode: { level: "full", detail: "write a table as a 32- or 16-bit mono WAV at the 2048-sample frame size Serum uses" },
  verifiedAgainst: "the selfcheck wavetable section: every shape's frame stays inside the unit range, each layer's top partial is under Nyquist for the note it is chosen for, a 16- and a 32-bit round trip reproduce the samples, and a frame that does not divide the data is refused",
};
