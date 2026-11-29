// Kohane's drum sampler: an LM4 kit plus a list of notes becomes two channels of audio.
//
// The point of this module is that the LM4 content becomes playable without the plugin. The plugin
// is a 32-bit VST2 and the machine only has a jBridge proxy for it; a sampler that reads the same
// kit lists and the same samples gets the same sounds with no host involved.
//
// What it does, in the order it does it:
//
// - A note picks a pad by MIDI number and velocity, through the kit's own layers. A note the kit
//   does not map falls to the nearest mapped note below it, which is what a drum machine does and
//   what a silent note would not be.
// - The pad names a sample file, which is decoded once per render and shared by every voice that
//   hits it. A four-layer kick is four files, not forty.
// - Velocity scales the voice by (velocity / 127) squared. MIDI's own convention puts roughly 40%
//   amplitude at velocity 64, and the square does exactly that. It is a choice, and it is stated
//   here rather than buried: the LM4 manual does not publish its curve.
// - A pad with a mute group above zero cuts whatever is still sounding in the same group. The cut
//   fades over 2 ms instead of stopping at a sample boundary, because an instant stop is a click.
// - A sample at another rate is resampled by linear interpolation. The content is all 44100 Hz, and
//   the engine renders at 44100 or 48000, so this is a 1:1 pass through most of the time.
//
// What it does not do yet, and says so in the receipt rather than pretending: the kit's `mode` field
// is carried through as a number with no interpretation behind it, and every voice plays as a
// one-shot. The hypothesis worth testing was that mode marks looping, and the corpus answers it:
// across all 136 distinct kits, 9,137 referenced samples, 68 carry a WAV `smpl` loop and every one of
// them sits on mode 0, while the non-zero modes (1, 2, 3, 4, 6) cluster on hi-hats and cymbals. So
// mode is not a loop flag, and a loop is read from the sample's own chunk and reported rather than
// acted on. Guessing would produce a cymbal that never stops; the file says what the file means.

import fs from "node:fs";
import path from "node:path";
import { pickPad } from "./lm4.mjs";
import { decodeSample } from "./sample.mjs";

/** The velocity curve: amplitude = (velocity / 127) squared. */
function velocityGain(velocity) {
  const v = Math.max(0, Math.min(127, Number(velocity)));
  return (v / 127) * (v / 127);
}

/** How long a mute group's cut takes, in seconds. */
const CHOKE_FADE = 0.002;

/**
 * Render a kit.
 *
 * kit:   a parsed drumkit, ideally from readLm4Kit so sampleDir is filled in
 * notes: [{ t, midi, vel }] - t in seconds, vel 1..127
 * opts:  { sampleRate, onMissing }
 *
 * Returns { frames, sampleRate, l, r, receipt }.
 */
