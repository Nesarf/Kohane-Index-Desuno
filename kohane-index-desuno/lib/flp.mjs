// flp.mjs - read and write FL Studio projects (FLhd/FLdt) as a KID-native capability.
//
// The container is `FLhd` + u32 header length + header + `FLdt` + u32 data length + data (+ tail).
// The header body is three little-endian u16: format, channel count, ppq. The data block is a stream
// of {id, size, payload} records whose length encoding depends on the id:
//   id < 64   -> 1 byte payload
//   64..127   -> 2 bytes
//   128..191  -> 4 bytes
//   id >= 192 -> VLQ length, then that many bytes
// That rule alone is enough to split any project into records without knowing their meaning, which
// is what makes a writer trustworthy: a round trip has to come back byte for byte.
//
// Event ids below are the ones this project has evidence for (see
// research/fl-studio/notes/flp-event-map.md). Unknown ids are kept verbatim rather than dropped,
// so a read/write cycle never loses data it did not understand.
import fs from "node:fs";

export const FLP_EVENT = {
  21: "channelType",
  22: "mixerRoute",
  64: "channelBlock",
  65: "patternHeader",
  98: "effectSlot",
  128: "slotParam",
  147: "mixerTrackParamA",
  149: "mixerTrackParamB",
  154: "mixerTrackParamC",
  155: "slotParamB",
  156: "tempo",
  193: "patternName",
  196: "samplerPath",
  199: "version",
  201: "slotParamC",
  203: "name",
  204: "trackName",
  212: "slotIndex",
  213: "pluginBlob",
  224: "notes",
  225: "fixedTailBlock",
  233: "playlist",
  235: "mixerTrack",
  236: "mixerTrackParamD",
  238: "automationClipState",
  239: "automationClipName",
};

// ---------------------------------------------------------------- container

export function readFlpContainer(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString("latin1", 0, 4) !== "FLhd") throw new Error("not an FLhd container");
  const headerSize = buf.readUInt32LE(4);
  const header = buf.subarray(8, 8 + headerSize);
  const dtAt = 8 + headerSize;
  if (buf.toString("latin1", dtAt, dtAt + 4) !== "FLdt") throw new Error("missing FLdt block");
  const dataSize = buf.readUInt32LE(dtAt + 4);
  const data = buf.subarray(dtAt + 8, dtAt + 8 + dataSize);
  const tail = buf.subarray(dtAt + 8 + dataSize);
  return {
    buf, header, data, tail, headerSize, dataSize,
    format: headerSize >= 2 ? header.readUInt16LE(0) : null,
    channelCount: headerSize >= 4 ? header.readUInt16LE(2) : null,
    ppq: headerSize >= 6 ? header.readUInt16LE(4) : null,
  };
}

// ---------------------------------------------------------------- event stream

export function parseFlpEvents(data) {
  const events = [];
  let at = 0;
  while (at < data.length) {
    const id = data[at++];
    let size;
    if (id < 64) size = 1;
    else if (id < 128) size = 2;
    else if (id < 192) size = 4;
    else {
      size = 0;
      let shift = 0;
      for (;;) {
        const b = data[at++];
        size |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
        if (shift > 28) throw new Error(`varint too long at ${at}`);
      }
    }
    if (at + size > data.length) throw new Error(`event 0x${id.toString(16)} at ${at - 1} runs past the end`);
    events.push({ id, size, payload: data.subarray(at, at + size) });
    at += size;
  }
  return events;
}

function vlq(value) {
  const out = [];
  let v = value;
  do { out.push(v & 0x7f); v >>>= 7; } while (v > 0);
  for (let i = 0; i < out.length - 1; i++) out[i] |= 0x80;
  return Buffer.from(out);
}

export function serializeFlpEvents(events) {
  const parts = [];
  for (const e of events) {
    const payload = e.payload ?? Buffer.alloc(e.size ?? 0);
    const head = Buffer.from([e.id]);
    if (e.id < 64) parts.push(head, payload.subarray(0, 1));
    else if (e.id < 128) parts.push(head, payload.subarray(0, 2));
    else if (e.id < 192) parts.push(head, payload.subarray(0, 4));
    else parts.push(head, vlq(payload.length), payload);
  }
  return Buffer.concat(parts);
}

export function writeFlpContainer(file, container, events, options = {}) {
  const data = serializeFlpEvents(events);
  const tailLen = container.tail ? container.tail.length : 0;
  const out = Buffer.alloc(8 + container.header.length + 8 + data.length + tailLen);
  out.write("FLhd", 0, "latin1");
  out.writeUInt32LE(container.header.length, 4);
  container.header.copy(out, 8);
  // The header's second u16 is the channel count FL preallocates its channel table from. Copying the
  // source project's value while writing a different number of channel blocks makes FL read a
  // thirteen-channel stream as if only one channel existed. A round trip leaves it untouched; a
  // rebuild must pass the real block count.
  if (Number.isInteger(options.channelCount) && options.channelCount >= 0 && container.header.length >= 4) {
    out.writeUInt16LE(options.channelCount, 8 + 2);
  }
  const at = 8 + container.header.length;
  out.write("FLdt", at, "latin1");
  out.writeUInt32LE(data.length, at + 4);
  data.copy(out, at + 8);
  if (tailLen) container.tail.copy(out, at + 8 + data.length);
  fs.writeFileSync(file, out);
  return { bytes: out.length, events: events.length };
}

