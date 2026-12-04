// The Sylenth1 preset body (.fxp), read natively - the first per-plugin layout in this family.
//
// The generic envelope reader (fxp.mjs) reports a preset's parameter body as an opaque byte range,
// which is the right answer for a library index and the wrong one for a plugin whose layout is
// known. This module is that per-plugin layout, measured on the real corpus at D:/Sylenth1 (56,194
// presets) and on the 524-preset pack used for the byte-level work. Every preset in that pack is
// exactly 1088 bytes:
//
//   0     28   CcnK + FPCh envelope; u32be 243 at offset 24
//   28    30   preset name, fixed width, zero padded
//   58     2   u16le 1028 = the rest of the body minus 2
//   60     4   "1lys", the plugin id byte-reversed
//   64    12   u32le 2211, 1, 243
//   76     4   u32le, varies by preset
//   80   972   float32le[243] - the parameter values
//   1052  36   a second copy of the preset name, zero padded
//
// 243 is the length of the float region, not a parameter count: 80 + 243*4 = 1052 and
// 1052 + 36 = 1088. The float region held up as pure parameters over the whole pack - 127,332
// readings, none outside +/-10.
//
// The 243 floats split in two. The first 150 are the plugin's named parameters, stored in
// alphabetical order of their names; that ordering is not a guess, it is what the 150-name table in
// the plugin binary supports (sixty parallel arrays, every one alphabetical, no index-ordered array
// anywhere) and what the values confirm - every *Attack slot sits low, both AmpEnv sustains high,
// all four Osc Pan slots at a median of exactly 0.5000, Solo and Sync exactly two-valued over 524
// presets. Slots 150..242 are 93 internal floats (the arpeggiator's step arrays among them), given
// back verbatim rather than interpreted.
//
// Parameter NAMES live in the plugin binary, never in the preset, so the table below is part of this
// format's definition, the way a MIDI note map is. It is also this module's one product-shaped fact:
// the values it returns are named only in the plugin's own words, and kohane's own vocabulary stays
// on the outer document (capabilities.kohaneName, the caller's role).

export const capabilities = {
  id: "syl1",
  kohaneName: "Kohane Bassline Synth Preset (FL)",
  container: "fxp",
  read: { level: "parameters", detail: "the CcnK/FPCh envelope plus all 243 floats, 150 of them named, and the fixed layout that places them" },
  decode: { level: "parameters", detail: "the 150 named parameter values in their normalised 0..1 form; the 93 internal slots are returned by position without interpretation" },
  encode: { level: "none", detail: "writing presets is not a goal" },
  verifiedAgainst: "the 524-preset pack at D:/Sylenth1, where every file is 1088 bytes and the named slots were checked against what their names promise",
};

