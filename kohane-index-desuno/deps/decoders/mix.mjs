// Kohane's mixer: gain, pan and bus routing over rendered stems - the "混" of the KPB.
//
// The split mirrors how the work is actually done: each stem (one track of the score) is rendered
// independently - in the worker pool, on its own core - and only the sum is linear work in one
// place. A track's gain and pan are applied per stem, the routed sums are gathered per bus, the
// bus effect chains run over the gathered sum, and the master gain closes the chain. Everything a
// .kbm declares beyond gain/pan is refused at render time instead of being silently ignored: the
// exported audio must equal the mix document, so a mix that names an effect this build cannot
// execute does not render at all.
//
// pan is equal-power: p in -1..1, 0 dead centre; -1 puts the stem fully left, +1 fully right.
//
// Effects live on buses and on the master, never on a track: a send bus exists so that one tail is
// paid once by everything that shares it. That is also why the tail length is part of the render -
// a reverb on a bus makes the output longer than the longest stem, and truncating that tail would
// be a quiet lie about what the document says.
//
// Effect parameters are stored normalised 0..1 against the ranges declared in param.mjs, so an
// automation curve keeps its shape when a range widens. A parameter name that is not declared, or
// a value outside 0..1, is refused rather than ignored.

import { EFFECT_PARAMS, fromNormalised, toNormalised } from "./param.mjs";

export function panCoeffs(pan) {
  const p = Math.max(-1, Math.min(1, Number.isFinite(pan) ? pan : 0));
  return { panL: Math.cos((p + 1) * Math.PI / 4), panR: Math.sin((p + 1) * Math.PI / 4) };
}

/** The effects this build executes. gain and pan are track fields rather than effects; reverb and
 *  delay are the two send-bus effects whose parameters are declared in param.mjs. */
const EFFECTS = new Map();
/** The kinds this build executes. Kept as a Set because that is what assertRenderable asks first, and
 *  it is filled by defineEffect rather than written out here. */
export const implementedEffectKinds = new Set();

/**
 * Register an effect: the parameter model, the tail it adds, and the function that renders it.
 *
 * An effect used to be a kind string and three separate switches on it - one in the parameter
 * resolver, one in the tail calculation, one in the render loop - so adding one was an edit in three
 * places plus a name in a Set. It is one entry now, and that is the shape a plugin has to have here:
 * a capability that arrives from outside, whether compiled out of another instrument or declared in a
 * document, has to land in one place rather than be threaded through three.
 *
 * `params` is the declared parameter list from param.mjs, `tail(physical)` returns the seconds the
 * effect adds beyond its input, and `apply(l, r, len, physical, sampleRate, outLen)` returns
 * `{ l, r, frames }` for a buffer already sized to `outLen`.
 */
export function defineEffect(kind, spec) {
  const name = String(kind || "");
  if (!name) throw new Error("an effect needs a kind name");
  if (EFFECTS.has(name)) throw new Error(`effect "${name}" is already registered`);
  if (!spec || typeof spec.apply !== "function") throw new Error(`effect "${name}" needs an apply function`);
  if (!Array.isArray(spec.params)) throw new Error(`effect "${name}" needs a declared parameter list`);
  if (typeof spec.tail !== "function") throw new Error(`effect "${name}" needs a tail function`);
  EFFECTS.set(name, { ...spec, kind: name });
  implementedEffectKinds.add(name);
  return name;
}

/** The entry for one kind, or a sentence that names what is registered instead. */
function specOf(kind) {
  const name = String(kind);
  const spec = EFFECTS.get(name);
  if (!spec) {
    const known = [...EFFECTS.keys()];
    throw new Error(`effect "${name}" is not registered (registered: ${known.join(", ") || "none"})`);
  }
  return spec;
}

/** Freeverb's comb and allpass lengths at 44.1 kHz, and the stereo spread applied to the right
 *  channel. Other sample rates scale them and round; the round is the only inexact step. */