// ---------------------------------------------------------------- semantics

function utf16z(payload) {
  const end = payload.length - (payload.length % 2);
  let cut = end;
  for (let i = 0; i + 1 < end; i += 2) {
    if (payload[i] === 0 && payload[i + 1] === 0) { cut = i; break; }
  }
  return payload.subarray(0, cut).toString("utf16le");
}

function ascii(payload) {
  let end = payload.length;
  for (let i = 0; i < payload.length; i++) if (payload[i] === 0) { end = i; break; }
  return payload.subarray(0, end).toString("latin1");
}

/**
 * A text event's payload, in whichever encoding the file used.
 *
 * FL Studio 12 and later write these as UTF-16LE; 11 and earlier wrote single-byte Latin-1 into the
 * same event ids, and the FLP header does not say which. Decoding every payload as UTF-16 turned an
 * FL 11 project's "DRUMS" - five bytes, `44 52 55 4D 53` - into "剄䵕S", which is what a reader that
 * assumed one encoding produced for two real demo songs before this existed.
 *
 * Three questions, in order, because each one is decisive when it answers:
 *   1. Is the second byte zero? Then this is UTF-16LE: an ASCII name in it is `c 0 c 0 ...`, and no
 *      single-byte encoding puts a zero after the first character.
 *   2. Does the Latin-1 reading come out as printable ASCII? Then it is a Latin-1 name, and this
 *      also settles a payload with a trailing zero - "VOX\0" is four bytes, even length, one high
 *      byte zero, and a byte-count heuristic alone called it UTF-16 and produced "佖X".
 *   3. Otherwise UTF-16LE, which at that point has to be a name in a script whose characters are
 *      two non-zero bytes.
 *
 * The boundary this cannot settle is a one-character non-ASCII name: `2D 4E` is "中" in UTF-16LE
 * and "-N" in Latin-1, and both are plausible readings of four hex digits. Two or more such
 * characters are decided correctly, because Latin-1 then produces control bytes. Stating the
 * boundary is better than a rule that only looks total.
 */
function textOf(payload) {
  if (payload.length >= 2 && payload[1] === 0) return utf16z(payload);
  const latin = ascii(payload);
  if (latin.length > 0 && /^[\x20-\x7e]*$/.test(latin)) return latin;
  return utf16z(payload);
}

// ---------------------------------------------------------------- notes

/**
 * One note record is 24 bytes, and the field layout below is measured rather than assumed.
 *
 * `research/fl-studio/notes/flp-event-map.md` records event 224 as "24-byte records" and lists the
 * field names, but its offsets do not add up to 24 and two of them are swapped: it puts pan at +19
 * and velocity at +20, while the bytes say pan is at +20 (constant 64 - the centre) and velocity at
 * +21. What settled it was asking every byte position how many distinct values it takes across every
 * pattern at once: a field that carries velocity differs between notes, and a field that carries pan
 * sits still. Across three real projects pan is 64 in every one of the 11,897 notes, which is what a
 * project that never adds pan automation looks like, and velocity is the only tail byte that moves.
 *
 * **Velocity reaches 128, not 127.** One sample project stayed inside 30..119 and a check written
 * against it alone passed, so nothing noticed; two of sensei's own projects put 512 and 641 notes at
 * exactly 128 - full velocity - and an assertion of "0..127" would have failed on both. FL's internal
 * range for these per-note fields is 0..128, the same width it uses for pan and for the mod defaults,
 * not the 0..127 of the MIDI wire. The bound below is the measured one.
 *
 * The same argument applies to the channel: grouping velocity by channel shows whole channels sitting
 * on a single value (a MIDI import keeps its velocity flat) next to channels with forty distinct
 * values (a played part), which is what velocity looks like and not what pan looks like.
 *
 * Two bytes are left unnamed on purpose. +18 takes only 64 and 128, +19 only 0 and 128 - too coarse
 * for a value and too narrow for a pitch, so they are flags of some kind and calling them `midich`
 * (as the older note does) would be wrong: 128 is not a MIDI channel. A reader that names a byte it
 * has not measured is a reader that reports a guess as a field.
 */
export const NOTE_BYTES = 24;

/**
 * The playlist body is a run of fixed-size records. 32 is the only width measured: every event 233
 * seen so far has a payload whose length divides by it, and the field at offset 0 counts upward
 * across the records in stored order (research/fl-studio/notes/flp-event-map.md 4.2). What the width
 * does not tell us is what the field means - that is the open question, and this constant only says
 * where a record begins.
 */
export const PLAYLIST_RECORD_BYTES = 32;