// The parameter names, in the order the preset stores them. Index == alphabetical rank.
export const PARAM_NAMES = [
  "AmpEnv A Attack", "AmpEnv A Decay", "AmpEnv A Release", "AmpEnv A Sustain",
  "AmpEnv B Attack", "AmpEnv B Decay", "AmpEnv B Release", "AmpEnv B Sustain",
  "Arp Gate", "Arp Mode", "Arp Octave", "Arp Time", "Arp Velo", "Arp Wrap",
  "Chorus Delay", "Chorus Depth", "Chorus Dry/Wet", "Chorus Feedback", "Chorus Mode", "Chorus Rate", "Chorus Width",
  "Comp Attack", "Comp Ratio", "Comp Release", "Comp Threshold",
  "Delay Dry/Wet", "Delay Feedback", "Delay HighCut", "Delay LowCut", "Delay PingPong", "Delay Smear", "Delay Spread", "Delay Time Left", "Delay Time Right", "Delay Width",
  "Distort Amount", "Distort DryWet", "Distort Type",
  "EQ Bass", "EQ Bass Freq", "EQ Treble", "EQ Treble Freq",
  "Filter A Cutoff", "Filter A Drive", "Filter A Input", "Filter A Reso", "Filter A Type", "Filter A dB",
  "Filter B Cutoff", "Filter B Drive", "Filter B Input", "Filter B Reso", "Filter B Type", "Filter B dB",
  "FilterCtl Cutoff", "FilterCtl KeyTrk", "FilterCtl Reso", "FilterCtl WarmDrive",
  "LFO 1 Free", "LFO 1 Gain", "LFO 1 Offset", "LFO 1 Rate", "LFO 1 Wave",
  "LFO 2 Free", "LFO 2 Gain", "LFO 2 Offset", "LFO 2 Rate", "LFO 2 Wave",
  "Main Volume", "Mix A", "Mix B",
  "ModEnv 1 Attack", "ModEnv 1 Decay", "ModEnv 1 Release", "ModEnv 1 Sustain",
  "ModEnv 2 Attack", "ModEnv 2 Decay", "ModEnv 2 Release", "ModEnv 2 Sustain",
  "ModWheel", "Mono Legato",
  "Osc A1 Detune", "Osc A1 Fine", "Osc A1 Invert", "Osc A1 Note", "Osc A1 Octave", "Osc A1 Pan", "Osc A1 Phase", "Osc A1 Retrig", "Osc A1 Stereo", "Osc A1 Voices", "Osc A1 Volume", "Osc A1 Wave",
  "Osc A2 Detune", "Osc A2 Fine", "Osc A2 Invert", "Osc A2 Note", "Osc A2 Octave", "Osc A2 Pan", "Osc A2 Phase", "Osc A2 Retrig", "Osc A2 Stereo", "Osc A2 Voices", "Osc A2 Volume", "Osc A2 Wave",
  "Osc B1 Detune", "Osc B1 Fine", "Osc B1 Invert", "Osc B1 Note", "Osc B1 Octave", "Osc B1 Pan", "Osc B1 Phase", "Osc B1 Retrig", "Osc B1 Stereo", "Osc B1 Voices", "Osc B1 Volume", "Osc B1 Wave",
  "Osc B2 Detune", "Osc B2 Fine", "Osc B2 Invert", "Osc B2 Note", "Osc B2 Octave", "Osc B2 Pan", "Osc B2 Phase", "Osc B2 Retrig", "Osc B2 Stereo", "Osc B2 Voices", "Osc B2 Volume", "Osc B2 Wave",
  "Phaser CenterFreq", "Phaser Dry/Wet", "Phaser Feedback", "Phaser LFO Gain", "Phaser LFO Rate", "Phaser LR-Offset", "Phaser Spread", "Phaser Width",
  "PitchBend", "PitchBend Range", "Polyphony", "Porta Mode", "Porta Time",
  "Reverb Damp", "Reverb Dry/Wet", "Reverb Predelay", "Reverb Size", "Reverb Width",
  "Solo", "Sync", "xArpHold01",
];

export const LAYOUT = Object.freeze({
  nameAt: 28,
  nameWidth: 30,
  floatsAt: 80,
  floatCount: 243,
  namedCount: 150,
  tailAt: 1052,
  tailWidth: 36,
  bytes: 1088,
});

/** The ids this layout applies to. The preset stores its own id byte-reversed at offset 60. */
const PLUGIN_ID = "syl1";

function readFixedString(buf, at, width) {
  let end = at;
  const limit = Math.min(buf.length, at + width);
  while (end < limit && buf[end] !== 0) end++;
  return buf.toString("latin1", at, end);
}

/** True when these bytes look like a preset this module can read. Cheap test, safe on any buffer. */
export function isSylenth1Preset(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < LAYOUT.floatsAt) return false;
  if (buf.toString("latin1", 0, 4) !== "CcnK") return false;
  if (buf.toString("latin1", 8, 12) !== "FPCh") return false;
  return buf.toString("latin1", 16, 20) === PLUGIN_ID;
}

