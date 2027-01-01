// Kohane's own media containers: the .kbs score, .kbw wave envelope and .kbv view layout.
//
// These three are the "作编混" side of the .kb family - what kohane stores itself in, where
// third-party formats (MIDI, WAV, .sf2) are read as input and produced only as exports. The
// shapes follow the KPB design (research/notes/2026-10-15-kpb-design.md section 2):
//
//   .kbs  谱  tempo / key / parts / notes            replaces host-project semantics
//   .kbw  波  waveform envelope (min/max buckets)    shared by visualisation and mixing
//   .kbv  视  waterfall layout and palette            replaces the MIDIFall theme sheet
//
// All three share one envelope - { format, version } with a per-family marker - and are JSON
// documents. The readers are strict about what they accept: a file that is not the container
// fails with the container's own name ("not a kohane score"), never a vague "unknown format",
// and a note list that fails shape checks is refused instead of being handed downstream.
//
// The score's note events use the same second-space shape as the synth (t/dur in seconds, pitch
// as a MIDI key), so a score read here replays through synthesize() with no conversion at all.
import { synthesize } from "./synth.mjs";
import { panCoeffs } from "./mix.mjs";

const MARKERS = {
  kbs: "kohane-score",
  kbw: "kohane-wave",
  kbv: "kohane-view",
  kbm: "kohane-mix",
};
const WAVES = ["sine", "square", "saw", "triangle", "noise"];

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isStr = (v) => typeof v === "string";

// What an instrument entry may say about one part. The synth takes one ADSR per score, so a part's
// envelope cannot live on its notes - it lives here, and rendering a score means rendering each
// part with its own. `sampler` marks a lane the oscillator cannot make: a drum kit is sampled
// voices keyed by MIDI number, so the notes are hits rather than pitches and this renderer skips
// the lane instead of playing it as a pitched noise burst. The kit itself travels beside the score
// (the .kbm names it), so the field is a mark, not a path.
const INSTRUMENT_KEYS = new Set(["wave", "adsr", "gain", "pan", "sampler", "filter", "arp", "glide"]);
const ADSR_KEYS = new Set(["a", "d", "s", "r"]);

/**
 * One entry of `instruments`, as numbers the renderer can use. A bare string is an instrument NAME
 * with no parameters, which is what the field meant before it could carry a sound, and it renders
 * with the score's own wave and envelope. An object that asks for anything else is refused here
 * rather than ignored: silently dropping a field would change the sound while claiming it played
 * what was written.
 *
 * `filter`, `arp` and `glide` are the three a `.kbi` recipe could already carry. Only their shape
 * is checked here; the numbers inside are checked by the synth when the part is rendered, because
 * copying the filter's cutoff and slope rules into a second place is how two readers start
 * disagreeing about what a valid filter is.
 */
