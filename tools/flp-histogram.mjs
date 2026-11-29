// flp-histogram.mjs - every event id in a project, with its record width and distinct-value count.
//
// Two facts separate a per-note record from a per-object one: notes are numerous (hundreds to
// thousands) and mostly distinct, while an object header appears once per object with a fixed width.
// Printing width and distinctness together is what makes that visible without guessing an id.
import fs from "node:fs";
import path from "node:path";

const f = process.argv[2];
if (!f) {
  console.error("usage: node tools/flp-histogram.mjs <file.flp>");
  process.exit(2);
}

const buf = fs.readFileSync(f);
if (buf.toString("latin1", 0, 4) !== "FLhd") throw new Error("not an FLhd container");
const headerSize = buf.readUInt32LE(4);
const dtAt = 8 + headerSize;
if (buf.toString("latin1", dtAt, dtAt + 4) !== "FLdt") throw new Error("missing FLdt block");
const dataSize = buf.readUInt32LE(dtAt + 4);
const data = buf.subarray(dtAt + 8, dtAt + 8 + dataSize);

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

const stats = new Map();
for (const e of events) {
  let s = stats.get(e.id);
  if (!s) { s = { id: e.id, count: 0, sizes: new Map(), values: new Set() }; stats.set(e.id, s); }
  s.count++;
  s.sizes.set(e.size, (s.sizes.get(e.size) || 0) + 1);
  s.values.add(e.payload.toString("hex"));
}

const rows = [...stats.values()].sort((a, b) => b.count - a.count);
console.log(`file      ${path.basename(f)}`);
console.log(`events    ${events.length}`);
console.log("");
console.log("id    count  distinct  sizes                                   total-bytes");
console.log("----  -----  --------  --------------------------------------  -----------");
for (const r of rows) {
  const sizeList = [...r.sizes.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([s, n]) => `${s}x${n}`)
    .join(" ");
  const total = [...r.sizes.entries()].reduce((acc, [s, n]) => acc + s * n, 0);
  console.log(
    `${String(r.id).padEnd(4)}  ${String(r.count).padStart(5)}  ${String(r.values.size).padStart(8)}  ${sizeList.padEnd(38)}  ${String(total).padStart(11)}`,
  );
}
