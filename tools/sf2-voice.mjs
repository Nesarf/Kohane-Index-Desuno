// Play a melodic voice out of an SD-90 SoundFont.
//
// readSf2 reports the tables - which sample sits at which pitch, where its PCM lives - and leaves
// the samples undecoded on purpose: it is an indexer, not an engine. This module does the other
// half. It takes the PCM for one channel of the font, picks the nearest sample per note by
// originalPitch, resamples by whatever interval is left over, and shapes the note with a release.
//
// No looping, and that is a measurement rather than an omission. The SD-90 corpus writes startLoop
// equal to start, so honouring the loop would replay the attack every time it wrapped. Every sample
// in the pack is a single sustained note long enough to outlast the notes written here - measured on
// 78. Shaku.vib: 7.39 s of body, 0.087 s of taper, silence after 7.5 s - and the arrangement's solo
// notes are 0.28 s. Playing straight through is both simpler and truer than a loop that re-strikes.
//
// A note that runs past the end of its sample simply stops. That is a real limit of the source and
// it is reported rather than hidden: shortNotes says how many notes were cut, so a longer phrase
// shows up as a number instead of as a quiet gap somebody has to notice by ear.
import fs from "node:fs";
import { readSf2 } from "../kohane-index-desuno/deps/decoders/sf2.mjs";

const SAMPLE_TYPE_LEFT = 4;
const SAMPLE_TYPE_RIGHT = 2;

export function loadSf2Voice(file, options = {}) {
  const font = readSf2(file);
  const buf = fs.readFileSync(file);
  const base = font.smplAt;
  if (base === null || !font.samples.length) throw new Error(`${file} carries no sample data`);
  const bit = options.channel === "right" ? SAMPLE_TYPE_RIGHT : SAMPLE_TYPE_LEFT;
  const usable = font.samples.filter((s) => s.end > s.start);
  const side = usable.filter((s) => (s.sampleType & bit) !== 0);
  const pool = side.length ? side : usable;
  const samples = pool.map((s) => {
    const n = s.end - s.start;
    const pcm = new Float32Array(n);
    for (let i = 0; i < n; i++) pcm[i] = buf.readInt16LE(base + (s.start + i) * 2) / 32768;
    return {
      name: s.name,
      pitch: s.originalPitch,
      correction: s.pitchCorrection,
      sampleRate: s.sampleRate,
      pcm,
    };
  });
  samples.sort((a, b) => a.pitch - b.pitch);
  return {
    name: font.presets.length ? font.presets[0].name : file,
    file,
    channel: options.channel === "right" ? "right" : "left",
    samples,
  };
}

function nearest(samples, pitch) {
  let best = samples[0];
  for (const s of samples) {
    if (Math.abs(s.pitch - pitch) < Math.abs(best.pitch - pitch)) best = s;
  }
  return best;
}

export function renderSf2Voice(voice, notes, options = {}) {
  if (!voice || !voice.samples.length) throw new Error("the voice carries no samples");
  const sampleRate = options.sampleRate || 44100;
  const release = options.release === undefined ? 0.25 : options.release;
  let last = 0;
  for (const n of notes) last = Math.max(last, n.t + n.dur + release);
  const frames = Math.max(1, Math.ceil(last * sampleRate));
  const samples = new Float32Array(frames);
  let cutShort = 0;
  for (const note of notes) {
    const pick = nearest(voice.samples, note.pitch);
    const semis = note.pitch - pick.pitch - pick.correction / 100;
    const step = Math.pow(2, semis / 12) * (pick.sampleRate / sampleRate);
    const start = Math.max(0, Math.round(note.t * sampleRate));
    const hold = Math.max(1, Math.round(note.dur * sampleRate));
    const tail = Math.max(1, Math.round(release * sampleRate));
    const vel = note.vel === undefined ? 1 : Math.max(0, Math.min(1, note.vel));
    const total = hold + tail;
    let pos = 0;
    let reachedEnd = false;
    for (let i = 0; i < total; i++) {
      const at = start + i;
      if (at >= frames) break;
      const src = Math.floor(pos);
      if (src >= pick.pcm.length) {
        reachedEnd = true;
        break;
      }
      const env = i < hold ? 1 : 1 - (i - hold) / tail;
      samples[at] += pick.pcm[src] * vel * env;
      pos += step;
    }
    if (reachedEnd) cutShort++;
  }
  // The stem's own range, read from the buffer rather than from each note's contribution: two notes
  // landing on the same frame are summed before the mix ever sees them, so the peak has to be
  // measured after the sum. synth returns the same shape, which is what the report projection reads.
  let peakMin = 0;
  let peakMax = 0;
  for (let i = 0; i < frames; i++) {
    if (samples[i] < peakMin) peakMin = samples[i];
    if (samples[i] > peakMax) peakMax = samples[i];
  }
  return {
    samples,
    frames,
    peaks: { min: peakMin, max: peakMax },
    lastEndSec: frames / sampleRate,
    source: voice.name,
    notes: notes.length,
    cutShort,
  };
}