function parseInstrument(name, raw) {
  const where = `instruments["${name}"]`;
  if (isStr(raw)) {
    return { name: raw, wave: null, adsr: null, gain: 1, pan: 0, sampler: null, filter: null, arp: null, glide: null };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`not a kohane score (${where} is neither an instrument name nor a parameter set)`);
  }
  for (const k of Object.keys(raw)) {
    if (!INSTRUMENT_KEYS.has(k)) {
      throw new Error(`not a kohane score (${where} does not take "${k}" - a part takes ${[...INSTRUMENT_KEYS].join(", ")})`);
    }
  }
  let wave = null;
  if (raw.wave !== undefined && raw.wave !== null) {
    if (!isStr(raw.wave) || !WAVES.includes(raw.wave)) {
      throw new Error(`not a kohane score (${where}.wave "${raw.wave}" is not a kohane oscillator)`);
    }
    wave = raw.wave;
  }
  let adsr = null;
  if (raw.adsr !== undefined && raw.adsr !== null) {
    if (typeof raw.adsr !== "object" || Array.isArray(raw.adsr)) {
      throw new Error(`not a kohane score (${where}.adsr is not an envelope)`);
    }
    for (const k of Object.keys(raw.adsr)) {
      if (!ADSR_KEYS.has(k)) {
        throw new Error(`not a kohane score (${where}.adsr does not take "${k}" - an envelope takes a, d, s, r)`);
      }
      if (!isNum(raw.adsr[k]) || raw.adsr[k] < 0) {
        throw new Error(`not a kohane score (${where}.adsr.${k} is not a non-negative number)`);
      }
    }
    adsr = { ...raw.adsr };
  }
  let gain = 1;
  if (raw.gain !== undefined && raw.gain !== null) {
    if (!isNum(raw.gain) || raw.gain < 0 || raw.gain > 16) {
      throw new Error(`not a kohane score (${where}.gain is not a level between 0 and 16)`);
    }
    gain = raw.gain;
  }
  let pan = 0;
  if (raw.pan !== undefined && raw.pan !== null) {
    if (!isNum(raw.pan) || raw.pan < -1 || raw.pan > 1) {
      throw new Error(`not a kohane score (${where}.pan is not a position between -1 and 1)`);
    }
    pan = raw.pan;
  }
  let sampler = null;
  if (raw.sampler !== undefined && raw.sampler !== null) {
    if (!isStr(raw.sampler) || !raw.sampler) {
      throw new Error(`not a kohane score (${where}.sampler is not a name)`);
    }
    sampler = raw.sampler;
  }
  const optionalObject = (key) => {
    if (raw[key] === undefined || raw[key] === null) return null;
    if (typeof raw[key] !== "object" || Array.isArray(raw[key])) {
      throw new Error(`not a kohane score (${where}.${key} is not an object)`);
    }
    return raw[key];
  };
  return {
    name: null, wave, adsr, gain, pan, sampler,
    filter: optionalObject("filter"),
    arp: optionalObject("arp"),
    glide: optionalObject("glide"),
  };
}

function envelope(kind) {
  return { format: MARKERS[kind], version: 1 };
}

function open(buf, kind, what) {
  let doc;
  try { doc = JSON.parse(Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf)); }
  catch { throw new Error(`not a ${what} (the bytes are not the container's JSON envelope)`); }
  if (!doc || doc.format !== MARKERS[kind]) throw new Error(`not a ${what} (missing the ${MARKERS[kind]} marker)`);
  if (doc.version !== 1) throw new Error(`not a ${what} (unknown version ${JSON.stringify(doc.version)})`);
  return doc;
}

function seal(kind, body) {
  return Buffer.from(JSON.stringify(Object.assign(envelope(kind), body)), "utf8");
}

// ---------------------------------------------------------------- .kbs score

export function writeKbs(score = {}) {
  // A copy, because a note whose part is not a name has that field dropped below, and the caller's
  // own array is not this function's to edit.
  const notes = Array.isArray(score.notes) ? score.notes.slice() : [];
  const parts = Array.isArray(score.parts) ? score.parts.map(String) : [];
  // A part is a name a note belongs to, and the note list is the authority on which names exist:
  // a part that appears on a note but not in the header is added here, in the order it first
  // appears, so a reader can never find a note in a lane the header does not name. A name in the
  // header that no note uses is kept - an empty part is a part waiting for notes, not a mistake.
  //
  // Every other field falls back rather than throws (a bpm of 0 becomes 120, a title of "" becomes
  // "untitled score"), and the Rust writer cannot report an error at all - so a part that is not a
  // name is dropped from its note instead of refusing the write. The reader still refuses one,
  // which is where a malformed container should be caught.
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    if (!n || typeof n !== "object") continue;
    if (n.part === undefined) continue;
    if (!isStr(n.part) || !n.part) {
      notes[i] = { ...n };
      delete notes[i].part;
      continue;
    }
    if (!parts.includes(n.part)) parts.push(n.part);
  }
  const instruments = score.instruments && typeof score.instruments === "object" ? score.instruments : {};
  const body = {
    title: isStr(score.title) && score.title ? score.title : "untitled score",
    bpm: isNum(score.bpm) && score.bpm > 0 ? score.bpm : 120,
    key: isStr(score.key) && score.key ? score.key : "C",
    sampleRate: isNum(score.sampleRate) && score.sampleRate > 0 ? score.sampleRate : 44100,
    wave: WAVES.includes(score.wave) ? score.wave : "square",
    adsr: score.adsr && typeof score.adsr === "object" ? score.adsr : undefined,
    parts,
    instruments,
    notes,
  };
  return seal("kbs", body);
}

