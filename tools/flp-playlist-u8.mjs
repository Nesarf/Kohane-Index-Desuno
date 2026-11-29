// flp-playlist-u8.mjs - scan event 233 one byte at a time, which the earlier passes skipped.
//
// The earlier searches asked whether a 16-bit or a 32-bit slot could name a pattern, and found
// nothing. They were looking at the wrong width: a playlist item's reference does not have to be
// aligned to the record's 2- or 4-byte boundary, and a pattern number (1..33 in the projects
// measured) fits in a single byte with room to spare. A byte scan is 32 hunts at once instead of 8.
//
// The test is the one a pattern reference has to pass and a counter does not: within ONE project the
// set of distinct values must be a subset of the pattern numbers (or the channel numbers), because a
// playlist can only place patterns the project contains. Comparing across projects was a mistake in
// the wider pass - three projects with different pattern counts are three different reference sets,
// and asking one field to satisfy all three at once is a test no real reference passes.
import fs from "node:fs";
import path from "node:path";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: node tools/flp-playlist-u8.mjs <a.flp> <b.flp> ...");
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

const projects = [];
for (const file of files) {
  const c = load(file);
  const events = parseEvents(c.data);
  const body233 = events.find((e) => e.id === 233);
  if (!body233) { console.log(`skip ${path.basename(file)}: no 233`); continue; }
  const records = [];
  for (let off = 0; off + 32 <= body233.payload.length; off += 32) {
    records.push(Array.from(body233.payload.subarray(off, off + 32)));
  }
  projects.push({
    label: path.basename(file).replace(/ \(.*$/, "").slice(0, 26),
    records,
    patterns: events.filter((e) => e.id === 224).length,
    channels: c.header.readUInt16LE(2),
  });
}

console.log("project                    records  patterns  channels");
for (const p of projects) {
  console.log(`${p.label.padEnd(26)} ${String(p.records.length).padStart(7)} ${String(p.patterns).padStart(9)} ${String(p.channels).padStart(9)}`);
}

// For each of the 32 byte positions, ask the single-project question: is every value it takes a
// number this project could be referring to? Report the best matches so the answer is ranked rather
// than asserted, and print what the candidate values look like.
console.log("");
const hits = [];
for (let byte = 0; byte < 32; byte++) {
  for (const p of projects) {
    const vals = p.records.map((r) => r[byte]);
    const distinct = [...new Set(vals)].sort((a, b) => a - b);
    const max = distinct[distinct.length - 1];
    const underPatterns = max < p.patterns;
    const underChannels = max < p.channels;
    if (underPatterns || underChannels) {
      hits.push({
        byte,
        project: p.label,
        records: p.records.length,
        distinct: distinct.length,
        max,
        values: distinct,
        kind: underPatterns ? "under patterns" : "under channels",
        patterns: p.patterns,
        channels: p.channels,
      });
    }
  }
}

console.log(`byte positions whose value set stays under a count the project declares: ${hits.length}`);
console.log("");
for (const h of hits) {
  const shape = h.values.length <= 24 ? h.values.join(",") : `${h.values.slice(0, 24).join(",")},...`;
  console.log(
    `  byte +${String(h.byte).padStart(2)}  ${h.project.padEnd(26)} ${String(h.distinct).padStart(4)} distinct, max ${String(h.max).padStart(4)}  ` +
    `${h.kind} (${h.kind === "under patterns" ? h.patterns : h.channels})  ${shape}`,
  );
}

// The decisive shape: a byte whose distinct values cover the whole pattern range densely (every
// pattern placed, no gaps) is a reference; a byte that merely stays small is a flag.
console.log("");
const dense = hits.filter((h) => h.kind === "under patterns" && h.distinct >= Math.floor(h.patterns / 2) && h.max >= h.patterns - 2);
console.log(`candidates that cover most of the pattern range: ${dense.length}`);
for (const h of dense) {
  console.log(`  byte +${h.byte} in ${h.project}: ${h.distinct} of ${h.patterns} patterns, max ${h.max}`);
}
if (dense.length === 0) {
  console.log("  none - no byte position names most of the patterns in any one project");
}

// The full table, because the bounded-slot filter above throws away the evidence: a pattern reference
// whose numbering runs higher than a count this tool checked for would be invisible there. Every byte
// position is listed with its range and distinct count so the shape is visible whether or not it
// passed a threshold.
console.log("");
console.log("every byte position, per project (range / distinct):");
console.log("byte | " + projects.map((p) => p.label.padEnd(26)).join(" "));
for (let byte = 0; byte < 32; byte++) {
  const cells = projects.map((p) => {
    const vals = p.records.map((r) => r[byte]);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const d = new Set(vals).size;
    return `${String(min).padStart(4)}..${String(max).padStart(4)}/${String(d).padStart(4)}`.padEnd(26);
  });
  console.log(`+${String(byte).padStart(2)}  | ${cells.join(" ")}`);
}
