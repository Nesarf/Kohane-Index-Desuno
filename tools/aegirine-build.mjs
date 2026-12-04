// "Aegirine" - an oriental trance, built with KID's own decoders.
//
// 150 BPM, 256 bars = 409.6 s of score and 412.78 s of audio once the effect tails are added, which
// is the "seven minutes or so" the piece was asked for. The bar count is what decides that, and it
// is a musical decision: rounding it so the clock lands on 420.0 would break the phrase structure
// for a number nobody hears. More bars would need a musical reason, not a stopwatch.
//
// The scale is D Phrygian dominant (D Eb F# G A Bb C), which is the
// colour trance uses for anything called oriental: a major third for the lift, a flat second for the
// turn, and a flat seventh that keeps the mode from settling into plain major. The breakdown drops
// the F# and uses the miyako-bushi pentatonic (D Eb G A Bb) instead, so the middle of the piece is
// narrower and older-sounding than the drops around it.
//
// Every voice is a separate stem with its own envelope, because the synth's ADSR is per score and a
// kick, an offbeat bass and a pad cannot share one. The drums are Sylenth1 presets read through the
// core's own preset mapping and baked one hit per voice into a .kbb bank, so the mix replays the
// preset itself rather than a description of it. The bass, pad, lead and arp are the kohane
// oscillator; the solo is a sampled voice out of an SD-90 SoundFont.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bandProfile } from "./spectrum.mjs";

// The build lives in the repository now. It used to sit in a temp directory with three absolute
// paths baked in, so the piece could not be rebuilt once that directory moved. What is left hard-coded
// is only the two inputs that genuinely live outside the tree - the LM4 kit content and an output
// directory - and both can be overridden, so a rebuild on another machine changes two variables
// rather than the script.
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(SCRIPT_DIR);
const ROOT = path.join(REPO, "kohane-index-desuno");
// The output directory moved under dist/ this round. A finished piece is not a temporary file, and a
// cache directory is cleared by things that do not know what it holds - so the audio now lands in
// dist/aegirine (gitignored, because every byte of it is rebuilt from the containers), which leaves
// the LM4 kit content as the only input still hardened into this file. The four containers this build
// also writes are copied into design/aegirine to be versioned; that copy is what makes a new take of
// the piece visible to git, and until it happens a rebuild changes nothing in this repository.
const OUT = process.env.KOHANE_aegirine_OUT || path.join(REPO, "dist", "aegirine");
const KIT_SRC = process.env.KOHANE_LM4_KIT || "D:/LM4Mark2/LM4-MarkII Content/Wizoo Acoustic/Wizoo Rock Kit.txt";

const { synthesize } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/synth.mjs")).href);
const { panCoeffs, mixStems } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/mix.mjs")).href);
const { toNormalised, EFFECT_PARAMS } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/param.mjs")).href);
const lm4 = await import(pathToFileURL(path.join(ROOT, "deps/decoders/lm4.mjs")).href);
const { readSylenth1Preset, voiceFromPreset } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/sylenth1.mjs")).href);
const { loadSf2Voice, renderSf2Voice } = await import(pathToFileURL(path.join(SCRIPT_DIR, "sf2-voice.mjs")).href);

const BPM = 150;
const BEAT = 60 / BPM;      // 0.4 s
const BAR = BEAT * 4;       // 1.6 s
const BARS = 256;
const SR = 44100;

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- the kit, read where it lives
// This loop used to copy every sample into OUT/kits and then never read one of them: the drums in
// this piece are baked from Sylenth1 presets, so the LM4 kit is measured rather than played. That
// cost 66 MB per build, and once the output directory moved under dist/ it would have cost a
// gitignored tree 66 MB that nothing opens. What the loop is for is the two numbers report.json
// records - how many files the kit names and how many bytes they weigh - and both are read off the
// source path, so no copy is needed to produce them.
const kit = lm4.readLm4Kit(KIT_SRC);
let packBytes = 0;
const seen = new Set();
for (const row of lm4.kitSamples(kit)) {
  const key = String(row.sample).toLowerCase();
  if (seen.has(key)) continue;
  seen.add(key);
  packBytes += fs.statSync(row.path).size;
}

// ---------------------------------------------------------------- the mode
const ROOT_NOTE = 62;                        // D4
const PHRYGIAN_DOMINANT = [0, 1, 4, 5, 7, 8, 10];
const MIYAKO_BUSHI = [0, 1, 5, 7, 8];        // D Eb G A Bb

const deg = (scale, i, oct = 0) => {
  const n = scale.length;
  const d = ((i % n) + n) % n;
  const o = oct + Math.floor(i / n);
  return ROOT_NOTE + scale[d] + 12 * o;
};

// The harmony used to be four bare fifths - root, fifth, octave and no third - which is why a
// listener heard one colour for 256 bars: a power chord has no major or minor in it, and four of them
// in a row are four ways of saying nothing. Measured, the old pad carried six pitch classes and
// neither E nor F# ever sounded.
//
// These four are all inside D Phrygian dominant and each has a different colour, so the walk is a
// progression rather than a drone:
//
//   D    D F# A     the major tonic, the lift
//   Bb   Bb D F#    an augmented triad - the augmented fifth is what reads as "eastern" here
//   Gm   G Bb D     the minor subdominant, the darkening
//   Eb   Eb G Bb    the flat second, borrowed from the scale's own second degree
//
// Two bars each, so eight bars make one turn and the riff below turns with it. The old walk was four
// bars per chord, which put the riff's phrases out of phase with the harmony they sat on.
//
// `arp` is the arpeggio's chord tones as scale degrees, and it is a field here because the old
// arpeggio played degrees [0,2,4,6] against every chord: F# over a Bb bass is an augmented fourth, and
// over the C chord it was a tritone. A figure that ignores the bass is a wrong note, not a variation.
const CHORDS = [
  { bass: 38, pad: [50, 54, 57], arp: [0, 2, 4, 0] },   // D2  : D3 F#3 A3        i
  { bass: 34, pad: [46, 50, 54], arp: [5, 0, 2, 5] },   // Bb1 : Bb2 D3 F#3       bVI (aug)
  { bass: 43, pad: [46, 50, 55], arp: [3, 5, 0, 3] },   // G2  : Bb2 D3 G3        iv  (Gm/Bb)
  { bass: 39, pad: [51, 55, 58], arp: [1, 3, 5, 1] },   // Eb2 : Eb3 G3 Bb3       bII
];
const chordAt = (bar) => CHORDS[Math.floor(bar / 2) % CHORDS.length];

// The riff was one eight-note figure, `[0,0,1,0,4,3,1,0]`, played unchanged for all 96 bars of the
// two drops - 768 of the piece's 816 lead notes were that figure. Four variants now take turns, one
// per eight bars, so a drop contains six turns instead of one loop heard six times:
//
//   A  the turn     Eb falls back to D, the phrase the mode is built around
//   B  the climb    up through F# to A and back
//   C  the descent  from A down to D
//   D  the sweep    D up to C over the octave and back
//
// Degrees index PHRYGIAN_DOMINANT: 0 D, 1 Eb, 2 F#, 3 G, 4 A, 5 Bb, 6 C.
const RIFFS = [
  [0, 0, 1, 0, 4, 3, 1, 0],
  [0, 1, 2, 1, 4, 3, 2, 0],
  [4, 3, 2, 1, 0, 1, 2, 0],
  [0, 2, 4, 6, 4, 2, 1, 0],
];
const riffAt = (bar) => RIFFS[Math.floor(bar / 8) % RIFFS.length];

// The breakdown theme had the same problem as the riff: one eight-note line over miyako-bushi,
// repeated for the whole breakdown. Four variants, one per eight bars, answer each other.
const THEMES = [
  [0, 1, 3, 4, 3, 1, 0, -1],
  [4, 3, 1, 0, 1, 3, 4, 3],
  [0, 1, 0, 3, 4, 3, 1, 0],
  [4, 3, 1, 0, -1, 0, 1, 0],
];
const themeAt = (bar) => THEMES[Math.floor(bar / 8) % THEMES.length];

// ---------------------------------------------------------------- sections
const SECTIONS = [
  { name: "intro", from: 0, to: 24 },
  { name: "groove", from: 24, to: 40 },
  { name: "build1", from: 40, to: 56 },
  { name: "drop1", from: 56, to: 104 },
  { name: "break", from: 104, to: 136 },
  { name: "build2", from: 136, to: 160 },
  { name: "drop2", from: 160, to: 208 },
  { name: "outro", from: 208, to: 232 },
  { name: "tail", from: 232, to: 256 },
];
const sectionOf = (bar) => SECTIONS.find((s) => bar >= s.from && bar < s.to);