export function readKbs(buf) {
  const doc = open(buf, "kbs", "kohane score");
  const notes = Array.isArray(doc.notes) ? doc.notes : null;
  if (!notes) throw new Error("not a kohane score (notes is not a list)");
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    if (!n || typeof n !== "object" || !isNum(n.t) || !isNum(n.dur) || n.t < 0 || n.dur < 0 ||
        !Number.isInteger(n.pitch) || n.pitch < 0 || n.pitch > 127) {
      throw new Error(`not a kohane score (note ${i} is not a {t, dur, pitch} event)`);
    }
    if (n.vel !== undefined && (!isNum(n.vel) || n.vel < 0 || n.vel > 1)) {
      throw new Error(`not a kohane score (note ${i} velocity is not a 0..1 level)`);
    }
    if (n.part !== undefined && (!isStr(n.part) || !n.part)) {
      throw new Error(`not a kohane score (note ${i} part is not a name)`);
    }
    if (n.wave !== undefined && !WAVES.includes(n.wave)) {
      throw new Error(`not a kohane score (note ${i} wave "${n.wave}" is not a kohane oscillator)`);
    }
  }
  // The header's part list is what a reader trusts first, so it is completed from the notes here
  // too: a hand-written score that forgets to list a part still reads back with every lane named.
  const parts = Array.isArray(doc.parts) ? doc.parts.map(String) : [];
  for (const n of notes) {
    if (isStr(n.part) && n.part && !parts.includes(n.part)) parts.push(n.part);
  }
  // An instrument entry names its part, so a part that has a sound but no notes yet is still a
  // lane: the header is the whole set, and an empty lane is the honest picture of one. Each entry
  // is parsed here rather than at render time, so a malformed sound is refused when the score is
  // read instead of when somebody finally plays it.
  const instruments = doc.instruments && typeof doc.instruments === "object" && !Array.isArray(doc.instruments)
    ? doc.instruments : {};
  for (const name of Object.keys(instruments)) {
    parseInstrument(name, instruments[name]);
    if (!parts.includes(name)) parts.push(name);
  }
  return {
    format: doc.format, version: doc.version,
    title: isStr(doc.title) ? doc.title : "untitled score",
    bpm: isNum(doc.bpm) && doc.bpm > 0 ? doc.bpm : 120,
    key: isStr(doc.key) ? doc.key : "C",
    sampleRate: isNum(doc.sampleRate) && doc.sampleRate > 0 ? doc.sampleRate : 44100,
    wave: WAVES.includes(doc.wave) ? doc.wave : "square",
    adsr: doc.adsr && typeof doc.adsr === "object" ? doc.adsr : undefined,
    parts,
    instruments,
    notes,
  };
}

/**
 * Replay a .kbs score through the synth - the "the score plays back" half of the bundle's
 * self-proof.
 *
 * Which notes: a score whose notes carry a part plays one part, named by `options.part` or, when
 * none is given, the first part the header lists that actually has notes - the same order the
 * lanes are cut in, so a reader looking at lane one and a verify hearing part one hear the same
 * thing. An arrangement replayed whole would take minutes, and a bundle nobody waits to verify
 * proves nothing; the returned `part` and `notes` say what was actually rendered rather than
 * leaving the caller to assume it was everything. A score written before notes carried parts has
 * nothing to choose between and plays whole.
 */
export function replayKbs(buf, options = {}) {
  const score = readKbs(buf);
  const named = score.notes.filter((n) => isStr(n.part) && n.part);
  let part = null;
  let notes = score.notes;
  if (options.part !== undefined) {
    part = String(options.part);
    notes = score.notes.filter((n) => isStr(n.part) && n.part === part);
    if (!notes.length) throw new Error(`the score has no part named "${part}"`);
  } else if (named.length) {
    part = score.parts.find((p) => named.some((n) => n.part === p)) || named[0].part;
    notes = score.notes.filter((n) => isStr(n.part) && n.part === part);
  }
  const rendered = synthesize({
    sampleRate: options.sampleRate || score.sampleRate || 44100,
    notes: part === null ? notes : notes.map(({ part: _part, ...rest }) => rest),
    wave: options.wave || score.wave,
    adsr: score.adsr || options.adsr,
  });
  return { score, rendered, part, notes: notes.length };
}