export function renderKit(kit, notes, opts = {}) {
  const sampleRate = Number(opts.sampleRate) || 44100;
  const decodeCache = new Map();
  const missing = [];
  const modeValues = new Set();
  const load = (name) => {
    const key = String(name).toLowerCase();
    if (decodeCache.has(key)) return decodeCache.get(key);
    // A kit that travels inside a container carries its samples in memory: a .kbb holds each payload
    // as a .kba, so there is no sample directory to read from and nothing to decode off disk. The
    // values are the same shape decodeSample returns, so everything below is unchanged.
    if (kit.samples instanceof Map) {
      const carried = kit.samples.get(key);
      if (carried) {
        decodeCache.set(key, carried);
        return carried;
      }
    }
    const file = path.join(kit.sampleDir || "", String(name));
    let out = null;
    if (fs.existsSync(file)) {
      try {
        out = Object.assign({ path: file }, decodeSample(fs.readFileSync(file)));
      } catch (e) {
        missing.push({ sample: name, why: String((e && e.message) || e) });
        out = null;
      }
    } else {
      missing.push({ sample: name, why: "the file named by the pad is not in the sample directory" });
    }
    decodeCache.set(key, out);
    return out;
  };

  const ordered = notes
    .filter((n) => n && Number.isFinite(n.t) && Number.isFinite(n.midi))
    // dur travels with the note. Dropping it here is what made a stated duration silently do
    // nothing: the voice builder read a field this map had already thrown away.
    .map((n) => ({
      t: Math.max(0, n.t),
      midi: Math.round(n.midi),
      vel: n.vel === undefined ? 100 : n.vel,
      dur: Number.isFinite(Number(n.dur)) ? Number(n.dur) : 0,
    }))
    .filter((n) => n.vel > 0)
    .sort((a, b) => a.t - b.t);

  const voices = [];
  const startedInGroup = new Map();
  for (const note of ordered) {
    const pad = pickPad(kit, note.midi, note.vel);
    if (!pad) continue;
    modeValues.add(pad.mode);
    const decoded = load(pad.sample);
    if (!decoded) continue;
    const start = Math.round(note.t * sampleRate);
    const ratio = decoded.sampleRate / sampleRate;
    const outFrames = Math.max(1, Math.floor(decoded.frames / ratio));
    const fadeFrames = Math.max(1, Math.round(CHOKE_FADE * sampleRate));
    // A note may state how long it should sound. A drum is triggered, so without this a crash sample
    // runs to its own end: the real content has a 11.877 s crash, which turned a 16 s sketch into
    // 20.9 s and left the tail covering the whole second half. dur = 0 or absent keeps the old
    // behaviour (play the sample out), so every existing document means what it meant.
    const statedDur = Number(note.dur);
    const stopAt = Number.isFinite(statedDur) && statedDur > 0 ? start + Math.round(statedDur * sampleRate) : -1;
    // A mute group cuts the voice that was already sounding, not itself: the cut lands on the new
    // voice's first frame, and the older one fades out instead of ending on a step. A voice that
    // already has an earlier stop keeps it, so a stated duration is never lengthened by a choke.
    if (pad.group > 0) {
      const previous = startedInGroup.get(pad.group);
      if (previous && previous.voice && (previous.voice.stopAt < 0 || previous.voice.stopAt > start + fadeFrames)) {
        previous.voice.stopAt = start + fadeFrames;
      }
    }
    const voice = {
      decoded,
      start,
      outFrames,
      ratio,
      gain: velocityGain(note.vel),
      midi: note.midi,
      sample: pad.sample,
      group: pad.group,
      stopAt,
      fadeFrames,
    };
    if (pad.group > 0) startedInGroup.set(pad.group, { voice, stopAt: -1 });
    voices.push(voice);
  }

  let frames = 0;
  for (const v of voices) {
    // The buffer ends where the last voice actually stops, so a stated duration shortens the render
    // instead of only silencing it inside a buffer sized by the longest sample.
    const end = v.stopAt < 0 ? v.start + v.outFrames : Math.min(v.stopAt, v.start + v.outFrames);
    if (end > frames) frames = end;
  }
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  const channels = (d) => d.channels;

  for (const v of voices) {
    const d = v.decoded;
    const ch = channels(d);
    const stopAt = v.stopAt < 0 ? v.start + v.outFrames : Math.min(v.stopAt, v.start + v.outFrames);
    const n = Math.max(0, frames - v.start);
    for (let i = 0; i < n; i++) {
      const outIndex = v.start + i;
      if (outIndex >= stopAt) break;
      const srcF = i * v.ratio;
      const i0 = Math.floor(srcF);
      if (i0 >= d.frames) break;
      const frac = srcF - i0;
      const i1 = Math.min(d.frames - 1, i0 + 1);
      // A cut that lands mid-sample fades instead of ending on a step.
      const sinceStop = outIndex - (stopAt - v.fadeFrames);
      const fade = v.stopAt < 0 || sinceStop < 0 ? 1 : 1 - sinceStop / v.fadeFrames;
      const g = v.gain * fade;
      if (ch === 1) {
        const a = d.samples[i0];
        const b = d.samples[i1];
        const s = (a + (b - a) * frac) * g;
        const pan = 0.7071067811865476;
        l[outIndex] += s * pan;
        r[outIndex] += s * pan;
      } else {
        const aL = d.samples[i0 * 2];
        const aR = d.samples[i0 * 2 + 1];
        const bL = d.samples[i1 * 2];
        const bR = d.samples[i1 * 2 + 1];
        l[outIndex] += (aL + (bL - aL) * frac) * g;
        r[outIndex] += (aR + (bR - aR) * frac) * g;
      }
    }
  }

  const usedSamples = new Set(voices.map((v) => String(v.sample).toLowerCase()));
  const looped = [...decodeCache.values()]
    .filter((d) => d && d.loop && d.loop.numLoops > 0)
    .map((d) => path.basename(d.path));
  return {
    frames,
    sampleRate,
    l,
    r,
    receipt: {
      kit: kit.name,
      notes: ordered.length,
      voices: voices.length,
      distinctSamples: usedSamples.size,
      decodedFiles: [...decodeCache.values()].filter(Boolean).length,
      missing,
      modesSeen: [...modeValues].sort((a, b) => a - b),
      modeInterpreted: false,
      modeNote: "the kit's mode field is recorded but not interpreted, and a survey of every referenced sample says it is not a loop flag: 68 of 9137 samples carry a WAV smpl loop and all 68 sit on mode 0, while non-zero modes cluster on cymbals - so every voice plays as a one-shot",
      // A loop a sample states about itself is reported here rather than acted on: the kit's mode
      // column does not predict it, so honouring it is a decision the caller has to make.
      samplesWithLoop: looped.length,
      loopSamples: looped.slice(0, 8),
      // How many voices were cut short by a stated dur. Zero means every note played its sample out,
      // which is the old behaviour and still the meaning of dur = 0.
      durationsUsed: voices.filter((v) => v.stopAt > 0).length,
      velocityCurve: "amplitude = (velocity / 127) squared",
      chokeFadeMs: CHOKE_FADE * 1000,
    },
  };
}

