// flp-note-fields.mjs - settle the note record layout across every pattern of a project.
//
// `flp-event-map.md` records 224 as a 24-byte note record and lists its fields, but the field
// offsets around the byte tail do not add up to 24 and two of them (pan / velocity) disagree with
// what the bytes say: byte 20 is constant 64 and byte 21 takes 75 and 100, which is pan and
// velocity in that order rather than the other way round. A single pattern cannot settle it - a
// page of constant bytes looks like any other page. This runs every pattern in the project and
// asks each byte position how many distinct values it takes, because the field that carries
// velocity is the one that varies per note while the field that carries pan sits still.
import fs from "node:fs";
import path from "node:path";

const f = process.argv[2];
if (!f) {
  console.error("usage: node tools/flp-note-fields.mjs <file.flp>");
  process.exit(2);
}

const buf = fs.readFileSync(f);
if (buf.toString("latin1", 0, 4) !== "FLhd") throw new Error("not an FLhd container");
const headerSize = buf.readUInt32LE(4);
const header = buf.subarray(8, 8 + headerSize);
const dtAt = 8 + headerSize;
const dataSize = buf.readUInt32LE(dtAt + 4);
const data = buf.subarray(dtAt + 8, dtAt + 8 + dataSize);
const ppq = header.readUInt16LE(4);

function parseEvents(d) {
  const events = [];
  let at = 0;
  while (at < d.length) {
    const id = d[at++];
    let size;
    if (id < 64) size = 1;
    else if (id < 128) size = 2;
    else if (id < 192) size = 4;
    else {
      size = 0;
      let shift = 0;
      for (;;) {
        const b = d[at++];
        size |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
        if (shift > 28) throw new Error(`varint too long at ${at}`);
      }
    }
    if (at + size > d.length) throw new Error(`event 0x${id.toString(16)} runs past the end`);
    events.push({ id, size, payload: d.subarray(at, at + size) });
    at += size;
  }
  return events;
}

const events = parseEvents(data);

// Collect every note from every pattern, tagged with the pattern index it came from. Pattern
// indices come from the 65 headers that precede each 224 record, so the pairing is positional.
const allNotes = [];
let patternIndex = -1;
let patternCount = 0;
for (const e of events) {
  if (e.id === 65) patternIndex = e.payload.readUInt16LE(0);
  if (e.id !== 224) continue;
  patternCount++;
  const n = e.size / 24;
  for (let i = 0; i < n; i++) {
    const o = i * 24;
    const p = e.payload;
    allNotes.push({
      pattern: patternIndex,
      tick: p.readUInt32LE(o + 0),
      flags: p.readUInt16LE(o + 4),
      channel: p.readUInt16LE(o + 6),
      length: p.readUInt32LE(o + 8),
      note: p.readUInt16LE(o + 12),
      group: p.readUInt16LE(o + 14),
      fine: p.readUInt8(o + 16),
      release: p.readUInt8(o + 17),
      midich: p.readUInt8(o + 18),
      byte19: p.readUInt8(o + 19),
      byte20: p.readUInt8(o + 20),
      byte21: p.readUInt8(o + 21),
      modX: p.readUInt8(o + 22),
      modY: p.readUInt8(o + 23),
    });
  }
}

console.log(`file    ${path.basename(f)}`);
console.log(`ppq     ${ppq}`);
console.log(`224 records ${patternCount}, notes ${allNotes.length}`);
console.log("");

function report(name, values, limit = 10) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const head = sorted.slice(0, limit).map(([v, n]) => `${v}x${n}`).join(" ");
  const more = sorted.length > limit ? ` ... (${sorted.length - limit} more)` : "";
  console.log(`${name.padEnd(10)} min ${String(min).padStart(6)}  max ${String(max).padStart(6)}  distinct ${String(sorted.length).padStart(5)}  ${head}${more}`);
}

report("tick", allNotes.map((n) => n.tick));
report("flags", allNotes.map((n) => n.flags));
report("channel", allNotes.map((n) => n.channel));
report("length", allNotes.map((n) => n.length));
report("note", allNotes.map((n) => n.note));
report("group", allNotes.map((n) => n.group));
report("fine", allNotes.map((n) => n.fine));
report("release", allNotes.map((n) => n.release));
report("midich", allNotes.map((n) => n.midich));
report("byte19", allNotes.map((n) => n.byte19));
report("byte20", allNotes.map((n) => n.byte20));
report("byte21", allNotes.map((n) => n.byte21));
report("modX", allNotes.map((n) => n.modX));
report("modY", allNotes.map((n) => n.modY));

console.log("");
console.log("VERDICT on the two disputed tail bytes:");
for (const b of [19, 20, 21]) {
  const key = b === 19 ? "byte19" : b === 20 ? "byte20" : "byte21";
  const vals = new Set(allNotes.map((n) => n[key]));
  const looksLikePan = vals.size <= 3 && [...vals].every((v) => v <= 128);
  console.log(`  byte ${b}: ${vals.size} distinct -> ${looksLikePan ? "narrow range, could be pan" : "varies per note"}`);
}
console.log("");
console.log("notes whose byte21 is not 100, by pattern (velocity is the field that changes for a reason):");
const byPattern = new Map();
for (const n of allNotes) {
  if (n.byte21 === 100) continue;
  byPattern.set(n.pattern, (byPattern.get(n.pattern) || 0) + 1);
}
for (const [p, c] of [...byPattern.entries()].sort((a, b) => a[0] - b[0]).slice(0, 20)) {
  console.log(`  pattern ${p}: ${c} notes with byte21 != 100`);
}
