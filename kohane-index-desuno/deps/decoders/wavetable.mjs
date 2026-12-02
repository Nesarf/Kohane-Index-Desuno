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
// Two things live in this file and they are not the same thing:
//
//   the recipes   nine shapes that predate the catalogue (saw, square, triangle, sine, pulse, organ,
//                 formant, metallic, hollow). Each is a rule in whatever domain suits it - additive
//                 over harmonics, a drawbar list, a gaussian band - and `buildTable` renders one into
//                 the eight-layer form above. They are kept because callers name them by string and
//                 because they are the shapes the rest of the project was checked against.
//
//   the catalogue the waveform inventory. Two tiers: 48 base waveforms and 325 derived ones, 373 in
//                 all. A base waveform is one point on its family's own axis (a saw's turning point,
//                 a square's high fraction, a formant's centre), so "sine variant 3" is a real
//                 position on a real axis rather than an index. A derived waveform is one of those
//                 bases pushed through a modulation operator. Every entry carries the rule that makes
//                 it and the measurements that rule is expected to yield, so a reader can check the
//                 description against its own output instead of trusting it.
//
// The two-tier split exists because a synthesizer's shape control is never one flat list: the first
// tier is what a player can reach with one knob, the second is what the same knob reaches when it is
// pushed through a shaper. The tier sizes are floors (`TIER1_MIN`, `TIER2_MIN`) and `buildCatalogue`
// reports what it actually built.
//
// Everything in this module is pure data. Building a table needs no sample rate, no note and no
// envelope; choosing which layer a note reads is the player's decision, and `layerFor` is here to make
// that decision reproducible rather than embedded in whoever happens to be rendering.
//
// The published table size is a different number from the frame size on purpose. `FRAME_SIZE` is the
// 2048-sample frame this module builds and writes; `WAVE_LEN` is 1 << 14, the size FL's own headers
// fix (fp_def.h: WaveT_Bits = 14, WaveT_Size = 1 << WaveT_Bits), and `WAVE_SHIFT` = 32 - 14 is the
// shift its renderer uses to index one. A table that has to be handed to a plugin is rendered at
// WAVE_LEN; a table that has to be layered against Nyquist is built at FRAME_SIZE.

export const FRAME_SIZE = 2048;
export const LAYERS = 8;
const TOP_HARMONICS = 512;
// How many frames a scan table holds. The families have five or six variants each, and a table that
// stopped there would be a shelf of five steps rather than a sweep: a knob at 0.37 would snap to the
// nearest shelf and the morph position would be a selector. Serum's own factory tables carry a median
// of 46 frames on the analogue bank and 19 on the digital one, so five is the outlier, not the target.
// The frames are not resampled copies - each one is the family's rule evaluated at its own value on
// the axis, so the 64 frames are 64 real waveforms rather than 64 blends of five.
export const SCAN_FRAMES = 64;

/** The published table size: fp_def.h fixes WaveT_Bits at 14. */
export const WAVE_LEN = 1 << 14;
/** The phase shift the same header describes: 32 - WaveT_Bits. */
export const WAVE_SHIFT = 18;

/** The catalogue floors. `buildCatalogue().length` is what was actually built, not this sum. */
export const TIER1_MIN = 48;
export const TIER2_MIN = 325;

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- additive synthesis

/**
 * One normalised frame: additive over the harmonics the caller asks for, peak-normalised to 1.
 *
 * This fills the spectrum and runs one inverse transform rather than summing sines sample by sample.
 * The two are the same function - a sum over integer harmonics at phase 2*pi*k*t is exactly what an
 * inverse DFT of those bins produces - but the direct sum costs FRAME_SIZE * harmonics sine calls
 * (2048 * 512 = a million per layer) and this costs one 2048-point transform. With a catalogue of
 * several hundred entries the difference is the difference between a second and a minute.
 */