/**
 * Render a whole .kbs score to stereo, one part at a time.
 *
 * The synth takes one envelope per score, so eight voices with eight envelopes cannot come out of
 * a single synthesize() call - that is why the piece is built from stems. This is the same
 * arrangement read back out of the container: every part renders on its own with the wave and
 * envelope its instrument entry declares, then lands at its gain and pan. A part with no entry, or
 * with an entry that is only a name, renders with the score's own wave and envelope at unity and
 * centre.
 *
 * Returns { score, sampleRate, frames, parts, l, r, peaks }. `l` and `r` are Float64Array of the
 * same length, and `parts[].peaks` is each part's own mono peak - which is what lets a build's
 * recorded stem peaks be checked against the container the build wrote, rather than against the
 * build's word for it.
 */
export function renderKbs(buf, options = {}) {
  const score = readKbs(buf);
  const sampleRate = Number(options.sampleRate) || score.sampleRate || 44100;
  const fallback = score.parts.length ? score.parts[0] : "score";
  const lanes = new Map();
  for (const name of score.parts) lanes.set(name, []);
  for (const n of score.notes) {
    const name = isStr(n.part) && n.part ? n.part : fallback;
    if (!lanes.has(name)) lanes.set(name, []);
    lanes.get(name).push(n);
  }
  const parts = [];
  let frames = 0;
  for (const [name, notes] of lanes) {
    const inst = score.instruments[name] === undefined
      ? { name: null, wave: null, adsr: null, gain: 1, pan: 0, sampler: null, filter: null, arp: null, glide: null }
      : parseInstrument(name, score.instruments[name]);
    const { panL, panR } = panCoeffs(inst.pan);
    if (inst.sampler) {
      // A sampled lane - a drum kit is eight sampled voices keyed by MIDI number, so its notes are
      // hits rather than pitches. It is reported as unrendered instead of played as a pitched noise
      // burst, and the kit itself is named by the mix document the render is assembled with.
      parts.push({ name, notes: notes.length, instrument: inst, frames: 0, peaks: { min: 0, max: 0 }, panL, panR, samples: null, sampled: true });
      continue;
    }
    if (!notes.length) {
      // A part the header declares with no notes is a silent lane, not an error: it is still
      // reported so the shape of `parts` matches the shape of the score.
      parts.push({ name, notes: 0, instrument: inst, frames: 0, peaks: { min: 0, max: 0 }, panL, panR, samples: null });
      continue;
    }
    const rendered = synthesize({
      sampleRate,
      notes: notes.map(({ part: _part, ...rest }) => rest),
      wave: inst.wave || score.wave,
      adsr: inst.adsr || score.adsr,
      // The lane's own filter, step and slide, falling back to the score's - the same two levels the
      // synth reads. A part that declares one is rendered with it; the receipt's four-field
      // instrument stays as it was because these three are optional layers whose only proof is the
      // samples.
      filter: inst.filter || score.filter,
      arp: inst.arp || score.arp,
      glide: inst.glide || score.glide,
    });
    if (rendered.frames > frames) frames = rendered.frames;
    parts.push({ name, notes: notes.length, instrument: inst, frames: rendered.frames, peaks: rendered.peaks, panL, panR, samples: rendered.samples });
  }
  const l = new Float64Array(frames);
  const r = new Float64Array(frames);
  for (const p of parts) {
    if (!p.samples) continue;
    const gl = p.instrument.gain * p.panL;
    const gr = p.instrument.gain * p.panR;
    for (let i = 0; i < p.frames; i++) {
      const v = p.samples[i];
      l[i] += v * gl;
      r[i] += v * gr;
    }
  }
  let min = 0;
  let max = 0;
  for (let i = 0; i < frames; i++) {
    if (l[i] < min) min = l[i];
    if (l[i] > max) max = l[i];
    if (r[i] < min) min = r[i];
    if (r[i] > max) max = r[i];
  }
  return {
    score, sampleRate, frames,
    parts: parts.map(({ samples: _samples, ...rest }) => rest),
    sampled: parts.filter((p) => p.sampled).map((p) => p.name),
    l, r,
    peaks: { min, max },
  };
}