/** Read one preset. Values are the stored normalised floats - no unit is invented for them. */
export function readSylenth1Preset(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (!isSylenth1Preset(buf)) throw new Error("not a Sylenth1 preset (CcnK/FPCh envelope with id syl1)");
  const needed = LAYOUT.floatsAt + LAYOUT.floatCount * 4;
  if (buf.length < needed) throw new Error(`truncated preset (${buf.length} bytes, the float region needs ${needed})`);

  const headName = readFixedString(buf, LAYOUT.nameAt, LAYOUT.nameWidth);
  const tailName = buf.length >= LAYOUT.bytes ? readFixedString(buf, LAYOUT.tailAt, LAYOUT.tailWidth) : "";
  // The head name field is 30 bytes and the copy at 1052 is 36, so a name longer than 30 characters
  // is truncated in the head field only. Take the longer one when the head is a prefix of it; that
  // is the case for the 20-character description names in the pack, where the head stops mid-word.
  const name = tailName.length > headName.length && tailName.startsWith(headName) ? tailName : headName;
  const values = [];
  for (let i = 0; i < LAYOUT.floatCount; i++) values.push(buf.readFloatLE(LAYOUT.floatsAt + i * 4));

  const named = {};
  for (let i = 0; i < LAYOUT.namedCount; i++) named[PARAM_NAMES[i]] = values[i];

  return {
    format: "sylenth1-preset",
    version: 1,
    name,
    headName,
    tailName,
    // The one header field that varies between presets and that this module does not interpret; it
    // is carried so a read-then-write reproduces the bytes rather than inventing a value.
    head76: buf.readUInt32LE(76),
    bytes: buf.length,
    floatCount: LAYOUT.floatCount,
    namedCount: LAYOUT.namedCount,
    // The 150 parameters, keyed by their own names, in their stored normalised form.
    named,
    // Slots 150..242: internal floats, by position, not interpreted.
    internal: values.slice(LAYOUT.namedCount),
    // The same 243 values in storage order, kept so a caller can round-trip the reading.
    values,
  };
}

/** Facts about a worked-out preset, for the caller to print or judge. */
export function presetSummary(preset) {
  const at = (name) => preset.named[name];
  return {
    name: preset.name,
    namedCount: preset.namedCount,
    internalCount: preset.internal.length,
    amplitude: { main: at("Main Volume"), mixA: at("Mix A"), mixB: at("Mix B") },
    filter: { cutoffA: at("Filter A Cutoff"), resoA: at("Filter A Reso"), typeA: at("Filter A Type") },
    envelopes: {
      ampAttackA: at("AmpEnv A Attack"),
      ampSustainA: at("AmpEnv A Sustain"),
      modAttackA: at("ModEnv 1 Attack"),
    },
    pan: [at("Osc A1 Pan"), at("Osc A2 Pan"), at("Osc B1 Pan"), at("Osc B2 Pan")],
  };
}

/** Build a preset from values. The header constants are the ones every preset in the corpus carries;
 *  `head76` is the one field that varies between presets and that this module does not interpret, so
 *  it is carried through rather than invented. Reading a preset and writing it back reproduces the
 *  bytes exactly, which is what the round-trip check asserts. */