/** The measured bounds of the per-note fields. Every value in a real project falls inside these. */
export const NOTE_LIMITS = {
  note: [0, 131],
  velocity: [0, 128],
  pan: [0, 128],
};

function readFlpNote(payload, at) {
  return {
    tick: payload.readUInt32LE(at + 0),
    flags: payload.readUInt16LE(at + 4),
    channel: payload.readUInt16LE(at + 6),
    length: payload.readUInt32LE(at + 8),
    note: payload.readUInt16LE(at + 12),
    group: payload.readUInt16LE(at + 14),
    fine: payload.readUInt8(at + 16),
    release: payload.readUInt8(at + 17),
    flag18: payload.readUInt8(at + 18),
    flag19: payload.readUInt8(at + 19),
    pan: payload.readUInt8(at + 20),
    velocity: payload.readUInt8(at + 21),
    modX: payload.readUInt8(at + 22),
    modY: payload.readUInt8(at + 23),
  };
}

/**
 * Every note in a project, grouped by the pattern it belongs to.
 *
 * The stream order in a real project is `65, 224, 65, 224, ...` - the pattern header immediately
 * precedes its note block - and then all the `193` pattern names after the last `224`, six records
 * apart (first 193 at index 127, last 224 at index 71 in the sample project). So a name cannot be
 * picked up while walking the notes; the two lists are collected separately and paired by position.
 *
 * That pairing is the one guess in this function, and it is reported rather than hidden: a pattern
 * with no name writes no `193` at all, so when the two lists differ in length every name after the
 * gap belongs to a different pattern. `namesAligned` says whether they matched, and the raw list is
 * returned as well, because a caller that sees `namesAligned: false` can still use the notes - they
 * are correct whatever the names turn out to be - and knows not to trust the labels.
 *
 * `patternIndex` is the value of the preceding 65 and is 1-based in a real project (first block reads
 * 1, not 0). `order` is the block's position in the stream and is 0-based. They are both kept
 * because they are two readings of the same thing and a disagreement would mean the header is not
 * one-per-pattern.
 */
export function decodeFlpNotes(file) {
  const c = readFlpContainer(file);
  const events = parseFlpEvents(c.data);
  return notesFromEvents(events, c);
}

export function notesFromEvents(events, container) {
  const names = [];
  for (const e of events) if (e.id === 193) names.push(textOf(e.payload));

  const patterns = [];
  let headerIndex = null;
  let remainderBytes = 0;
  const perChannel = new Map();
  let noteCount = 0;
  let minTick = Infinity, maxTick = -Infinity;
  let minNote = Infinity, maxNote = -Infinity;
  let minVelocity = Infinity, maxVelocity = -Infinity;

  for (const e of events) {
    if (e.id === 65) {
      if (e.payload.length >= 2) headerIndex = e.payload.readUInt16LE(0);
      continue;
    }
    if (e.id !== 224) continue;

    const count = Math.floor(e.size / NOTE_BYTES);
    remainderBytes += e.size % NOTE_BYTES;
    const notes = [];
    for (let i = 0; i < count; i++) {
      const n = readFlpNote(e.payload, i * NOTE_BYTES);
      notes.push(n);
      perChannel.set(n.channel, (perChannel.get(n.channel) || 0) + 1);
      if (n.tick < minTick) minTick = n.tick;
      if (n.tick > maxTick) maxTick = n.tick;
      if (n.note < minNote) minNote = n.note;
      if (n.note > maxNote) maxNote = n.note;
      if (n.velocity < minVelocity) minVelocity = n.velocity;
      if (n.velocity > maxVelocity) maxVelocity = n.velocity;
    }
    noteCount += count;
    patterns.push({ order: patterns.length, patternIndex: headerIndex, patternName: null, bytes: e.size, notes });
  }

  const aligned = names.length === patterns.length;
  if (aligned) patterns.forEach((p, i) => { p.patternName = names[i]; });

  const channels = [...perChannel.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([channel, notes]) => ({ channel, notes }));

  return {
    ppq: container ? container.ppq : null,
    patterns,
    patternCount: patterns.length,
    patternNames: names,
    namesAligned: aligned,
    noteCount,
    channels,
    remainderBytes,
    range: noteCount === 0
      ? null
      : { tick: [minTick, maxTick], note: [minNote, maxNote], velocity: [minVelocity, maxVelocity] },
  };
}

// ---------------------------------------------------------------- channels

/**
 * The project's channel table: what each channel is, not just that a note came from channel 7.
 *
 * A channel block runs from its `64` record to the next `64` or to a project-level record (`65` opens
 * the pattern section, `233` the playlist), and it carries four things worth having: `21` its type
 * (0 sampler, 2 native, 3 layer, 4 synth, 5 automation), `203` its name, `196` the sample it points
 * at, and `201` the factory name of the plugin behind it. The reader already decoded names and sample
 * paths as flat lists; a flat list cannot be joined to a note, which is why a score came out with parts
 * called ch0 and ch7 while the project itself says Zheng and Trumpet.
 *
 * The block has to END on a boundary rather than run to the end of the stream, because `201` and `203`
 * appear in the mixer section too - the same ids mean a plugin factory and a slot instance name there.
 * Stopping at `233` is what keeps the channel table from swallowing the mixer.
 */
