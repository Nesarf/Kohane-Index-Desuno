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

/** Round-trip check: parse a project, serialize it again, and compare against the original bytes. */
export function verifyFlpRoundTrip(file, outFile) {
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