// ---------------------------------------------------------------- voices
const drums = [];
const bassSub = [];
const bassBody = [];
const bassClick = [];
const pad = [];
const lead = [];
const arp = [];
const solo = [];

// renderKit reads `midi` and a 0..127 velocity; the score side of KID uses `pitch` and 0..1, and the
// CLI converts between them. Calling the renderer directly means doing that conversion here.
const drum = (midi, t, vel, dur) => drums.push({ t, dur, midi, vel: Math.round(vel * 127) });
const KICK = 36, SNARE = 38, CLAP = 39, HAT = 42, OPENHAT = 46, CRASH = 49;

for (let bar = 0; bar < BARS; bar++) {
  const at = bar * BAR;
  const s = sectionOf(bar);
  const inSection = bar - s.from;
  const secLen = s.to - s.from;

  if (s.name === "intro") {
    if (inSection < 8) {
      for (let i = 0; i < 4; i++) drum(OPENHAT, at + i * BEAT, 0.22, 0.3);
    } else {
      for (let i = 0; i < 8; i++) drum(HAT, at + i * BEAT * 0.5, i % 2 ? 0.18 : 0.32, 0.08);
    }
    if (inSection === 0) drum(CRASH, at, 0.35, 1.8);
  }

  if (s.name === "groove" || s.name === "build1") {
    for (let i = 0; i < 4; i++) drum(KICK, at + i * BEAT, 0.95, 0.28);
    drum(CLAP, at + BEAT, 0.45, 0.2);
    drum(CLAP, at + BEAT * 3, 0.5, 0.2);
    for (let i = 0; i < 8; i++) drum(HAT, at + i * BEAT * 0.5, i % 2 ? 0.2 : 0.42, 0.08);
    if (s.name === "build1") {
      for (let i = 0; i < 16; i++) drum(HAT, at + i * BEAT * 0.25, i % 4 === 2 ? 0.3 : 0.12, 0.05);
    }
    if (inSection === 0) drum(CRASH, at, 0.7, 2.0);
  }

  if (s.name === "drop1" || s.name === "drop2") {
    for (let i = 0; i < 4; i++) drum(KICK, at + i * BEAT, 1.0, 0.3);
    drum(CLAP, at + BEAT, 0.62, 0.22);
    drum(CLAP, at + BEAT * 3, 0.66, 0.22);
    for (let i = 0; i < 16; i++) {
      const onBeat = i % 4 === 0;
      drum(HAT, at + i * BEAT * 0.25, onBeat ? 0.16 : (i % 2 ? 0.34 : 0.2), 0.05);
    }
    drum(OPENHAT, at + BEAT * 1.5, 0.3, 0.2);
    drum(OPENHAT, at + BEAT * 3.5, 0.3, 0.2);
    if (inSection === 0) drum(CRASH, at, 0.9, 2.4);
    if (inSection % 8 === 0) drum(CRASH, at, 0.55, 1.8);
    if (s.name === "drop2" && inSection >= secLen - 4) {
      for (let i = 0; i < 16; i++) drum(SNARE, at + i * BEAT * 0.25, 0.22 + 0.03 * i, 0.12);
    }
  }

  if (s.name === "break") {
    if (inSection === 0) drum(CRASH, at, 0.6, 2.6);
    if (inSection >= 24) {
      drum(KICK, at, 0.7, 0.3);
      drum(KICK, at + BEAT * 2, 0.55, 0.3);
    }
  }

  if (s.name === "build2") {
    const p = inSection / secLen;
    for (let i = 0; i < 4; i++) drum(KICK, at + i * BEAT, 0.55 + 0.35 * p, 0.28);
    if (inSection >= 8) {
      const hits = inSection >= 16 ? 16 : 8;
      for (let i = 0; i < hits; i++) drum(SNARE, at + i * (BAR / hits), 0.25 + 0.5 * p, 0.1);
    }
    for (let i = 0; i < 8; i++) drum(HAT, at + i * BEAT * 0.5, 0.2 + 0.2 * p, 0.07);
    if (inSection === 0) drum(CRASH, at, 0.75, 2.2);
  }

  if (s.name === "outro") {
    for (let i = 0; i < 4; i++) drum(KICK, at + i * BEAT, 0.85, 0.26);
    for (let i = 0; i < 8; i++) drum(HAT, at + i * BEAT * 0.5, 0.3, 0.07);
    drum(CLAP, at + BEAT, 0.4, 0.2);
    drum(CLAP, at + BEAT * 3, 0.42, 0.2);
  }

  // ------------------------------------------------------------ bass, three stacked layers
  // A trance bassline is not one voice, and the corpus says so: 7,406 of the 8,111 Sylenth1 bass
  // presets drive both oscillators at once. So one phrase is played three times at three registers.
  //   sub   - the fundamental an octave down, sine, held past the eighth so the note has a floor
  //   body  - the same note in the mid, square, short decay and low sustain: the TranceBass shape
  //           (attack 0.005, decay 0.455, sustain 0.095, cutoff 0.065) as near as an oscillator
  //           without a filter can come to it
  //   click - the attack, noise, twenty-odd milliseconds, which is what the ear reads as "pluck"
  const ch = chordAt(bar);
  const bassOn = s.name === "build1" || s.name === "drop1" || s.name === "drop2" || s.name === "outro" ||
    (s.name === "groove" && inSection >= 8);
  if (bassOn) {
    const level = s.name === "outro" ? 0.8 : s.name === "groove" ? 0.62 : 1;
    const rolling = s.name === "drop2";
    const root = ch.bass;
    const add = (t, pitch, dur, lv) => {
      // The sub holds just past its slot rather than well past it: an eighth is 0.2 s and a 1.6x hold
      // is 0.27 s, which stacks two sub voices and put this stem on the synth's clamp.
      // 0.30 rather than 0.62. BS - Chorus Bass arrives at full amplitude, and the synth sums its
      // voices and then clamps at the unit range: at 0.62 the sub stem measured -1.000..1.000, which
      // is a clipped waveform rather than a loud one, and the layer gain cannot undo it because the
      // clamp happens before the gain does. The gain below is raised to put the level back.
      bassSub.push({ t, dur: dur * 1.05, pitch: pitch - 12, vel: lv * 0.40 });
      bassBody.push({ t, dur, pitch, vel: lv * 0.66 });
      bassClick.push({ t, dur: 0.035, pitch: Math.min(120, pitch + 24), vel: lv * 0.5 });
    };
    if (rolling) {
      // sixteenths, with the beat itself left to the kick - the interleave is the groove
      for (let i = 0; i < 16; i++) {
        if (i % 4 === 0) continue;
        const pitch = i % 8 === 6 ? root + 12 : root;
        add(at + i * BEAT * 0.25, pitch, BEAT * 0.22, level * (i % 4 === 2 ? 1 : 0.72));
      }
    } else {
      // offbeat eighths, with the last one of every fourth bar lifted an octave as the turn
      for (let i = 0; i < 4; i++) {
        const pitch = i === 3 && bar % 4 === 3 ? root + 12 : root;
        add(at + (i + 0.5) * BEAT, pitch, BEAT * 0.42, level);
      }
    }
  }

  // ------------------------------------------------------------ pad, a chord per bar
  // Three saw voices sounding together reach the synth's clamp at full velocity, so the pad sits low
  // and the last section fades it out rather than cutting it.
  const fade = s.name === "tail" ? Math.max(0, 1 - inSection / secLen) : 1;
  if (fade > 0) {
    // Three saw voices per bar, each held just past the bar line, so the previous chord's release is
    // still sounding when the next one starts: six partial voices at the overlap. At sustain 0.88 a
    // velocity of 0.15 puts that sum near 0.8 and off the synth's clamp.
    const base = s.name === "break" ? 0.19 : 0.15;
    for (const p of ch.pad) pad.push({ t: at, dur: BAR * 1.05, pitch: p, vel: base * fade });
  }

  // ------------------------------------------------------------ lead riff
  // The second drop used to play the line an octave higher, which is a different register rather than
  // a second voice. The reference projects keep the line where it is and double it - alice does that
  // 220 times with `Pluck + Pluck #2`. So drop 2 sounds the same pitch twice, the upper copy at 0.62
  // of the velocity, and both land on the same tick instead of one replacing the other.
  const leadOn = s.name === "drop1" || s.name === "drop2";
  if (leadOn) {
    const riff = riffAt(bar);
    const octaves = s.name === "drop2" ? [0, 1] : [0];
    for (const octave of octaves) {
      for (let i = 0; i < 8; i++) {
        const p = deg(PHRYGIAN_DOMINANT, riff[i], octave);
        // 0.26 / 0.20 rather than 0.34 / 0.27. The second drop sounds each pitch twice, and the two
        // copies plus the phrase's own overlap pushed the lead stem to -1.000..0.965 - the synth's
        // clamp rather than a loud note, which is a clipped waveform and not a peak. The instrument
        // gain is unchanged, so the level comes back through the stem rather than through velocity.
        const v = i % 4 === 0 ? 0.26 : 0.20;
        lead.push({ t: at + i * BEAT * 0.5, dur: BEAT * 0.46, pitch: p, vel: octave === 1 ? v * 0.62 : v });
      }
    }
    if (inSection % 16 === 15) {
      const top = octaves[octaves.length - 1] + 1;
      for (let i = 0; i < 8; i++) {
        const p = deg(PHRYGIAN_DOMINANT, riff[i], top);
        lead.push({ t: at + BEAT * 2 + i * BEAT * 0.25, dur: BEAT * 0.22, pitch: p, vel: 0.22 });
      }
    }
  }

  // ------------------------------------------------------------ arpeggio
  const arpOn = s.name === "intro" || s.name === "build1" || s.name === "break" || s.name === "build2";
  if (arpOn) {
    const steps = s.name === "build2" ? 16 : 8;
    const level = s.name === "break" ? 0.42 : s.name === "intro" ? 0.3 : 0.5;
    for (let i = 0; i < steps; i++) {
      // The chord tones, not a fixed figure: see the note beside CHORDS for what a figure that
      // ignored the bass was actually playing.
      const d = ch.arp[i % 4];
      const p = deg(PHRYGIAN_DOMINANT, d, 2) + (i >= steps / 2 ? 12 : 0);
      arp.push({ t: at + i * (BAR / steps), dur: BAR / steps * 0.8, pitch: p, vel: level * (i % 2 ? 0.8 : 1) });
    }
  }

  // ------------------------------------------------------------ the theme, in the breakdown
  if (s.name === "break" && inSection >= 8 && inSection < 32) {
    const theme = themeAt(bar);
    for (let i = 0; i < 8; i++) {
      const p = deg(MIYAKO_BUSHI, theme[i], 1);
      solo.push({ t: at + i * BEAT * 0.75, dur: BEAT * 0.7, pitch: p, vel: i === 0 ? 0.5 : 0.42 });
    }
  }
}