// ---------------------------------------------------------------- .kbw wave envelope

export function writeKbw(wave = {}) {
  const buckets = Array.isArray(wave.buckets) ? wave.buckets : [];
  const body = {
    sampleRate: isNum(wave.sampleRate) && wave.sampleRate > 0 ? wave.sampleRate : 44100,
    frames: isNum(wave.frames) && wave.frames >= 0 ? Math.round(wave.frames) : 0,
    channelCount: isNum(wave.channelCount) && wave.channelCount > 0 ? Math.round(wave.channelCount) : 1,
    bucketSize: isNum(wave.bucketSize) && wave.bucketSize > 0 ? Math.round(wave.bucketSize) : 512,
    buckets,
  };
  return seal("kbw", body);
}

export function readKbw(buf) {
  const doc = open(buf, "kbw", "kohane wave envelope");
  const buckets = Array.isArray(doc.buckets) ? doc.buckets : null;
  if (!buckets || !buckets.length) throw new Error("not a kohane wave envelope (buckets is empty)");
  if (!isNum(doc.sampleRate) || doc.sampleRate <= 0) throw new Error("not a kohane wave envelope (bad sample rate)");
  if (!isNum(doc.frames) || doc.frames < 0) throw new Error("not a kohane wave envelope (bad frame count)");
  if (!isNum(doc.bucketSize) || doc.bucketSize <= 0) throw new Error("not a kohane wave envelope (bad bucket size)");
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    if (!Array.isArray(b) || b.length !== 2 || !isNum(b[0]) || !isNum(b[1]) || b[0] > b[1] || b[0] < -1 || b[1] > 1) {
      throw new Error(`not a kohane wave envelope (bucket ${i} is not a [min, max] pair in -1..1)`);
    }
  }
  const coverage = buckets.length * doc.bucketSize;
  return {
    format: doc.format, version: doc.version,
    sampleRate: doc.sampleRate, frames: doc.frames,
    channelCount: isNum(doc.channelCount) && doc.channelCount > 0 ? Math.round(doc.channelCount) : 1,
    bucketSize: doc.bucketSize, buckets,
    coverage, coversAll: coverage >= doc.frames,
    durationSec: doc.frames / doc.sampleRate,
  };
}

// ---------------------------------------------------------------- .kbv view layout

export function writeKbv(view = {}) {
  const body = {
    title: isStr(view.title) && view.title ? view.title : "untitled view",
    lanes: isNum(view.lanes) && view.lanes > 0 ? Math.round(view.lanes) : 1,
    octaveLines: Array.isArray(view.octaveLines) ? view.octaveLines.filter(isNum).map(Math.round) : [],
    palette: Array.isArray(view.palette) ? view.palette.filter(isStr).map(String) : [],
  };
  return seal("kbv", body);
}

export function readKbv(buf) {
  const doc = open(buf, "kbv", "kohane view layout");
  if (!isNum(doc.lanes) || doc.lanes < 1) throw new Error("not a kohane view layout (lanes is not a positive count)");
  if (!Array.isArray(doc.palette)) throw new Error("not a kohane view layout (palette is not a list)");
  return {
    format: doc.format, version: doc.version,
    title: isStr(doc.title) ? doc.title : "untitled view",
    lanes: Math.round(doc.lanes),
    octaveLines: Array.isArray(doc.octaveLines) ? doc.octaveLines.filter(isNum).map(Math.round) : [],
    palette: doc.palette.map(String),
  };
}

// ---------------------------------------------------------------- .kbm mix