export function writeSylenth1Preset({ name = "Untitled", headName = null, tailName = null, values = null, named = null, internal = null, head76 = 511 } = {}) {
  const floats = new Array(LAYOUT.floatCount).fill(0);
  if (values) {
    if (values.length !== LAYOUT.floatCount) throw new Error(`values needs ${LAYOUT.floatCount} entries, got ${values.length}`);
    for (let i = 0; i < LAYOUT.floatCount; i++) floats[i] = values[i];
  }
  if (named) {
    for (const [k, v] of Object.entries(named)) {
      const i = PARAM_NAMES.indexOf(k);
      if (i < 0) throw new Error(`unknown parameter ${JSON.stringify(k)}`);
      if (!Number.isFinite(v)) throw new Error(`parameter ${JSON.stringify(k)} needs a finite number`);
      floats[i] = v;
    }
  }
  if (internal) {
    if (internal.length !== LAYOUT.floatCount - LAYOUT.namedCount) {
      throw new Error(`internal needs ${LAYOUT.floatCount - LAYOUT.namedCount} entries, got ${internal.length}`);
    }
    for (let i = 0; i < internal.length; i++) floats[LAYOUT.namedCount + i] = internal[i];
  }

  const head = headName === null ? name.slice(0, LAYOUT.nameWidth) : headName;
  const tail = tailName === null ? name.slice(0, LAYOUT.tailWidth) : tailName;
  if (head.length > LAYOUT.nameWidth) throw new Error(`headName holds ${LAYOUT.nameWidth} bytes, got ${head.length}`);
  if (tail.length > LAYOUT.tailWidth) throw new Error(`tailName holds ${LAYOUT.tailWidth} bytes, got ${tail.length}`);

  const buf = Buffer.alloc(LAYOUT.bytes);
  buf.write("CcnK", 0, "latin1");
  buf.writeUInt32BE(LAYOUT.bytes - 8, 4);
  buf.write("FPCh", 8, "latin1");
  buf.writeUInt32BE(1, 12);
  buf.write(PLUGIN_ID, 16, "latin1");
  buf.writeUInt32BE(1, 20);
  buf.writeUInt32BE(LAYOUT.floatCount, 24);
  buf.write(head, LAYOUT.nameAt, "latin1");
  // Offset 58 holds the rest of the body minus two: 1088 - 58 - 2 = 1028, which is what every preset
  // in the pack carries. The field sits at the end of the name field, so the subtraction starts after
  // both the name's offset and its width.
  buf.writeUInt16LE(LAYOUT.bytes - (LAYOUT.nameAt + LAYOUT.nameWidth) - 2, LAYOUT.nameAt + LAYOUT.nameWidth);
  buf.write("1lys", 60, "latin1");
  buf.writeUInt32LE(2211, 64);
  buf.writeUInt32LE(1, 68);
  buf.writeUInt32LE(LAYOUT.floatCount, 72);
  buf.writeUInt32LE(head76 >>> 0, 76);
  for (let i = 0; i < LAYOUT.floatCount; i++) buf.writeFloatLE(floats[i], LAYOUT.floatsAt + i * 4);
  buf.write(tail, LAYOUT.tailAt, "latin1");
  return buf;
}

// ---------------------------------------------------------------- presets as voices

// The oscillator wave slots, read against the corpus rather than against the plugin's order: two
// ends are pinned (0 is what every noise layer in the pack sits on, 7 is what every sine body sits
// on) and the six between them are not measured, so the table says which are known and which are a
// guess. A caller that needs noise asks for noise by role (below) instead of trusting a middle slot.
const WAVE_SLOTS = ["noise", "saw", "square", "triangle", "sine", "noise", "saw", "sine"];
const WAVE_KNOWN = new Set([0, 7]);

// Filter A Type is stored in thirds over the presets measured: 0, 1/3 and 2/3.
const FILTER_SLOTS = ["lowpass", "lowpass", "highpass"];

// Roles whose sound is a burst of filtered noise whatever the preset's oscillator slots say. A kick
// is the one drum here whose body is a sine; the clap, hat and snare are noise by construction, and
// DR Clap's noise sits on slot 3 - reading that as a triangle under its own highpass made it silent.
const NOISE_ROLES = new Set(["clap", "snare", "hat", "shaker", "ride", "crash", "openhat"]);