export function readFlpChannels(file) {
  const c = readFlpContainer(file);
  const events = parseFlpEvents(c.data);
  return channelsFromEvents(events);
}

export function channelsFromEvents(events) {
  const channels = [];
  let current = null;
  const flush = () => {
    if (current) channels.push(current);
    current = null;
  };

  for (const e of events) {
    if (e.id === 64) {
      flush();
      current = {
        iid: e.payload.length >= 2 ? e.payload.readUInt16LE(0) : null,
        type: null,
        name: null,
        samplerPath: null,
        pluginName: null,
        mixerRoute: null,
      };
      continue;
    }
    // A project-level record ends the channel table. Without this the mixer section's own 201/203
    // records would be added to the last channel, and the last channel would claim a plugin it does
    // not have.
    if (e.id === 65 || e.id === 233) { flush(); continue; }
    if (!current) continue;
    try {
      if (e.id === 21 && e.payload.length >= 1) current.type = e.payload.readUInt8(0);
      else if (e.id === 203) current.name = textOf(e.payload);
      else if (e.id === 196) current.samplerPath = textOf(e.payload);
      else if (e.id === 201) current.pluginName = textOf(e.payload);
      else if (e.id === 22 && e.payload.length >= 2) current.mixerRoute = e.payload.readUInt16LE(0);
    } catch {
      // A payload shorter than its id requires is a fact about the file; the field stays null rather
      // than taking the whole table down with it.
    }
  }
  flush();

  const CHANNEL_TYPES = { 0: "sampler", 2: "native", 3: "layer", 4: "synth", 5: "automation" };
  for (const ch of channels) {
    ch.kind = CHANNEL_TYPES[ch.type] !== undefined ? CHANNEL_TYPES[ch.type] : (ch.type === null ? null : `type${ch.type}`);
  }
  return channels;
}

/** A short human-readable rendering of one event, or null when the id carries no known text. */
export function flpEventText(event) {
  const { id, payload } = event;
  try {
    switch (id) {
      case 21: return `channelType ${payload.readUInt8(0)}`;
      case 22: return `mixerRoute ${payload.readUInt16LE(0)}`;
      case 156: return `tempo ${payload.readUInt32LE(0) / 1000}`;
      case 193: return `patternName "${textOf(payload)}"`;
      case 196: return `samplerPath "${textOf(payload)}"`;
      case 199: return `version "${ascii(payload)}"`;
      case 203: return `name "${textOf(payload)}"`;
      case 204: return `trackName "${textOf(payload)}"`;
      case 212: return payload.length >= 6 ? `slotIndex ${payload.readUInt16LE(4)}` : null;
      case 224: return `notes ${Math.floor(payload.length / NOTE_BYTES)}${payload.length % NOTE_BYTES ? ` (+${payload.length % NOTE_BYTES}B tail)` : ""}`;
      // Ids whose meaning is established but whose value layout is not decoded yet: report the name,
      // never a guessed value.
      default: return FLP_EVENT[id] || null;
    }
  } catch {
    // A payload shorter than its id requires is a fact about the file, not a reason to lose the
    // listing. Without this, `op=events` on a real project threw "outside buffer bounds" somewhere
    // around its two-hundredth record and answered nothing at all - so the records before it were
    // unreachable too. One unreadable record now reads as `known: false`, which is what it is.
    return null;
  }
}

/** Structured summary of a project: header facts plus the semantics this project has evidence for. */
export function summarizeFlp(file) {
  const c = readFlpContainer(file);
  const events = parseFlpEvents(c.data);
  const counts = {};
  let tempo = null, version = null;
  const patternNames = [], samplerPaths = [], names = [], trackNames = [];
  let pluginBlobs = 0, channelBlocks = 0, mixerTracks = 0, effectSlots = 0;
  let noteBlocks = 0, noteCount = 0;
  for (const e of events) {
    counts[e.id] = (counts[e.id] || 0) + 1;
    switch (e.id) {
      case 64: channelBlocks++; break;
      case 98: effectSlots++; break;
      case 156: if (e.payload.length >= 4) tempo = e.payload.readUInt32LE(0) / 1000; break;
      case 193: patternNames.push(textOf(e.payload)); break;
      case 196: samplerPaths.push(textOf(e.payload)); break;
      case 199: version = ascii(e.payload); break;
      case 203: names.push(textOf(e.payload)); break;
      case 204: trackNames.push(textOf(e.payload)); break;
      case 213: pluginBlobs++; break;
      case 224: noteBlocks++; noteCount += Math.floor(e.size / NOTE_BYTES); break;
      case 235: mixerTracks++; break;
    }
  }
  return {
    ok: true,
    path: file,
    bytes: c.buf.length,
    format: c.format,
    declaredChannels: c.channelCount,
    ppq: c.ppq,
    tempo,
    version,
    eventCount: events.length,
    channelBlocks,
    mixerTracks,
    effectSlots,
    pluginBlobs,
    noteBlocks,
    noteCount,
    patternNames,
    samplerPaths,
    names,
    trackNames,
    eventCounts: counts,
  };
}