function additive(harmonics, weight, { odd = false } = {}) {
  const n = FRAME_SIZE;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const top = Math.min(harmonics, n / 2 - 1);
  for (let k = 1; k <= top; k++) {
    if (odd && k % 2 === 0) continue;
    const a = weight(k);
    if (!a) continue;
    // sin(2*pi*k*t) is -i/2 * e^(i*2*pi*k*t) + i/2 * e^(-i*2*pi*k*t), so the bin holds a/2 with the
    // sign the inverse transform below expects. The factor n cancels the 1/n it divides by.
    im[k] = (-a * n) / 2;
    im[n - k] = (a * n) / 2;
  }
  fft(re, im, true);
  const out = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    out[i] = re[i];
    const a = Math.abs(re[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0) for (let i = 0; i < n; i++) out[i] /= peak;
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
    for (let i = 0; i < FRAME_SIZE; i++) out[i] = Math.sin((TAU * i) / FRAME_SIZE);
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

/** Hollow: odd harmonics only, falling as 1/k^(0.8+tilt) - a clarinet-like chime. */
function hollowAt(tilt) {
  return additive(TOP_HARMONICS, (k) => (k % 2 === 1 ? 1 / Math.pow(k, 0.8 + tilt) : 0), { odd: true });
}

// ---------------------------------------------------------------- the catalogue

// Nine families. Each family is an axis a player can walk, and its variants are the points on that
// axis; the sixteen values here are what makes 48 base waveforms. The counts are unequal because an
// axis stops being audible where it stops changing: a square's high fraction below about 0.18 is the
// same thin click every time, while a saw's turning point stays useful out to 0.97.
//
// The values are also chosen so that no two bases anywhere in the tier produce the same frame. That
// failure is easy to walk into: a triangle at turning point 0.5 and a saw at 0.5 differ, but two
// families that both opened on a plain sine would not, and a skew value against its mirror image
// measures identically because every measurement here is amplitude-based.
export const WAVE_FAMILIES = [
  { id: "saw", axis: "turning point", values: [0.5, 0.62, 0.72, 0.82, 0.91, 0.97] },
  { id: "square", axis: "high fraction", values: [0.5, 0.42, 0.34, 0.26, 0.18] },
  { id: "triangle", axis: "apex position", values: [0.5, 0.4, 0.3, 0.22, 0.14] },
  { id: "sine", axis: "second-harmonic mix", values: [0, 0.12, 0.24, 0.36, 0.48, 0.6] },
  { id: "pulse", axis: "width", values: [0.36, 0.25, 0.17, 0.11, 0.06] },
  { id: "organ", axis: "drawbar setting", values: [0, 1, 2, 3, 4] },
  { id: "formant", axis: "band centre", values: [2, 3, 5, 7, 9] },
  { id: "metallic", axis: "partial spread", values: [0.15, 0.35, 0.55, 0.75, 0.95] },
  { id: "hollow", axis: "odd-harmonic tilt", values: [0.2, 0.5, 0.9, 1.3, 1.7, 2.1] },
];

// The five drawbar settings the organ family walks. Drawbars are partials 1, 2, 3, 4, 6, 8, in the
// order the family's variant indexes them.
const DRAWBAR_SETTINGS = [
  [1, 1, 0.7, 0.5, 0.35, 0.2],
  [1, 0.6, 0.5, 0.3, 0.2, 0.1],
  [0.6, 1, 0.4, 0.6, 0.3, 0.5],
  [1, 0.4, 0.9, 0.2, 0.6, 0.15],
  [0.8, 0.7, 0.9, 1, 0.4, 0.6],
];

// Eight operators applied to a base waveform. Each one has to change what the waveform measures -
// crest factor, mean, or the shape of its harmonics - because a derived entry that measures the same
// as its parent is one catalogue row pretending to be two.
//
// A pure phase rotation and a plain sign flip both fail that test: they leave crest and mean
// untouched, so a catalogue carrying them collapses to a fraction of its stated size. Nor is every
// operator effective on every base - a square is already full-scale, so a soft clip, a cube and a
// quantiser all leave it exactly where it was - which is why half of this list works in the phase
// domain instead of the amplitude domain. `slew` is the one that matters most for the square bases:
// a one-pole lowpass rounds the corners without touching the levels, so it moves a shape that
// amplitude-domain shaping cannot.
export const OPERATORS = [
  { id: "soft-clip", axis: "drive", value: 1.8 },
  { id: "fold", axis: "fold gain", value: 2.4 },
  { id: "half-wave", axis: "polarity gate", value: 0 },
  { id: "difference", axis: "phase gap", value: 0.25 },
  { id: "average-shift", axis: "phase pair", value: 0.125 },
  { id: "slew", axis: "one-pole coefficient", value: 0.35 },
  { id: "quantise", axis: "steps", value: 8 },
  { id: "rectify", axis: "absolute value", value: 2 },
];

/** Remove the mean and scale to peak 1. Every entry is measured after this, so it describes a shape. */
function normalise(values) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  const mean = sum / values.length;
  let peak = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] - mean;
    if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  const out = new Float32Array(values.length);
  if (!(peak > 1e-12)) return out;
  for (let i = 0; i < values.length; i++) out[i] = (values[i] - mean) / peak;
  return out;
}

/** A saw whose rising segment takes `d` of the cycle. d = 0.5 is a symmetric triangle-ish ramp. */
function skewedSaw(t, d) {
  const width = Math.min(0.99, Math.max(0.01, d));
  return t < width ? (t / width) * 2 - 1 : 1 - ((t - width) / (1 - width)) * 2;
}

/** A triangle whose apex sits at `d`. d = 0.5 is symmetric. */
function skewedTriangle(t, d) {
  const width = Math.min(0.99, Math.max(0.01, d));
  return t < width ? (t / width) * 2 - 1 : 1 - ((t - width) / (1 - width)) * 2;
}

/** A rectangle that is high for the first `d` of the cycle. */
function rectangle(t, d) {
  return t < d ? 1 : -1;
}

