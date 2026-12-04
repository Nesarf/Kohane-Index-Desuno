// Kohane's parameter model. The conventions are taken from JUCE's AudioProcessorParameter and
// NormalisableRange (juce_audio_processors), because they are the shape every host already knows
// how to automate: a parameter is a stable id plus a declared range, and the value that is stored
// and automated is normalised to 0..1 rather than being the physical number.
//
// Storing the normalised value is the decision worth copying. If a reverb's decay is stored as
// "1.8 seconds" and the range later widens to 0..4 s, every automation curve in every existing
// project silently means something else. Stored as 0..1 against a declared range, the curve keeps
// its shape and only the mapping changes - which is what a version hint is for.
//
// What is deliberately not copied: the GUI binding, the AudioProcessorValueTreeState XML writer,
// and the listener plumbing. Those exist to serve a plugin in a host; this module serves a mix
// document, and the document is already the tree.

/** The parameter kinds the mixer and any future effect needs. `meter` is read-only. */
export const KIND = {
  continuous: "continuous",
  discrete: "discrete",
  boolean: "boolean",
  meter: "meter",
};

/**
 * Validate a parameter declaration and fill the defaults.
 *
 * spec: {id, name, unit?, kind?, min?, max?, default?, skew?, interval?, versionHint?}
 *   id        stable string; renaming it orphans every curve that referred to it
 *   name      display name, not the identity
 *   unit      "ms", "Hz", "%", "dB", or "" for a bare ratio
 *   kind      one of KIND; default continuous
 *   min/max   the physical range the value is expressed in
 *   default   physical default, not normalised
 *   skew      >1 gives the low end more travel; 1 is linear; ignored for boolean
 *   interval  0 means continuous; >0 quantises to that step
 *   versionHint  bump when the meaning of the id changes, so old projects can be migrated
 */
export function defineParam(spec) {
  const id = String(spec && spec.id ? spec.id : "");
  if (!id) throw new Error("a parameter needs an id");
  const kind = spec.kind || KIND.continuous;
  if (!Object.values(KIND).includes(kind)) {
    throw new Error(`parameter "${id}" has unknown kind "${kind}" (continuous, discrete, boolean, meter)`);
  }
  const isBoolean = kind === KIND.boolean;
  const min = isBoolean ? 0 : Number.isFinite(spec.min) ? spec.min : 0;
  const max = isBoolean ? 1 : Number.isFinite(spec.max) ? spec.max : 1;
  if (!(max > min)) throw new Error(`parameter "${id}" needs max above min (${min}..${max})`);
  // skew > 1 gives the low end more travel. skewFromMid names the physical value that should land
  // at the middle of the control and derives the factor from it, which is JUCE's
  // symmetricalSkewFactorFromMidPoint. That is the one a dB gain actually wants: the arithmetic
  // midpoint of -60..12 is -24 dB, and nobody expects the centre of a gain knob to be -24.
  let skew = 1;
  if (kind === KIND.continuous) {
    if (Number.isFinite(spec.skewFromMid) && spec.skewFromMid > min && spec.skewFromMid < max) {
      skew = symmetricalSkewFactor(min, max, spec.skewFromMid);
    } else if (Number.isFinite(spec.skew) && spec.skew > 0) {
      skew = spec.skew;
    }
  }
  const interval = kind === KIND.continuous ? 0 : Number.isFinite(spec.interval) && spec.interval > 0 ? spec.interval : isBoolean ? 1 : 0;
  const def = Number.isFinite(spec.default) ? spec.default : min;
  return {
    id,
    name: String(spec.name || id),
    unit: String(spec.unit || ""),
    kind,
    min,
    max,
    default: Math.min(max, Math.max(min, def)),
    skew,
    interval,
    versionHint: Number.isFinite(spec.versionHint) ? Math.round(spec.versionHint) : 1,
  };
}

/** Physical value -> normalised 0..1. The formula is JUCE's NormalisableRange::convertTo0to1. */
export function toNormalised(value, param) {
  const proportion = Math.min(1, Math.max(0, (Number(value) - param.min) / (param.max - param.min)));
  if (!Number.isFinite(proportion)) return 0;
  return param.skew === 1 ? proportion : Math.pow(proportion, param.skew);
}

