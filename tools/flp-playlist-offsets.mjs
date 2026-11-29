// flp-playlist-offsets.mjs - find the record boundary of event 233 by testing every offset.
//
// The playlist body is a multiple of 32 bytes in every project measured, but slicing it from offset 0
// produces fields that disagree between neighbouring records: one record's small "index" word comes
// out as 42 and the next as 216 in the same project, which cannot be the same field. That means the
// boundary is somewhere inside the first 32 bytes and the leading zero run is a header.
//
// Rather than guess an offset and hand-check it, this tool tries all 32 and asks each one the same
// three questions. A playlist item list must have a time position that does not go backwards, an
// item count that divides into the payload, and a reference to something the project actually
// contains - a pattern, a channel, a track - so an offset is only a candidate when some 16-bit slot
// stays inside the project's own declared count while the records stay sorted by time.
import fs from "node:fs";
import path from "node:path";

const f = process.argv[2];
if (!f) {
  console.error("usage: node tools/flp-playlist-offsets.mjs <file.flp>");
  process.exit(2);
}

function load(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString("latin1", 0, 4) !== "FLhd") throw new Error("not an FLhd container");
  const headerSize = buf.readUInt32LE(4);
  const header = buf.subarray(8, 8 + headerSize);
  const dtAt = 8 + headerSize;
  const dataSize = buf.readUInt32LE(dtAt + 4);
  return {
    header,
    data: buf.subarray(dtAt + 8, dtAt + 8 + dataSize),
    channels: header.readUInt16LE(2),
    ppq: header.readUInt16LE(4),
  };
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

const c = load(f);
const events = parseEvents(c.data);
const body = events.find((e) => e.id === 233).payload;
const patternCount = events.filter((e) => e.id === 224).length;

console.log(`file ${path.basename(f)}`);
console.log(`ppq ${c.ppq}  declaredChannels ${c.channels}  notes blocks (patterns) ${patternCount}  body ${body.length}B`);
console.log("");

// The payload's own trailing zero run matters as much as the leading one: a header at the front and a
// tail at the back would explain why (body.length - offset) is not a multiple of 32 for offset 0.
let trailingZeros = 0;
while (trailingZeros < body.length && body[body.length - 1 - trailingZeros] === 0) trailingZeros++;
console.log(`leading zeros ${(() => { let n = 0; while (n < body.length && body[n] === 0) n++; return n; })()}  trailing zeros ${trailingZeros}`);
console.log("");

const WIDTH = 32;
const results = [];
for (let offset = 0; offset < WIDTH; offset++) {
  const count = Math.floor((body.length - offset) / WIDTH);
  if (count < 4) continue;
  const remainder = (body.length - offset) % WIDTH;
  const records = [];
  for (let i = 0; i < count; i++) {
    const at = offset + i * WIDTH;
    records.push({
      u32: [0, 4, 8, 12, 16, 20, 24, 28].map((k) => body.readUInt32LE(at + k)),
      u16: Array.from({ length: 16 }, (_, k) => body.readUInt16LE(at + k * 2)),
    });
  }

  // Which u32 slots rise (weakly) from record to record? A position column does; a flag column does not.
  const risingSlots = [];
  for (let s = 0; s < 8; s++) {
    let rising = true;
    for (let i = 1; i < records.length; i++) {
      if (records[i].u32[s] < records[i - 1].u32[s]) { rising = false; break; }
    }
    if (rising && records[records.length - 1].u32[s] > records[0].u32[s]) risingSlots.push(s * 4);
  }

  // Which u16 slots stay inside a plausible reference range? A pattern index is under the pattern
  // count when the project plays patterns, and under the channel count when it also places channels.
  const boundedSlots = [];
  for (let s = 0; s < 16; s++) {
    const max = Math.max(...records.map((r) => r.u16[s]));
    if (max < c.channels && max > 0) boundedSlots.push({ at: s * 2, max, distinct: new Set(records.map((r) => r.u16[s])).size });
  }

  results.push({ offset, count, remainder, risingSlots, boundedSlots });
}

console.log("offset  records  remainder  rising u32 slots       bounded u16 slots (< channels)");
console.log("------  -------  ---------  ---------------------  ------------------------------");
for (const r of results) {
  const bounded = r.boundedSlots.map((b) => `+${b.at}(max ${b.max}, ${b.distinct} distinct)`).join(" ");
  console.log(
    `${String(r.offset).padStart(6)}  ${String(r.count).padStart(7)}  ${String(r.remainder).padStart(9)}  ` +
    `${(r.risingSlots.map((s) => `+${s}`).join(" ") || "-").padEnd(21)}  ${bounded || "-"}`,
  );
}

// The candidates worth a closer look are the ones where both conditions hold at once.
console.log("");
const both = results.filter((r) => r.remainder === 0 && r.risingSlots.length > 0 && r.boundedSlots.length > 0);
console.log(`offsets where the slice divides evenly, something rises and something is bounded: ${both.length}`);
for (const r of both) {
  console.log(`  offset ${r.offset}: ${r.count} records, rising ${r.risingSlots.map((s) => `+${s}`).join(" ")}, bounded ${r.boundedSlots.map((b) => `+${b.at}`).join(" ")}`);
}