const REVERB_COMBS = [1116, 1188, 1277, 1356];
const REVERB_ALLPASSES = [556, 441];
const REVERB_SPREAD = 23;
/** Freeverb maps roomSize onto comb feedback as 0.7 + 0.28 * roomSize.
 *
 *  The comb sum is scaled by sqrt((1 - feedback^2) / nCombs), which is the reciprocal of each comb's
 *  impulse-response energy: one unit of input energy comes out as one unit of reverb energy at every
 *  roomSize. That is the choice worth stating, because the two alternatives both fail. Freeverb's
 *  fixed 0.015 input gain leaves the wet level tracking roomSize (3.7x between the ends of the
 *  range), so the tail knob also secretly moves the loudness. Normalising to DC gain instead
 *  (1 - feedback) makes the early response collapse by 13.6x as roomSize rises - the steady state
 *  is right and the first 20 ms is gone.
 *
 *  Energy normalisation leaves one artefact: DC accumulates as 1 / (1 - feedback) before the
 *  scaling, so a held note piles up 200x at the top of the range. Music has almost no DC, but a
 *  metric offset does, so the reverb input runs through a DC blocker first. */
const REVERB_FEEDBACK_BASE = 0.7;
const REVERB_FEEDBACK_RANGE = 0.28;
/** DC blocker corner, in Hz. One pole, so the slope is gentle and the audible band is untouched. */
const REVERB_DC_BLOCK_HZ = 20;
/** Freeverb's damping is scaled by 0.4 inside each comb's one-pole lowpass. */
const REVERB_DAMPING_SCALE = 0.4;
/** Allpass coefficient. 0.5 is the usual choice: short enough to blur, long enough to be heard. */
const REVERB_ALLPASS_G = 0.5;
/** The reverb's tail is not a separate mapping: it is the time the comb feedback actually needs to
 *  fall 60 dB, at the longest comb the network has. One comb repeats every D samples and loses
 *  `feedback` per repeat, so the tail is log(0.001)/log(feedback) repeats times D/44100 seconds -
 *  and D/44100 is sample-rate independent, because D scales with the rate. Deriving it this way is
 *  what keeps the tail from being truncated: a fixed "0.15 + 6 * roomSize" mapping claimed 6.15 s at
 *  the top of the range while the combs needed 8.7 s, and the energy check saw the missing 3.6x. */
const REVERB_LONGEST_COMB = Math.max(...REVERB_COMBS) + REVERB_SPREAD;
const REVERB_LONGEST_COMB_SECONDS = REVERB_LONGEST_COMB / 44100;
/** A tail longer than this is not music, and the buffer allocation is real. */
const MAX_TAIL_SECONDS = 60;

/** A resolved physical value is snapped to this grid. The parameter mapping goes through pow(), and
 *  V8's Math.pow and the Rust mirror's powf agree to within an ulp rather than bit for bit. A
 *  nanosecond of delay time and a billionth of a room size are far below anything audible, so
 *  snapping the result here is what lets the two sides render the same samples; the grid is the
 *  same constant on both sides, which is the part that has to match, not the pow(). */
const PARAM_QUANTUM = 1e9;

function snapQuantum(v) {
  return Math.round(v * PARAM_QUANTUM) / PARAM_QUANTUM;
}

/** Resolve an effect's stored normalised parameters into physical values. Throws on a name the
 *  parameter model does not declare, and on a stored value outside 0..1. */
export function resolveEffectParams(fx) {
  const kind = String((fx && fx.kind) || "?");
  const { params: specs } = specOf(kind);
  const stored = fx && fx.params && typeof fx.params === "object" ? fx.params : {};
  const known = specs.map((s) => s.id);
  for (const key of Object.keys(stored)) {
    if (!known.includes(key)) {
      throw new Error(`effect "${kind}" has no parameter "${key}" (declared: ${known.join(", ")})`);
    }
  }
  const out = {};
  for (const spec of specs) {
    if (stored[spec.id] === undefined) {
      out[spec.id] = spec.default;
      continue;
    }
    const n = stored[spec.id];
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      throw new Error(`effect "${kind}" parameter "${spec.id}" is ${JSON.stringify(n)}, outside 0..1 - parameters are stored normalised, so a physical value would be read as a curve position`);
    }
    out[spec.id] = snapQuantum(fromNormalised(n, spec));
  }
  return out;
}