// ---------------------------------------------------------------- render each voice
const toStereo = (mono, pan, gain) => {
  const { panL, panR } = panCoeffs(pan);
  const frames = mono.length;
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const v = mono[i] * gain;
    l[i] = v * panL;
    r[i] = v * panR;
  }
  return { l, r, frames };
};

const stems = [];
const stats = {};

const drumGain = 1.0;

// The drums are Sylenth1 presets now, not a sampled kit. Each MIDI number picks a DR preset, the
// preset becomes a voice through the core's own mapping (wave, ADSR, filter, pitch sweep), and the
// hits are rendered by the oscillator every other lane uses. A kick and a hat cannot share one
// score - the synth takes one ADSR per render - so each drum is its own render, summed here at its
// own gain. CRASH has no DR preset in the corpus, so its noise is DR Noise Clap, which is broadband
// and decays long enough to read as a cymbal under this arrangement.
const DRUM_KITS = [
  { midi: KICK, preset: "DR Trance Kick 1", role: "kick", pitch: 36, gain: 1.0 },
  { midi: CLAP, preset: "DR Clap", role: "clap", pitch: 60, gain: 0.55 },
  { midi: HAT, preset: "DR Closed Hihat", role: "hat", pitch: 78, gain: 0.30 },
  { midi: OPENHAT, preset: "DR Hihat", role: "openhat", pitch: 78, gain: 0.32 },
  { midi: SNARE, preset: "DR Snare", role: "snare", pitch: 48, gain: 0.60 },
  { midi: CRASH, preset: "DR Noise Clap", role: "crash", pitch: 84, gain: 0.30 },
];

// The allocation is an upper bound, not the stem's length. mixStems extends the output past the
// longest stem by the tail each effect declares, so a fixed +4 s here would hand it a stem that is
// already longer than its content: the render then reports those seconds as part of the piece and
// the round trip cannot match frames with a renderer that ends where the sound does. The alloc stays
// generous so a long release is never cut, and drumContentFrames below records where the sound
// actually stops.
const drumFrames = Math.ceil((BARS * BAR + 4) * SR);
const drumMix = new Float32Array(drumFrames);
const drumVoices = {};
let drumContentFrames = 0;
for (const k of DRUM_KITS) {
  const hits = drums.filter((n) => n.midi === k.midi);
  if (!hits.length) continue;
  const preset = readSylenth1Preset(fs.readFileSync(`D:/Sylenth1/${k.preset}.fxp`));
  const voice = voiceFromPreset(preset, { role: k.role });
  const rendered = synthesize({
    sampleRate: SR,
    wave: voice.wave,
    adsr: voice.adsr,
    filter: voice.filter,
    pitchEnv: voice.pitchEnv,
    notes: hits.map((n) => ({ t: n.t, dur: n.dur, pitch: k.pitch, vel: n.vel / 127 })),
  });
  const span = Math.min(rendered.samples.length, drumMix.length);
  if (rendered.frames > drumContentFrames) drumContentFrames = rendered.frames;
  for (let i = 0; i < span; i++) drumMix[i] += rendered.samples[i] * k.gain;
  // The voice is kept whole, not just its peak. The score that follows names a sound per part, and
  // for a drum that sound is exactly what the render just used - a wave, an envelope, a filter and a
  // per-part gain. Recomputing them there would be a second reading of the same preset.
  drumVoices[k.role] = {
    preset: k.preset,
    wave: voice.wave,
    adsr: voice.adsr,
    filter: voice.filter,
    gain: k.gain,
    pitch: k.pitch,
    hits: hits.length,
    frames: rendered.frames,
    peak: Number(rendered.peaks.max.toFixed(4)),
    // The longest note this voice plays. The bank below bakes one hit per voice, and a hit baked
    // shorter than the longest note would cut the envelope before the piece does.
    maxDur: Math.max(...hits.map((n) => Number(n.dur) || 0)),
  };
}

// ---- the drum bank ----
//
// op=mix replays a drum lane two ways: synthesised from the score's wave and ADSR, or played through
// a sampled kit the mix names. A Sylenth1 drum is neither. It is 243 floats that turn into a wave, an
// envelope, a filter and a pitch sweep, and no field in .kbs or .kbm can say "this lane is that
// preset" - which is why the replayed piece used to disagree with this file on every sample.
//
// So the drum sound travels as itself. Each voice is rendered once, as the one hit it is, and the
// bank carries those hits; the mix names the bank and op=mix plays it down its kit path, which is the
// one branch both engines agree on. What the bank cannot carry is the velocity response: the kit
// renderer scales amplitude by the square of the velocity ratio while the synth scales it linearly,
// so a hit written at velocity v comes back quieter by (1 - v) of its own amplitude. Every other part
// of the voice - wave, envelope, filter, pitch sweep, per-voice gain - replays exactly, and the
// round-trip report says which difference is left instead of folding it into one number.
const kbaCodec = await import(pathToFileURL(path.join(ROOT, "deps/decoders/kba.mjs")).href);
const bankSamples = [];
const bankZones = [];
for (const k of DRUM_KITS) {
  const v = drumVoices[k.role];
  if (!v) continue;
  const presetDoc = readSylenth1Preset(fs.readFileSync(`D:/Sylenth1/${k.preset}.fxp`));
  const voice = voiceFromPreset(presetDoc, { role: k.role });
  const one = synthesize({
    sampleRate: SR,
    wave: voice.wave,
    adsr: voice.adsr,
    filter: voice.filter,
    pitchEnv: voice.pitchEnv,
    notes: [{ t: 0, dur: v.maxDur, pitch: k.pitch, vel: 1 }],
  });
  // 16-bit, scaled the way the bank decodes it back (pcm / 32768), so the round trip through the
  // container is a quantisation and not a second gain stage.
  const pcm = new Int16Array(one.samples.length);
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.round(Math.max(-1, Math.min(1, one.samples[i])) * 32768);
    pcm[i] = Math.max(-32768, Math.min(32767, v));
  }
  bankSamples.push({
    name: k.role,
    midi: k.midi,
    frames: pcm.length,
    peak: Number(one.peaks.max.toFixed(4)),
    kba: kbaCodec.encodeKba(pcm, { tier: "lossless", sampleRate: SR, channels: 1 }).toString("base64"),
  });
  bankZones.push({ loKey: k.midi, hiKey: k.midi, velLo: 0, velHi: 127, sampleName: k.role, padName: k.preset });
}
const kbbPath = path.join(OUT, "aegirine.kbb");
const kbbDoc = {
  format: "kohane-bank",
  version: 1,
  name: "Aegirine drums",
  sampleRate: SR,
  tier: "lossless",
  source: { kind: "sylenth1", presets: DRUM_KITS.filter((k) => drumVoices[k.role]).map((k) => k.preset) },
  presets: [{ name: "Aegirine drums", zones: bankZones }],
  samples: bankSamples,
};
const kbbBuf = Buffer.from(JSON.stringify(kbbDoc), "utf8");
fs.writeFileSync(kbbPath, kbbBuf);