export function writeKbm(mix = {}) {
  const tracks = Array.isArray(mix.tracks) ? mix.tracks : [];
  const buses = Array.isArray(mix.buses) ? mix.buses : [];
  // An effect entry carries its parameters as normalised 0..1 curve positions (param.mjs), so they
  // travel with the document rather than living in code. Dropping them here was the bug that made
  // a declared reverb unreachable through a .kbm: it round-tripped as a kind with no settings.
  const cleanEffect = (f) => {
    const params = {};
    if (f && f.params && typeof f.params === "object") {
      for (const [key, value] of Object.entries(f.params)) {
        if (isNum(value)) params[key] = value;
      }
    }
    return {
      kind: String((f && f.kind) || "?"),
      note: isStr(f && f.note) ? f.note : undefined,
      params: Object.keys(params).length ? params : undefined,
      // A `chain` key on an effect entry has no meaning, but it is carried rather than dropped:
      // dropping it would turn a document that names a nested chain into one that names none, and
      // the reader would then accept what the writer had silently rewritten.
      chain: isStr(f && f.chain) && f.chain ? f.chain : undefined,
    };
  };
  const cleanEffects = (list) => (Array.isArray(list) ? list.map(cleanEffect) : []);
  // A named chain runs before the holder's own inline list. The field is written only when it is
  // declared, so a document written before chains existed keeps its exact bytes.
  const chainRef = (h) => (isStr(h && h.chain) && h.chain ? h.chain : undefined);
  // A track may name a sampler instead of being synthesised. The field appears only when it is
  // declared, so every mix written before this existed keeps its exact bytes.
  const cleanSampler = (s) => {
    if (!s || typeof s !== "object") return undefined;
    const kit = isStr(s.kit) && s.kit ? s.kit : null;
    if (!kit) return undefined;
    return { kit };
  };
  const cleanTrack = (t) => {
    const out = {
      name: isStr(t.name) && t.name ? t.name : "track",
      gain: isNum(t.gain) ? t.gain : 1,
      pan: isNum(t.pan) ? Math.max(-1, Math.min(1, t.pan)) : 0,
      route: isStr(t.route) && t.route ? t.route : "master",
    };
    const chain = chainRef(t);
    if (chain) out.chain = chain;
    out.effects = cleanEffects(t.effects);
    const sampler = cleanSampler(t.sampler);
    if (sampler) out.sampler = sampler;
    return out;
  };
  const cleanBus = (b) => {
    const out = {
      name: isStr(b.name) && b.name ? b.name : "bus",
      gain: isNum(b.gain) ? b.gain : 1,
    };
    const chain = chainRef(b);
    if (chain) out.chain = chain;
    out.effects = cleanEffects(b.effects);
    return out;
  };
  const master = mix.master && typeof mix.master === "object" ? mix.master : {};
  const cleanMaster = { gain: isNum(master.gain) ? master.gain : 1 };
  const masterChain = chainRef(master);
  if (masterChain) cleanMaster.chain = masterChain;
  cleanMaster.effects = cleanEffects(master.effects);
  // Named chains are a top-level map from a name to a list of the same effect objects an inline
  // list holds. Nothing is expanded here: the container records what was written, and expanding is
  // what a render does.
  const chainsSrc = mix.chains && typeof mix.chains === "object" && !Array.isArray(mix.chains) ? mix.chains : {};
  const chains = {};
  for (const [name, list] of Object.entries(chainsSrc)) chains[name] = cleanEffects(list);
  const body = {
    title: isStr(mix.title) && mix.title ? mix.title : "untitled mix",
    sampleRate: isNum(mix.sampleRate) && mix.sampleRate > 0 ? mix.sampleRate : 44100,
    tracks: tracks.map(cleanTrack),
    buses: buses.map(cleanBus),
    master: cleanMaster,
  };
  if (Object.keys(chains).length) body.chains = chains;
  return seal("kbm", body);
}

