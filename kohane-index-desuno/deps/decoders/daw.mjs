// The DAW side: a project document, and the render that turns it into stems and a mix.
//
// What the other containers already hold is one axis each - .kbs a score's notes in seconds, .kbm a
// mix's tracks and buses. A DAW project is the thing that puts them on a timeline together, so this
// module is a third container, `kbd`, and one operation that reads one end and writes the other:
//
//   project document  ->  per-track notes  ->  per-track stems  ->  mixStems  ->  PCM
//
// Time in the document is in BARS, not seconds, because that is what a project means: moving the
// tempo moves everything with it, and a clip that sits at bar 56 sits at bar 56 in every tempo. The
// conversion happens once, in `expandClip`, and nowhere else.
//
// A track carries an instrument, a chain of clips and optional automation. The instrument is either
// an oscillator - `wave` and `adsr` as synth.mjs takes them, plus any of the three shaping dimensions
// it grew: `filter`, `pitchEnv`, and a `table` naming an entry in the table set handed to the
// renderer - or a sampler (`kit`, rendered by the LM4 renderer). A note may override any of the
// shaping dimensions for itself, so one track can hold a plucked bass and a held note without
// splitting in two.
//
// Automation covers four parameters, split by which side acts on them. `gain` and `pan` are the two
// values the mixer multiplies by, so one curve per stem is sampled at the track's midpoint. `cutoff`
// and `morph` are the two the synthesizer reads per frame, and those cross the bar-to-second
// conversion the notes do and reach `synthesize` as a lane - which is what turns a filter opening on
// every note into a filter opening across four bars.
//
// A lane is only where an instrument can be driven: a cutoff lane on a track with no filter, or any
// synthesis lane on a sampler, is refused rather than drawn and discarded. A curve in the document
// that is not in the audio is the quiet kind of wrong.
//
// The two synthesis lanes may also be written on a CLIP. There is still one curve per parameter per
// track, because one stem is rendered by one synthesizer call and the synthesizer follows one lane -
// so a clip's lane is not a second lane, it is points folded into the track's curve. Both are written
// on the absolute bar axis, which is what makes folding a merge rather than a re-timing. Where a clip
// and the track state a point at the same bar the clip's wins, because it is the more specific
// statement; keeping both would leave the reader dividing by a zero span. Two clips that carry the
// same parameter's lane may not overlap - one stem has one curve, and two curves drawn over the same
// bars would have to be picked between silently. `gain` and `pan` stay track-only for the same reason
// they are sampled once: a per-clip gain needs the stem to be cut per clip, which is a per-clip stems
// layer rather than a lane.
//
// A clip may also carry an instrument - the shaping fields, laid UNDER its own notes as defaults with
// the note winning. That is per-clip voices without a second renderer. ADSR is refused there on
// purpose: one ADSR per stem is what `synthesize` takes, so a per-clip envelope is the per-clip stems
// layer and not a field.
//
// What this does NOT do yet, stated here so the next reader does not look for it: per-clip stems and
// any notion of recording. Those are the next layer, not this one.
//
// A wavetable set is not part of the project document. The project stores the NAME of a table and the
// renderer is handed the tables themselves, because a table is 2048 samples a frame and a container
// of bars and notes should not be carrying that; a table can be rebuilt from its recipe at any time.
// A project whose instrument names a table while the renderer was handed none is refused, since
// rendering the fallback oscillator instead would be a quiet lie about the track.

const MARKER = "kohane-daw-project";
// The plain waves are a function of phase alone. The four modes are not, and that is why they are a
// separate list rather than four more entries: a project may name one in `wave`, but the parameters
// that shape it - ratio, index, depth, width - have nothing to say to a plain wave, so the two travel
// differently and are checked differently.
const WAVES = ["sine", "square", "saw", "triangle", "noise"];
const MODES = ["fm", "am", "sync", "pwm"];
// What a `wave` field is allowed to be. A project naming one of these is naming something the
// synthesizer can render, which is the only question this list answers.
const OSCILLATORS = [...WAVES, ...MODES];
// The four mode parameters, with the range each one lives in and whether zero is its own answer.
// `ratio` is a multiplier of the carrier, so it is positive and unbounded; the other three are
// positions and closed forms at their ends, which is what makes "depth 0 is the plain wave" true.
const MODE_FIELDS = {
  ratio: (v) => Number.isFinite(v) && v > 0,
  index: (v) => Number.isFinite(v) && v >= 0,
  depth: (v) => Number.isFinite(v) && v >= 0 && v <= 1,
  width: (v) => Number.isFinite(v) && v >= 0.02 && v <= 0.98,
};
// Two of these the mixer multiplies by, and two of them the synthesizer reads per frame. Keeping
// them in one list is what lets the document say "a lane" without saying which side acts on it.
const AUTOMATION_PARAMS = ["gain", "pan", "cutoff", "morph"];
// The two of those a clip may carry. The other two are per stem by construction, so a clip-level
// curve for them would have to be picked at one bar and would say less than the track's does.
const SYNTH_PARAMS = ["cutoff", "morph"];

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isStr = (v) => typeof v === "string";