/**
 * A part name per channel, taken from the project's own channel name.
 *
 * A score whose parts are called ch0 and ch7 throws away the one thing the project was most explicit
 * about: the channel table says Zheng, Trumpet, Horse Fiddle. Those names are the reason a caller can
 * tell what a piece is made of, so they are used - with two rules that keep a name usable as a key.
 * A channel with no name falls back to ch<iid>, and a name already taken gets #<iid> appended, because
 * two channels in one project really can share a name and a .kbs keyed by part would merge them
 * silently. The rename is reported rather than hidden: the caller sees the name and the channel it
 * came from side by side.
 */
function partNamesFor(channels, usedIids) {
  const byIid = new Map();
  for (const c of channels) byIid.set(c.iid, c);
  const names = new Map();
  const taken = new Set();
  const renamed = [];
  for (const iid of usedIids) {
    const ch = byIid.get(iid);
    const declared = ch && typeof ch.name === "string" ? ch.name.trim() : "";
    const base = declared || `ch${iid}`;
    let name = base;
    if (taken.has(name)) {
      name = `${base}#${iid}`;
      renamed.push({ channel: iid, from: base, to: name, why: "another channel already uses this name" });
    }
    taken.add(name);
    names.set(iid, name);
    if (!declared) renamed.push({ channel: iid, from: null, to: name, why: "the channel carries no name" });
  }
  return { names, renamed };
}

/**
 * A project as a `.kbs` score, so the notes this reader decodes can be played by the same synth the
 * rest of KID uses instead of only being counted.
 *
 * Parts are named from the project's channel table (`readFlpChannels`), so a lane reads Zheng rather
 * than ch4. That join is the whole point of reading the channel blocks: the score already knew which
 * channel a note came from, and the project already knew what the channel was called, and neither
 * fact was worth much on its own.
 *
 * Two things this cannot do, and both are reported in the returned `assumptions` rather than left for
 * a caller to discover:
 *
 * 1. **The arrangement is not read.** Event 233 (the playlist body) is unread - see
 *    `research/fl-studio/notes/flp-event-map.md` for what is established about it (32-byte records
 *    from offset 0, `+0` a monotonic position) and what is not (which field names a pattern). So with
 *    `pattern` given, one pattern becomes one score, which is exact. Without it, the patterns are laid
 *    end to end in the order the project stores them, and that order is the order they were created
 *    in, not the order the song plays them. A sequential read is a real answer to "what notes are in
 *    this project" and a wrong answer to "how does this project sound", so it says which one it gave.
 *
 * 2. **A zero-length note has no length.** FL stores 0 for a note that uses the channel's default
 *    gate, and the default is not in the note. Those are given a sixteenth note and counted, so a
 *    reading that looks sparse can be told apart from one that is short.
 */
/**
 * Read the playlist body (event 233) as records.
 *
 * Thirty-two bytes per record, measured on three projects (research/fl-studio/notes/flp-event-map.md
 * 4.2). Four slots carry meaning: `+0` the start tick (u16, high half always zero), `+8` the length
 * in ticks, `+12` the playlist track, and `+6` a `(type << 8) | reference` pair whose high byte says
 * what is referenced - 0 a channel, 80 (0x50) a pattern. The remaining slots are constant per kind
 * and carry nothing this reader needs: `+2` is always 0, `+4` always 20480, `+16` and `+20` constant
 * per project. Nothing here is assumed about the clip's behaviour beyond those four.
 *
 * `kind` is the readable name of the referenced thing; `kindByte` is what the bytes actually said, so
 * a value this reader has never measured stays visible instead of being folded into a wrong bucket.
 * Returns null when the project carries no event 233 or its payload is not a whole number of records.
 */
export function readFlpPlaylist(file) {
  const c = readFlpContainer(file);
  const events = parseFlpEvents(c.data);
  const target = events.find((e) => e.id === 233);
  if (!target) return null;
  if (target.size % PLAYLIST_RECORD_BYTES !== 0) return null;
  const p = target.payload;
  const records = [];
  for (let at = 0; at + PLAYLIST_RECORD_BYTES <= target.size; at += PLAYLIST_RECORD_BYTES) {
    const kindByte = p[at + 7];
    records.push({
      pos: p.readUInt16LE(at + 0),
      len: p.readUInt32LE(at + 8),
      lane: p.readUInt32LE(at + 12),
      kind: kindByte === 80 ? "pattern" : kindByte === 0 ? "channel" : "unknown",
      kindByte,
      ref: p[at + 6],
    });
  }
  return records;
}