/** How many times a gain has to multiply itself before it is below -60 dB. A loop of multiplies
 *  rather than log(0.001)/log(g): the multiply is exact on both sides, the quotient is not, and an
 *  ulp in the tail length is a whole extra frame of output in the Rust mirror. */
function repeatsTo60db(g) {
  if (!(g > 0 && g < 1)) return 0;
  let a = 1;
  let n = 0;
  while (a >= 0.001 && n < 1000000) {
    a *= g;
    n += 1;
  }
  return n;
}

/** How many seconds of output an effect adds beyond its input. */
export function effectTailSeconds(fx) {
  const p = resolveEffectParams(fx);
  return specOf((fx && fx.kind) || "?").tail(p);
}

/** A delay's tail: its time, repeated until the feedback falls below -60 dB. */
function delayTail(p) {
  const timeSec = p.time / 1000;
  const repeats = repeatsTo60db(p.feedback);
  return repeats === 0 ? timeSec : Math.min(MAX_TAIL_SECONDS, timeSec * repeats);
}

/** A reverb's tail: the pre-delay plus the decay of the longest comb. */
function reverbTail(p) {
  const feedback = REVERB_FEEDBACK_BASE + REVERB_FEEDBACK_RANGE * p.roomSize;
  const decay = repeatsTo60db(feedback) * REVERB_LONGEST_COMB_SECONDS;
  return Math.min(MAX_TAIL_SECONDS, p.preDelay / 1000 + decay);
}

/** Seconds of tail a chain adds: each effect extends what the previous one handed it. */
export function chainTailSeconds(effects) {
  let t = 0;
  for (const fx of effects || []) t += effectTailSeconds(fx);
  return t;
}

/**
 * The effects one holder runs: its named chain first, then its own inline list.
 *
 * A chain is a named list of the same effect objects an inline list holds, so naming one lets a
 * bus reuse a description instead of copying it. Expanding here rather than in the container is
 * what keeps a .kbm a record of what was written: readKbm hands back the chain table and the
 * reference, and what a reference means is a render's business. The order is stated rather than
 * implied - the chain runs, then whatever the holder adds of its own.
 */
export function effectsFor(mix, holder, label = "a holder") {
  const inline = holder && Array.isArray(holder.effects) ? holder.effects : [];
  const name = holder && typeof holder.chain === "string" && holder.chain ? holder.chain : null;
  if (!name) return inline;
  const chains = mix && mix.chains && typeof mix.chains === "object" && !Array.isArray(mix.chains) ? mix.chains : {};
  const list = chains[name];
  if (!Array.isArray(list)) {
    throw new Error(`${label} names chain "${name}", which this mix does not declare`);
  }
  return [...list, ...inline];
}

/** Throw unless every declared effect is one this build executes, with parameters it can read, in a
 *  place it can execute them. A track may not carry an effect even when the kind is executable: the
 *  mixer runs chains on buses and on the master, and letting a track pass here would export audio
 *  that silently differs from the document - which is the one thing this module promises not to do. */
export function assertRenderable(mix) {
  const walk = (label, holder, effectsAllowed) => {
    const effects = effectsFor(mix, holder, label);
    for (const fx of effects) {
      const kind = String((fx && fx.kind) || "?");
      if (!implementedEffectKinds.has(kind)) {
        throw new Error(`${label} declares effect "${kind}"${fx && fx.note ? ` (${fx.note})` : ""}, which this build does not execute - refusing rather than rendering something the mix does not say`);
      }
      if (!effectsAllowed) {
        throw new Error(`${label} declares effect "${kind}", and effects run on buses and the master only - a per-track effect pays one tail for every track that carries it, which is the cost the send bus exists to avoid`);
      }
      try {
        resolveEffectParams(fx);
      } catch (e) {
        throw new Error(`${label} declares effect "${kind}": ${(e && e.message) || e}`);
      }
    }
  };
  for (const t of mix.tracks || []) walk(`track "${t.name}"`, t, false);
  for (const b of mix.buses || []) walk(`bus "${b.name}"`, b, true);
  walk("master", mix.master, true);
}