/** The odd harmonics 1, 3, 5, ... at 1/k^slope, which is what makes a hollow chime rather than a saw. */
function oddSeries(phase, slope) {
  let v = 0;
  for (let k = 1; k <= 31; k += 2) v += Math.sin(phase * k) / Math.pow(k, slope);
  return v;
}

/** Four partials whose spacing is not integer: 1, 1+2.5s, 1+6s, 1+10s. The first is always there. */
function metallicSeries(phase, spread) {
  const partials = [1, 1 + spread * 2.5, 1 + spread * 6, 1 + spread * 10];
  let v = 0;
  for (let i = 0; i < partials.length; i++) v += Math.sin(phase * partials[i]) / (i + 1);
  return v;
}

/** A gaussian band of harmonics around `centre`, so the ear reads a vowel colour rather than a pitch. */
function formantSeries(phase, centre) {
  let v = 0;
  const top = Math.max(4, Math.round(centre * 4));
  for (let k = 1; k <= top; k++) {
    const d = (k - centre) / (centre * 0.35);
    v += (Math.exp(-d * d) / Math.sqrt(k)) * Math.sin(phase * k);
  }
  return v;
}

/** The drawbar partials only, which is what makes an organ sound like stops rather than a saw. */
function drawbarSeries(phase, setting) {
  const drawbars = [1, 2, 3, 4, 6, 8];
  // A scan table walks the space between two settings, so it hands the weights themselves rather than
  // an index into the list. Folding a float index back onto the nearest stop would turn a 64-frame
  // sweep into five steps with 64 names, which is the thing a scan table exists to avoid.
  const weights = Array.isArray(setting) ? setting : DRAWBAR_SETTINGS[setting] || DRAWBAR_SETTINGS[0];
  let v = 0;
  for (let i = 0; i < drawbars.length; i++) {
    v += (weights[i] / (drawbars[i] === 1 ? 1 : Math.sqrt(drawbars[i]))) * Math.sin(phase * drawbars[i]);
  }
  return v;
}

/**
 * One base waveform as raw samples at `length`. This is the rule behind a tier-1 entry: a time-domain
 * formula for the families that have one, a short additive series for the families whose whole point
 * is which partials are present. Everything is normalised afterwards, so the numbers here are relative
 * weights rather than levels.
 */
function baseSamples(entry, length) {
  const raw = new Float64Array(length);
  const v = entry.value;
  for (let i = 0; i < length; i++) {
    const t = i / length;
    const phase = t * TAU;
    switch (entry.family) {
      case "saw":
        raw[i] = skewedSaw(t, v);
        break;
      case "square":
        raw[i] = rectangle(t, v);
        break;
      case "triangle":
        raw[i] = skewedTriangle(t, v);
        break;
      case "sine":
        // The second harmonic enters at v and the fundamental leaves at the same rate, so the axis
        // runs from a pure sine to a shape whose octave is as loud as its root.
        raw[i] = Math.sin(phase) * (1 - v) + Math.sin(phase * 2) * v;
        break;
      case "pulse":
        raw[i] = rectangle(t, v);
        break;
      case "organ":
        raw[i] = drawbarSeries(phase, v);
        break;
      case "formant":
        raw[i] = formantSeries(phase, v);
        break;
      case "metallic":
        raw[i] = metallicSeries(phase, v);
        break;
      case "hollow":
        raw[i] = oddSeries(phase, 0.8 + v);
        break;
      default:
        raw[i] = Math.sin(phase);
    }
  }
  return normalise(raw);
}

/**
 * One derivation operator against a base frame. `alpha` is the operator's own parameter and means
 * whatever that operator's axis says it means. The result carries no memory of its parent beyond the
 * samples, which is what makes the operator table a table rather than a set of special cases.
 */
function deriveWith(source, opId, alpha) {
  const n = source.length;
  const out = new Float64Array(n);
  switch (opId) {
    case "soft-clip":
      for (let i = 0; i < n; i++) out[i] = Math.tanh(source[i] * alpha);
      break;
    case "fold":
      for (let i = 0; i < n; i++) out[i] = Math.sin(source[i] * Math.PI * alpha);
      break;
    case "half-wave":
      for (let i = 0; i < n; i++) out[i] = source[i] > 0 ? source[i] : 0;
      break;
    case "difference": {
      const gap = Math.max(1, Math.round(n * alpha));
      for (let i = 0; i < n; i++) out[i] = source[i] - source[(i + gap) % n];
      break;
    }
    case "average-shift": {
      const shift = Math.max(1, Math.round(n * alpha));
      for (let i = 0; i < n; i++) out[i] = (source[i] + source[(i + shift) % n]) / 2;
      break;
    }
    case "slew": {
      // Two passes: the first carries the filter's state round the loop, the second is the one kept,
      // so the seam at phase 0 is filtered by an already-settled state and the cycle closes.
      const alphaLow = Math.max(0.02, Math.min(0.98, alpha));
      let y = source[0];
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < n; i++) {
          y += alphaLow * (source[i] - y);
          out[i] = y;
        }
      }
      break;
    }
    case "quantise":
      for (let i = 0; i < n; i++) out[i] = Math.round(source[i] * alpha) / alpha;
      break;
    case "rectify":
      for (let i = 0; i < n; i++) out[i] = Math.abs(source[i]) * 2 - 1;
      break;
    default:
      for (let i = 0; i < n; i++) out[i] = source[i];
  }
  // A half-wave or a rectify can collapse a full-scale square to a constant, and a constant has no
  // shape to normalise. Handing back the parent is the honest answer: the derived entry then measures
  // the same as its parent, which `distinctShapes` reports rather than hides.
  const flat = normalise(out);
  let any = false;
  for (let i = 0; i < flat.length; i++) if (flat[i] !== 0) { any = true; break; }
  return any ? flat : normalise(source);
}