export function flpToScore(file, options = {}) {
  const summary = summarizeFlp(file);
  const decoded = decodeFlpNotes(file);
  const channels = readFlpChannels(file);
  const bpm = Number.isFinite(Number(options.bpm)) && Number(options.bpm) > 0 ? Number(options.bpm) : summary.tempo;
  if (!bpm) {
    throw new Error("the project carries no tempo this reader can find (event 156 is only reliable from FL 11); pass bpm");
  }
  const ppq = decoded.ppq;
  if (!ppq) throw new Error("the project declares no ppq");
  if (decoded.noteCount === 0) throw new Error("the project holds no notes to write as a score");

  const secondsPerTick = 60 / (bpm * ppq);
  const defaultDurationTicks = ppq / 4;
  const wantedPattern = Number.isInteger(options.pattern) ? options.pattern : null;
  if (wantedPattern !== null && (wantedPattern < 0 || wantedPattern >= decoded.patternCount)) {
    throw new Error(`no pattern ${wantedPattern}: this project has ${decoded.patternCount} (order 0..${decoded.patternCount - 1})`);
  }

  const chosen = wantedPattern === null ? decoded.patterns : [decoded.patterns[wantedPattern]];

  // The channels that actually carry a note, named once, before any note is emitted - a note cannot
  // be given a part name until the whole set is known, because the de-duplication depends on it.
  const usedIids = [...new Set(chosen.flatMap((p) => p.notes.map((n) => n.channel)))].sort((a, b) => a - b);
  const { names: partName, renamed } = partNamesFor(channels, usedIids);

  const notes = [];
  const parts = usedIids.map((iid) => partName.get(iid));
  let zeroLength = 0;
  let clippedNotes = 0;

  const emit = (pattern, startTickBase, clip) => {
    for (const n of pattern.notes) {
      const part = partName.get(n.channel);
      const lengthTicks = n.length > 0 ? n.length : defaultDurationTicks;
      if (n.length === 0) zeroLength++;
      const startTick = startTickBase + n.tick;
      // A clip can be shorter than the pattern it carries; notes past its end are counted rather than
      // dropped, because the score states what the pattern holds and the count is the honest measure
      // of how much of it this arrangement uses.
      if (clip && startTick >= clip.pos + clip.len) clippedNotes++;
      notes.push({
        t: round6(startTick * secondsPerTick),
        dur: round6(lengthTicks * secondsPerTick),
        pitch: n.note,
        vel: round6(n.velocity / 128),
        part,
      });
    }
  };

  // The arrangement, when the project's playlist is readable: a pattern clip carries its pattern's id
  // in `+6`'s low byte, so each clip places that pattern at its own start tick.
  // `arrangement: "stored"` asks for the stored order on purpose - useful when a project is being
  // compared against its own arrangement, or when the playlist itself is the thing under suspicion.
  const playlist = wantedPattern === null && options.arrangement !== "stored" ? readFlpPlaylist(file) : null;
  const clips = playlist ? playlist.filter((r) => r.kind === "pattern") : [];
  const byPatternIndex = new Map(decoded.patterns.map((p) => [p.patternIndex, p]));
  const arranged = clips.length > 0 && clips.every((c) => byPatternIndex.has(c.ref));

  if (arranged) {
    for (const clip of [...clips].sort((a, b) => a.pos - b.pos || a.lane - b.lane)) {
      emit(byPatternIndex.get(clip.ref), clip.pos, clip);
    }
  } else {
    // No playlist this reader can place: lay the patterns end to end in stored order. This is the
    // fallback the assumptions call out, and it is not the arrangement the song plays.
    let offsetTicks = 0;
    for (const p of chosen) {
      emit(p, offsetTicks, null);
      let highestTick = 0;
      for (const n of p.notes) {
        const end = n.tick + (n.length > 0 ? n.length : defaultDurationTicks);
        if (end > highestTick) highestTick = end;
      }
      offsetTicks += highestTick;
    }
  }

  notes.sort((a, b) => a.t - b.t || a.pitch - b.pitch);

  const instruments = {};
  for (const part of parts) instruments[part] = "sd90-synth";

  const title = options.title || (file.split(/[\\/]/).pop() || "flp").replace(/\.flp$/i, "");
  return {
    format: "kohane-score",
    version: 1,
    title,
    bpm,
    key: options.key || "C",
    sampleRate: 48000,
    wave: "saw",
    parts,
    instruments,
    notes,
    assumptions: {
      arrangement: wantedPattern !== null ? "single-pattern" : arranged ? "playlist" : "sequential",
      patternOrder: wantedPattern === null && !arranged ? chosen.map((p) => p.patternName || `#${p.order}`) : undefined,
      playlistClips: arranged ? clips.length : undefined,
      playlistFields: arranged ? "event 233: +0 start tick, +8 length, +12 track, +6 = (type << 8) | pattern id" : undefined,
      clippedNotes: clippedNotes || undefined,
      bpmFrom: Number(options.bpm) > 0 ? "argument" : "event 156",
      partNamesFrom: "the project's channel table (event 203), falling back to ch<iid>",
      partRenames: renamed.length ? renamed : undefined,
      zeroLengthNotes: zeroLength,
      defaultDurationTicks,
      note: wantedPattern !== null
        ? "one pattern, starting at tick 0"
        : arranged
          ? "the playlist's pattern clips are the arrangement: each pattern starts at its clip's start tick, and notes falling past the clip's end are counted in clippedNotes rather than dropped"
          : "patterns are laid end to end in stored order because this project's playlist carries no pattern clip the reader can place; this is not the arrangement the song plays",
    },
  };
}