/**
 * Apply one effect to a stereo buffer, returning a buffer that is as long or longer.
 * Every intermediate that is stored goes through a Float32Array exactly once, so the Rust mirror
 * reproduces the same rounding by widening to f64 for the arithmetic and narrowing on store.
 */
function applyEffect(l, r, len, fx, sampleRate) {
  const spec = specOf(fx.kind);
  const p = resolveEffectParams(fx);
  const outLen = len + Math.ceil(spec.tail(p) * sampleRate);
  return spec.apply(l, r, len, p, sampleRate, outLen);
}

/** A delay: a feedback line with a fractional tap, mixed against the dry signal. */
function applyDelay(l, r, len, p, sampleRate, outLen) {
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);
    const delayFrames = (p.time / 1000) * sampleRate;
    const whole = Math.floor(delayFrames);
    const frac = delayFrames - whole;
    const bufLen = Math.max(1, whole + 2);
    const lineL = new Float32Array(bufLen);
    const lineR = new Float32Array(bufLen);
    const feedback = p.feedback;
    const mix = p.mix;
    const dry = 1 - mix;
    let idx = 0;
    for (let i = 0; i < outLen; i++) {
      const i0 = ((idx - whole) % bufLen + bufLen) % bufLen;
      const i1 = ((i0 - 1) % bufLen + bufLen) % bufLen;
      const tapL = lineL[i0] * (1 - frac) + lineL[i1] * frac;
      const tapR = lineR[i0] * (1 - frac) + lineR[i1] * frac;
      const inL = i < len ? l[i] : 0;
      const inR = i < len ? r[i] : 0;
      lineL[idx] = inL + tapL * feedback;
      lineR[idx] = inR + tapR * feedback;
      outL[i] = i < len ? inL * dry + tapL * mix : tapL * mix;
      outR[i] = i < len ? inR * dry + tapR * mix : tapR * mix;
      idx = idx + 1;
      if (idx >= bufLen) idx = 0;
    }
    return { l: outL, r: outR, frames: outLen };
}

/** Reverb: Freeverb's four parallel damped combs into two series allpasses, per channel, with the
 *  right channel's delay lengths offset by the stereo spread. */
