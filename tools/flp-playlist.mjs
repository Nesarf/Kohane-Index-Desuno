// flp-playlist.mjs - look at event 233, the playlist body, which carries where each pattern sits
// on the timeline.
//
// A note says what is played; the playlist says when. Without it a project reads as a collection of
// patterns with no arrangement, so this is the other half of turning a project into a score.
//
// The payload is a multiple of 32 bytes in every project measured (119, 2,884 and 1,544 records), and
// it opens with a run of zero bytes, so the layout is a header followed by fixed-width records rather
// than a bare array. This tool does not assume an offset: it prints the leading zeros, then slices the
// rest at 32 bytes and shows each field, so the header length and the field roles are read off the
// numbers instead of guessed from another parser's source.
import fs from "node:fs";
import path from "node:path";

const f = process.argv[2];
const showCount = Number(process.argv[3] ?? 12);
if (!f) {
  console.error("usage: node tools/flp-playlist.mjs <file.flp> [recordCount]");
  process.exit(2);
}

function load(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString("latin1", 0, 4) !== "FLhd") throw new Error("not an FLhd container");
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

function hexRow(payload, from, count) {
  const slice = payload.subarray(from, from + count);
  const parts = [];
  for (let i = 0; i < slice.length; i++) parts.push(slice[i].toString(16).padStart(2, "0"));
  return parts.join(" ");
}

const c = load(f);
const events = parseEvents(c.data);
const bodies = events.filter((e) => e.id === 233);
console.log(`file   ${path.basename(f)}`);
console.log(`ppq    ${c.header.readUInt16LE(4)}`);
console.log(`233 records: ${bodies.length}`);
if (bodies.length === 0) process.exit(0);

const body = bodies[0].payload;
console.log(`size   ${body.length} bytes  (${(body.length / 32).toFixed(3)} x 32)`);

// How long is the leading zero run? That is the header, and its length is the first thing to know
// because every record offset below depends on it.
let leadingZeros = 0;
while (leadingZeros < body.length && body[leadingZeros] === 0) leadingZeros++;
console.log(`leading zero bytes: ${leadingZeros}  (${(leadingZeros / 32).toFixed(3)} x 32)`);

// Does the zero run continue in 32-byte steps, i.e. are the first few records simply empty slots?
console.log("");
console.log("first 160 bytes:");
for (let off = 0; off < Math.min(160, body.length); off += 16) {
  console.log(`  +${String(off).padStart(4)}  ${hexRow(body, off, 16)}`);
}

// Slice the whole payload at 32 bytes from offset 0 and report each field's range, which is how the
// header shows itself: a record whose fields are all zero carries nothing, while a real playlist item
// has a position that rises and a pattern index that is small.
const records = [];
for (let off = 0; off + 32 <= body.length; off += 32) {
  records.push({
    offset: off,
    u32: [0, 4, 8, 12, 16, 20, 24, 28].map((k) => body.readUInt32LE(off + k)),
    u16: Array.from({ length: 16 }, (_, k) => body.readUInt16LE(off + k * 2)),
  });
}

const nonEmpty = records.filter((r) => r.u32.some((v) => v !== 0));
console.log("");
console.log(`records sliced at 32B from 0: ${records.length}, of which ${nonEmpty.length} hold any non-zero word`);
console.log(`first non-empty record at offset ${nonEmpty.length ? nonEmpty[0].offset : -1} (record ${nonEmpty.length ? nonEmpty[0].offset / 32 : -1})`);

// Field ranges over the non-empty records only, because empty slots would drag every minimum to 0.
console.log("");
console.log("per-u32-slot range over non-empty records:");
for (let slot = 0; slot < 8; slot++) {
  const vals = nonEmpty.map((r) => r.u32[slot]);
  if (vals.length === 0) { console.log(`  +${String(slot * 4).padStart(2)}  (no records)`); continue; }
  const min = Math.min(...vals), max = Math.max(...vals);
  const distinct = new Set(vals).size;
  console.log(`  +${String(slot * 4).padStart(2)}  min ${String(min).padStart(10)}  max ${String(max).padStart(10)}  distinct ${String(distinct).padStart(5)}`);
}

console.log("");
console.log(`first ${showCount} non-empty records, as 8 u32 words:`);
for (const r of nonEmpty.slice(0, showCount)) {
  console.log(`  @${String(r.offset).padStart(6)}  ${r.u32.map((v) => String(v).padStart(10)).join(" ")}`);
}

// The same records read as fields rather than words, because a word boundary is a guess and a field
// boundary shows itself: a position that rises by a bar, a pattern number that stays under the
// project's pattern count, a length that covers a few bars.
console.log("");
console.log(`first ${showCount} records, as 16 u16 fields:`);
for (const r of nonEmpty.slice(0, showCount)) {
  console.log(`  @${String(r.offset).padStart(6)}  ${r.u16.map((v) => String(v).padStart(6)).join("")}`);
}

// Any u32 slot that parses as a plausible float belongs to the same family as the note tail, where
// the defaults are -1.0 (0xbf800000) and 0.0. Reporting which slots do is how the header shows itself.
console.log("");
console.log("u32 slots that read as a sane float (|x| <= 1) in every non-empty record:");
for (let slot = 0; slot < 8; slot++) {
  const floats = nonEmpty.map((r) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(r.u32[slot], 0);
    return b.readFloatLE(0);
  });
  const allSane = floats.every((x) => Number.isFinite(x) && Math.abs(x) <= 1);
  if (allSane) {
    const distinct = [...new Set(floats.map((x) => x.toFixed(4)))];
    console.log(`  +${String(slot * 4).padStart(2)}  ${distinct.length} distinct value(s): ${distinct.slice(0, 6).join(", ")}${distinct.length > 6 ? " ..." : ""}`);
  }
}