export function readKbm(buf) {
  const doc = open(buf, "kbm", "kohane mix");
  if (!Array.isArray(doc.tracks)) throw new Error("not a kohane mix (tracks is not a list)");
  if (!Array.isArray(doc.buses)) throw new Error("not a kohane mix (buses is not a list)");
  if (!doc.master || typeof doc.master !== "object") throw new Error("not a kohane mix (master is not an object)");
  // Named chains: a reference has to resolve, and a chain may not point at another chain. Both
  // refusals belong here rather than at render time because a document that names nothing is a
  // document that cannot say what it sounds like, and the container is where that is knowable.
  let chains;
  if (doc.chains !== undefined) {
    const src = doc.chains;
    if (!src || typeof src !== "object" || Array.isArray(src)) {
      throw new Error("not a kohane mix (chains is not a map of named effect lists)");
    }
    chains = {};
    for (const [name, list] of Object.entries(src)) {
      if (!Array.isArray(list)) throw new Error(`not a kohane mix (chain "${name}" is not a list of effects)`);
      for (const fx of list) {
        if (fx && typeof fx === "object" && fx.chain !== undefined) {
          throw new Error(`not a kohane mix (chain "${name}" points at another chain - chains do not nest)`);
        }
      }
      chains[name] = list.slice();
    }
  }
  const chainOf = (holder, label) => {
    const raw = holder && holder.chain;
    if (raw === undefined || raw === "") return undefined;
    if (!isStr(raw)) throw new Error(`not a kohane mix (${label} chain is not a name)`);
    if (!chains || !Object.prototype.hasOwnProperty.call(chains, raw)) {
      throw new Error(`not a kohane mix (${label} names unknown chain "${raw}")`);
    }
    return raw;
  };
  const busNames = doc.buses.map((b) => String(b && b.name || ""));
  const tracks = doc.tracks.map((t, i) => {
    if (!t || typeof t !== "object") throw new Error(`not a kohane mix (track ${i} is not an object)`);
    const gain = t.gain;
    const pan = t.pan;
    if (gain !== undefined && (!isNum(gain) || gain < 0)) throw new Error(`not a kohane mix (track ${i} gain is not a level)`);
    if (pan !== undefined && (!isNum(pan) || pan < -1 || pan > 1)) throw new Error(`not a kohane mix (track ${i} pan is outside -1..1)`);
    const route = isStr(t.route) && t.route ? t.route : "master";
    if (route !== "master" && !busNames.includes(route)) throw new Error(`not a kohane mix (track ${i} routes to unknown bus "${route}")`);
    const chain = chainOf(t, `track ${i}`);
    let sampler;
    if (t.sampler !== undefined) {
      if (!t.sampler || typeof t.sampler !== "object" || Array.isArray(t.sampler)) {
        throw new Error(`not a kohane mix (track ${i} sampler is not an object)`);
      }
      if (!isStr(t.sampler.kit) || !t.sampler.kit) {
        throw new Error(`not a kohane mix (track ${i} sampler names no kit)`);
      }
      sampler = { kit: t.sampler.kit };
    }
    // A vst2 block names a plugin that a separate host process loads, so the path is the whole
    // content of the reference. A block without one would fall back to the oscillator and render
    // a different instrument, which is the substitution the sampler rule above also refuses.
    let vst2;
    if (t.vst2 !== undefined) {
      if (!t.vst2 || typeof t.vst2 !== "object" || Array.isArray(t.vst2)) {
        throw new Error(`not a kohane mix (track ${i} vst2 is not an object)`);
      }
      if (!isStr(t.vst2.plugin) || !t.vst2.plugin) {
        throw new Error(`not a kohane mix (track ${i} vst2 names no plugin)`);
      }
      vst2 = { plugin: t.vst2.plugin };
      if (t.vst2.preset !== undefined) {
        if (!isStr(t.vst2.preset) || !t.vst2.preset) {
          throw new Error(`not a kohane mix (track ${i} vst2 preset is not a path)`);
        }
        vst2.preset = t.vst2.preset;
      }
      // A chunk is the plugin's own state as raw bytes - the tail of an FL project's 213 blob, or
      // whatever --dump-chunk wrote. It sits beside preset rather than replacing it because the two
      // are different formats: a Nexus patch exists only as a chunk, and the .fxp envelope the same
      // plugin would refuse. Dropping this field is what makes a track fall back to the plugin's
      // default voice while still looking configured.
      if (t.vst2.chunk !== undefined) {
        if (!isStr(t.vst2.chunk) || !t.vst2.chunk) {
          throw new Error(`not a kohane mix (track ${i} vst2 chunk is not a path)`);
        }
        vst2.chunk = t.vst2.chunk;
      }
    }
    const track = {
      name: isStr(t.name) ? t.name : "track",
      gain: gain === undefined ? 1 : gain,
      pan: pan === undefined ? 0 : pan,
      route,
    };
    if (chain) track.chain = chain;
    track.effects = Array.isArray(t.effects) ? t.effects : [];
    if (sampler) track.sampler = sampler;
    if (vst2) track.vst2 = vst2;
    return track;
  });
  const buses = doc.buses.map((b, i) => {
    if (!b || typeof b !== "object") throw new Error(`not a kohane mix (bus ${i} is not an object)`);
    if (b.gain !== undefined && (!isNum(b.gain) || b.gain < 0)) throw new Error(`not a kohane mix (bus ${i} gain is not a level)`);
    const chain = chainOf(b, `bus ${i}`);
    const bus = {
      name: isStr(b.name) ? b.name : "bus",
      gain: b.gain === undefined ? 1 : b.gain,
    };
    if (chain) bus.chain = chain;
    bus.effects = Array.isArray(b.effects) ? b.effects : [];
    return bus;
  });
  const master = doc.master;
  if (master.gain !== undefined && (!isNum(master.gain) || master.gain < 0)) throw new Error("not a kohane mix (master gain is not a level)");
  const masterChain = chainOf(master, "master");
  const readMaster = { gain: master.gain === undefined ? 1 : master.gain };
  if (masterChain) readMaster.chain = masterChain;
  readMaster.effects = Array.isArray(master.effects) ? master.effects : [];
  const out = {
    format: doc.format, version: doc.version,
    title: isStr(doc.title) ? doc.title : "untitled mix",
    sampleRate: isNum(doc.sampleRate) && doc.sampleRate > 0 ? doc.sampleRate : 44100,
    tracks, buses,
    master: readMaster,
  };
  if (chains) out.chains = chains;
  return out;
}

