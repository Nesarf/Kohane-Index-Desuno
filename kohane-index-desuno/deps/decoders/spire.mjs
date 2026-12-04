// Spire 2 presets are JSON, so nothing here parses a binary format - the work is the mapping from
// 722 normalised parameters onto the four things a KID voice needs: a wave, an ADSR, a filter and a
// pitch sweep.
//
// Every Spire value is 0..1 with no unit. That makes each conversion a scale this module chooses
// rather than a fact the file states, so the scales live in one place (SCALES), the ones a given
// preset actually used are reported back in `from`, and a caller can see where the guess is. The
// scales are exponential because Spire's own sliders sound exponential: a linear reading of
// `env1_dec = 0.315` would give a shaker a 1.2 second tail, which is not what a shaker is.
//
// A .spf2 looks like:
//   { "icon": "", "vendor": "", "tags": ["drum_hat"], "author": "AR NN 1.0.0",
//     "parameters": { "osc1_wave": 0, "env1_att": 0, "flt1_cut": 0.603, ... } }

export const capabilities = {
  format: "spire2",
  extension: ".spf2",
  encoding: "json",
  parameterCount: 722,
  read: ["osc1..osc4", "env1..env4", "flt1", "flt2", "flt", "mix", "volume", "velocity", "pitch"],
  notRead: [
    "stp1/stp2 (step modulators)",
    "slot1..slot15 (mod matrix)",
    "lfo1..lfo4",
    "arp",
    "del/eq/shp/chr/rev/phs (effects)",
    "macro1..macro4",
  ],
};

// Which oscillator slot a drum role should draw its wave from. A shaker is broadband in the
// instrument, and its preset puts that noise on OSC1 as well, so the role still decides the wave
// before the slots do: reading `osc1_wave = 0` alone would make every shaker a sine.
const NOISE_ROLES = new Set(["hat", "openhat", "clap", "snare", "crash", "shaker", "ride", "perc"]);

// Spire's oscillator graphic picks a waveform. The slot order is the conventional synth order;
// `osc1_wave` is a position across that row, not an index, so it is rounded after scaling.
const WAVE_ROW = ["sine", "triangle", "sawtooth", "square"];

// The filter graphic reads as three positions: 0 lowpass, 1 highpass, 2 bandpass, repeating.
const FILTER_ROW = ["lowpass", "highpass", "bandpass"];

const SCALES = {
  // 0 -> 5 ms, 1 -> 5 s. Half a turn lands near 40 ms, which is where a shaker's tail sits.
  time: (v) => 0.005 * Math.pow(1000, clamp01(v)),
  // 0 -> 120 Hz, 1 -> 18 kHz.
  cutoff: (v) => 120 * Math.pow(150, clamp01(v)),
  // 0 -> 0.5 (no resonance), 1 -> 20.5.
  resonance: (v) => 0.5 + clamp01(v) * 20,
};

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function num(params, key, fallback = 0) {
  const v = params[key];
  return Number.isFinite(v) ? v : fallback;
}

/**
 * True when this text is a Spire 2 preset: a JSON object whose `parameters` bag is present. The
 * extension is not consulted - a .spf2 renamed to .txt is still one, and a JSON file that merely
 * happens to be called .spf2 is not.
 */
export function isSpire2Preset(input) {
  const text = typeof input === "string" ? input : null;
  if (text === null) return false;
  const head = text.trimStart();
  return head.startsWith("{") && head.includes('"parameters"');
}

/**
 * Parse a .spf2 into { meta, parameters }. Accepts either the path's bytes (a string or Buffer of
 * JSON text) or an already-parsed object, so a caller that has read the file once does not parse it
 * twice.
 */
export function readSpire2Preset(input) {
  let doc;
  if (Buffer.isBuffer(input)) {
    doc = JSON.parse(input.toString("utf8"));
  } else if (typeof input === "string") {
    doc = JSON.parse(input);
  } else if (input && typeof input === "object") {
    doc = input;
  } else {
    throw new Error("spire2: expected JSON text, a Buffer, or a parsed object");
  }
  if (!doc || typeof doc !== "object" || !doc.parameters || typeof doc.parameters !== "object") {
    throw new Error("spire2: not a Spire 2 preset (no parameters bag)");
  }
  const parameters = doc.parameters;
  return {
    meta: {
      icon: doc.icon ?? "",
      vendor: doc.vendor ?? "",
      bank: doc.bank ?? "",
      author: doc.author ?? "",
      notes: doc.notes ?? "",
      tags: Array.isArray(doc.tags) ? doc.tags.slice() : [],
      favorite: doc.favorite === "yes",
    },
    parameters,
    parameterCount: Object.keys(parameters).length,
  };
}

/**
 * Turn a parsed preset into the voice shape synthesize() takes.
 *
 * `role` matters for one decision: whether the source is a noise instrument, because Spire's
 * wave graphic has no noise position of its own - noise is the oscillator type, not the waveform -
 * and a drum preset that is noise still records wave 0.
 *
 * `pitchEnv` is deliberately null. Spire reaches its pitch envelopes through the modulation matrix
 * (slot1..slot15), which this module does not read, and inventing a sweep from env2 would make a
 * kick sound plausible while being wrong about where the number came from.
 */
export function voiceFromPreset(preset, options = {}) {
  const { parameters: p } = preset.parameters ? preset : readSpire2Preset(preset);
  const role = String(options.role ?? "").toLowerCase();
  const noise = NOISE_ROLES.has(role);

  const oscWave = clamp01(num(p, "osc1_wave"));
  const wave = noise ? "noise" : WAVE_ROW[Math.min(WAVE_ROW.length - 1, Math.round(oscWave * 3))];

  const adsr = {
    a: SCALES.time(num(p, "env1_att")),
    d: SCALES.time(num(p, "env1_dec")),
    s: clamp01(num(p, "env1_sus")),
    // A release of exactly 0 means "hold until note off" in some instruments and "no tail" in
    // others. Spire's own drum presets use a small non-zero release, so 0 is read as no tail.
    r: SCALES.time(num(p, "env1_rel")),
  };

  const typeSlot = clamp01(num(p, "flt1_type"));
  const filter = {
    type: FILTER_ROW[Math.min(FILTER_ROW.length - 1, Math.round(typeSlot * 2))],
    cutoff: SCALES.cutoff(num(p, "flt1_cut", 1)),
    q: SCALES.resonance(num(p, "flt1_res")),
    // Spire's filter graphic has no slope control; 12 dB is the common default.
    slope: 12,
  };

  const gain = clamp01(num(p, "volume", 1));

  return {
    wave,
    adsr,
    filter,
    pitchEnv: null,
    gain,
    from: {
      preset: "spire2",
      role: role || null,
      wave: noise
        ? "role is a noise instrument; wave slot not consulted"
        : `osc1_wave ${oscWave.toFixed(3)} -> ${wave}`,
      adsr: "env1_att/dec/sus/rel through SCALES.time",
      filter: `flt1_type ${typeSlot.toFixed(3)} -> ${filter.type}, flt1_cut ${num(p, "flt1_cut").toFixed(3)}, flt1_res ${num(p, "flt1_res").toFixed(3)}`,
      gain: `volume ${gain.toFixed(3)}`,
      unmapped: capabilities.notRead,
    },
  };
}