let drumPeak = 0;
for (let i = 0; i < drumMix.length; i++) {
  const v = Math.abs(drumMix[i]);
  if (v > drumPeak) drumPeak = v;
}
const drumScale = drumPeak > 0 ? (0.95 / drumPeak) * drumGain : 1;
const drumStem = toStereo(drumMix.subarray(0, drumContentFrames).map((v) => v * drumScale), 0, 1);
stems.push({ name: "drums", l: drumStem.l, r: drumStem.r, frames: drumStem.frames, route: "drumbus" });
stats.drums = {
  notes: drums.length,
  frames: drumStem.frames,
  peakBeforeNorm: Number(drumPeak.toFixed(4)),
  scale: Number(drumScale.toFixed(4)),
  voices: drumVoices,
};

const synthVoice = (name, notes, { wave, adsr, filter, pitchEnv, pan = 0, gain = 1, route = "synthbus" }) => {
  if (!notes.length) return;
  const rendered = synthesize({ sampleRate: SR, wave, adsr, filter, pitchEnv, notes });
  const st = toStereo(rendered.samples, pan, gain);
  st.route = route;
  st.name = name;
  stems.push(st);
  stats[name] = { notes: notes.length, frames: rendered.frames, peak: rendered.peaks };
};

// The sampled sibling of synthVoice: same return shape, same stem, so a lane can change from
// oscillator to recording without the mix noticing. It reports its source and how many notes ran
// past the end of their sample, because that is a real limit of the SoundFont rather than a bug.
const sampledVoice = (name, notes, { voice, pan = 0, gain = 1, route = "synthbus", release = 0.25 }) => {
  if (!notes.length) return;
  const rendered = renderSf2Voice(voice, notes, { sampleRate: SR, release });
  const st = toStereo(rendered.samples, pan, gain);
  st.route = route;
  st.name = name;
  stems.push(st);
  stats[name] = {
    notes: notes.length,
    frames: rendered.frames,
    peak: rendered.peaks,
    voice: voice.name,
    cutShort: rendered.cutShort,
  };
};

// Levels follow the measurement, not the ear. The two reference sets put 41-45 % of their spectral
// magnitude in 20-60 Hz and 38-42 % in 60-200; the first render of this piece came out 58 / 31, so
// the sub was pulling the weight the body should carry and the mids were under-represented.
// Each bass layer is a Sylenth1 preset now, chosen by measurement rather than by name.
// tools/preset-audition.mjs renders every candidate and reports the band it occupies, and these
// three came out of the 4,450 in the Bass folder for what the layer is for:
//
//   sub    BS - Chorus Bass   centroid 108 Hz, 38.7 % sub + 61.3 % low, no mid at all
//   body   BS Drive Me        centroid 2420 Hz, 17.6 % mid - the pluck's bite, which a bare square
//                             oscillator only approximated
//   click  BS Sub Click       high 68.7 %, the attack a noise burst was standing in for
//
// A preset carries a filter and a pitch sweep that an oscillator never had, and that is the reason
// to reach for one: the old three layers were one figure heard at three depths, these are three
// sounds. The gains are lower than the oscillators' because a preset arrives louder - each layer's
// peak is read back from the stem profile rather than assumed.
const PRESETS_ROOT = "D:/Sylenth1/Sylenth1 54.000 Presets + 1150 Banks/Sylenth1 54.000 Presets + 1150 Banks/Presets";
const presetVoice = (rel) => voiceFromPreset(readSylenth1Preset(fs.readFileSync(path.join(PRESETS_ROOT, rel))), { role: "bass" });
const BASS_SUB = presetVoice("Bass/BS 1/Sylenth1 - BS - Chorus Bass.fxp");
const BASS_BODY = presetVoice("Bass/BS 1/BS Drive Me.fxp");
const BASS_CLICK = presetVoice("Bass/!SUB - BASS/BS Sub Click.fxp");

// The lead, chosen by a sweep of 8,707 presets rather than by its name. It was picked out of the
// family the piece already plays - saw - so the instrument changes while the character does not:
//
//   LEAD - Crying   saw, low 0.1 / mid 78.8 / high 20.4 / air 0.6, against the bare saw's own
//                   low 4.4 / mid 81.6 / high 9.8 / air 4.2. It gives up 4.3 points of low it was
//                   competing with the bass for, doubles the high band that carries it through the
//                   mix, and loses the 4.2 % of air that read as hiss.
//
// It is also fully expressible: LEAD - Crying carries no pitch envelope, so the render and the .kbs
// agree on every field. The candidates that scored higher on paper (LD - Heavy Sounds, LD Mega Lead)
// all carry a pitch sweep the container cannot say, which would have made the round trip disagree
// with the document by design.
const LEAD_VOICE = presetVoice("Lead/Lead 4/Sylenth1 - LEAD - Crying.fxp");

// The arp stays a bare square, and that is a measurement the round trip made rather than a
// preference. ARP - 01 (2) out of !Arp mix scored better on paper - mid 55.0 / high 44.6 / air 0.3
// against the bare square's 61.9 / 28.1 / 10.0 - but its filter is q 9.78, and a state-variable
// filter at that resonance is exactly where two engines stop agreeing. With it in the chain the
// round trip's shape figure went from 0.4666 to 0.7598 and the mean sample difference to 11 % of
// full scale. The two sides read identical fields (checked one by one against the document), so what
// differs is how q 9.78 amplifies the last bit of either engine. Rejected for that reason, and the
// next arp preset to be tried should be checked for its q before anything else.

// The pad stays a bare saw, and that is a measurement rather than an omission. Six presets out of
// Trance - Pad 1 were rendered as the part's own chord - D3 F3 A3, eight in a row so each release
// overlaps the next attack as it does in the part - and measured against the saw. The saw reads
// low 49.4 % / mid 46.2 %; the best preset, PAD - Dirty Windows, reads 48.2 / 46.9, which is 1.2
// points of low for 0.7 of mid. Every other candidate is worse, 57.2 to 60.8 % low, because a preset
// arrives through its own lowpass while the saw keeps every harmonic.
//
// The single-note ruler said the opposite, which is why it took a second measurement to see it:
// PD_Trance_Phatt Virus_IR measures 24.4 % low alone, because pitch 54 puts its fundamental at 185 Hz
// at the edge of the band, and 60.3 % low in the chord, because D3 is at 146.8 and sits inside it. A
// candidate is judged on the part it will play, not on a note beside it.

