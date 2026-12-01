// The retirement map, measured rather than remembered.
//
// The question this answers is the one the plan has been answering by hand for thirty rounds:
// which ops exist in the JS tool surface, which of them the rust dispatch answers in place of the
// JS original, and which are answered on only one side. It reads both sides out of the source -
// the ("tool", "op") pairs in dispatch.rs and the `op === "x"` branches in lib/tools/*.mjs - so a
// round that moves an op changes this answer without anybody editing a table.
//
// Three outcomes, and the third is the one worth watching:
//   both   - the rust dispatch answers it too, so the JS body is a fallback or a refusal now
//   js     - only the JS side answers it; nothing to retire, and the question is whether it should
//   rust   - only the dispatch answers it; the JS body is gone
//
// Usage: node tools/retirement-map.mjs [--json]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DISPATCH = path.join(ROOT, "rust", "decoders", "src", "dispatch.rs");
const TOOLS = path.join(ROOT, "kohane-index-desuno", "lib", "tools");

function rustSide() {
  const text = fs.readFileSync(DISPATCH, "utf8");
  const byTool = new Map();
  // The arm shape is ("library_audio", "kba") => dispatch_kba(params), - the pair is the routing
  // table, so reading it here is reading the same thing the binary routes by.
  for (const m of text.matchAll(/\("([a-z_]+)",\s*"([a-z0-9-]+)"\)\s*=>/g)) {
    if (!byTool.has(m[1])) byTool.set(m[1], new Set());
    byTool.get(m[1]).add(m[2]);
  }
  return byTool;
}

function jsSide() {
  const byTool = new Map();
  for (const name of fs.readdirSync(TOOLS).sort()) {
    if (!name.endsWith(".mjs")) continue;
    const tool = name.replace(/\.mjs$/, "");
    const text = fs.readFileSync(path.join(TOOLS, name), "utf8");
    const ops = new Set();
    for (const m of text.matchAll(/\bop\s*===?\s*"([a-z0-9-]+)"/g)) ops.add(m[1]);
    if (ops.size) byTool.set(tool, ops);
  }
  return byTool;
}

const rust = rustSide();
const js = jsSide();
const tools = [...new Set([...js.keys(), ...rust.keys()])].sort();

const rows = [];
for (const tool of tools) {
  const j = js.get(tool) || new Set();
  const r = rust.get(tool) || new Set();
  for (const op of [...new Set([...j, ...r])].sort()) {
    const where = j.has(op) && r.has(op) ? "both" : j.has(op) ? "js" : "rust";
    rows.push({ tool, op, where });
  }
}

const counts = rows.reduce((acc, row) => {
  acc[row.where] = (acc[row.where] || 0) + 1;
  return acc;
}, {});

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ counts, rows }, null, 2));
} else {
  let last = null;
  for (const row of rows) {
    if (row.tool !== last) {
      console.log(`\n${row.tool}`);
      last = row.tool;
    }
    const mark = row.where === "both" ? "both" : row.where === "rust" ? "rust" : "js  ";
    console.log(`  ${mark}  ${row.op}`);
  }
  console.log(
    `\n${rows.length} ops across ${tools.length} tools: ` +
      `${counts.both || 0} answered on both sides, ` +
      `${counts.js || 0} only in JS, ` +
      `${counts.rust || 0} only in the rust core`,
  );
  const both = rows.filter((r) => r.where === "both");
  if (both.length) {
    console.log("\nanswered on both sides (the JS body is a fallback or a refusal now):");
    for (const row of both) console.log(`  ${row.tool}.${row.op}`);
  }
}