function applyReverb(l, r, len, p, sampleRate, outLen) {
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);
  const scale = sampleRate / 44100;
  const feedback = REVERB_FEEDBACK_BASE + REVERB_FEEDBACK_RANGE * p.roomSize;
  const combNorm = Math.sqrt((1 - feedback * feedback) / REVERB_COMBS.length);
  const damp = p.damping * REVERB_DAMPING_SCALE;
  const preDelayFrames = Math.round((p.preDelay / 1000) * sampleRate);
  const wet1 = p.width / 2 + 0.5;
  const wet2 = (1 - p.width) / 2;
  const mix = p.mix;
  const dry = 1 - mix;
  const dcCoef = Math.max(0, 1 - (2 * Math.PI * REVERB_DC_BLOCK_HZ) / sampleRate);
  let dcIn = 0;
  let dcOut = 0;

  const comb = (base, spread) => ({
    buf: new Float32Array(Math.max(1, Math.round((base + spread) * scale))),
    idx: 0,
    store: 0,
  });
  const allpass = (base, spread) => ({
    buf: new Float32Array(Math.max(1, Math.round((base + spread) * scale))),
    idx: 0,
  });
  const combsL = REVERB_COMBS.map((b) => comb(b, 0));
  const combsR = REVERB_COMBS.map((b) => comb(b, REVERB_SPREAD));
  const apsL = REVERB_ALLPASSES.map((b) => allpass(b, 0));
  const apsR = REVERB_ALLPASSES.map((b) => allpass(b, REVERB_SPREAD));

  for (let i = 0; i < outLen; i++) {
    // pre-delay is the wet path only: it delays the reverb, not the dry signal it is mixed against.
    const src = i - preDelayFrames;
    const wetInL = src >= 0 && src < len ? l[src] : 0;
    const wetInR = src >= 0 && src < len ? r[src] : 0;
    const dryL = i < len ? l[i] : 0;
    const dryR = i < len ? r[i] : 0;
    const mono = (wetInL + wetInR) * 0.5;
    const blocked = mono - dcIn + dcCoef * dcOut;
    dcIn = mono;
    dcOut = blocked;
    const feed = blocked;
    let wetL = 0;
    let wetR = 0;
    for (let c = 0; c < REVERB_COMBS.length; c++) {
      const cl = combsL[c];
      const cr = combsR[c];
      const outl = cl.buf[cl.idx];
      const outr = cr.buf[cr.idx];
      cl.store = outl * (1 - damp) + cl.store * damp;
      cr.store = outr * (1 - damp) + cr.store * damp;
      cl.buf[cl.idx] = feed + cl.store * feedback;
      cr.buf[cr.idx] = feed + cr.store * feedback;
      cl.idx = cl.idx + 1 >= cl.buf.length ? 0 : cl.idx + 1;
      cr.idx = cr.idx + 1 >= cr.buf.length ? 0 : cr.idx + 1;
      wetL += outl;
      wetR += outr;
    }
    wetL *= combNorm;
    wetR *= combNorm;
    for (let a = 0; a < REVERB_ALLPASSES.length; a++) {
      const al = apsL[a];
      const ar = apsR[a];
      const bufl = al.buf[al.idx];
      const bufr = ar.buf[ar.idx];
      // A true allpass: y = bufout - g * x; buf = x + g * bufout. Freeverb writes g on the way in
      // and 1 on the way out, which is only an approximation and does not conserve energy - it
      // measured 3.5x of extra gain here, which is why the energy check caught it.
      al.buf[al.idx] = wetL + REVERB_ALLPASS_G * bufl;
      ar.buf[ar.idx] = wetR + REVERB_ALLPASS_G * bufr;
      al.idx = al.idx + 1 >= al.buf.length ? 0 : al.idx + 1;
      ar.idx = ar.idx + 1 >= ar.buf.length ? 0 : ar.idx + 1;
      wetL = bufl - REVERB_ALLPASS_G * wetL;
      wetR = bufr - REVERB_ALLPASS_G * wetR;
    }
    const wetOutL = wetL * wet1 + wetR * wet2;
    const wetOutR = wetR * wet1 + wetL * wet2;
    outL[i] = dryL * dry + wetOutL * mix;
    outR[i] = dryR * dry + wetOutR * mix;
  }
  return { l: outL, r: outR, frames: outLen };
}

/**
 * RBJ's cookbook coefficients for one band, normalised so a0 is 1.
 *
 * Two shelves and a bell, because those are the three shapes a static mix needs and nothing else is
 * worth the state: a low shelf that gets a pad out of the kick's way, a bell narrow enough to notch
 * one part without touching its neighbours, and a high shelf for the top.
 *
 * The shelf slope is fixed at S = 1, which collapses `alpha` to sin(w0)/2 * sqrt(2). A shelf is not
 * where the precision lives; the bell's Q is.
 */
