// flp-probe.mjs - dump raw payloads of a set of event ids from an FLP, to decide what they mean.
//
// The event stream splits without knowing any semantics (the length rule in lib/flp.mjs), so an
// unknown id can be looked at directly. This tool answers one question at a time: given an id, what
// do its payloads look like - how long, do they repeat, is there a field that rises monotonically.
import fs from "node:fs";
import path from "node:path";

const f = process.argv[2];
const ids = (process.argv[3] ?? "218,228").split(",").map(Number);
const sampleCount = Number(process.argv[4] ?? 8);

if (!f) {
  console.error("usage: node tools/flp-probe.mjs <file.flp> [ids] [sampleCount]");
  process.exit(2);
}

function readContainer(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString("latin1", 0, 4) !== "FLhd") throw new Error("not an FLhd container");
  const headerSize = buf.readUInt32LE(4);
  const header = buf.subarray(8, 8 + headerSize);
  const dtAt = 8 + headerSize;
  if (buf.toString("latin1", dtAt, dtAt + 4) !== "FLdt") throw new Error("missing FLdt block");
  const dataSize = buf.readUInt32LE(dtAt + 4);
  const data = buf.subarray(dtAt + 8, dtAt + 8 + dataSize);
  return { buf, header, data, headerSize, dataSize, format: header.readUInt16LE(0), ppq: header.readUInt16LE(4) };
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
    if (at + size > data.length) throw new Error(`event 0x${id.toString(16)} at ${at - 1} runs past the end`);
    events.push({ id, size, payload: data.subarray(at, at + size) });
    at += size;
  }
  return events;
}

function hex(payload) {
  return payload.toString("hex").replace(/(..)/g, "$1 ").trim();
}

const c = readContainer(f);
const events = parseEvents(c.data);
console.log(`file      ${path.basename(f)}`);
console.log(`format    FL ${Math.floor(c.format / 100)}.${c.format % 100}, ppq ${c.ppq}`);
console.log(`events    ${events.length}`);
console.log("");

for (const id of ids) {
  const hits = events.filter((e) => e.id === id);
  console.log(`=== id ${id}: ${hits.length} records ===`);
  if (hits.length === 0) { console.log(""); continue; }

  // Size histogram: a fixed-width record and a variable-width record look different immediately.
  const sizes = {};
  for (const h of hits) sizes[h.size] = (sizes[h.size] || 0) + 1;
  const sizeList = Object.entries(sizes).sort((a, b) => Number(a[0]) - Number(b[0]));
  console.log(`sizes     ${sizeList.map(([s, n]) => `${s}x${n}`).join(", ")}`);

  // Duplicate rate: if most payloads are identical, the id encodes a state that changes rarely,
  // not a per-note record.
  const seen = new Map();
  for (const h of hits) {
    const k = h.payload.toString("hex");
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  console.log(`distinct  ${seen.size} of ${hits.length}`);
  const top = [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  console.log(`common    ${top.map(([k, n]) => `[${k.length / 2}B x${n}]`).join(" ")}`);

  const take = Math.min(sampleCount, hits.length);
  for (let i = 0; i < take; i++) {
    const h = hits[Math.floor((i * hits.length) / take)];
    console.log(`  #${String(i).padStart(2)} ${String(h.size).padStart(4)}B  ${hex(h.payload)}`);
  }
  console.log("");
}