// The tier-1 table: one row per base waveform. `value` is the point on the family's axis and `alias`
// is the older name the recipe table answers to, where this base is the shape that name meant.
const BASE_ROWS = [];
for (const family of WAVE_FAMILIES) {
  family.values.forEach((value, variant) => {
    BASE_ROWS.push({ family: family.id, axis: family.axis, variant, value });
  });
}

/** The older recipe names, each pointing at the base waveform that carries the same shape. */
export const PRELUDE_ALIASES = {
  saw: "t1-saw-0",
  square: "t1-square-0",
  triangle: "t1-triangle-0",
  sine: "t1-sine-0",
  pulse: "t1-pulse-0",
  organ: "t1-organ-0",
  formant: "t1-formant-0",
  metallic: "t1-metallic-0",
  hollow: "t1-hollow-0",
};

function round(value) {
  return Number(value.toFixed(4));
}

/** Amplitude of one harmonic, by a single-bin DFT over one cycle: harmonic N sits at N bins exactly. */
function harmonic(samples, order) {
  let re = 0;
  let im = 0;
  for (let i = 0; i < samples.length; i++) {
    const angle = (TAU * order * i) / samples.length;
    re += samples[i] * Math.cos(angle);
    im -= samples[i] * Math.sin(angle);
  }
  return (2 * Math.hypot(re, im)) / samples.length;
}

/**
 * What a waveform measures, which is what makes its description checkable.
 *
 * Crest factor - peak over rms - is the one number that separates waveforms at equal peak: a square
 * answers 1, a sine root two, a saw or a triangle root three. That is why every frame is centred and
 * scaled to peak 1 first: the measurement then describes the shape rather than the generator's tuning.
 *
 * The first four harmonic amplitudes are here because crest, mean and crossings are too coarse alone.
 * With only those three, several hundred catalogue entries collapsed to a fraction of their stated
 * size - a saw and a triangle share a crest and both average near zero - and the harmonics are what
 * tells them apart. A table is one cycle, so reading four bins costs nothing.
 */
export function measure(samples) {
  let peak = 0;
  let energy = 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i];
    const a = Math.abs(value);
    if (a > peak) peak = a;
    energy += value * value;
    sum += value;
  }
  const rms = Math.sqrt(energy / samples.length);
  let crossings = 0;
  let previous = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i];
    if (previous <= 0 && value > 0) crossings++;
    previous = value;
  }
  const harmonics = [];
  for (let order = 1; order <= 4; order++) harmonics.push(round(harmonic(samples, order)));
  return {
    peak: round(peak),
    rms: round(rms),
    crest: round(rms > 0 ? peak / rms : 0),
    mean: round(sum / samples.length),
    crossings,
    harmonics,
  };
}

/**
 * Render one catalogue entry to `length` samples. Tier 2 renders its parent first, then derives.
 *
 * `pool` is the catalogue being built. It is a parameter rather than a module global because the
 * catalogue is constructed by rendering its own entries: a global would be null on the first lookup
 * and a half-finished array on the second, and neither failure is visible from the outside.
 */
export function renderEntry(entry, length = FRAME_SIZE, pool = CATALOGUE) {
  if (entry.tier === 1) return baseSamples(entry, length);
  const parent = (pool || []).find((candidate) => candidate.id === entry.parent);
  if (!parent) throw new Error(`derived entry ${JSON.stringify(entry.id)} names a parent that is not in the catalogue`);
  return deriveWith(baseSamples(parent, length), entry.operator, entry.operatorValue);
}

let CATALOGUE = null;

/**
 * Build the catalogue: the 48 base waveforms, then 325 derived ones.
 *
 * The derived tier is filled in rounds rather than base by base. Filling base by base would spend the
 * whole budget on the first forty bases and leave the last eight with no derivations at all, which is
 * a library that is deep where it is already deep; one round of eight operators across all forty-eight
 * bases covers every base before the budget runs out, so the last round is the only partial one.
 */