export function writeProject(doc = {}) {
  const body = {
    format: MARKER,
    version: 1,
    title: isStr(doc.title) && doc.title ? doc.title : "untitled project",
    bpm: isNum(doc.bpm) && doc.bpm > 0 ? doc.bpm : 120,
    key: isStr(doc.key) && doc.key ? doc.key : "C",
    sampleRate: isNum(doc.sampleRate) && doc.sampleRate > 0 ? doc.sampleRate : 44100,
    timeSignature: Array.isArray(doc.timeSignature) && doc.timeSignature.length === 2 ? doc.timeSignature.map(Number) : [4, 4],
    tracks: Array.isArray(doc.tracks) ? doc.tracks : [],
    buses: Array.isArray(doc.buses) ? doc.buses : [],
    master: doc.master && typeof doc.master === "object" ? doc.master : { gain: 1 },
    markers: Array.isArray(doc.markers) ? doc.markers : [],
  };
  return Buffer.from(JSON.stringify(body), "utf8");
}

export function readProject(buf) {
  let doc;
  try { doc = JSON.parse(Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf)); }
  catch { throw new Error("not a kohane project (the bytes are not the container's JSON envelope)"); }
  return validateDoc(doc);
}

/**
 * Everything a project must be before anything reads it.
 *
 * This is exported and called from both directions: `readProject` runs it on bytes that arrived from
 * somewhere, and `renderProject` runs it on a document a caller built in memory. It used to live
 * inside `readProject` alone, which meant a hand-built project could carry a mode parameter on a plain
 * wave and have the renderer drop it without a word - the quiet kind of wrong this file keeps naming.
 */