/** Normalised 0..1 -> physical value. The inverse of toNormalised. */
export function fromNormalised(normalised, param) {
  const n = Math.min(1, Math.max(0, Number(normalised) || 0));
  const proportion = param.skew === 1 ? n : Math.pow(n, 1 / param.skew);
  const raw = param.min + proportion * (param.max - param.min);
  return snapToLegal(raw, param);
}

/** Pull a value onto the parameter's interval, as RangedAudioParameter::getNumSteps implies. */
export function snapToLegal(value, param) {
  if (!param.interval) return value;
  const steps = Math.round((value - param.min) / param.interval);
  return Math.min(param.max, Math.max(param.min, param.min + steps * param.interval));
}

/** How many steps the range quantises into, or 0 for continuous. Mirrors getNumSteps(). */
export function numSteps(param) {
  if (!param.interval) return 0;
  return Math.floor((param.max - param.min) / param.interval) + 1;
}

/** Display text for a normalised value. Mirrors getText(normalisedValue, length). */
export function formatText(normalised, param, digits = 2) {
  if (param.kind === KIND.boolean) return fromNormalised(normalised, param) >= 0.5 ? "On" : "Off";
  const v = fromNormalised(normalised, param);
  const shown = param.interval ? String(Math.round(v / param.interval) * param.interval) : v.toFixed(digits);
  return param.unit ? `${shown} ${param.unit}` : shown;
}

/** Parse a user's text back to normalised. Mirrors getValueForText(). */
export function valueForText(text, param) {
  const raw = String(text).trim().toLowerCase();
  if (param.kind === KIND.boolean) {
    if (["on", "true", "yes", "1"].includes(raw)) return 1;
    if (["off", "false", "no", "0"].includes(raw)) return 0;
    throw new Error(`parameter "${param.id}" cannot read "${text}" as a switch (On or Off)`);
  }
  const cleaned = raw.replace(/[^\d.\-+eE]/g, "");
  const v = Number(cleaned);
  if (!Number.isFinite(v) || cleaned === "") throw new Error(`parameter "${param.id}" cannot read "${text}" as a number`);
  return toNormalised(v, param);
}

/**
 * The skew factor that puts `centre` at the middle of the 0..1 control.
 * JUCE: NormalisableRange<ValueType>::symmetricalSkewFactorFromMidPoint.
 */
export function symmetricalSkewFactor(min, max, centre) {
  const proportion = (centre - min) / (max - min);
  if (!(proportion > 0 && proportion < 1)) return 1;
  return Math.log(0.5) / Math.log(proportion);
}