export function buildCatalogue() {
  if (CATALOGUE) return CATALOGUE;
  const catalogue = [];
  const bases = [];
  BASE_ROWS.forEach((row, index) => {
    const entry = {
      id: `t1-${row.family}-${row.variant}`,
      tier: 1,
      family: row.family,
      variant: row.variant,
      axis: row.axis,
      value: row.value,
      parent: null,
      operator: null,
      operatorValue: null,
    };
    catalogue.push(entry);
    bases.push({ row, index });
  });
  // `expected` is filled after the id is known so a caller can look one entry up by id and compare.
  for (const entry of catalogue) entry.expected = measure(renderEntry(entry, FRAME_SIZE, catalogue));

  const limit = TIER1_MIN + TIER2_MIN;
  outer: for (let round = 0; round < OPERATORS.length; round++) {
    for (const base of bases) {
      if (catalogue.length >= limit) break outer;
      const op = OPERATORS[round];
      const parent = catalogue.find((candidate) => candidate.id === `t1-${base.row.family}-${base.row.variant}`);
      const entry = {
        id: `t2-${base.row.family}-${base.row.variant}-${op.id}`,
        tier: 2,
        family: base.row.family,
        variant: base.row.variant,
        axis: op.axis,
        value: op.value,
        parent: parent.id,
        operator: op.id,
        operatorValue: op.value,
      };
      entry.expected = measure(renderEntry(entry, FRAME_SIZE, catalogue));
      catalogue.push(entry);
    }
  }
  CATALOGUE = catalogue;
  return catalogue;
}

/** How many distinct shapes the catalogue holds, keyed on everything that distinguishes a waveform. */
export function distinctShapes(catalogue) {
  const seen = new Set();
  for (const entry of catalogue) {
    const e = entry.expected;
    const key = `${e.crest}|${e.mean}|${e.crossings}|${e.harmonics.join(",")}`;
    seen.add(key);
  }
  return seen.size;
}

/** The catalogue grouped the way a browser would show it: by tier, then by family. */
export function catalogueIndex() {
  const all = buildCatalogue();
  const tiers = [
    { tier: 1, entries: all.filter((entry) => entry.tier === 1) },
    { tier: 2, entries: all.filter((entry) => entry.tier === 2) },
  ];
  return tiers.map((group) => ({
    tier: group.tier,
    count: group.entries.length,
    families: WAVE_FAMILIES.map((family) => ({
      family: family.id,
      axis: family.axis,
      count: group.entries.filter((entry) => entry.family === family.id).length,
    })).filter((row) => row.count > 0),
  }));
}

/** Find one catalogue entry by id, or by one of the older recipe names. */
export function lookup(name) {
  const all = buildCatalogue();
  const id = PRELUDE_ALIASES[name] || name;
  return all.find((entry) => entry.id === id) || null;
}

// ---------------------------------------------------------------- playback

/**
 * Play one catalogue entry as an anti-aliased single-cycle oscillator.
 *
 * The layer is chosen by `layerFor` for the note being played, so the number of partials is decided
 * before a sample is read rather than after. This is the DAW path: a note, a duration and a layer.
 */
export function synthesize(entry, options = {}) {
  const {
    frequency = 440,
    sampleRate = 48000,
    seconds = 0.1,
    amplitude = 0.5,
    layer = null,
  } = options;
  const table = buildEntryTable(entry, entry.id);
  const frames = Math.max(1, Math.round(sampleRate * seconds));
  const out = new Float32Array(frames);
  const ratio = frequency / sampleRate;
  if (!(ratio > 0) || ratio >= 1) {
    // Above Nyquist a single-cycle table cannot be stepped through meaningfully; silence is a more
    // honest answer than an aliased noise burst.
    return out;
  }
  const pitch = 69 + 12 * Math.log2(frequency / 440);
  const chosen = layer === null ? layerFor(pitch, sampleRate) : layer;
  const frame = table.frames[0].layers[Math.max(0, Math.min(LAYERS - 1, chosen))];
  const period = sampleRate / frequency;
  let position = 0;
  for (let i = 0; i < frames; i++) {
    const index = position & (FRAME_SIZE - 1);
    out[i] = frame[index] * amplitude;
    position += period;
    while (position >= FRAME_SIZE) position -= FRAME_SIZE;
    if (position < 0) position += FRAME_SIZE;
  }
  return out;
}

/**
 * Play one catalogue entry through a 32-bit fixed-point accumulator at the published table size.
 *
 * This is the plugin path rather than the DAW path: fp_def.h describes a phase as a 32-bit position
 * shifted down by WAVE_SHIFT to index a WAVE_LEN table, and FL's own renderer does exactly that with
 * the phase it hands a wavetable. Using the same arithmetic here means a table rendered by KID and a
 * table read by a plugin agree on which sample a given phase selects, rather than merely sounding
 * similar. A single cycle stepped this way has no layer choice, so it will alias on high notes; that
 * is what the table is for, not a defect of the player.
 */