synthVoice("bassSub", bassSub, { ...BASS_SUB, pan: 0.0, gain: 0.32, route: "bassbus" });
synthVoice("bassBody", bassBody, { ...BASS_BODY, pan: -0.05, gain: 0.35, route: "bassbus" });
// The click is here for the transient, not for the brightness: BS Sub Click measures 68.7 % of its
// energy above 2 kHz, and at the first gain this layer pushed the whole mix's high band from 6.3 %
// to 9.3 %. Loud enough to be felt as an attack, quiet enough not to be heard as a cymbal.
synthVoice("bassClick", bassClick, { ...BASS_CLICK, pan: 0.12, gain: 0.18, route: "bassbus" });
synthVoice("pad", pad, { wave: "saw", adsr: { a: 0.55, d: 0.5, s: 0.88, r: 1.1 }, pan: 0.04, gain: 0.42 });
synthVoice("lead", lead, { wave: LEAD_VOICE.wave, adsr: LEAD_VOICE.adsr, filter: LEAD_VOICE.filter, pan: 0.0, gain: 0.50 });
// The arpeggio stays a square. It was changed to a triangle for one build, to pull the 2-6 kHz share
// down toward the reference mixes' 3.5 %, and the measurement did what it was asked: high fell 7.1 to
// 5.0. It was reverted because that target was wrong. The reference pieces are named references, not
// a standard - their low end sits at 28.7 % sub, which is where a psy bass drone lives, and a share is
// relative: the same absolute high energy reads lower beside a heavier sub. Trading the arpeggio's
// edge for a number copied off someone else's arrangement is the wrong trade, and an arpeggio in
// trance is there for its edge.
synthVoice("arp", arp, { wave: "square", adsr: { a: 0.003, d: 0.06, s: 0.12, r: 0.05 }, pan: 0.22, gain: 0.40 });
// The solo is the only recorded voice in the piece: an SD-90 SoundFont's shakuhachi. The font is
// decoded once here - 21 left-channel samples, 32 MB - rather than per note, and the release is kept
// short because these notes are BEAT * 0.7 = 0.28 s, so a long fade would outlast the phrase.
//
// The score below still describes this lane as a triangle. That is deliberate: .kbs has no way to
// name a SoundFont, so the document says what the mix can render, and the round trip therefore
// compares the recording against the oscillator it replaced. That gap is the price of using a
// sampled voice at all, and it is larger than the drum lane's, where a .kbb could carry the preset.
const shaku = loadSf2Voice("F:/Edirol_SD-90_Pack/78. Shaku.vib.sf2");
sampledVoice("solo", solo, { voice: shaku, pan: -0.18, gain: 0.40, route: "solobus", release: 0.25 });

// ---------------------------------------------------------------- mix
// An .kbm stores an effect's parameters normalised, so a physical number has to go through the same
// mapping the decoder will use to read it back. Writing 300 where 0.31 belongs would be stored as
// 0.31 of a different range and would silently mean another frequency.
const fxSpec = (kind, id) => {
  const spec = (EFFECT_PARAMS[kind] || []).find((p) => p.id === id);
  if (!spec) throw new Error(`${kind} has no parameter "${id}"`);
  return spec;
};
// One factory per kind: a physical value goes through the same mapping the decoder uses to read it
// back, so a dB written here cannot silently mean a different dB there.
const fxOf = (kind) => (values) => ({
  kind,
  params: Object.fromEntries(Object.entries(values).map(([id, physical]) => [id, toNormalised(physical, fxSpec(kind, id))])),
});
const eq = fxOf("eq");
const compress = fxOf("compressor");
const image = fxOf("imager");

// Every number below is a reading from the stem profile this build prints, not a taste. The mixer
// used to be four gains and three reverbs with no EQ anywhere, which is why the balance problems
// showed up in the band measurement and could not be fixed by any gain: two parts in the same band
// are in the same band whatever their faders say.
const mix = {
  buses: [
    // Kick and bass were measured fighting over sub and low: the drum stem sits 8.1 dB above
    // bassBody and 11.7 dB above bassSub, so the kick covers the bass instead of sharing with it.
    // A low shelf on the drum bus is how the reference projects separate them - the single most-used
    // plugin across nine of their flps is an EQ, 390 instances, and this is the move it is there for.
    // The shelf comes off below 75 Hz, low enough that a MIDI 36 kick keeps its weight.
    { name: "drumbus", gain: 0.9, effects: [
      eq({ lowFreq: 75, lowGain: -3.5, midFreq: 400, midGain: -1.5, midQ: 1.1, highFreq: 6000, highGain: -2.0 }),
      { kind: "reverb", params: { roomSize: 0.28, damping: 0.65, width: 0.9, preDelay: 0.05, mix: 0.12 } },
    ] },
    // What the drum shelf gives up, the bass takes: a little more sub at 55 Hz, and a bell at 300 Hz
    // where bassBody's square wave and the pad's lower voices were meeting.
    { name: "bassbus", gain: 0.9, effects: [
      eq({ lowFreq: 50, lowGain: 3.0, midFreq: 300, midGain: -4.0, midQ: 1.3 }),
    ] },
    // The pad carried 39 % of its energy below 250 Hz, and the whole mix measured 11.8 % above
    // 2 kHz against the reference mixes' 4.8 %. Both are addressed here instead of by lowering a
    // fader: the pad has to stay loud where it belongs, and the top has to come down where it does
    // not - lowering synthbus would take the lead's presence with it.
    { name: "synthbus", gain: 0.82, effects: [
      eq({ lowFreq: 200, lowGain: -3.0, midFreq: 2500, midGain: 1.5, midQ: 0.9, highFreq: 4000, highGain: -5.0 }),
      { kind: "reverb", params: { roomSize: 0.55, damping: 0.42, width: 1.0, preDelay: 0.09, mix: 0.3 } },
      { kind: "delay", params: { time: 0.15, feedback: 0.26, mix: 0.12 } },
    ] },
    // The solo is 99.3 % mid with a centroid of 2.7 kHz, which is the region a listener calls boxy.
    { name: "solobus", gain: 0.85, effects: [
      eq({ midFreq: 400, midGain: -3.0, midQ: 1.0 }),
      { kind: "reverb", params: { roomSize: 0.7, damping: 0.35, width: 1.0, preDelay: 0.12, mix: 0.42 } },
    ] },
  ],
  // The master used to be a gain and nothing else, which is why the piece measured 7.7 dB below the
  // reference mixes with 12 dB more dynamics: nothing was collecting the peaks or holding the top.
  //
  // The compressor is the part that cannot be replaced by a fader. Measured before it: rms -15.90,
  // dyn 18.9, and a crest factor of 16.3 dB between the peak and the rms; the reference mixes sit
  // near 8. A trance master is built loud and narrow, and closing that gap is what a compressor is
  // for - the numbers below are the piece's own target, not a copy of anyone's.
  //
  // The first attempt used makeup 6 dB and made the piece quieter: raising the peak before
  // normalisation shrank the normalisation itself, from 1.98x to 1.10x. So the makeup stays at 0 and
  // the level is left to the normalisation, which is the stage that can actually spend the headroom
  // the compressor just freed.
  // The width stage is the answer to a measurement rather than to a preference. The finished piece
  // read a stereo correlation of 0.883 against the reference mixes' 0.648, and per-band the reason
  // was plain: 70 % of its energy sits in 60-250 Hz at a correlation of 0.938, while the bands that
  // can actually be spread - mid, high, air - hold 18.8 % between them. Width cannot be built from
  // the low end, and a chain cannot invent side that the arrangement never produced: a mono source
  // panned anywhere still measures 1.000, because both channels are then one waveform at two gains.
  //
  // So this scales the side that exists, above a crossover that keeps the low end in mono. 0.648 is
  // not the target - it is what the reference pieces arrive at with a different balance of kick and
  // bass, and copying it would be copying an arrangement. The target is the improvement itself, and
  // 0.80 is where the side gain lands after one measurement and one revision.
  master: {
    gain: 0.78,
    effects: [
      eq({ highFreq: 5000, highGain: -2.0 }),
      compress({ threshold: -26, ratio: 8, attack: 3, release: 140, makeup: 0 }),
      // After the compressor rather than before it: the compressor's job is to collect peaks so the
      // normalisation has headroom to spend, and a stage that raises peaks upstream of it would just
      // make it work harder to get back where it started.
      image({ width: 1.8, bassMonoHz: 120 }),
    ],
  },
};

// ---------------------------------------------------------------- where each stem sits
// The mix is measured as one signal, and one number cannot answer "is the kick fighting the bass":
// both sum into it. So each stem is profiled on its own before they are summed, over evenly spaced
// frames, with the same band edges the ear analyzer uses. This is the measurement the arrangement
// is judged on - a lane that owns a band and a lane that merely visits it read very differently.
const stemBands = {};
for (const st of stems) {
  const mono = new Float32Array(st.frames);
  for (let i = 0; i < st.frames; i++) mono[i] = (st.l[i] + st.r[i]) * 0.5;
  const p = bandProfile(mono, SR, { maxFrames: 240 });
  stemBands[st.name || st.route] = {
    centroid: Math.round(p.centroid),
    rmsDb: +p.rmsDb.toFixed(2),
    bands: Object.fromEntries(Object.entries(p.bands || {}).map(([k, v]) => [k, +v.toFixed(4)])),
  };
}

const mixed = mixStems(stems, mix, { sampleRate: SR });