/** Six decimals is below the resolution of any tick at any sane tempo, and keeps the JSON readable. */
function round6(x) {
  return Math.round(x * 1e6) / 1e6;
}

/**
 * The inverse of `readFlpNote`: one note as the 24 bytes FL stores.
 *
 * Only the five fields the reader actually measured are written from the caller. The rest are carried
 * over from `template` when one is given - the record that was already in that slot - and otherwise
 * fall back to the values every note in three real projects carries. The template matters: writing a
 * fixed 0 into flag19 for a note that had 128 in it changed the file at byte 2,642 on a rewrite that
 * was supposed to be a no-op, and a field nobody has decoded is exactly the field that must not be
 * invented. When the same notes go back in, they go back byte for byte.
 */
function writeFlpNote(buf, at, note, template) {
  if (template && template.length >= NOTE_BYTES) template.copy(buf, at, 0, NOTE_BYTES);
  else buf.fill(0, at, at + NOTE_BYTES);
  buf.writeUInt32LE(note.tick >>> 0, at + 0);
  buf.writeUInt16LE(0x4000, at + 4);
  buf.writeUInt16LE(note.channel & 0xffff, at + 6);
  buf.writeUInt32LE(note.length >>> 0, at + 8);
  buf.writeUInt16LE(note.note & 0xffff, at + 12);
  buf.writeUInt16LE(0, at + 14);
  if (!template) {
    buf.writeUInt8(120, at + 16);
    buf.writeUInt8(0, at + 17);
    buf.writeUInt8(64, at + 18);
    buf.writeUInt8(0, at + 19);
    buf.writeUInt8(64, at + 20);
    buf.writeUInt8(128, at + 22);
    buf.writeUInt8(128, at + 23);
  }
  buf.writeUInt8(note.velocity === undefined ? 100 : Math.max(0, Math.min(128, note.velocity)), at + 21);
}

/**
 * Replace one pattern's notes and write the project back out, leaving every other record untouched.
 *
 * This is the half of FLP writing that does not require understanding the playlist. The arrangement
 * lives in event 233 and event 233 is not decoded (see research/fl-studio/notes/flp-event-map.md
 * 4.2), but it does not have to be decoded to be preserved: it is copied through byte for byte, so a
 * project whose notes change keeps the arrangement it had. Reading and writing one field while
 * carrying the rest verbatim is the shape a format needs before it can be edited safely.
 *
 * The caller supplies notes in the shape `decodeFlpNotes` reports - tick, channel, length, note,
 * velocity - and `keep` decides what happens to the notes already there. `replace` (the default)
 * writes exactly what was given; `append` keeps the existing notes and adds to them. Either way the
 * record count and the pattern's byte length are recomputed, and the event stream's varint length
 * follows from that, which is why a longer note list does not corrupt the records after it.
 */
export function writeFlpNotes(file, outFile, order, notes, options = {}) {
  const c = readFlpContainer(file);
  const events = parseFlpEvents(c.data);
  const keep = options.keep === "append" ? "append" : "replace";

  let seen = -1;
  let target = null;
  for (const e of events) {
    if (e.id !== 224) continue;
    seen++;
    if (seen === order) { target = e; break; }
  }
  if (!target) {
    throw new Error(`no pattern ${order}: this project has ${seen + 1} note block(s) (order 0..${seen})`);
  }

  const existing = keep === "append" ? Math.floor(target.size / NOTE_BYTES) : 0;
  const total = existing + notes.length;
  const payload = Buffer.alloc(total * NOTE_BYTES);
  if (keep === "append") target.payload.copy(payload, 0, 0, existing * NOTE_BYTES);
  for (let i = 0; i < notes.length; i++) {
    const at = (existing + i) * NOTE_BYTES;
    // The record that was already in this slot, if any, is the template for the fields this writer
    // does not own. Notes beyond the original count have no template and get the known defaults.
    const templateAt = i * NOTE_BYTES;
    const template = templateAt + NOTE_BYTES <= target.size
      ? target.payload.subarray(templateAt, templateAt + NOTE_BYTES)
      : null;
    writeFlpNote(payload, at, notes[i], template);
  }

  const replaced = events.map((e) => (e === target ? { id: e.id, size: payload.length, payload } : e));
  const written = writeFlpContainer(outFile, c, replaced, { channelCount: c.channelCount });

  // Read the result back rather than trusting the writer. Two numbers would go wrong quietly - the
  // note count and the framing of every record after the one that changed - so both are checked, and
  // the framing check is done in memory so a verification does not leave a temporary file beside the
  // caller's output.
  const rereadContainer = readFlpContainer(outFile);
  const rereadEvents = parseFlpEvents(rereadContainer.data);
  const selfIdentical = serializeFlpEvents(rereadEvents).equals(rereadContainer.data);
  const after = notesFromEvents(rereadEvents, rereadContainer);

  return {
    ok: true,
    path: file,
    out: outFile,
    order,
    keep,
    writtenNotes: total,
    replacedNotes: keep === "append" ? 0 : Math.floor(target.size / NOTE_BYTES),
    appendedNotes: notes.length,
    bytes: written.bytes,
    eventCountAfter: rereadEvents.length,
    noteCountAfter: after.noteCount,
    patternBytes: payload.length,
    // True when the file this wrote parses and re-serializes to the same bytes: the writer framed the
    // stream the way the original did, which is what makes everything after the replaced record safe.
    selfIdentical,
  };
}