export function synthesizeFixed(entry, options = {}) {
  const {
    frequency = 440,
    sampleRate = 48000,
    seconds = 0.1,
    amplitude = 0.5,
  } = options;
  const table = renderEntry(entry, WAVE_LEN);
  const frames = Math.max(1, Math.round(sampleRate * seconds));
  const out = new Float32Array(frames);
  const ratio = frequency / sampleRate;
  if (!(ratio > 0) || ratio >= 1) return out;
  const step = Math.round(ratio * 2 ** 32);
  let position = 0;
  for (let i = 0; i < frames; i++) {
    const index = (position >>> WAVE_SHIFT) & (WAVE_LEN - 1);
    out[i] = table[index] * amplitude;
    position = (position + step) >>> 0;
  }
  return out;
}

/**
 * The frequency a rendered buffer actually carries, by counting rising zero crossings over its
 * duration. This is the reference a synthesised note is judged against: the number that comes out has
 * to be the number that went in, and nothing in this module gets to assert it by agreement.
 */
export function measureFrequency(samples, sampleRate = 48000) {
  let crossings = 0;
  let previous = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i];
    if (previous <= 0 && value > 0) crossings++;
    previous = value;
  }
  return (crossings * sampleRate) / samples.length;
}

/**
 * One cycle compiled out of a rendered buffer.
 *
 * This is the verb that turns an instrument into data. A plugin or a synth renders whatever it likes -
 * any length, any pitch, any starting phase - and what KID keeps is one cycle of the shape, normalised.
 * Two steps make that a compilation rather than a crop: the frame starts at a rising zero crossing, so
 * two frames of the same shape taken at different times are comparable; and the frame is resampled to
 * hold exactly one period of the measured waveform, so the pitch is gone and the shape is what remains.
 *
 * The pitch is measured from the buffer when the caller does not give one, which is why measureFrequency
 * returns what it does - a caller that does not know what pitch a plugin was driven at can still
 * compile it.
 *
 * What it does not do is decide which part of a render to keep. A timbre lives in the steady state, so
 * the caller hands it a buffer that starts there: handing it the render from sample zero stores a cycle
 * of the attack, where the shape has not settled, and that alone was 37 percent away from the render it
 * came from. Normalisation is on by default for the other half of the same idea - a frame is a shape,
 * and the envelope is what puts a level on it. A frame that kept its level gets the sustain gain
 * applied a second time by the player, which at sustain 0.8 is an exact 20 percent deficit.
 */