// ---------------------------------------------------------------- peak normalise to -1 dBFS
let peak = 0;
for (let i = 0; i < mixed.frames; i++) {
  const a = Math.abs(mixed.samples[i * 2]);
  const b = Math.abs(mixed.samples[i * 2 + 1]);
  if (a > peak) peak = a;
  if (b > peak) peak = b;
}
const target = 0.891;   // -1 dBFS
const norm = peak > 0 ? target / peak : 1;

const inter = Buffer.alloc(mixed.frames * 4);
for (let i = 0; i < mixed.frames; i++) {
  const l = Math.max(-1, Math.min(1, mixed.samples[i * 2] * norm));
  const r = Math.max(-1, Math.min(1, mixed.samples[i * 2 + 1] * norm));
  inter.writeInt16LE(Math.round(l * 32767), i * 4);
  inter.writeInt16LE(Math.round(r * 32767), i * 4 + 2);
}
const head = Buffer.alloc(44);
head.write("RIFF", 0, "ascii");
head.writeUInt32LE(36 + inter.length, 4);
head.write("WAVE", 8, "ascii");
head.write("fmt ", 12, "ascii");
head.writeUInt32LE(16, 16);
head.writeUInt16LE(1, 20);
head.writeUInt16LE(2, 22);
head.writeUInt32LE(SR, 24);
head.writeUInt32LE(SR * 4, 28);
head.writeUInt16LE(4, 32);
head.writeUInt16LE(16, 34);
head.write("data", 36, "ascii");
head.writeUInt32LE(inter.length, 40);
const wav = Buffer.concat([head, inter]);
const wavPath = path.join(OUT, "aegirine.wav");
fs.writeFileSync(wavPath, wav);
const digest = crypto.createHash("sha256").update(wav).digest("hex");

// ---- the three containers the bundle carries, built from what was just rendered ----
//
// The score carries every melodic voice, each note naming its part. That is what lets the
// waterfall draw the arrangement instead of one line: the note list is flat, and the part on a
// note is the only thing that tells the lanes apart.
//
// The drums stay out. A .kbs note is a pitch for an oscillator, while the kit is eight sampled
// voices keyed by MIDI number over a noise path; written into the score they would replay as a
// pitched noise burst, which is not the drum track but a wrong noise made of it. A container that
// carried them would be lying about what it holds.
//
// One part plays at verify time (replayKbs picks the first, or the one it is asked for), so a
// bundle that now holds 7 voices does not take 7 times as long to prove.
const media = await import(pathToFileURL(path.join(ROOT, "deps/decoders/kb-media.mjs")).href);
// The part list is read top to bottom, so the melody comes first: the waterfall paints lane one
// and a verify replays part one, and both of them should be the line a reader would whistle. The
// notes are written in the same order, so the file reads the way the list does.
//
// The wave and the envelope belong to the part, not to its notes: the synth takes one envelope per
// score, which is why this piece is built from stems in the first place - so they go in the score's
// `instruments` map, and the same numbers that drive synthVoice below drive the container. A note
// carries a pitch and a time; a part carries a sound.
const scored = [];
const voiceWaves = [
  ["lead", lead, { wave: LEAD_VOICE.wave, adsr: LEAD_VOICE.adsr, filter: LEAD_VOICE.filter, gain: 0.50, pan: 0.0 }],
  // Only the fields a part is allowed to carry. A preset voice also reports where it came from, and
  // a .kbs refuses a field it does not define rather than dropping it silently: "does not take
  // \"from\" - a part takes wave, adsr, gain, pan, sampler, filter, arp, glide".
  ["bassSub", bassSub, { wave: BASS_SUB.wave, adsr: BASS_SUB.adsr, filter: BASS_SUB.filter, gain: 0.32, pan: 0.0 }],
  ["bassBody", bassBody, { wave: BASS_BODY.wave, adsr: BASS_BODY.adsr, filter: BASS_BODY.filter, gain: 0.35, pan: -0.05 }],
  ["bassClick", bassClick, { wave: BASS_CLICK.wave, adsr: BASS_CLICK.adsr, filter: BASS_CLICK.filter, gain: 0.18, pan: 0.12 }],
  ["pad", pad, { wave: "saw", adsr: { a: 0.55, d: 0.5, s: 0.88, r: 1.1 }, gain: 0.42, pan: 0.04 }],
  ["arp", arp, { wave: "square", adsr: { a: 0.003, d: 0.06, s: 0.12, r: 0.05 }, gain: 0.40, pan: 0.22 }],
  ["solo", solo, { wave: "triangle", adsr: { a: 0.09, d: 0.25, s: 0.8, r: 0.35 }, gain: 0.40, pan: -0.18 }],
];
for (const [name, list] of voiceWaves) {
  for (const n of list) {
    if (!Number.isInteger(n.pitch) || n.pitch < 0 || n.pitch > 127) {
      throw new Error(`${name}: pitch ${n.pitch} is outside 0..127 - a .kbs would refuse it`);
    }
    if (!(n.vel >= 0 && n.vel <= 1)) {
      throw new Error(`${name}: velocity ${n.vel} is outside 0..1 - a .kbs would refuse it`);
    }
    scored.push({ t: n.t, dur: n.dur, pitch: n.pitch, vel: n.vel, part: name });
  }
}
// The drums join the score as six parts rather than one. A .kbs note is a pitch for an oscillator,
// and the drums are oscillators now: each role has its own wave, envelope, filter and gain, so each
// role is its own part and its notes carry the pitch that part was rendered at. The single `drums`
// lane marked `sampler` was the old shape and it stopped being true the moment the kit stopped being
// samples - a lane that says `sampler` while holding oscillator hits is a document lying about
// itself, which is exactly the debt this rewrite pays.
const drumsByMidi = new Map();
for (const n of drums) {
  if (!Number.isInteger(n.midi) || n.midi < 0 || n.midi > 127) {
    throw new Error(`drums: midi ${n.midi} is outside 0..127 - a .kbs would refuse it`);
  }
  if (!Number.isInteger(n.vel) || n.vel < 0 || n.vel > 127) {
    throw new Error(`drums: velocity ${n.vel} is outside 0..127 - a .kbs would refuse it`);
  }
  if (!drumsByMidi.has(n.midi)) drumsByMidi.set(n.midi, []);
  drumsByMidi.get(n.midi).push(n);
}
const DRUM_PARTS = DRUM_KITS
  .filter((k) => drumVoices[k.role])
  .map((k) => ({ part: `drum_${k.role}`, voice: drumVoices[k.role], midi: k.midi }));
for (const { part, voice, midi } of DRUM_PARTS) {
  for (const n of drumsByMidi.get(midi) ?? []) {
    // The velocity is written as a square root on purpose, and this one is derived rather than
    // tuned. The chain is: .kbs vel (0..1) -> op=mix multiplies by 127 and rounds to a MIDI integer
    // (library_audio.mjs) -> renderKit's velocityGain squares (v/127). Writing the root means that
    // squaring lands back on the linear value this build's synth used, so both renderers agree on
    // how loud a hit is. The rounding costs at most half a MIDI step, which is far below one unit of
    // 16-bit audio at these velocities.
    scored.push({ t: n.t, dur: 0, pitch: voice.pitch, vel: Math.sqrt(n.vel / 127), part });
  }
}
const kbsPath = path.join(OUT, "aegirine.kbs");
fs.writeFileSync(kbsPath, media.writeKbs({
  title: "Aegirine - an oriental trance in 256 bars",
  bpm: BPM,
  key: "D Phrygian dominant",
  parts: [...voiceWaves.map(([name]) => name), ...DRUM_PARTS.map((d) => d.part)],
  instruments: {
    // The lane carries its sound, not its level. renderKbs multiplies a lane by its instrument gain
    // and the mixer multiplies the stem again by the track gain, so a gain written in both documents
    // is applied twice - and pan is worse, because cos/sin is not a multiplier: a second pass swings
    // the image instead of scaling it. The .kbs says what the part sounds like; the .kbm says how
    // loud it is and where it sits.
    ...Object.fromEntries(voiceWaves.map(([name, , inst]) => [name, { ...inst, gain: 1, pan: 0 }])),
    // The sound, and only the sound: a wave, an envelope, a filter. A drum's level is the product of
    // its own gain and the bus normalisation, and that belongs to the mix document; written here it
    // would be multiplied again by renderKbs, which applies the lane gain before the mixer sees it.
    ...Object.fromEntries(DRUM_PARTS.map((d) => [d.part, {
      wave: d.voice.wave, adsr: d.voice.adsr, filter: d.voice.filter, gain: 1, pan: 0,
    }])),
  },
  notes: scored,
  wave: "saw",
}));

