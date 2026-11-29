// flp-playlist-lanes.mjs - test the reading that survives the byte scan: a 233 record is a lane
// (position, channel, end) rather than a pattern reference.
//
// The byte scan found one field whose values hug a count the project declares: +6 stays inside the
// channel count in all three projects (1..43 of 44, 1..59 of 60, up to 216 of 218) while no field
// stays inside the pattern count. That is the opposite of what a pattern reference would look like,
// and it also explains why the 16-bit passes failed: +6 read as a u16 pulls byte +7 in as the high
// half, and +7 is a type flag (0 or 80), which turned a channel number into 20502.
//
// A reading is only worth keeping if it survives its own consequences, so this tool checks the ones
// that follow immediately:
//   * if +0 is a position and +8/+9 is an end, every record must end at or after it starts
//   * if +6 is a channel, the lanes of one channel must not overlap in time
//   * the lanes together must span the piece, not sit in one corner of it
// A reading that fails these is wrong whatever the numbers looked like.
import fs from "node:fs";
import path from "node:path";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: node tools/flp-playlist-lanes.mjs <a.flp> <b.flp> ...");
  process.exit(2);
}

function load(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString("latin1", 0, 4) !== "FLhd") throw new Error(`not an FLhd container: ${file}`);
  const headerSize = buf.readUInt32LE(4);
  const header = buf.subarray(8, 8 + headerSize);
  const dtAt = 8 + headerSize;
  const dataSize = buf.readUInt32LE(dtAt + 4);
  return { header, data: buf.subarray(dtAt + 8, dtAt + 8 + dataSize) };
}

function parseEvents(data) {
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
    if (at + size > data.length) throw new Error(`event 0x${id.toString(16)} runs past the end`);
    events.push({ id, size, payload: data.subarray(at, at + size) });
    at += size;
  }
  return events;
}

for (const file of files) {
  const c = load(file);
  const events = parseEvents(c.data);
  const body = events.find((e) => e.id === 233);
  if (!body) continue;
  const ppq = c.header.readUInt16LE(4);
  const channels = c.header.readUInt16LE(2);
  const patternTotal = new Set(events.filter((e) => e.id === 65 && e.size >= 2).map((e) => e.payload.readUInt16LE(0))).size;
  const withNotes = new Set(
    events.filter((e) => e.id === 65 && e.size >= 2).length ? [] : [],
  );

  const lanes = [];
  for (let off = 0; off + 32 <= body.payload.length; off += 32) {
    const p = body.payload;
    lanes.push({
      position: p.readUInt32LE(off + 0),
      channel: p.readUInt8(off + 6),
      flag7: p.readUInt8(off + 7),
      length: p.readUInt32LE(off + 8),
      byte12: p.readUInt8(off + 12),
      byte13: p.readUInt8(off + 13),
    });
  }

  console.log(`=== ${path.basename(file).replace(/ \(.*$/, "")}`);
  console.log(`ppq ${ppq}  channels ${channels}  patterns ${patternTotal}  lanes ${lanes.length}`);

  // 1. +8 read as a LENGTH rather than an absolute end. The absolute reading failed - 107 of 119
  // records "ended" before they started - and that failure is what says length: a length can never be
  // negative, so nothing has to be excluded. The question now is whether the resulting spans are
  // plausible for a playlist item.
  const spans = lanes.map((l) => ({ from: l.position, to: l.position + l.length, len: l.length }));
  const zeroLen = spans.filter((s) => s.len === 0).length;
  const tooLong = spans.filter((s) => s.len > ppq * 4 * 32).length;
  const minLen = Math.min(...spans.map((s) => s.len));
  const maxLen = Math.max(...spans.map((s) => s.len));
  console.log(`  +8 as a length: ${minLen} .. ${maxLen} ticks (${(minLen / ppq).toFixed(2)} .. ${(maxLen / ppq).toFixed(2)} beats)`);
  console.log(`  zero-length spans: ${zeroLen}, spans longer than 32 bars: ${tooLong}`);

  // 2. lanes of one channel must not overlap
  const byChannel = new Map();
  for (const s of spans) {
    const ch = lanes[spans.indexOf(s)].channel;
    if (!byChannel.has(ch)) byChannel.set(ch, []);
    byChannel.get(ch).push(s);
  }
  let overlaps = 0;
  let overlappingChannels = 0;
  for (const [, list] of byChannel) {
    list.sort((a, b) => a.from - b.from);
    let bad = false;
    for (let i = 1; i < list.length; i++) {
      if (list[i].from < list[i - 1].to && list[i - 1].len > 0) { overlaps++; bad = true; }
    }
    if (bad) overlappingChannels++;
  }
  console.log(`  channels used: ${byChannel.size} of ${channels}`);
  console.log(`  overlapping lane pairs on one channel: ${overlaps} across ${overlappingChannels} channel(s)`);

  // 3. do the spans land on musical units?
  const offGrid = spans.filter((s) => s.from % (ppq / 4) !== 0).length;
  const lenOffGrid = spans.filter((s) => s.len % (ppq / 4) !== 0).length;
  console.log(`  starts not on a sixteenth (${ppq / 4} ticks): ${offGrid} of ${spans.length}`);
  console.log(`  lengths not on a sixteenth: ${lenOffGrid} of ${spans.length}`);

  // 4. The decisive question: does a lane's span correspond to a pattern's use of that channel? If
  // +6 is a channel and the span is where that channel sounds, then the span's end should sit at the
  // last note that channel plays in SOME pattern, and the pattern whose notes fit inside the span is
  // the one being placed. Counting how many lanes find such a pattern - uniquely - is the test of
  // whether the arrangement is recoverable at all.
  const notesByPatternChannel = new Map();
  let patternIndex = null;
  for (const e of events) {
    if (e.id === 65 && e.size >= 2) patternIndex = e.payload.readUInt16LE(0) - 1;
    if (e.id !== 224) continue;
    const count = Math.floor(e.size / 24);
    for (let i = 0; i < count; i++) {
      const o = i * 24;
      const ch = e.payload.readUInt16LE(o + 6);
      const tick = e.payload.readUInt32LE(o + 0);
      const len = e.payload.readUInt32LE(o + 8) || (ppq / 4);
      const key = `${patternIndex}:${ch}`;
      if (!notesByPatternChannel.has(key)) notesByPatternChannel.set(key, []);
      notesByPatternChannel.get(key).push({ from: tick, to: tick + len });
    }
  }
  let matched = 0, unique = 0, ambiguous = 0, unmatched = 0;
  for (const l of lanes) {
    const spanEnd = l.position + l.length;
    const candidates = [];
    for (const [key, list] of notesByPatternChannel) {
      if (!key.endsWith(`:${l.channel}`)) continue;
      const first = Math.min(...list.map((n) => n.from));
      const last = Math.max(...list.map((n) => n.to));
      // The pattern's use of this channel has to fit inside the lane, and the lane has to be no roomier
      // than a couple of bars beyond it - that is what "this lane is that pattern" would look like.
      if (last <= spanEnd && l.position <= first + ppq * 4 * 2) {
        candidates.push({ pattern: key.split(":")[0], first, last });
      }
    }
    if (candidates.length === 0) unmatched++;
    else if (candidates.length === 1) { matched++; unique++; }
    else { matched++; ambiguous++; }
  }
  console.log(`  lanes matching exactly one pattern on that channel: ${unique} of ${lanes.length}`);
  console.log(`  lanes matching several: ${ambiguous}, matching none: ${unmatched}`);
  console.log("");
}