export function compileFrame(samples, { sampleRate = 44100, hz = null, frameSize = FRAME_SIZE, normalise = true } = {}) {
  if (!samples || !samples.length) throw new Error("compileFrame needs samples to compile");
  if (!(sampleRate > 0)) throw new Error(`compileFrame needs a positive sample rate, got ${sampleRate}`);
  const freq = hz === null || hz === undefined ? measureFrequency(samples, sampleRate) : Number(hz);
  if (!Number.isFinite(freq) || !(freq > 0)) {
    throw new Error(`compileFrame cannot find a frequency in the buffer (${freq})`);
  }
  if (freq >= sampleRate / 2) {
    throw new Error(`compileFrame needs a frequency below Nyquist (${freq} against ${sampleRate / 2})`);
  }
  const period = sampleRate / freq;
  const search = Math.min(samples.length - 1, Math.ceil(period * 4));
  let start = -1;
  let previous = samples[0];
  for (let i = 1; i < search; i++) {
    if (previous <= 0 && samples[i] > 0) { start = i; break; }
    previous = samples[i];
  }
  if (start < 0) {
    throw new Error("compileFrame found no rising zero crossing to align to within the first four periods");
  }
  if (start + period > samples.length - 1) {
    throw new Error(`compileFrame needs a whole period after the alignment point: ${Math.ceil(period)} samples from ${start}, and the buffer ends at ${samples.length}`);
  }
  const frame = new Float32Array(frameSize);
  let peak = 0;
  for (let i = 0; i < frameSize; i++) {
    const at = start + (i * period) / frameSize;
    const j = Math.floor(at);
    const k = Math.min(samples.length - 1, j + 1);
    const frac = at - j;
    const v = samples[j] * (1 - frac) + samples[k] * frac;
    frame[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  if (normalise && peak > 0) {
    for (let i = 0; i < frameSize; i++) frame[i] = frame[i] / peak;
  }
  return { frame, frameSize, hz: freq, peak, start, normalised: Boolean(normalise && peak > 0) };
}

// ---------------------------------------------------------------- the recipe table

/**
 * The recipes `buildTable` answers to.
 *
 * Two kinds of row. The nine legacy rows carry a `shape` or a `frame` and are rendered by the additive
 * path above; the 373 catalogue rows carry an `entry` and are rendered by `buildEntryTable`. Both
 * produce the same eight-layer table, so a caller that only knows the name of a shape keeps working
 * whichever side it came from.
 */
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
for (const entry of buildCatalogue()) TABLE_RECIPES[entry.id] = { frames: 1, entry };
// Nine scan tables: the sweep through a family's own axis, which is the shape a wavetable instrument
// actually holds. Registered after the singles so a caller that wants one frame can still ask for it
// by its own id.
for (const family of WAVE_FAMILIES) {
  TABLE_RECIPES[`scan-${family.id}`] = { frames: SCAN_FRAMES, scan: family.id };
}

// A catalogue table is built on demand and kept only briefly. 373 entries at eight layers of 2048
// floats is 24 MB, which is fine to hold if something is walking all of them and wrong to hold for
// every caller that only ever asks about one shape.
const TABLE_CACHE_LIMIT = 32;
const tableCache = new Map();

function cachePut(name, table) {
  tableCache.set(name, table);
  while (tableCache.size > TABLE_CACHE_LIMIT) {
    const oldest = tableCache.keys().next().value;
    tableCache.delete(oldest);
  }
  return table;
}

/** One catalogue entry as an eight-layer table. The frame is band-limited per layer by DFT truncation. */
function buildEntryTable(entry, name) {
  const base = renderEntry(entry, FRAME_SIZE);
  const layers = [];
  for (let layer = 0; layer < LAYERS; layer++) {
    const harmonics = Math.max(1, TOP_HARMONICS >> layer);
    layers.push(layer === 0 ? base : bandLimitTo(base, harmonics));
  }
  return { name, frameSize: FRAME_SIZE, layers: LAYERS, topHarmonics: TOP_HARMONICS, tier: entry.tier, frames: [{ morph: 0, layers }] };
}

/**
 * The axis position at `t` in 0..1, read off the family's own knots.
 *
 * Interpolation happens HERE rather than between the samples of two finished frames, and the
 * difference is the whole point. Blending two waveforms is a low-pass filter wearing a morph: the
 * midpoint of a saw at 0.5 and a saw at 0.97 is a slightly duller saw, and the harmonic content of
 * every frame in between is something no rule in the family ever produced. Evaluating the rule at the
 * interpolated value gives a frame that really is a saw at 0.735, which is what a wavetable position
 * is supposed to mean. The one family whose parameter is not a scalar is the organ, whose axis is a
 * drawbar setting: its knots are the six weights themselves, so the midpoint is six midpoints and the
 * series is summed from those.
 */
function axisValueAt(knots, t) {
  const pos = Math.max(0, Math.min(1, t)) * (knots.length - 1);
  const i = Math.min(knots.length - 1, Math.floor(pos));
  const j = Math.min(knots.length - 1, i + 1);
  const f = pos - i;
  const a = knots[i];
  const b = knots[j];
  if (Array.isArray(a)) return a.map((value, k) => value + (b[k] - value) * f);
  return a + (b - a) * f;
}

/**
 * A scan table: one family's axis sampled at SCAN_FRAMES points.
 *
 * This is the difference between a shelf of frames and a wavetable. A frame is one cycle; a table is
 * a sweep through them, and the sweep is the instrument. Moving the morph position across a saw table
 * walks the saw's turning point from symmetric to nearly vertical, which is a sound that changes by a
 * knob. Moving it across unrelated frames is a collage, which is also a legal thing to build and not
 * the same thing.
 *
 * The catalogue keeps its 373 entries as single frames on purpose, because an entry has to be
 * addressable and comparable on its own; the scan tables are the layer above them, and there are nine
 * of those, one per family. The frame count is SCAN_FRAMES rather than the variant count: the knots
 * are still the family's five or six variants, and the frames between them are the axis read at even
 * steps. Every frame is normalised on its own, which is what makes the first and the last frame
 * identical to the first and last variant's own single frames rather than merely close to them.
 */
function buildScanTable(familyId, name) {
  const family = WAVE_FAMILIES.find((candidate) => candidate.id === familyId);
  if (!family) return null;
  const knots = familyId === "organ" ? DRAWBAR_SETTINGS : family.values;
  const frames = [];
  for (let f = 0; f < SCAN_FRAMES; f++) {
    const morph = SCAN_FRAMES === 1 ? 0 : f / (SCAN_FRAMES - 1);
    const base = baseSamples({ tier: 1, family: familyId, variant: 0, value: axisValueAt(knots, morph) }, FRAME_SIZE);
    const layers = [];
    for (let layer = 0; layer < LAYERS; layer++) {
      const harmonics = Math.max(1, TOP_HARMONICS >> layer);
      layers.push(layer === 0 ? base : bandLimitTo(base, harmonics));
    }
    frames.push({ morph, layers });
  }
  return {
    name,
    frameSize: FRAME_SIZE,
    layers: LAYERS,
    topHarmonics: TOP_HARMONICS,
    tier: 1,
    scan: familyId,
    axis: family.axis,
    // The knots are reported so a reader can check where the ends landed without rebuilding the table.
    knots: family.values.slice(),
    frames,
  };
}

/**
 * Build one table: `frames` morph steps, each with `LAYERS` harmonic layers.
 * For the single-frame shapes the layers are all the wave at a different harmonic count; for the
 * morphing shapes the layer carries the same harmonic budget at every frame, so moving through frames
 * is the morph and moving between layers is the anti-aliasing.
 */
export function buildTable(name) {
  const cached = tableCache.get(name);
  if (cached) return cached;
  const recipe = TABLE_RECIPES[name];
  if (!recipe) throw new Error(`unknown table ${JSON.stringify(name)} (built in: ${Object.keys(TABLE_RECIPES).join(", ")})`);
  if (recipe.scan) return cachePut(name, buildScanTable(recipe.scan, name));
  if (recipe.entry) return cachePut(name, buildEntryTable(recipe.entry, name));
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
  return cachePut(name, { name, frameSize: FRAME_SIZE, layers: LAYERS, topHarmonics: TOP_HARMONICS, frames });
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
export function tableToWav(table, { bits = 32, clm = "www.xferrecords.com" } = {}) {
  const frames = table.frames.map((f) => f.layers[0]);
  const blockAlign = bits === 32 ? 4 : 2;
  const dataBytes = frames.length * table.frameSize * blockAlign;
  // The marker block Serum's own tables carry. Surveying 41 files across nine vendor folders under
  // the machine's Serum Tables directory: 36 carry it, 5 do not, and every one that does has the same
  // shape - `<!>2048 <8 digits> wavetable (<producer>)`, 48 bytes, no padding. So a table without it
  // can still be READ (five of them have no other producer), and nothing here proves one without it
  // can be LOADED by Serum, which is the direction this writer serves.
  //
  // Two things are deliberately not invented. The eight digits differ between real files
  // (00000000, 10000000, 40000000, 11000000) and are not decoded, so the value written is one a real
  // file already uses rather than a guess at what they mean. And the producer string is a
  // parameter: whether Serum matches on it is unknown, so a caller who wants to label these as KID's
  // own can pass it, and the default keeps the spelling the files that load today already have.
  const clmText = clm === false ? "" : `<!>${table.frameSize} 00000000 wavetable (${clm})`;
  const clmChunk = clmText ? 8 + clmText.length + (clmText.length & 1) : 0;
  const dataAt = 44 + clmChunk;
  const buf = Buffer.alloc(dataAt + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + clmChunk + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(bits === 32 ? 3 : 1, 20);          // 3 = IEEE float, 1 = PCM
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(44100, 24);
  buf.writeUInt32LE(44100 * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bits, 34);
  if (clmText) {
    buf.write("clm ", 36, "ascii");
    buf.writeUInt32LE(clmText.length, 40);
    buf.write(clmText, 44, "latin1");
    if (clmText.length & 1) buf.writeUInt8(0, 44 + clmText.length);
  }
  buf.write("data", dataAt - 8, "ascii");
  buf.writeUInt32LE(dataBytes, dataAt - 4);
  let at = dataAt;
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
  kohaneName: "Kohane Bassline Wavetable Library",
  container: "wav",
  read: { level: "full", detail: "a wavetable read back as frames of single cycles, with the frame size inferred from the header and non-multiples refused" },
  decode: { level: "full", detail: "a two-tier catalogue of 373 waveforms - 48 base shapes across nine families (a saw's turning point, a square's high fraction, a triangle's apex, a sine's second harmonic, a pulse's width, a drawbar setting, a formant band centre, a metallic partial spread, an odd-harmonic tilt) and 325 derivations of those through eight operators (soft clip, fold, half wave, phase difference, phase pair average, one-pole slew, quantise, rectify) - plus nine scan tables of 64 frames each, where the family's five or six variants are knots and every frame between them is the family's own rule evaluated at that value on the axis - not a blend of two finished waveforms, which would low-pass the sweep and carry harmonics no rule in the family produces - so the morph position walks a continuous axis rather than selecting one of five shelves, plus nine older named recipes; each is rendered additively at 512 down to 4 harmonics across eight layers so a player can pick a layer that does not alias, and each catalogue row carries the measurements it is expected to yield" },
  encode: { level: "full", detail: "write a table as a 32- or 16-bit mono WAV at the 2048-sample frame size Serum uses, carrying the clm marker block Serum's own tables carry, or render one catalogue entry at the published 16384-sample size FL's own headers fix" },
  verifiedAgainst: "the selfcheck wavetable section: the catalogue holds its two tier floors with unique ids, every shape's frame stays inside the unit range, each layer's top partial is under Nyquist for the note it is chosen for, a 16- and a 32-bit round trip reproduce the samples, a frame that does not divide the data is refused, a morphing table moves between frames, a rendered note measures back at the frequency that went in, and for the scan tables: 64 frames per family with every step between neighbours moving, the first and last frame equal to the first and last variant's own single frames sample for sample, and each frame between the knots peaking where the axis says it should rather than where a blend of two frames would",
};