/**
 * Render a kit into a stem the mixer can take.
 *
 * This is the join between the sampler and mix.mjs: same shape as a synthesised stem
 * ({ frames, l, r, route }), so the mixer never has to know where a stem came from.
 *
 * pan is applied as a balance here, not as mix.mjs's equal-power law. The two are right for
 * different signals: an equal-power law on a mono source keeps total power constant as it moves,
 * while a drum sample already carries its own stereo image, and multiplying both channels by
 * 0.707 at centre would drop every kit 3 dB and pull its image toward the middle. Balance leaves
 * the near channel alone and attenuates the far one, so a centred stereo kit passes through
 * unchanged. The receipt names the law, because the two are not interchangeable and a caller
 * comparing levels between a kit track and a synth track has to know which one was used.
 */
export function kitStem(kit, notes, opts = {}) {
  const p = Math.max(-1, Math.min(1, Number.isFinite(opts.pan) ? opts.pan : 0));
  // cos(pi/2) is 6.1e-17 rather than 0 in doubles, which leaves a 1e-14 residue in the channel a
  // hard pan should have silenced. The endpoints are pinned so "fully right" is exactly left-silent.
  const panL = p <= 0 ? 1 : p >= 1 ? 0 : Math.cos(p * Math.PI / 2);
  const panR = p >= 0 ? 1 : p <= -1 ? 0 : Math.cos(-p * Math.PI / 2);
  const gain = Number.isFinite(opts.gain) ? opts.gain : 1;
  const rendered = renderKit(kit, notes, opts);
  const frames = rendered.frames;
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    l[i] = rendered.l[i] * gain * panL;
    r[i] = rendered.r[i] * gain * panR;
  }
  return {
    frames,
    sampleRate: rendered.sampleRate,
    l,
    r,
    route: typeof opts.route === "string" && opts.route ? opts.route : "master",
    receipt: Object.assign({}, rendered.receipt, { panLaw: "balance", gain, pan: p }),
  };
}

export const capabilities = {
  id: "lm4-render",
  kohaneName: "Kohane Drum Sampler",
  container: "lm4-drumkit",
  read: { level: "full", detail: "an LM4 drumkit plus a note list: each note picks a pad by MIDI number and velocity, and the pad names a sample file" },
  decode: { level: "full", detail: "renders the kit to two channels of audio, decoding each sample once and sharing it across voices, with velocity scaling, mute-group choking and linear resampling; kitStem applies a track's gain and balance-style pan and returns the mixer's stem shape" },
  encode: { level: "none", detail: "this module plays kits; it does not write them" },
  verifiedAgainst: "the LM4 renderer section of the selfcheck: a synthesised kit renders a note at the right frame, velocity changes the amplitude by the square of the ratio, a mute group cuts the sounding voice and fades rather than stopping, a kit stem routes to its bus and its gain and balance are what the mixer receives, and the real Wizoo Rock Kit renders with every referenced sample present",
};
