// flp-playlist-fields.mjs - find which field of a playlist record references a pattern.
//
// The record boundary is settled: 32 bytes from the start, and +0 is the only field that never goes
// backwards, so it is the time position. What is not settled is where the record says WHAT it places
// on the timeline, and a single project cannot answer it - a number that happens to stay under 22 in
// a project with 22 patterns proves nothing when the same field might be a track index or a counter.
//
// Three projects with different pattern counts (22, 24, 33) and different channel counts (44, 60, 218)
// can answer it: a pattern reference has to stay under the pattern count in ALL of them at once, while
// a channel reference stays under the channel count, and a counter stays under neither. The tool
// reports each field against both bounds so the answer is a comparison rather than a memory.
import fs from "node:fs";
import path from "node:path";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: node tools/flp-playlist-fields.mjs <a.flp> <b.flp> ...");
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
  const body = events.find((e) => e.id === 233);
  if (!body) { console.log(`skip ${path.basename(file)}: no 233`); continue; }
  const records = [];
  for (let off = 0; off + 32 <= body.payload.length; off += 32) {
    records.push({
      u16: Array.from({ length: 16 }, (_, k) => body.payload.readUInt16LE(off + k * 2)),
      u32: [0, 4, 8, 12, 16, 20, 24, 28].map((k) => body.payload.readUInt32LE(off + k)),
    });
  }
  projects.push({
    label: path.basename(file).replace(/ \(.*$/, "").slice(0, 28),
    records,
    channels: c.header.readUInt16LE(2),
    ppq: c.header.readUInt16LE(4),
    patterns: events.filter((e) => e.id === 224).length,
    mixerTracks: events.filter((e) => e.id === 235).length,
  });
}

console.log("project                    records  patterns  channels  mixerTracks");
for (const p of projects) {
  console.log(`${p.label.padEnd(26)} ${String(p.records.length).padStart(7)} ${String(p.patterns).padStart(9)} ${String(p.channels).padStart(9)} ${String(p.mixerTracks).padStart(12)}`);
}

// A 16-bit word or a whole 32-bit word can carry the reference; both widths are reported because the
// record is not known to align its fields to 32 bits.
console.log("");
console.log("u16 slots: max value per project, and whether that max stays under the project's own counts");
console.log("slot |        A        B        C | under patterns in all three? | under channels in all three?");
for (let s = 0; s < 16; s++) {
  const maxes = projects.map((p) => Math.max(...p.records.map((r) => r.u16[s])));
  const distinct = projects.map((p) => new Set(p.records.map((r) => r.u16[s])).size);
  const underPatterns = projects.every((p, i) => maxes[i] < p.patterns);
  const underChannels = projects.every((p, i) => maxes[i] < p.channels);
  console.log(
    `+${String(s * 2).padStart(2)}  | ${maxes.map((m) => String(m).padStart(8)).join(" ")} | ` +
    `${(underPatterns ? "yes" : "no").padEnd(28)} | ${underChannels ? "yes" : "no"}`,
  );
  if (distinct.some((d) => d > 1)) {
    console.log(`     | distinct ${distinct.map((d) => String(d).padStart(8)).join(" ")}`);
  }
}

console.log("");
console.log("u32 slots: max value per project");
console.log("slot |        A        B        C");
for (let s = 0; s < 8; s++) {
  const maxes = projects.map((p) => Math.max(...p.records.map((r) => r.u32[s])));
  const mins = projects.map((p) => Math.min(...p.records.map((r) => r.u32[s])));
  console.log(`+${String(s * 4).padStart(2)}  | ${maxes.map((m) => String(m).padStart(8)).join(" ")}   (min ${mins.join(" / ")})`);
}

// The most decisive single question: does any slot's set of values look like a subset of the pattern
// indices, repeated? A playlist plays each pattern several times, so a pattern reference has far more
// records than distinct values, and every value is below the pattern count.
console.log("");
console.log("candidate reference slots (every value below the pattern count in all three projects):");
let found = false;
for (let s = 0; s < 16; s++) {
  const ok = projects.every((p) => p.records.every((r) => r.u16[s] < p.patterns));
  if (!ok) continue;
  found = true;
  for (const p of projects) {
    const vals = p.records.map((r) => r.u16[s]);
    const distinct = [...new Set(vals)].sort((a, b) => a - b);
    console.log(`  +${s * 2}  ${p.label.padEnd(26)} ${p.records.length} records, ${distinct.length} distinct: ${distinct.slice(0, 24).join(",")}${distinct.length > 24 ? ",..." : ""}`);
  }
}
if (!found) console.log("  none - no 16-bit slot stays under the pattern count in all three projects");