// ---------------------------------------------------------------- registry face

const kbsCapabilities = {
  id: "kbs",
  kohaneName: "Kohane Bassline Score",
  container: "kbs",
  read: { level: "full", detail: "the score document: title, tempo, key, parts, instruments and the note list - note events in the synth's second space, so a read score replays directly" },
  decode: { level: "none", detail: "a score is data, not audio: the sound is generated by the synth, and the .kbw envelope describes any rendered waveform" },
  encode: { level: "full", detail: "writes the .kbs score document" },
  verifiedAgainst: "the selfcheck kpb media section: write/read round trip, replay frame counts, tampered-score refusal, and the bundle self-proof",
};

const kbwCapabilities = {
  id: "kbw",
  kohaneName: "Kohane Bassline Wave",
  container: "kbw",
  read: { level: "full", detail: "the waveform envelope document: sample rate, frame count, bucket size and the min/max bucket pairs - enough to draw the waveform" },
  decode: { level: "none", detail: "the envelope describes audio, it does not carry samples" },
  encode: { level: "full", detail: "writes the .kbw envelope document from min/max buckets" },
  verifiedAgainst: "the selfcheck kpb media section: write/read round trip, bucket coverage against the declared frame count",
};

const kbvCapabilities = {
  id: "kbv",
  kohaneName: "Kohane Bassline View",
  container: "kbv",
  read: { level: "full", detail: "the waterfall layout document: title, lane count, octave lines and the palette" },
  decode: { level: "none", detail: "a layout has no samples" },
  encode: { level: "full", detail: "writes the .kbv layout document" },
  verifiedAgainst: "the selfcheck kpb media section: write/read round trip, lane and palette checks",
};

const kbmCapabilities = {
  id: "kbm",
  kohaneName: "Kohane Bassline Mix",
  container: "kbm",
  read: { level: "full", detail: "the mix document: tracks with gain/pan/route, buses with gain, master gain, and the declared effect chains" },
  decode: { level: "none", detail: "a mix is instructions, not audio: the mixer renders stems through it (deps/decoders/mix.mjs)" },
  encode: { level: "full", detail: "writes the .kbm mix document" },
  verifiedAgainst: "the selfcheck kpb mix (stage 4) section: write/read round trip, route validation against declared buses, and the mixer's own verified judges",
};

export const capabilities = [kbsCapabilities, kbwCapabilities, kbvCapabilities, kbmCapabilities];
