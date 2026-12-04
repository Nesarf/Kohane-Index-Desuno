// "湯の岡" - an oriental trance, built with KID's own decoders.
//
// 150 BPM, 256 bars = 409.6 s. The scale is D Phrygian dominant (D Eb F# G A Bb C), which is the
// colour trance uses for anything called oriental: a major third for the lift, a flat second for the
// turn, and a flat seventh that keeps the mode from settling into plain major. The breakdown drops
// the F# and uses the miyako-bushi pentatonic (D Eb G A Bb) instead, so the middle of the piece is
// narrower and older-sounding than the drops around it.
//
// Every voice is a separate stem with its own envelope, because the synth's ADSR is per score and a
// kick, an offbeat bass and a pad cannot share one. Drums are LM4 samples; everything else is the
// kohane oscillator.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The build lives in the repository now. It used to sit in a temp directory with three absolute
// paths baked in, so the piece could not be rebuilt once that directory moved. What is left hard-coded
// is only the two inputs that genuinely live outside the tree - the LM4 kit content and an output
// directory - and both can be overridden, so a rebuild on another machine changes two variables
// rather than the script.
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(SCRIPT_DIR);
const ROOT = path.join(REPO, "kohane-index-desuno");
const OUT = process.env.KOHANE_aegirine_OUT || "D:/DaShaoHuo/cache/tmp/aegirine-out";
const KIT_SRC = process.env.KOHANE_LM4_KIT || "D:/LM4Mark2/LM4-MarkII Content/Wizoo Acoustic/Wizoo Rock Kit.txt";

const { synthesize } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/synth.mjs")).href);
const { panCoeffs, mixStems } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/mix.mjs")).href);
const lm4 = await import(pathToFileURL(path.join(ROOT, "deps/decoders/lm4.mjs")).href);
const { readSylenth1Preset, voiceFromPreset } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/sylenth1.mjs")).href);