/** The set of parameters a reverb and a delay need, as the first real users of this model. */
export const EFFECT_PARAMS = {
  reverb: [
    defineParam({ id: "roomSize", name: "Room size", min: 0, max: 1, default: 0.5 }),
    defineParam({ id: "damping", name: "Damping", min: 0, max: 1, default: 0.5 }),
    defineParam({ id: "width", name: "Width", min: 0, max: 1, default: 1 }),
    defineParam({ id: "preDelay", name: "Pre-delay", unit: "ms", min: 0, max: 250, default: 20, skew: 1 }),
    defineParam({ id: "mix", name: "Mix", unit: "%", min: 0, max: 1, default: 0.3 }),
  ],
  delay: [
    defineParam({ id: "time", name: "Time", unit: "ms", min: 1, max: 2000, default: 250, skewFromMid: 200 }),
    defineParam({ id: "feedback", name: "Feedback", unit: "%", min: 0, max: 0.95, default: 0.35 }),
    defineParam({ id: "mix", name: "Mix", unit: "%", min: 0, max: 1, default: 0.25 }),
  ],
  // Three bands, each with its own gain rather than one global tilt: a mix problem is usually
  // "this one region is wrong on this one bus", and a tilt moves every band to fix one.
  //
  // `midQ` is here because the reference projects' most common single plugin is an EQ (390 instances
  // of Pro-Q 3 across nine flps, more than their 436 channels) and the move they use it for most is a
  // narrow cut - a notch where two parts collide. A wide bell cannot do that: at Q 1 the cut reaches
  // an octave either side and takes the wanted sound with it.
  eq: [
    defineParam({ id: "lowFreq", name: "Low freq", unit: "Hz", min: 20, max: 800, default: 120, skew: 0.4 }),
    defineParam({ id: "lowGain", name: "Low gain", unit: "dB", min: -24, max: 12, default: 0, skewFromMid: 0 }),
    defineParam({ id: "midFreq", name: "Mid freq", unit: "Hz", min: 150, max: 8000, default: 1000, skew: 0.35 }),
    defineParam({ id: "midGain", name: "Mid gain", unit: "dB", min: -24, max: 12, default: 0, skewFromMid: 0 }),
    defineParam({ id: "midQ", name: "Mid Q", min: 0.2, max: 8, default: 1, skew: 0.5 }),
    defineParam({ id: "highFreq", name: "High freq", unit: "Hz", min: 1000, max: 18000, default: 6000, skew: 0.5 }),
    defineParam({ id: "highGain", name: "High gain", unit: "dB", min: -24, max: 12, default: 0, skewFromMid: 0 }),
  ],
  // A stereo-linked peak compressor. It exists because the finished piece measured 18.9 dB of
  // dynamics against the reference mixes' 6.4 - a trance master is loud, and nothing in the chain
  // was collecting the peaks. The measurement is in the report, not in a taste: dyn is the gap
  // between the 10th and 90th percentile short-term rms.
  //
  // Attack and release are the two parameters worth declaring carefully: an attack long enough to
  // let the kick through (10 ms) and a release short enough to recover before the next one (120 ms
  // at 150 BPM, where a beat is 400 ms).
  compressor: [
    defineParam({ id: "threshold", name: "Threshold", unit: "dB", min: -60, max: 0, default: -14, skewFromMid: -14 }),
    defineParam({ id: "ratio", name: "Ratio", min: 1, max: 20, default: 4, skew: 0.5 }),
    defineParam({ id: "attack", name: "Attack", unit: "ms", min: 0.1, max: 200, default: 10, skew: 0.4 }),
    defineParam({ id: "release", name: "Release", unit: "ms", min: 10, max: 2000, default: 120, skew: 0.4 }),
    defineParam({ id: "makeup", name: "Makeup", unit: "dB", min: -12, max: 24, default: 0, skewFromMid: 0 }),
  ],
  // A stereo width stage: mid/side, with the low end kept in mono.
  //
  // This one exists because the finished piece measured a stereo correlation of 0.883 against the
  // reference mixes' 0.648, and nothing in the chain could move it. Width is not a fader: panning a
  // mono source anywhere leaves the correlation at 1.000, because both channels are then the same
  // waveform at two gains. What a chain can do is scale the side an arrangement already produced,
  // and that is what the reference projects use their Imager for - 215 instances across nine flps,
  // their second most-used processing after the EQ.
  //
  // The crossover is not optional politeness. Below it the side is removed, because side energy in
  // the low end is what disappears the moment a club system or a phone sums the file to mono, and
  // the kick and bass that carry this piece's weight would go with it. Removing it costs nothing
  // audible in stereo and keeps the mono fold predictable.
  imager: [
    defineParam({ id: "width", name: "Width", min: 0, max: 3, default: 1, skewFromMid: 1 }),
    defineParam({ id: "bassMonoHz", name: "Bass mono", unit: "Hz", min: 20, max: 1000, default: 120, skewFromMid: 120 }),
  ],
  channel: [
    defineParam({ id: "gain", name: "Gain", unit: "dB", min: -60, max: 12, default: 0, skewFromMid: 0 }),
    defineParam({ id: "pan", name: "Pan", min: -1, max: 1, default: 0 }),
    defineParam({ id: "mute", name: "Mute", kind: KIND.boolean, default: 0 }),
  ],
};

export const capabilities = {
  id: "param",
  kohaneName: "Kohane Parameter Model",
  container: "none",
  read: { level: "none", detail: "parameters are declared in code and valued in the mix document" },
  decode: { level: "none", detail: "not applicable" },
  encode: {
    level: "full",
    detail:
      "a declared range plus a stored normalised 0..1 value, with skew for the low end, an interval for stepped parameters, and a version hint for ids whose meaning changes",
  },
  verifiedAgainst:
    "the conventions are copied from JUCE's AudioProcessorParameter and NormalisableRange: normalised storage, pow(proportion, skew) mapping, interval quantisation, and explicit continuous/discrete/boolean/meter kinds",
};