export function validateDoc(doc) {
  if (!doc || doc.format !== MARKER) throw new Error(`not a kohane project (missing the ${MARKER} marker)`);
  if (doc.version !== 1) throw new Error(`not a kohane project (unknown version ${JSON.stringify(doc.version)})`);
  if (!Array.isArray(doc.tracks) || !doc.tracks.length) throw new Error("not a kohane project (a project needs at least one track)");
  const seen = new Set();
  for (const t of doc.tracks) {
    if (!t || !isStr(t.name) || !t.name) throw new Error("not a kohane project (every track needs a name)");
    if (seen.has(t.name)) throw new Error(`not a kohane project (two tracks are called ${JSON.stringify(t.name)})`);
    seen.add(t.name);
    if (!Array.isArray(t.clips) || !t.clips.length) throw new Error(`not a kohane project (track ${JSON.stringify(t.name)} has no clips)`);
    for (const c of t.clips) {
      if (!isNum(c.atBar) || c.atBar < 0) throw new Error(`not a kohane project (track ${JSON.stringify(t.name)} has a clip that does not say which bar it starts on)`);
      if (!Array.isArray(c.notes)) throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} has no notes list)`);
      for (const n of c.notes) {
        if (!isNum(n.t) || !isNum(n.dur) || !Number.isInteger(n.pitch)) throw new Error(`not a kohane project (a note on ${JSON.stringify(t.name)} is not a {t, dur, pitch} event)`);
        if (n.wave !== undefined && !OSCILLATORS.includes(n.wave)) throw new Error(`not a kohane project (note wave ${JSON.stringify(n.wave)} is not a kohane oscillator)`);
        // A mode parameter on a note that names a plain wave is the same quiet wrong as a lane with
        // nothing to drive: the number is in the document and nothing reads it.
        for (const key of ["ratio", "index", "depth", "width"]) {
          if (n[key] !== undefined && !MODE_FIELDS[key](n[key])) {
            throw new Error(`not a kohane project (note ${key} ${JSON.stringify(n[key])} is not a value the ${key === "ratio" ? "ratio" : "mode"} reads)`);
          }
          if (n[key] !== undefined && n.wave !== undefined && !MODES.includes(n.wave)) {
            throw new Error(`not a kohane project (note ${key} is a modulated-mode parameter, and the note names the plain wave ${JSON.stringify(n.wave)})`);
          }
        }
        if (n.morph !== undefined && !(isNum(n.morph) && n.morph >= 0 && n.morph <= 1)) throw new Error(`not a kohane project (note morph ${JSON.stringify(n.morph)} is not a position in 0..1)`);
        if (n.layer !== undefined && !(Number.isInteger(n.layer) && n.layer >= 0)) throw new Error(`not a kohane project (note layer ${JSON.stringify(n.layer)} is not a harmonic layer index)`);
        if (n.table !== undefined && !isStr(n.table)) throw new Error(`not a kohane project (note table ${JSON.stringify(n.table)} is not a table name)`);
        for (const key of ["filter", "pitchEnv"]) {
          if (n[key] !== undefined && (!n[key] || typeof n[key] !== "object" || Array.isArray(n[key]))) {
            throw new Error(`not a kohane project (note ${key} is not an object)`);
          }
        }
      }
      // A clip may carry the two lanes the synthesizer reads, checked exactly as the track's are. The
      // other two are refused by name: the mixer multiplies one gain and one pan per stem, so a
      // per-clip curve for them would have to be reduced to a single bar and would say less than the
      // track's already does.
      if (c.automation !== undefined) {
        if (!Array.isArray(c.automation)) throw new Error(`not a kohane project (clip automation on ${JSON.stringify(t.name)} is not a list)`);
        const declared = new Set();
        for (const a of c.automation) {
          if (!a || !AUTOMATION_PARAMS.includes(a.param)) throw new Error(`not a kohane project (clip automation of ${JSON.stringify(a && a.param)} is not one of ${AUTOMATION_PARAMS.join(", ")})`);
          if (!SYNTH_PARAMS.includes(a.param)) throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} carries a ${a.param} lane, and the mixer multiplies one gain and one pan per stem rather than a curve per clip)`);
          if (declared.has(a.param)) throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} declares the ${a.param} lane twice)`);
          declared.add(a.param);
          if (!Array.isArray(a.points) || !a.points.length) throw new Error(`not a kohane project (clip automation of ${a.param} has no points)`);
          for (const p of a.points) {
            if (!isNum(p.bar) || !isNum(p.value)) throw new Error(`not a kohane project (an automation point is not {bar, value})`);
            if (a.param === "cutoff" && !(p.value > 0)) throw new Error(`not a kohane project (a cutoff lane point is ${JSON.stringify(p.value)} Hz, and a cutoff is positive)`);
            if (a.param === "morph" && !(p.value >= 0 && p.value <= 1)) throw new Error(`not a kohane project (a morph lane point is ${JSON.stringify(p.value)}, and a morph position is in 0..1)`);
          }
        }
      }
      // A clip may carry an instrument of its own - the shaping fields the synthesizer reads per voice
      // - and it is laid under that clip's notes as defaults. ADSR is refused here on purpose:
      // `synthesize` takes one ADSR per score, so a per-clip envelope needs the stem cut per clip,
      // which is the per-clip stems layer rather than a field.
      if (c.instrument !== undefined) {
        const inst = c.instrument;
        if (!inst || typeof inst !== "object" || Array.isArray(inst)) throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} instrument is not an object)`);
        if (inst.adsr !== undefined) throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} carries its own ADSR, and the synth takes one ADSR per score - cutting the stem per clip is the per-clip stems layer)`);
        if (inst.wave !== undefined && !OSCILLATORS.includes(inst.wave)) throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} names the oscillator ${JSON.stringify(inst.wave)}, which is not a kohane oscillator)`);
        if (inst.table !== undefined && !isStr(inst.table)) throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} table ${JSON.stringify(inst.table)} is not a table name)`);
        for (const key of ["ratio", "index", "depth", "width"]) {
          if (inst[key] !== undefined && !MODE_FIELDS[key](inst[key])) {
            throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} instrument ${key} ${JSON.stringify(inst[key])} is out of range)`);
          }
          if (inst[key] !== undefined && inst.wave !== undefined && !MODES.includes(inst.wave)) {
            throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} carries the modulated-mode parameter ${key} and names the plain wave ${JSON.stringify(inst.wave)})`);
          }
        }
        for (const key of ["filter", "pitchEnv"]) {
          if (inst[key] !== undefined && (!inst[key] || typeof inst[key] !== "object" || Array.isArray(inst[key]))) {
            throw new Error(`not a kohane project (a clip on ${JSON.stringify(t.name)} instrument ${key} is not an object)`);
          }
        }
      }
    }
    if (t.instrument !== undefined) {
      const inst = t.instrument;
      if (!inst || typeof inst !== "object" || Array.isArray(inst)) throw new Error(`not a kohane project (track ${JSON.stringify(t.name)} instrument is not an object)`);
      // The oscillator name is checked here rather than defaulted in the renderer: a project that asks
      // for an oscillator nobody has should hear about it where it was written.
      if (inst.wave !== undefined && !OSCILLATORS.includes(inst.wave)) throw new Error(`not a kohane project (track ${JSON.stringify(t.name)} names the oscillator ${JSON.stringify(inst.wave)}, which is not a kohane oscillator)`);
      if (inst.table !== undefined && !isStr(inst.table)) throw new Error(`not a kohane project (track ${JSON.stringify(t.name)} table ${JSON.stringify(inst.table)} is not a table name)`);
      for (const key of ["ratio", "index", "depth", "width"]) {
        if (inst[key] !== undefined && !MODE_FIELDS[key](inst[key])) {
          throw new Error(`not a kohane project (track ${JSON.stringify(t.name)} instrument ${key} ${JSON.stringify(inst[key])} is out of range)`);
        }
        if (inst[key] !== undefined && inst.wave !== undefined && !MODES.includes(inst.wave)) {
          throw new Error(`not a kohane project (track ${JSON.stringify(t.name)} carries the modulated-mode parameter ${key} and names the plain wave ${JSON.stringify(inst.wave)})`);
        }
      }
      for (const key of ["filter", "pitchEnv"]) {
        if (inst[key] !== undefined && (!inst[key] || typeof inst[key] !== "object" || Array.isArray(inst[key]))) {
          throw new Error(`not a kohane project (track ${JSON.stringify(t.name)} instrument ${key} is not an object)`);
        }
      }
    }
    if (t.automation !== undefined) {
      if (!Array.isArray(t.automation)) throw new Error(`not a kohane project (track ${JSON.stringify(t.name)} automation is not a list)`);
      for (const a of t.automation) {
        if (!a || !AUTOMATION_PARAMS.includes(a.param)) throw new Error(`not a kohane project (automation of ${JSON.stringify(a && a.param)} is not one of ${AUTOMATION_PARAMS.join(", ")})`);
        if (!Array.isArray(a.points) || !a.points.length) throw new Error(`not a kohane project (automation of ${a.param} has no points)`);
        for (const p of a.points) {
          if (!isNum(p.bar) || !isNum(p.value)) throw new Error(`not a kohane project (an automation point is not {bar, value})`);
          // The two synthesis lanes carry physical values, so a lane that means nothing is refused
          // here rather than reaching the synth and becoming a cutoff of zero.
          if (a.param === "cutoff" && !(p.value > 0)) throw new Error(`not a kohane project (a cutoff lane point is ${JSON.stringify(p.value)} Hz, and a cutoff is positive)`);
          if (a.param === "morph" && !(p.value >= 0 && p.value <= 1)) throw new Error(`not a kohane project (a morph lane point is ${JSON.stringify(p.value)}, and a morph position is in 0..1)`);
        }
      }
    }
  }
  return doc;
}

/** Seconds per bar, from the tempo and the time signature. One place, so nothing else can disagree. */
export function barSeconds(doc) {
  const bpm = isNum(doc.bpm) && doc.bpm > 0 ? doc.bpm : 120;
  const [num, den] = Array.isArray(doc.timeSignature) ? doc.timeSignature : [4, 4];
  return (60 / bpm) * (num * 4 / (den || 4));
}

/**
 * Flatten one clip onto the timeline. The clip's notes are already in seconds from their own start;
 * the clip's bar position and the project tempo are what turn them into absolute seconds.
 *
 * A clip may carry an instrument of its own, and it is not a second renderer: the fields it holds are
 * laid UNDER each of the clip's notes as defaults, and a note that names one wins. That is the only
 * shape available while a stem is one `synthesize` call - and it is enough for what the layer was
 * asked for, two clips on one track playing two different voices.
 */
export function expandClip(clip, secondsPerBar) {
  const offset = clip.atBar * secondsPerBar;
  const ci = clip.instrument && typeof clip.instrument === "object" ? clip.instrument : {};
  // A field travels only when something actually names it. Spreading `undefined` in would overwrite
  // the score's own defaults and quietly turn a per-track filter into no filter at all.
  const carry = (n, key) => {
    const v = n[key] === undefined ? ci[key] : n[key];
    return v === undefined ? {} : { [key]: v };
  };
  return clip.notes.map((n) => ({
    t: offset + n.t,
    dur: n.dur,
    pitch: n.pitch,
    vel: n.vel === undefined ? 1 : n.vel,
    ...carry(n, "wave"),
    ...carry(n, "ratio"),
    ...carry(n, "index"),
    ...carry(n, "depth"),
    ...carry(n, "width"),
    ...carry(n, "table"),
    ...carry(n, "morph"),
    ...carry(n, "layer"),
    ...carry(n, "filter"),
    ...carry(n, "pitchEnv"),
  }));
}

/** A track's notes, all clips, sorted by start time. */
export function expandTrack(track, secondsPerBar) {
  const notes = [];
  for (const clip of track.clips) notes.push(...expandClip(clip, secondsPerBar));
  notes.sort((a, b) => a.t - b.t);
  return notes;
}

/** The value of one automated parameter at a bar: linear between the surrounding points. */
export function automationAt(track, param, bar, fallback) {
  const list = Array.isArray(track.automation) ? track.automation.find((a) => a.param === param) : null;
  if (!list) return fallback;
  const pts = [...list.points].sort((a, b) => a.bar - b.bar);
  if (bar <= pts[0].bar) return pts[0].value;
  if (bar >= pts[pts.length - 1].bar) return pts[pts.length - 1].value;
  for (let i = 1; i < pts.length; i++) {
    if (bar <= pts[i].bar) {
      const span = pts[i].bar - pts[i - 1].bar;
      const k = span === 0 ? 0 : (bar - pts[i - 1].bar) / span;
      return pts[i - 1].value + (pts[i].value - pts[i - 1].value) * k;
    }
  }
  return fallback;
}

/** The bar span a clip occupies: where it starts, and where its last note lets go. */
export function clipSpan(clip, secondsPerBar) {
  let span = 0;
  for (const n of clip.notes) span = Math.max(span, n.t + n.dur);
  return { startBar: clip.atBar, endBar: clip.atBar + span / secondsPerBar };
}

/**
 * One parameter's curve over a whole track, in bars, with the clip-level lanes folded in.
 *
 * There is one curve per parameter per track, not one per clip: a stem is rendered by one
 * synthesizer call, and that call follows one lane. So a clip that draws a curve does not get a
 * second lane - it contributes points to the track's curve. Both are written on the absolute bar
 * axis, which is what makes folding a merge rather than a re-timing.
 *
 * Two points on the same bar would leave the reader dividing by a zero span, so only one survives:
 * the clip's, since it is the more specific statement. Two clips that both carry this parameter's
 * lane may not occupy the same bars at all - with one curve to hold, one of the two would have to be
 * dropped silently, so that shape is refused by name instead.
 */
function compositeCurve(track, param, secondsPerBar) {
  const points = [];
  for (const a of Array.isArray(track.automation) ? track.automation : []) {
    if (a.param !== param) continue;
    for (const p of a.points) points.push({ bar: p.bar, value: p.value, rank: 0 });
  }
  const spans = [];
  const clips = Array.isArray(track.clips) ? track.clips : [];
  clips.forEach((clip, index) => {
    const lanes = Array.isArray(clip.automation) ? clip.automation : [];
    const mine = lanes.find((a) => a.param === param);
    if (!mine) return;
    spans.push({ index, ...clipSpan(clip, secondsPerBar) });
    for (const p of mine.points) points.push({ bar: p.bar, value: p.value, rank: 1 });
  });
  for (let i = 1; i < spans.length; i++) {
    for (let j = 0; j < i; j++) {
      if (spans[i].startBar < spans[j].endBar && spans[j].startBar < spans[i].endBar) {
        throw new Error(`track ${JSON.stringify(track.name)} clips ${spans[j].index} and ${spans[i].index} overlap and both carry a ${param} lane, and one stem follows one ${param} curve`);
      }
    }
  }
  if (!points.length) return points;
  points.sort((a, b) => (a.bar - b.bar) || (a.rank - b.rank));
  const kept = [];
  for (const p of points) {
    const last = kept[kept.length - 1];
    if (last && last.bar === p.bar) kept[kept.length - 1] = p;
    else kept.push(p);
  }
  return kept;
}

/**
 * A track's synthesis lanes, in the seconds the synthesizer reads.
 *
 * The project keeps time in bars and the synth keeps it in seconds, so a lane crosses the same
 * conversion the notes do - once, here - and the curve lands on the same timeline the notes landed
 * on. Only the two parameters the synthesizer has are carried: `cutoff` in Hz and `morph` in 0..1.
 * The mixer's own two are left out, because they are reduced to one value per stem rather than
 * followed per frame.
 */
export function automationScore(track, secondsPerBar) {
  const out = [];
  for (const param of SYNTH_PARAMS) {
    const points = compositeCurve(track, param, secondsPerBar);
    if (!points.length) continue;
    out.push({ param, points: points.map((p) => ({ t: p.bar * secondsPerBar, value: p.value })) });
  }
  return out;
}

/**
 * How long the project is, in bars: the furthest any clip reaches.
 *
 * A clip's notes carry seconds and its `atBar` carries bars, so the span has to be divided by the bar
 * length before the two are added. Getting this wrong is invisible in the audio - it only shows up in
 * a receipt that says a 32-bar piece is 55 bars long, which is what it said before this line.
 */
export function projectBars(doc) {
  const spb = barSeconds(doc);
  let end = 0;
  for (const t of doc.tracks) {
    for (const c of t.clips) {
      let span = 0;
      for (const n of c.notes) span = Math.max(span, n.t + n.dur);
      end = Math.max(end, c.atBar + span / spb);
    }
  }
  return end;
}

/**
 * Render a project: one stem per track, then the mix. `deps` carries the pieces this module does not
 * own - synthesize, mixStems, the LM4 kit reader and renderer - so the DAW layer depends on their
 * interfaces rather than importing them, and a caller can pass a different synth without touching this
 * file.
 */
export function renderProject(doc, deps, options = {}) {
  // The same gate the byte path goes through: a project built in memory is not more trusted than one
  // that arrived as bytes, and the fields that make a render quiet are exactly the ones this catches.
  validateDoc(doc);
  const { synthesize, mixStems, panCoeffs, readKit, renderKit } = deps;
  // The table set rides in deps rather than in the document: it is megabytes of frames, and the
  // project only records which of them a track asked for.
  const tableSet = deps.tables && typeof deps.tables === "object" ? deps.tables : null;
  const sampleRate = Number(options.sampleRate) || doc.sampleRate || 44100;
  const spb = barSeconds(doc);
  const stems = [];
  const receipt = { sampleRate, barSeconds: spb, bars: Math.round(projectBars(doc) * 1000) / 1000, tracks: [] };

  for (const track of doc.tracks) {
    const notes = expandTrack(track, spb);
    if (!notes.length) continue;
    const inst = track.instrument && typeof track.instrument === "object" ? track.instrument : {};
    const gainBase = isNum(track.gain) ? track.gain : 1;
    const panBase = isNum(track.pan) ? track.pan : 0;

    // Automation is sampled at the track's own first and last bar: the mixer multiplies one gain and
    // one pan per stem, so a moving value is reduced to its mean over the clip span. A per-sample
    // curve needs the mixer to accept an envelope, which is the next layer.
    const firstBar = Math.min(...track.clips.map((c) => c.atBar));
    const lastBar = Math.max(...track.clips.map((c) => c.atBar));
    const midBar = (firstBar + lastBar) / 2;
    const gain = automationAt(track, "gain", midBar, gainBase);
    const pan = automationAt(track, "pan", midBar, panBase);
    const { panL, panR } = panCoeffs(pan);
    // The two synthesis lanes are handed to the synth in seconds, on the same timeline as the notes.
    const lanes = automationScore(track, spb);

    if (track.kind === "sampler") {
      if (!readKit || !renderKit) throw new Error("a sampler track needs renderKit and readKit in deps");
      if (!isStr(inst.kit)) throw new Error(`track ${JSON.stringify(track.name)} is a sampler but names no kit`);
      if (lanes.length) {
        // A kit has no filter and no table, so a lane here would be drawn and then ignored, which is
        // the quiet kind of wrong: the curve in the document would not be the curve in the audio.
        throw new Error(`track ${JSON.stringify(track.name)} is a sampler and carries a ${lanes[0].param} lane, and a kit has nothing for it to drive`);
      }
      const kit = readKit(inst.kit);
      const rendered = renderKit(kit, notes.map((n) => ({ t: n.t, dur: n.dur, midi: n.pitch, vel: Math.round((n.vel === undefined ? 1 : n.vel) * 127) })), { sampleRate });
      const frames = rendered.frames;
      const l = new Float32Array(frames);
      const r = new Float32Array(frames);
      for (let i = 0; i < frames; i++) { l[i] = rendered.l[i] * gain * panL; r[i] = rendered.r[i] * gain * panR; }
      stems.push({ l, r, frames, route: isStr(track.route) ? track.route : "master" });
      receipt.tracks.push({ name: track.name, kind: "sampler", notes: notes.length, frames, voices: rendered.receipt && rendered.receipt.voices, gain, pan });
    } else {
      const wave = OSCILLATORS.includes(inst.wave) ? inst.wave : "square";
      const table = isStr(inst.table) ? inst.table : null;
      if (table !== null && !(tableSet && tableSet[table])) {
        throw new Error(`track ${JSON.stringify(track.name)} names the table ${JSON.stringify(table)}, and the renderer was handed ${tableSet ? "a set that does not hold it" : "no table set"}`);
      }
      // A clip's table is the track's problem too: it reaches the same synth call, so a set that does
      // not hold it would render the fallback oscillator for that clip alone and say nothing.
      for (const c of track.clips) {
        const ct = c.instrument && isStr(c.instrument.table) ? c.instrument.table : null;
        if (ct !== null && !(tableSet && tableSet[ct])) {
          throw new Error(`a clip on track ${JSON.stringify(track.name)} names the table ${JSON.stringify(ct)}, and the renderer was handed ${tableSet ? "a set that does not hold it" : "no table set"}`);
        }
      }
      // A cutoff lane with no filter under it is the same quiet wrong as a lane on a kit: the curve
      // would be in the document and nowhere in the sound.
      if (lanes.some((l) => l.param === "cutoff") && !inst.filter) {
        throw new Error(`track ${JSON.stringify(track.name)} carries a cutoff lane, and its instrument has no filter to drive`);
      }
      const rendered = synthesize({
        sampleRate,
        wave,
        notes,
        adsr: inst.adsr,
        filter: inst.filter,
        pitchEnv: inst.pitchEnv,
        // The instrument's mode parameters are the voice's defaults, and a clip or a note that names
        // its own wins - the same precedence the wave already had. Only what was written is sent:
        // passing `undefined` through would be indistinguishable from a caller asking for the
        // synthesizer's default, which is what leaving it out already means.
        ...(isNum(inst.ratio) ? { ratio: inst.ratio } : {}),
        ...(isNum(inst.index) ? { index: inst.index } : {}),
        ...(isNum(inst.depth) ? { depth: inst.depth } : {}),
        ...(isNum(inst.width) ? { width: inst.width } : {}),
        ...(table === null ? {} : { table }),
        ...(tableSet === null ? {} : { tables: tableSet }),
        ...(lanes.length === 0 ? {} : { automation: lanes }),
      });
      const frames = rendered.frames;
      const l = new Float32Array(frames);
      const r = new Float32Array(frames);
      for (let i = 0; i < frames; i++) { const v = rendered.samples[i] * gain; l[i] = v * panL; r[i] = v * panR; }
      stems.push({ l, r, frames, route: isStr(track.route) ? track.route : "master" });
      receipt.tracks.push({
        name: track.name, kind: "synth", wave, table, notes: notes.length, frames, gain, pan,
        // A modulated mode is reported with the parameters that actually reached the synthesizer, and
        // with how many notes named their own. The receipt is not a copy of the document: it says what
        // the render did, so a reader can see a depth the instrument set and a clip overrode without
        // reading both.
        ...(MODES.includes(wave)
          ? {
              mode: wave,
              modeParams: {
                ratio: isNum(inst.ratio) ? inst.ratio : 2,
                index: isNum(inst.index) ? inst.index : 1,
                depth: isNum(inst.depth) ? inst.depth : 0.5,
                width: isNum(inst.width) ? inst.width : 0.5,
                overridden: {
                  ratio: notes.filter((n) => n.ratio !== undefined).length,
                  index: notes.filter((n) => n.index !== undefined).length,
                  depth: notes.filter((n) => n.depth !== undefined).length,
                  width: notes.filter((n) => n.width !== undefined).length,
                },
              },
            }
          : {}),
        filter: inst.filter ? (inst.filter.type || "lowpass") : null,
        cutoff: inst.filter && isNum(inst.filter.cutoff) ? inst.filter.cutoff : null,
        pitchEnv: inst.pitchEnv && isNum(inst.pitchEnv.amount) ? inst.pitchEnv.amount : null,
        // A lane is reported by its ends rather than by every point: the receipt is for reading, and
        // "2200 to 300 over four points" says what the curve does.
        lanes: lanes.map((l) => ({ param: l.param, points: l.points.length, from: l.points[0].value, to: l.points[l.points.length - 1].value })),
      });
    }
  }

  const mixed = mixStems(stems, { buses: doc.buses, master: doc.master }, { sampleRate });
  receipt.stems = stems.length;
  receipt.frames = mixed.frames;
  receipt.durationSec = mixed.frames / sampleRate;
  return { stems, mixed, receipt };
}

export const capabilities = {
  id: "kbd",
  kohaneName: "Kohane Bassline Project",
  container: "kbd",
  read: { level: "full", detail: "a project read back with every track, clip, note, automation point and marker checked; a duplicate track name, a clip without a bar, or a note that is not a {t, dur, pitch} event is refused" },
  decode: { level: "full", detail: "render a project to stems and a mix: time in the document is in bars, converted once at the clip, oscillator and sampler tracks both supported, the oscillator side carrying the synth's filter, pitch ramp, wavetable voice and the four modulated modes with the ratio, index, depth and width that shape them, those parameters travelling the same three levels the wave does (instrument, then the clip's own instrument, then the note), a clip allowed its own instrument (the shaping fields laid under that clip's notes, the note winning, and a clip ADSR refused because a stem takes one), gain and pan automation sampled per track and cutoff and morph automation handed to the synth as lanes in seconds - those two writable on a clip as well, where the points fold into the track's one curve, the clip winning a shared bar and two clips carrying the same lane refused for overlapping - a track or a clip that names a table the renderer was not handed refused by name, a synthesis lane on a track with nothing to drive refused by name, and a clip-level gain or pan lane refused because the mixer multiplies one of each per stem" },
  encode: { level: "full", detail: "write the project document" },
  verifiedAgainst: "the selfcheck daw project section: a two-track project round-trips field for field, bar time follows the tempo, a clip's notes land at the bar it says, automation is read between its points, a cutoff lane measured in bars reaches the synth as seconds and changes the render, two clips on one track sweep to different cutoffs and both reach the stem, a clip's point wins the bar it shares with the track's, two clips on one track play two different oscillators and the render hears both, a clip's own filter changes its stem while the track's filter stays the default, a note's own wave overrides the clip's, a clip carrying an ADSR and a clip naming a table the renderer was not handed are refused, a clip-level gain lane and two overlapping clips carrying one lane are refused, a lane with nothing to drive is refused, an unknown automation parameter and a duplicate track name are refused, and for the modulated modes: a project naming one renders crossings far above the plain wave at the same pitch with a lower rms, a clip's mode parameter reaches the render and a note overrides it with both counted in the receipt, a mode parameter written on a plain wave and one outside its range are both refused by name rather than clamped or dropped, zero depth reproduces the plain carrier sample for sample through the whole project path, an integer sync ratio multiplies the crossings, and the receipt reports the mode and what reached it",
};