function eqCoeffs(type, f0, gainDb, q, sampleRate) {
  // Above Nyquist the mapping has no meaning, and cos/sin of pi are exact enough that the clamp is
  // cheaper than a NaN reaching the state variables.
  const nyquist = sampleRate * 0.49;
  const f = Math.min(Math.max(1, f0), nyquist);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cosw = Math.cos(w0);
  const sinw = Math.sin(w0);
  const A = Math.pow(10, gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === "bell") {
    const alpha = sinw / (2 * Math.max(0.05, q));
    b0 = 1 + alpha * A;
    b1 = -2 * cosw;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosw;
    a2 = 1 - alpha / A;
  } else {
    const alpha = (sinw / 2) * Math.SQRT2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    if (type === "lowshelf") {
      b0 = A * ((A + 1) - (A - 1) * cosw + twoSqrtAAlpha);
      b1 = 2 * A * ((A - 1) - (A + 1) * cosw);
      b2 = A * ((A + 1) - (A - 1) * cosw - twoSqrtAAlpha);
      a0 = (A + 1) + (A - 1) * cosw + twoSqrtAAlpha;
      a1 = -2 * ((A - 1) + (A + 1) * cosw);
      a2 = (A + 1) + (A - 1) * cosw - twoSqrtAAlpha;
    } else {
      b0 = A * ((A + 1) + (A - 1) * cosw + twoSqrtAAlpha);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosw);
      b2 = A * ((A + 1) + (A - 1) * cosw - twoSqrtAAlpha);
      a0 = (A + 1) - (A - 1) * cosw + twoSqrtAAlpha;
      a1 = 2 * ((A - 1) - (A + 1) * cosw);
      a2 = (A + 1) - (A - 1) * cosw - twoSqrtAAlpha;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** One biquad over one channel. The state is per channel even when the coefficients are shared,
 *  because the two channels carry different signals. */
function runBiquad(x, c) {
  const y = new Float32Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1;
    x1 = xi;
    y2 = y1;
    y1 = yi;
    y[i] = yi;
  }
  return y;
}

/** A three-band EQ: low shelf, bell, high shelf, in that order. A band set to 0 dB is skipped rather
 *  than run, so an EQ used as "only a high cut" costs one biquad and not three. */
function applyEq(l, r, len, p, sampleRate, outLen) {
  const stages = [];
  if (p.lowGain !== 0) stages.push(eqCoeffs("lowshelf", p.lowFreq, p.lowGain, 1, sampleRate));
  if (p.midGain !== 0) stages.push(eqCoeffs("bell", p.midFreq, p.midGain, p.midQ, sampleRate));
  if (p.highGain !== 0) stages.push(eqCoeffs("highshelf", p.highFreq, p.highGain, 1, sampleRate));
  let curL = l;
  let curR = r;
  for (const c of stages) {
    curL = runBiquad(curL, c);
    curR = runBiquad(curR, c);
  }
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);
  outL.set(curL.subarray(0, Math.min(curL.length, outLen)));
  outR.set(curR.subarray(0, Math.min(curR.length, outLen)));
  return { l: outL, r: outR, frames: outLen };
}

/** An EQ adds no output: it changes what is already there. */
function eqTail() {
  return 0;
}

/** A compressor adds no output either. It changes gain over time; it does not store energy. */
function compressorTail() {
  return 0;
}

/**
 * A stereo-linked peak compressor.
 *
 * Stereo-linked because this piece is almost one centred signal: compressing the two channels apart
 * would pull the image toward whichever side happened to be louder at that instant, which is a
 * stereo change nobody asked a master compressor for.
 *
 * The detector is a one-pole follower on the absolute peak, with separate attack and release
 * coefficients. Both arrive as milliseconds and become per-sample coefficients here through
 * exp(-1/(t*sr)), the standard one-pole form, written out rather than pulled from a library so the
 * Rust mirror can reproduce the same arithmetic step for step.
 *
 * The gain is computed from the envelope rather than from the instantaneous peak, which is what makes
 * attack and release mean anything: an instant detector would click on every new peak.
 */
function applyCompressor(l, r, len, p, sampleRate, outLen) {
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);
  const threshold = Math.pow(10, p.threshold / 20);
  // ratio 1 puts slope at 0, which is the branch that must pass the signal through untouched.
  const slope = 1 / p.ratio - 1;
  const makeup = Math.pow(10, p.makeup / 20);
  const atkCoef = Math.exp(-1 / ((Math.max(0.01, p.attack) / 1000) * sampleRate));
  const relCoef = Math.exp(-1 / ((Math.max(1, p.release) / 1000) * sampleRate));
  let env = 0;
  for (let i = 0; i < outLen; i++) {
    const inL = i < len ? l[i] : 0;
    const inR = i < len ? r[i] : 0;
    const peak = Math.max(Math.abs(inL), Math.abs(inR));
    const coef = peak > env ? atkCoef : relCoef;
    env = coef * env + (1 - coef) * peak;
    let gain = 1;
    if (env > threshold && env > 0) gain = Math.pow(env / threshold, slope);
    outL[i] = inL * gain * makeup;
    outR[i] = inR * gain * makeup;
  }
  return { l: outL, r: outR, frames: outLen };
}

