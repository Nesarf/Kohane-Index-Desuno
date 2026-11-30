// Count source lines by language, with one stated rule so the number means the same thing
// every round.
//
// The rule: count every source file this repository WRITES, and none that it only reads.
//   - build trees are out (target/, bin/, obj/, dist/, .vs/) because their contents are
//     generated from what is already counted, and counting both inflates the total;
//   - node_modules/ and research/ are out because they are third-party sources kept for study;
//   - workstation-unity/Library/ is out for the same reason: it is Unity's package cache, and
//     a single file in it (NiceIO.cs, 1,883 lines) would otherwise weigh more than every .cs
//     file this repository actually wrote put together;
//   - .tmp/ is out because it is this machine's scratch space: probe scripts written to answer
//     one question and thrown away. They are not checked in and nothing depends on them, so
//     counting them would make the ratio depend on how many questions the last session asked.
//
// Lines are total lines including blanks and comments, because that is what file size tracks
// and it is the only count that cannot be argued with. The previous round's numbers were
// taken before this rule was written down, and had the Library cache and MSBuild output folded
// in, which is why they were higher.
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:\\kohane-index-desuno";
const SKIP_DIRS = new Set([
  "node_modules", "target", "bin", "obj", "dist", ".vs", ".git", "research", ".tmp",
  "Library", // Unity's package cache: read, not written
]);
const LANG_OF = new Map([[".mjs", "js"], [".js", "js"], [".rs", "rust"], [".cs", "csharp"]]);

const totals = { js: { lines: 0, bytes: 0, files: 0 }, rust: { lines: 0, bytes: 0, files: 0 }, csharp: { lines: 0, bytes: 0, files: 0 } };
const perFile = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full);
      continue;
    }
    const lang = LANG_OF.get(path.extname(entry.name).toLowerCase());
    if (!lang) continue;
    const buf = fs.readFileSync(full);
    const text = buf.toString("utf8");
    const lines = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    totals[lang].lines += lines;
    totals[lang].bytes += buf.length;
    totals[lang].files += 1;
    perFile.push({ lang, lines, bytes: buf.length, rel: path.relative(ROOT, full) });
  }
}
walk(ROOT);

const total = totals.js.lines + totals.rust.lines + totals.csharp.lines;
const share = (n) => ((n / total) * 100).toFixed(1) + "%";

console.log(`rule: source this repo writes; build trees, node_modules, research/, .tmp/ and the Unity`);
console.log(`      Library cache are excluded (they are generated, third-party, or this machine's scratch)`);
console.log("");
console.log(`total code lines: ${total}`);
for (const lang of ["js", "rust", "csharp"]) {
  const t = totals[lang];
  console.log(`  ${lang.padEnd(7)} ${String(t.lines).padStart(6)} lines  ${share(t.lines).padStart(6)}  ${String(t.bytes).padStart(9)} bytes  ${String(t.files).padStart(3)} files`);
}

const groups = new Map();
for (const f of perFile) {
  const top = f.rel.split(path.sep).slice(0, 2).join("/");
  if (!groups.has(top)) groups.set(top, { js: 0, rust: 0, csharp: 0, files: 0 });
  const g = groups.get(top);
  g[f.lang] += f.lines;
  g.files += 1;
}
console.log("");
console.log("=== by area ===");
for (const [top, g] of [...groups].sort((a, b) => (b[1].js + b[1].rust + b[1].csharp) - (a[1].js + a[1].rust + a[1].csharp))) {
  const parts = ["js", "rust", "csharp"].filter((k) => g[k]).map((k) => `${k} ${g[k]}`);
  console.log(`  ${top.padEnd(42)} ${parts.join("  ")}`);
}

const toolFiles = perFile.filter((f) => f.rel.startsWith(`kohane-index-desuno${path.sep}lib${path.sep}tools${path.sep}`));
if (toolFiles.length) {
  console.log("");
  console.log(`lib/tools/: ${toolFiles.length} files, ${toolFiles.reduce((s, f) => s + f.lines, 0)} lines`);
}

fs.writeFileSync(path.join("C:", "Users", "Administrator", "AppData", "Local", "Temp", "kid-langcount.json"),
  JSON.stringify({ rule: "writes-only; excludes build trees, node_modules, research/, .tmp/, Library/", total, totals, perFile }, null, 2), "utf8");