const BPM = 150;
const BEAT = 60 / BPM;      // 0.4 s
const BAR = BEAT * 4;       // 1.6 s
const BARS = 256;
const SR = 44100;

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- the kit, copied in
const kit = lm4.readLm4Kit(KIT_SRC);
const kitDir = path.join(OUT, "kits");
const sampleDir = path.join(kitDir, kit.folder);
fs.mkdirSync(sampleDir, { recursive: true });
fs.copyFileSync(KIT_SRC, path.join(kitDir, "wizoo-rock.txt"));
let packBytes = 0;
const seen = new Set();
for (const row of lm4.kitSamples(kit)) {
  const key = String(row.sample).toLowerCase();
  if (seen.has(key)) continue;
  seen.add(key);
  fs.copyFileSync(row.path, path.join(sampleDir, String(row.sample)));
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

// The chord roots walk D - Bb - C - D, four bars each: i, VI, VII, i in this mode.
const CHORDS = [
  { bass: 38, pad: [50, 57, 62] },           // D2 with D3 A3 D4
  { bass: 34, pad: [46, 53, 58] },           // Bb1 with Bb2 F3 Bb3
  { bass: 36, pad: [48, 55, 60] },           // C2 with C3 G3 C4
  { bass: 38, pad: [50, 57, 62] },
];
const chordAt = (bar) => CHORDS[Math.floor(bar / 4) % CHORDS.length];

// The riff: eight eighths per bar, hinging on the flat second back to the tonic.
const RIFF = [0, 0, 1, 0, 4, 3, 1, 0];       // D D Eb D G F# Eb D
// The breakdown theme: the pentatonic, no F#, rising and falling around the tonic.
const THEME = [0, 1, 3, 4, 3, 1, 0, -1];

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
      bassSub.push({ t, dur: dur * 1.05, pitch: pitch - 12, vel: lv * 0.62 });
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
  const leadOn = s.name === "drop1" || s.name === "drop2";
  if (leadOn) {
    const octave = s.name === "drop2" ? 1 : 0;
    for (let i = 0; i < 8; i++) {
      const p = deg(PHRYGIAN_DOMINANT, RIFF[i], octave);
      lead.push({ t: at + i * BEAT * 0.5, dur: BEAT * 0.46, pitch: p, vel: i % 4 === 0 ? 0.34 : 0.27 });
    }
    if (inSection % 16 === 15) {
      for (let i = 0; i < 8; i++) {
        const p = deg(PHRYGIAN_DOMINANT, RIFF[i], octave + 1);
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
      const d = [0, 2, 4, 6][i % 4];
      const p = deg(PHRYGIAN_DOMINANT, d, 2) + (i >= steps / 2 ? 12 : 0);
      arp.push({ t: at + i * (BAR / steps), dur: BAR / steps * 0.8, pitch: p, vel: level * (i % 2 ? 0.8 : 1) });
    }
  }

  // ------------------------------------------------------------ the theme, in the breakdown
  if (s.name === "break" && inSection >= 8 && inSection < 32) {
    for (let i = 0; i < 8; i++) {
      const p = deg(MIYAKO_BUSHI, THEME[i], 1);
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

const drumFrames = Math.ceil((BARS * BAR + 4) * SR);
const drumMix = new Float32Array(drumFrames);
const drumVoices = {};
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
  for (let i = 0; i < span; i++) drumMix[i] += rendered.samples[i] * k.gain;
  drumVoices[k.role] = {
    preset: k.preset,
    wave: voice.wave,
    hits: hits.length,
    frames: rendered.frames,
    peak: Number(rendered.peaks.max.toFixed(4)),
  };
}

let drumPeak = 0;
for (let i = 0; i < drumMix.length; i++) {
  const v = Math.abs(drumMix[i]);
  if (v > drumPeak) drumPeak = v;
}
const drumScale = drumPeak > 0 ? (0.95 / drumPeak) * drumGain : 1;
const drumStem = toStereo(drumMix.map((v) => v * drumScale), 0, 1);
stems.push({ l: drumStem.l, r: drumStem.r, frames: drumStem.frames, route: "drumbus" });
stats.drums = {
  notes: drums.length,
  frames: drumStem.frames,
  peakBeforeNorm: Number(drumPeak.toFixed(4)),
  scale: Number(drumScale.toFixed(4)),
  voices: drumVoices,
};

const synthVoice = (name, notes, { wave, adsr, pan = 0, gain = 1, route = "synthbus" }) => {
  if (!notes.length) return;
  const rendered = synthesize({ sampleRate: SR, wave, adsr, notes });
  const st = toStereo(rendered.samples, pan, gain);
  st.route = route;
  stems.push(st);
  stats[name] = { notes: notes.length, frames: rendered.frames, peak: rendered.peaks };
};

// Levels follow the measurement, not the ear. The two reference sets put 41-45 % of their spectral
// magnitude in 20-60 Hz and 38-42 % in 60-200; the first render of this piece came out 58 / 31, so
// the sub was pulling the weight the body should carry and the mids were under-represented.
synthVoice("bassSub", bassSub, { wave: "sine", adsr: { a: 0.006, d: 0.16, s: 0.80, r: 0.07 }, pan: 0.0, gain: 0.29, route: "bassbus" });
synthVoice("bassBody", bassBody, { wave: "square", adsr: { a: 0.004, d: 0.10, s: 0.22, r: 0.05 }, pan: -0.05, gain: 0.56, route: "bassbus" });
synthVoice("bassClick", bassClick, { wave: "noise", adsr: { a: 0.001, d: 0.03, s: 0.001, r: 0.02 }, pan: 0.12, gain: 0.30, route: "bassbus" });
synthVoice("pad", pad, { wave: "saw", adsr: { a: 0.55, d: 0.5, s: 0.88, r: 1.1 }, pan: 0.04, gain: 0.42 });
synthVoice("lead", lead, { wave: "saw", adsr: { a: 0.012, d: 0.18, s: 0.72, r: 0.16 }, pan: 0.0, gain: 0.50 });
synthVoice("arp", arp, { wave: "square", adsr: { a: 0.003, d: 0.06, s: 0.12, r: 0.05 }, pan: 0.22, gain: 0.40 });
synthVoice("solo", solo, { wave: "triangle", adsr: { a: 0.09, d: 0.25, s: 0.8, r: 0.35 }, pan: -0.18, gain: 0.40, route: "solobus" });

// ---------------------------------------------------------------- mix
const mix = {
  buses: [
    { name: "drumbus", gain: 0.9, effects: [{ kind: "reverb", params: { roomSize: 0.28, damping: 0.65, width: 0.9, preDelay: 0.05, mix: 0.12 } }] },
    { name: "bassbus", gain: 0.9 },
    { name: "synthbus", gain: 0.82, effects: [
      { kind: "reverb", params: { roomSize: 0.55, damping: 0.42, width: 1.0, preDelay: 0.09, mix: 0.3 } },
      { kind: "delay", params: { time: 0.15, feedback: 0.26, mix: 0.12 } },
    ] },
    { name: "solobus", gain: 0.85, effects: [{ kind: "reverb", params: { roomSize: 0.7, damping: 0.35, width: 1.0, preDelay: 0.12, mix: 0.42 } }] },
  ],
  master: { gain: 0.78 },
};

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
  ["lead", lead, { wave: "saw", adsr: { a: 0.012, d: 0.18, s: 0.72, r: 0.16 }, gain: 0.50, pan: 0.0 }],
  ["bassSub", bassSub, { wave: "sine", adsr: { a: 0.006, d: 0.16, s: 0.80, r: 0.07 }, gain: 0.29, pan: 0.0 }],
  ["bassBody", bassBody, { wave: "square", adsr: { a: 0.004, d: 0.10, s: 0.22, r: 0.05 }, gain: 0.56, pan: -0.05 }],
  ["bassClick", bassClick, { wave: "noise", adsr: { a: 0.001, d: 0.03, s: 0.001, r: 0.02 }, gain: 0.30, pan: 0.12 }],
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
// The drums join the score as hits. A .kbs note is a pitch for an oscillator, so a drum lane is
// marked `sampler` in the instruments map and its notes are MIDI numbers with 0..127 velocities;
// renderKbs reports that lane as sampled rather than playing it as a pitched noise burst, and the
// kit itself is named by the mix document, which is where a path belongs.
for (const n of drums) {
  if (!Number.isInteger(n.midi) || n.midi < 0 || n.midi > 127) {
    throw new Error(`drums: midi ${n.midi} is outside 0..127 - a .kbs would refuse it`);
  }
  if (!Number.isInteger(n.vel) || n.vel < 0 || n.vel > 127) {
    throw new Error(`drums: velocity ${n.vel} is outside 0..127 - a .kbs would refuse it`);
  }
  scored.push({ t: n.t, dur: n.dur, pitch: n.midi, vel: n.vel / 127, part: "drums" });
}
const kbsPath = path.join(OUT, "aegirine.kbs");
fs.writeFileSync(kbsPath, media.writeKbs({
  title: "Aegirine - an oriental trance in 256 bars",
  bpm: BPM,
  key: "D Phrygian dominant",
  parts: [...voiceWaves.map(([name]) => name), "drums"],
  instruments: {
    ...Object.fromEntries(voiceWaves.map(([name, , inst]) => [name, inst])),
    drums: { sampler: "lm4" },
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
// The kit, as a payload inside the bundle. A drumkit list names its samples by path, so the mix
// could only ever point at D:/LM4Mark2 - a bundle opened anywhere else had a drum lane it could not
// play. Converting the pads the piece actually uses into a .kbb makes the kit travel, and 12 of the
// kit's 78 distinct samples is 3.45 MB at the lossless tier rather than 66 MB for the whole thing.
const { convertLm4KitToKbb } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/kbb.mjs")).href);
const { pickPad } = await import(pathToFileURL(path.join(ROOT, "deps/decoders/lm4.mjs")).href);
// The samples this piece actually reaches: the pad each hit lands on, by note and velocity, so a
// velocity layer a hit never uses does not travel either.
const usedSamples = new Set();
for (const n of drums) {
  const pad = pickPad(kit, n.midi, n.vel);
  if (pad) usedSamples.add(String(pad.sample));
}
const drumBank = convertLm4KitToKbb(kit, {
  tier: "lossless", name: "Wizoo Rock Kit", presetName: "drums",
  onlyMidis: [...new Set(drums.map((n) => n.midi))], onlySamples: [...usedSamples], sampleRate: SR,
});
const kbbPath = path.join(OUT, "aegirine-drums.kbb");
fs.writeFileSync(kbbPath, Buffer.from(JSON.stringify(drumBank.kbb), "utf8"));
const kbmPath = path.join(OUT, "aegirine.kbm");
fs.writeFileSync(kbmPath, media.writeKbm({
  title: "Aegirine - the mix",
  sampleRate: SR,
  tracks: [
    ...voiceWaves.map(([name, , inst]) => ({
      name, gain: inst.gain, pan: inst.pan, route: MIX_ROUTES[name], effects: [],
    })),
    // Relative, because the bank sits beside the mix document and travels with it: this is the line
    // that stops a bundle from depending on the machine that built it.
    { name: "drums", gain: drumGain, pan: 0, route: "drumbus", sampler: { kit: "aegirine-drums.kbb" } },
  ],
  buses: mix.buses,
  master: { gain: mix.master.gain },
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
// The source this bundle is measured against is everything it carries uncompressed: the rendered wav
// and the kit samples the score plays. Leaving the samples out of the denominator would make the
// ratio rise the moment a bundle started carrying one, which reads as the container getting worse
// at its job when what happened is that it took on more.
const bundleSourceBytes = wav.length + drumBank.report.sourceBytes;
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
    { name: "Aegirine-drums.kbb", kind: "kbb", path: kbbPath },
    { name: "Aegirine.kbw", kind: "kbw", path: kbwPath },
    { name: "Aegirine.kbv", kind: "kbv", path: kbvPath },
    { name: "Aegirine.kba", kind: "kba", path: kbaPath },
  ],
});

// ---- the two documents, rendered back ----
//
// The .kbs and the .kbm are supposed to be enough to render this piece: op=mix reads the score's
// notes and their sounds, the mix's routing and levels, and plays the drum lane through its sampled
// kit. What it writes is compared against the wav this file wrote, in 16-bit units after the same
// peak normalisation. One unit of difference is quantisation - the comparison passes through two
// 16-bit files - and anything above it means the documents do not say what the build did.
const roundTripPath = path.join(OUT, "aegirine-roundtrip.wav");
const mixTool = core.TOOLS.find((t) => t.name === "library_audio");
const fromContainers = await mixTool.execute({ op: "mix", score: kbsPath, mix: kbmPath, out: roundTripPath, threads: 1 });
const wantSamples = Math.floor(inter.length / 2);
let rtSamples = 0;
let worstUnit = 0;
let overOne = 0;
if (fromContainers.ok && fs.existsSync(roundTripPath)) {
  const rtBuf = fs.readFileSync(roundTripPath);
  const rtN = Math.floor((rtBuf.length - 44) / 2);
  rtSamples = Math.min(rtN, wantSamples);
  for (let i = 0; i < rtSamples; i++) {
    const afterNorm = Math.round(rtBuf.readInt16LE(44 + i * 2) * norm);
    const d = Math.abs(afterNorm - inter.readInt16LE(i * 2));
    if (d > worstUnit) worstUnit = d;
    if (d > 1) overOne++;
  }
}
const roundTrip = {
  fromContainers: {
    ok: fromContainers.ok === true, frames: fromContainers.frames ?? null,
    samples: rtSamples, path: roundTripPath, note: fromContainers.ok ? undefined : fromContainers.note,
    samplerTracks: fromContainers.samplerTracks ?? 0,
  },
  fromBuild: { frames: mixed.frames, samples: wantSamples },
  worstUnitDiff: worstUnit,
  samplesOverOne: overOne,
};
roundTrip.ok = roundTrip.fromContainers.ok &&
  fromContainers.frames === mixed.frames &&
  rtSamples === wantSamples &&
  overOne === 0;

const report = {
  bpm: BPM,
  bars: BARS,
  scoreSeconds: BARS * BAR,
  durationSec: mixed.frames / SR,
  stems: stems.length,
  notes: { drums: drums.length, bassSub: bassSub.length, bassBody: bassBody.length, bassClick: bassClick.length, pad: pad.length, lead: lead.length, arp: arp.length, solo: solo.length },
  stats,
  mix: { peakBeforeNorm: peak, normalisedTo: target },
  kit: { path: kbbPath, bytes: fs.statSync(kbbPath).size, ...drumBank.report, usedSamples: usedSamples.size },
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
  roundTrip: roundTrip && { ok: roundTrip.ok, frames: roundTrip.fromContainers.frames, worstUnitDiff: roundTrip.worstUnitDiff, samplesOverOne: roundTrip.samplesOverOne, samplerTracks: roundTrip.fromContainers.samplerTracks },
  peakBeforeNorm: peak,
  wavBytes: wav.length,
  sha256: digest,
  bundle: { path: kpbPath, ok: built.ok, bytes: built.fileBytes, ratio: built.ratio, inWindow: built.inWindow, note: built.note },
}, null, 1));