/** A width stage adds no output either: it changes the relation between two channels, not their sum. */
function imagerTail() {
  return 0;
}

/**
 * A mid/side width stage with the low end folded to mono.
 *
 * The side is taken apart by frequency rather than scaled whole. Subtracting a one-pole lowpass of
 * the side from the side itself leaves a one-pole highpass at the same corner, so the crossover is
 * the subtraction and needs no second filter and no second state. One pole is enough because the
 * requirement is that the low side goes away, not that it goes away with a particular slope, and the
 * corner sits far below anything the ear locates in the image.
 *
 * Width 1 is the identity above the corner, and below it the stage still removes the side. A
 * document that names no imager and one that names width 1 therefore differ by exactly the low side
 * the crossover drops - which is the intended behaviour rather than a rounding difference, because
 * that side is the part a mono fold would throw away anyway.
 */
function applyImager(l, r, len, p, sampleRate, outLen) {
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);
  const width = p.width;
  // The one-pole coefficient is written the same way the compressor writes its own, so the Rust
  // mirror reproduces the same arithmetic step for step instead of an approximation of it.
  const coef = p.bassMonoHz > 0 ? 1 - Math.exp((-2 * Math.PI * p.bassMonoHz) / sampleRate) : 0;
  let lowSide = 0;
  for (let i = 0; i < outLen; i++) {
    const inL = i < len ? l[i] : 0;
    const inR = i < len ? r[i] : 0;
    const mid = (inL + inR) * 0.5;
    const side = (inL - inR) * 0.5;
    let shaped = side;
    if (coef > 0) {
      lowSide += coef * (side - lowSide);
      shaped = side - lowSide;
    }
    shaped *= width;
    outL[i] = mid + shaped;
    outR[i] = mid - shaped;
  }
  return { l: outL, r: outR, frames: outLen };
}

// The effects this build ships. Registering them here rather than switching on their names is what
// makes a third one an entry rather than an edit in three places.
defineEffect("delay", { params: EFFECT_PARAMS.delay, tail: delayTail, apply: applyDelay });
defineEffect("reverb", { params: EFFECT_PARAMS.reverb, tail: reverbTail, apply: applyReverb });
defineEffect("eq", { params: EFFECT_PARAMS.eq, tail: eqTail, apply: applyEq });
defineEffect("compressor", { params: EFFECT_PARAMS.compressor, tail: compressorTail, apply: applyCompressor });
defineEffect("imager", { params: EFFECT_PARAMS.imager, tail: imagerTail, apply: applyImager });

/** Run a declared chain over a stereo buffer, in document order. */
function applyChain(l, r, len, effects, sampleRate) {
  let cur = { l, r, frames: len };
  for (const fx of effects || []) cur = applyEffect(cur.l, cur.r, cur.frames, fx, sampleRate);
  return cur;
}

/**
 * Mix rendered stems into one interleaved stereo buffer.
 *
 * stems: [{ frames, l: Float32Array, r: Float32Array, route }] - route names a bus or "master".
 * mix:   { buses: [{ name, gain, effects }], master: { gain, effects } } - bus gain applied on the
 *        way in, bus effects over the gathered sum, master effects and gain last.
 * Returns { frames, sampleRate, samples: Float32Array (LRLR...) }.
 *
 * The output is longer than the longest stem when an effect declares a tail, and the receipt that
 * callers build reports that length, so a duration mismatch is visible rather than surprising.
 */