/**
 * Translate a preset's named parameters into the registers KID's synth accepts.
 *
 * A Sylenth1 drum is an oscillator with a percussive envelope, a filter and a short mod envelope, and
 * the synth has exactly those four things - which is why a DR preset can be played instead of
 * sampled. Every value returned comes from a slot of the preset; the scale factor that turns a
 * normalised slot into seconds or hertz is stated beside it, so a disagreement can be traced to one
 * line rather than to a mood.
 *
 * `role` names what the caller is building. It is not decoration: the corpus stores the clap's noise
 * on a different oscillator slot than every other noise layer, so the role decides the wave for the
 * roles that are noise by nature, and the slots decide it otherwise.
 *
 * Returns {wave, adsr, filter, pitchEnv, gain, from}: `from` lists the slots that produced the four
 * registers, so a caller can quote the preset rather than restate this module.
 */
export function voiceFromPreset(preset, { role = "tone" } = {}) {
  const named = preset && preset.named;
  if (!named) throw new Error("voiceFromPreset needs a preset as readSylenth1Preset returns it");
  const at = (name) => {
    const v = named[name];
    if (!Number.isFinite(v)) throw new Error(`preset ${JSON.stringify(preset.name || "")} has no ${JSON.stringify(name)}`);
    return v;
  };
  // A normalised slot becomes seconds by 0.9: on this corpus that is what turns the kick's 0.39 into
  // a 350 ms decay and the clap's 0.2 into 180 ms, lengths that sit on a 150 BPM grid.
  const seconds = (slot) => Math.max(0.0005, Number(slot) * 0.9);

  const a1 = Math.round(at("Osc A1 Wave") * 7);
  const a2 = Math.round(at("Osc A2 Wave") * 7);
  const volA1 = at("Osc A1 Volume");
  const volA2 = at("Osc A2 Volume");
  const waveIndex = NOISE_ROLES.has(role) ? 0 : (volA2 >= volA1 * 0.5 && a2 !== 7 ? a2 : a1);
  const wave = WAVE_SLOTS[Math.max(0, Math.min(7, waveIndex))];

  const typeIndex = Math.max(0, Math.min(2, Math.round(at("Filter A Type") * 3)));
  // The cutoff slot is 0..1 over the audible range; the floor keeps a closed filter from muting a
  // drum that the preset meant to be heard, and the ceiling stays under Nyquist at 44.1 kHz.
  const cutoff = Math.max(60, Math.min(18000, 120 + at("Filter A Cutoff") * 17000));
  const reso = Math.max(0.5, 0.5 + at("Filter A Reso") * 12);

  const ampDecay = at("AmpEnv A Decay");
  const ampRelease = at("AmpEnv A Release");
  const modDecay = at("ModEnv 1 Decay");

  const voice = {
    wave,
    adsr: {
      a: seconds(at("AmpEnv A Attack")),
      d: seconds(ampDecay),
      s: at("AmpEnv A Sustain"),
      r: seconds(ampRelease),
    },
    filter: { type: FILTER_SLOTS[typeIndex], cutoff, q: reso, slope: 12 },
    gain: at("Main Volume"),
    from: {
      wave: { slots: ["Osc A1 Wave", "Osc A2 Wave", "Osc A1 Volume", "Osc A2 Volume"], a1, a2, volA1, volA2, index: waveIndex, known: WAVE_KNOWN.has(waveIndex) },
      filter: { slots: ["Filter A Type", "Filter A Cutoff", "Filter A Reso"], typeIndex },
      envelope: { slots: ["AmpEnv A Attack", "AmpEnv A Decay", "AmpEnv A Sustain", "AmpEnv A Release"] },
      mod: { slot: "ModEnv 1 Decay", value: modDecay },
    },
  };

  // ModEnv 1 is the pitch sweep that gives a kick its thump (5 ms) and a snare its crack (85 ms);
  // a preset that leaves it at zero gets no sweep at all rather than a sweep of zero depth.
  if (modDecay > 0) {
    voice.pitchEnv = { amount: 0.55, time: seconds(modDecay), from: 2.6 };
  }

  return voice;
}