/**
 * Rewrite the field at offset 0 of one or more playlist records, carrying every other byte through.
 *
 * Event 233 is not decoded. Its record boundary (32 bytes) and the u32 at offset 0 are measured, and
 * seven other readings of the body have been excluded with the measurement that excluded each. So
 * this writer does not claim to understand the playlist; it claims something narrower and checkable:
 * it takes the records the project already has as its template, overwrites the u32 at offset 0 of
 * the records named, and copies the rest. The payload length never changes, so every event after 233
 * keeps its byte offset and the project's framing is untouched.
 *
 * What this produces is a project whose arrangement is stated from the outside rather than read out
 * of the file - the shape a sample would need before anyone could compare it against FL. It does not
 * make that comparison, and nothing here pretends the field's meaning has been settled: a sample this
 * machine writes is a guess until something with an oracle reads it.
 *
 * `edits` is `[{ index, position }]`: `index` is the record number inside the 233 payload and
 * `position` is what to write at its offset 0. The return value reports how many bytes of the file
 * actually changed, because "everything else is carried through" is a claim a writer should be made
 * to prove rather than assert.
 */
export function writeFlpPlaylist(file, outFile, edits) {
  const c = readFlpContainer(file);
  const events = parseFlpEvents(c.data);
  const target = events.find((e) => e.id === 233);
  if (!target) throw new Error("no playlist: this project carries no event 233");
  if (target.size === 0 || target.size % PLAYLIST_RECORD_BYTES !== 0) {
    throw new Error(`the playlist body is ${target.size} bytes, which is not a multiple of ${PLAYLIST_RECORD_BYTES}`);
  }
  const count = target.size / PLAYLIST_RECORD_BYTES;
  const payload = Buffer.from(target.payload);
  const touched = [];
  for (const edit of edits) {
    if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index >= count) {
      throw new Error(`no playlist record ${edit.index}: this project has ${count} (0..${count - 1})`);
    }
    if (!Number.isInteger(edit.position) || edit.position < 0) {
      throw new Error(`position must be a non-negative integer, got ${edit.position}`);
    }
    const at = edit.index * PLAYLIST_RECORD_BYTES;
    const was = payload.readUInt32LE(at);
    payload.writeUInt32LE(edit.position >>> 0, at);
    touched.push({ index: edit.index, was, now: edit.position });
  }
  const replaced = events.map((e) => (e === target ? { id: e.id, size: payload.length, payload } : e));
  const written = writeFlpContainer(outFile, c, replaced, { channelCount: c.channelCount });

  // Count the bytes that differ, rather than trusting that only the intended ones moved. The source
  // buffer is the in-memory one this function started from, so an in-place write is still comparable.
  const after = fs.readFileSync(outFile);
  const before = c.buf;
  let differingBytes = 0;
  let firstDiff = -1;
  if (after.length !== before.length) {
    differingBytes = Math.max(after.length, before.length);
    firstDiff = Math.min(after.length, before.length);
  } else {
    for (let i = 0; i < before.length; i++) {
      if (before[i] !== after[i]) {
        differingBytes += 1;
        if (firstDiff < 0) firstDiff = i;
      }
    }
  }
  const rereadContainer = readFlpContainer(outFile);
  const rereadEvents = parseFlpEvents(rereadContainer.data);
  return {
    ok: true,
    path: file,
    out: outFile,
    records: count,
    touched,
    bytes: written.bytes,
    differingBytes,
    firstDiff,
    // True when the file this wrote parses and re-serializes to the same bytes: the framing is what
    // makes every event after the playlist still land where it did.
    selfIdentical: serializeFlpEvents(rereadEvents).equals(rereadContainer.data),
  };
}

/** Round-trip check: parse a project, serialize it again, and compare against the original bytes. */export function verifyFlpRoundTrip(file, outFile) {
  const c = readFlpContainer(file);
  const events = parseFlpEvents(c.data);
  const result = writeFlpContainer(outFile, c, events);
  const a = fs.readFileSync(file);
  const b = fs.readFileSync(outFile);
  const identical = a.length === b.length && a.equals(b);
  let firstDiff = -1;
  if (!identical) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] !== b[i]) { firstDiff = i; break; }
    }
  }
  return { ok: identical, identical, events: result.events, bytes: result.bytes, originalBytes: a.length, firstDiff };
}