export function mixStems(stems, mix, options = {}) {
  // Every public entry point reaches this one, so the check that a mix is renderable belongs here
  // rather than only at the tool: a caller that comes straight to the engine - a build script, a
  // test - gets the same refusal instead of a render that silently drops an effect it cannot run.
  // The tool still checks before it renders stems, because failing before minutes of work is worth
  // more than failing after it; the check itself is cheap and idempotent.
  assertRenderable(mix);
  const sampleRate = Number(options.sampleRate) || 44100;
  const stemFrames = stems.reduce((m, s) => Math.max(m, s.frames || 0), 0);
  const busGain = new Map((mix.buses || []).map((b) => [String(b.name), Number.isFinite(b.gain) ? b.gain : 1]));
  const busEffects = new Map((mix.buses || []).map((b) => [String(b.name), effectsFor(mix, b, `bus "${b.name}"`)]));
  const masterEffects = effectsFor(mix, mix.master, "master");
  const masterGain = mix.master && Number.isFinite(mix.master.gain) ? mix.master.gain : 1;

  let busTail = 0;
  for (const name of busGain.keys()) {
    const t = Math.ceil(chainTailSeconds(busEffects.get(name)) * sampleRate);
    if (t > busTail) busTail = t;
  }
  const frames = stemFrames + busTail + Math.ceil(chainTailSeconds(masterEffects) * sampleRate);

  const outL = new Float32Array(frames);
  const outR = new Float32Array(frames);
  const busL = new Map();
  const busR = new Map();
  for (const name of busGain.keys()) {
    busL.set(name, new Float32Array(stemFrames));
    busR.set(name, new Float32Array(stemFrames));
  }
  for (const s of stems) {
    const n = Math.min(s.frames || 0, stemFrames);
    const route = String(s.route || "master");
    const targetL = route === "master" ? outL : busL.get(route);
    const targetR = route === "master" ? outR : busR.get(route);
    if (!targetL) throw new Error(`track routed to unknown bus "${route}" (declared buses: ${[...busGain.keys()].join(", ") || "none"})`);
    for (let i = 0; i < n; i++) {
      targetL[i] += s.l[i];
      targetR[i] += s.r[i];
    }
  }
  for (const name of busGain.keys()) {
    const g = busGain.get(name);
    const effects = busEffects.get(name);
    const processed = effects.length
      ? applyChain(busL.get(name), busR.get(name), stemFrames, effects, sampleRate)
      : { l: busL.get(name), r: busR.get(name), frames: stemFrames };
    const l = processed.l;
    const r = processed.r;
    const touch = Math.min(frames, processed.frames);
    for (let i = 0; i < touch; i++) {
      outL[i] += l[i] * g;
      outR[i] += r[i] * g;
    }
  }
  const master = masterEffects.length
    ? applyChain(outL, outR, frames, masterEffects, sampleRate)
    : { l: outL, r: outR, frames };
  const finL = master.l;
  const finR = master.r;
  const samples = new Float32Array(master.frames * 2);
  for (let i = 0; i < master.frames; i++) {
    samples[i * 2] = finL[i] * masterGain;
    samples[i * 2 + 1] = finR[i] * masterGain;
  }
  return { frames: master.frames, sampleRate, samples, channels: 2 };
}

export const capabilities = {
  id: "mix",
  kohaneName: "Kohane Bassline Mixer",
  container: "kbm",
  read: { level: "full", detail: "the mix document: tracks with gain/pan/route, buses with gain and effect chains, master effects and gain" },
  decode: { level: "full", detail: "renders stems into one interleaved stereo buffer through gain, equal-power pan, bus routing, the bus effect chains and master gain" },
  encode: { level: "full", detail: "writes the .kbm mix document" },
  verifiedAgainst: "the selfcheck kpb mix (stage 4) section: per-track gain matches the analytic signal sample for sample, pan extremes isolate channels, bus routing scales, the sum equals the parts, undeclared effects are refused, an effect declared on a track is refused with the bus-only reason, a declared effect's tail extends the output and reverb and delay agree with the Rust mirror sample for sample, and mix=0 passes the dry signal through bit for bit",
};