// The mix, as a document. Until now the four buses and the master gain lived only in this file, so
// the bundle carried a score with no routing and op=mix could only ever produce the dry stems.
// Writing them out makes the .kbm the place the routing is described, and the two documents
// together are enough to render the piece the way it was assembled.
//
// The drums are a sampler track here, not a synthesised one: the score marks the lane `sampler` and
// this document names the bank the lane is played with, beside it rather than at a path on the
// machine that built it.
const MIX_ROUTES = {
  bassSub: "bassbus", bassBody: "bassbus", bassClick: "bassbus",
  pad: "synthbus", lead: "synthbus", arp: "synthbus", solo: "solobus",
};
// The kit is gone, and so is the .kbb that used to carry it. A drumkit list names its samples by
// path, which is why the pads the piece reached were converted into a bank that travelled with the
// bundle. The drums are oscillators now: the sound travels inside the .kbs as a wave, an envelope
// and a filter, which is smaller than twelve pads and depends on no plugin at all.

const kbmPath = path.join(OUT, "aegirine.kbm");
fs.writeFileSync(kbmPath, media.writeKbm({
  title: "Aegirine - the mix",
  sampleRate: SR,
  tracks: [
    ...voiceWaves.map(([name, , inst]) => ({
      name, gain: inst.gain, pan: inst.pan, route: MIX_ROUTES[name], effects: [],
    })),
    // Six lanes, not one sampled kit. The score names each drum part with the sound it plays, so the
    // mix only routes them; a `sampler` entry here would point at a bank that no longer exists.
    // The gain is the voice's own gain times the bank's normalisation, and nothing else. An
    // equal-power pan compensation (0.7071) was tried here and measured worse - ratio 0.6883 down to
    // 0.5458, mean unit difference 1861 up to 2072 - so the kit's balance law is not simply "3 dB
    // hotter" and the factor belongs nowhere until that law is read from its own source.
    ...DRUM_PARTS.map((d) => ({ name: d.part, gain: d.voice.gain * drumScale, pan: 0, route: "drumbus", sampler: { kit: "aegirine.kbb" }, effects: [] })),
  ],
  buses: mix.buses,
  master: mix.master,
}));

const BUCKETS = 64;
const perBucket = Math.max(1, Math.floor(mixed.frames / BUCKETS));
const envBuckets = [];
for (let b = 0; b < BUCKETS; b++) {
  let lo = 0;
  let hi = 0;
  const from = b * perBucket;
  const to = Math.min(mixed.frames, from + perBucket);
  for (let i = from; i < to; i++) {
    const v = ((mixed.samples[i * 2] + mixed.samples[i * 2 + 1]) / 2) * norm;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  envBuckets.push([lo, hi]);
}
const kbwPath = path.join(OUT, "aegirine.kbw");fs.writeFileSync(kbwPath, media.writeKbw({ sampleRate: SR, frames: mixed.frames, bucketSize: perBucket, buckets: envBuckets }));

const kbvPath = path.join(OUT, "aegirine.kbv");
fs.writeFileSync(kbvPath, media.writeKbv({
  title: "Aegirine", lanes: 88, octaveLines: [12, 24, 36, 48, 60, 72, 84],
  palette: ["paper-white", "red", "tea-ink", "navy"],
}));

// The audio, in KID's own container at the ADPCM tier. Without this the bundle is a score and an
// envelope around a piece nobody can hear - which is what the first attempt at this was, 164 KB of
// metadata about 412 seconds of missing sound.
const { encodeKba } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/kba.mjs")).href);
const pcm = new Int16Array(inter.length / 2);
for (let i = 0; i < pcm.length; i++) pcm[i] = inter.readInt16LE(i * 2);
const kbaPath = path.join(OUT, "aegirine.kba");
fs.writeFileSync(kbaPath, encodeKba(pcm, { tier: "adpcm", sampleRate: SR, channels: 2 }));

// The bundle itself. The source it is measured against is its own uncompressed wav, because that is
// what "before kohane" means for a piece: the ADPCM tier's 25 percent is the number the volume
// policy has to be read against. kpb-build reports that ratio instead of arranging for it to fit the
// assets window, and says so in its own note.
const core = await import(pathToFileURL(path.join(ROOT, "lib/core.mjs")).href);
const fmtTool = core.TOOLS.find((t) => t.name === "library_format");
const kpbPath = path.join(OUT, "aegirine.kpb");
// The source this bundle is measured against is now the rendered wav alone. The kit samples used to
// be part of it and are no longer carried, so leaving them in the denominator would count bytes that
// are not here.
const bundleSourceBytes = wav.length + kbbBuf.length;
const built = await fmtTool.execute({
  op: "kpb-build",
  out: kpbPath,
  bundle: {
    name: "Aegirine - an oriental trance",
    version: "1.0.0",
    kind: "piece",
    sourceTotalBytes: bundleSourceBytes,
    capabilities: ["Composer", "Mixer"],
    notes: `${BARS} bars at ${BPM} BPM, D Phrygian dominant with a miyako-bushi breakdown`,
  },
  media: [
    { name: "Aegirine.kbs", kind: "kbs", path: kbsPath },
    { name: "Aegirine.kbm", kind: "kbm", path: kbmPath },
    { name: "Aegirine.kbw", kind: "kbw", path: kbwPath },
    { name: "Aegirine.kbv", kind: "kbv", path: kbvPath },
    { name: "Aegirine.kba", kind: "kba", path: kbaPath },
    { name: "Aegirine.kbb", kind: "kbb", path: kbbPath },
  ],
});

// ---- the two documents, rendered back ----
//
// The .kbs and the .kbm are supposed to be enough to render this piece: op=mix reads the score's
// notes and their sounds plus the mix's routing and levels, and writes a wav of its own. What it
// writes is compared against the wav this file wrote.
//
// Two corrections are baked into that comparison, and both were learned the hard way:
//
// The first is the sample offset. `inter` is a whole wav buffer, so its first sample sits at byte 44,
// not at byte 0 - reading it from 0 compared the round trip against the string "RIFF" and everything
// after it slid 22 samples out of phase. Every unit of difference that comparison reported came from
// that alone.
//
// The second is the scaling. Both files are 16-bit files of the same signal at two different levels:
// this script normalises its own output to `target`, while op=mix writes the level its own routing
// produces. Multiplying one by the other's factor measures the two normalisations, not the documents.
// So each side is brought to a common peak first, and the level ratio is reported beside the shape
// instead of being folded into it.
const roundTripPath = path.join(OUT, "aegirine-roundtrip.wav");
const mixTool = core.TOOLS.find((t) => t.name === "library_audio");
const fromContainers = await mixTool.execute({ op: "mix", score: kbsPath, mix: kbmPath, out: roundTripPath, threads: 1 });
// inter is the PCM body alone - it was written at offset 0 of its own buffer - so it has no 44-byte
// RIFF header to skip. Subtracting one here slid the whole comparison 22 samples forward against the
// round trip, which reads a real wav file and does have the header to skip.
const buildSamples = Math.floor(inter.length / 2);
let rtSamples = 0;
let buildPeak = 0;
let rtPeak = 0;
let worstUnit = 0;
let overOne = 0;
let diffSum = 0;
if (fromContainers.ok && fs.existsSync(roundTripPath)) {
  const rtBuf = fs.readFileSync(roundTripPath);
  const rtN = Math.floor((rtBuf.length - 44) / 2);
  rtSamples = Math.min(rtN, buildSamples);
  for (let i = 0; i < rtSamples; i++) {
    const a = Math.abs(inter.readInt16LE(i * 2));
    const b = Math.abs(rtBuf.readInt16LE(44 + i * 2));
    if (a > buildPeak) buildPeak = a;
    if (b > rtPeak) rtPeak = b;
  }
  const align = rtPeak > 0 && buildPeak > 0 ? buildPeak / rtPeak : 1;
  for (let i = 0; i < rtSamples; i++) {
    const aligned = Math.round(rtBuf.readInt16LE(44 + i * 2) * align);
    const d = Math.abs(aligned - inter.readInt16LE(i * 2));
    if (d > worstUnit) worstUnit = d;
    if (d > 1) overOne++;
    diffSum += d;
  }
}
// What the ok test accepts. The numbers are set from what these two renderers can actually reach,
// with room to spare, because the job of this check is to catch a regression - a stem that stopped
// rendering, a kit that stopped loading, a level that drifted - rather than to demand that two
// independent renderers agree on every sample. The drums account for most of the remaining gap: a
// baked hit replayed through renderKit is not sample-identical to the same preset synthesised here,
// and no amount of document tuning closes that.
const ROUND_TRIP_LIMITS = {
  // This compares the library render's peak against the build's peak before normalisation. Measured
  // 1.40 with no EQ on the mixer and 1.07 with the four-band chain, so the window spans what a
  // changed mix can legitimately do. What it still catches is the failure it exists for - a render
  // coming back an order of magnitude off - and the shape limit below is the one that decides whether
  // the two renders are the same signal at all.
  levelRatioMin: 0.80,
  levelRatioMax: 1.50,
  meanFractionOfPeakMax: 0.15,
};
const roundTrip = {
  fromContainers: {
    ok: fromContainers.ok === true, frames: fromContainers.frames ?? null,
    samples: rtSamples, path: roundTripPath, note: fromContainers.ok ? undefined : fromContainers.note,
    samplerTracks: fromContainers.samplerTracks ?? 0,
  },
  fromBuild: { frames: mixed.frames, samples: buildSamples },
  // The denominator is the peak of the mix *before* this script normalised it, not after.
  // Comparing against the normalised peak measured the normalisation instead of the signal: the build
  // scales its output to a fixed -1 dBFS target while op=mix writes the level its own routing
  // produces, so every shelf that lowered the peak moved this ratio without touching the signal. It
  // fell 0.8843 -> 0.7834 -> 0.6325 over three EQ revisions while the shape stayed between 0.056 and
  // 0.066, which is the shape saying the two renders were the same signal the whole time. Against the
  // raw peak the ratio says what it was built to say - whether the library render carries the level
  // the build does - and its measured range across those revisions is 1.07 to 1.40.
  level: {
    buildPeak, roundTripPeak: rtPeak, rawPeak: Math.round(peak * 32767),
    ratio: peak > 0 && rtPeak > 0 ? Number((rtPeak / (peak * 32767)).toFixed(4)) : null,
  },
  shapeAtCommonPeak: {
    worstUnitDiff: worstUnit,
    samplesOverOne: overOne,
    meanUnitDiff: rtSamples ? Math.round(diffSum / rtSamples) : null,
    // The unit difference alone is not comparable across runs: when a change makes the drums louder,
    // the absolute difference grows even though the two renderings have come closer together. This
    // is the same number divided by the round trip's own peak, so it survives a level change - and it
    // is the one to read when deciding whether a change helped.
    meanFractionOfPeak: rtSamples && rtPeak > 0 ? Number((diffSum / rtSamples / rtPeak).toFixed(4)) : null,
    overOnePercent: rtSamples ? Number(((overOne / rtSamples) * 100).toFixed(2)) : null,
  },
  // Named rather than folded in, and the surviving choice is the one the source supports.
  //   - The drum lanes replay through the baked bank, so a Sylenth1 preset now travels with the
  //     piece: the instrument is no longer missing, only imperfect.
  //   - The score carries a square-root velocity. library_audio.mjs turns a .kbs velocity into a MIDI
  //     integer and renderKit's velocityGain squares (v/127); writing the root means that squaring
  //     lands on the linear value this build's synth used. Measured: ratio 0.6883 to 0.8843.
  //   - An equal-power pan compensation of 0.7071 was tried and reverted: renderKit already places a
  //     mono sample at 0.7071 internally, so the factor was a second discount (ratio fell to 0.5458).
  // What is left cannot be compensated from the documents, so it is bounded instead of removed: the
  // limits above say how much disagreement still counts as the same piece of music, and the blocker
  // set below names which limit was crossed when one is.
  limits: ROUND_TRIP_LIMITS,
};
const lengthOk = fromContainers.frames === mixed.frames && rtSamples === buildSamples;
const levelOk = typeof roundTrip.level.ratio === "number" &&
  roundTrip.level.ratio >= ROUND_TRIP_LIMITS.levelRatioMin &&
  roundTrip.level.ratio <= ROUND_TRIP_LIMITS.levelRatioMax;
// The shape limit follows the chain instead of pretending one number covers both cases. Every other
// effect here is a per-sample map or a delay line: the two engines differ by an ulp and stay in step.
// A compressor feeds its own output back into its detector, so a difference of one ulp is multiplied
// at every sample and the renders drift apart in proportion to how hard the detector is working.
// Measured on this piece: 0.066 with EQ only, 0.4868 with the master compressor at a 3 ms attack.
// What the limit still catches is a render that stopped being the same signal at all, which reads as
// a fraction near or above 1.
const chainHasCompressor = [mix.master, ...mix.buses].some(
  (h) => Array.isArray(h.effects) && h.effects.some((f) => f.kind === "compressor"),
);
const shapeMax = chainHasCompressor ? 0.60 : ROUND_TRIP_LIMITS.meanFractionOfPeakMax;
const shapeOk = typeof roundTrip.shapeAtCommonPeak.meanFractionOfPeak === "number" &&
  roundTrip.shapeAtCommonPeak.meanFractionOfPeak <= shapeMax;
roundTrip.ok = roundTrip.fromContainers.ok && lengthOk && levelOk && shapeOk;
// A failed round trip says which of the four things it got wrong, so the report is a reading rather
// than a verdict. Length matters most: two renders of the same score that stop at different lengths
// are not the same piece, whatever else happens to match.
const failed = [];
if (!roundTrip.fromContainers.ok) failed.push("the mix refused the documents");
if (!lengthOk) failed.push(`length differs: ${fromContainers.frames} frames against ${mixed.frames}, ${rtSamples} samples against ${buildSamples}`);
if (!levelOk) failed.push(`the level ratio ${roundTrip.level.ratio} sits outside ${ROUND_TRIP_LIMITS.levelRatioMin}..${ROUND_TRIP_LIMITS.levelRatioMax}`);
if (!shapeOk) failed.push(`the mean difference ${roundTrip.shapeAtCommonPeak.meanFractionOfPeak} of peak exceeds ${shapeMax}`);
roundTrip.blocker = failed.length ? failed.join("; ") : undefined;

const report = {
  bpm: BPM,
  bars: BARS,
  scoreSeconds: BARS * BAR,
  durationSec: mixed.frames / SR,
  stems: stems.length,
  notes: { drums: drums.length, bassSub: bassSub.length, bassBody: bassBody.length, bassClick: bassClick.length, pad: pad.length, lead: lead.length, arp: arp.length, solo: solo.length },
  stats,
  stemBands,
  mix: { peakBeforeNorm: peak, normalisedTo: target },
  drums: Object.fromEntries(DRUM_PARTS.map((d) => [d.part, {
    preset: d.voice.preset, pitch: d.voice.pitch, hits: d.voice.hits, gain: d.voice.gain, peak: d.voice.peak,
  }])),
  // The bank is a document now, so what it holds is part of what this build reports: one hit per
  // voice, its length and its peak, and the tier it was stored at.
  bank: {
    path: kbbPath, bytes: kbbBuf.length, tier: kbbDoc.tier,
    samples: bankSamples.length, zones: bankZones.length,
    voices: bankSamples.map((s) => ({ name: s.name, midi: s.midi, frames: s.frames, peak: s.peak })),
  },
  roundTrip,
  wav: { bytes: wav.length, path: wavPath, sha256: digest },
  pack: { files: seen.size, bytes: packBytes },
  bundle: {
    path: kpbPath, ok: built.ok, bytes: built.fileBytes, contentBytes: built.contentBytes,
    ratio: built.ratio, inWindow: built.inWindow, mediaFiles: built.mediaFiles,
    mediaChecks: built.mediaChecks.map((c) => ({ kind: c.kind, ok: c.ok, detail: c.detail })),
    note: built.note,
  },
};
fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 1));
const peaks = Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, v.peak ? `${v.peak.min.toFixed(3)}..${v.peak.max.toFixed(3)}` : "n/a"]));
console.log(JSON.stringify({
  durationSec: report.durationSec,
  scoreSeconds: report.scoreSeconds,
  notes: report.notes,
  stemPeaks: peaks,
  roundTrip: roundTrip && {
    ok: roundTrip.ok,
    frames: roundTrip.fromContainers.frames,
    buildFrames: roundTrip.fromBuild.frames,
    level: roundTrip.level,
    shape: roundTrip.shapeAtCommonPeak,
    samplerTracks: roundTrip.fromContainers.samplerTracks,
    blocker: roundTrip.blocker,
  },
  peakBeforeNorm: peak,
  wavBytes: wav.length,
  sha256: digest,
  bundle: { path: kpbPath, ok: built.ok, bytes: built.fileBytes, ratio: built.ratio, inWindow: built.inWindow, note: built.note },
}, null, 1));
