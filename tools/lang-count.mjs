// Count source lines by language, with one stated rule so the number means the same thing
// every round — and four claims that are checked rather than only printed.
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
//
// Why claims and not only a table: a number that is printed drifts without anyone noticing.
// The four below say when the SHAPE changed — C# spreading out of the workstation, Rust
// appearing outside its crate, the excluded trees disappearing (which would mean the rule is
// describing a repository that no longer has anything to exclude) — and design/LANGS.txt is
// where they are written down. The line counts themselves are recorded, not asserted: they
// move every round, and a claim that says "JS is under 60%" would be got past by writing a
// comment, which is the definition of a claim not worth having.
//
// The path the numbers used to be stashed at was this machine's own %TEMP% with the user name
// written out, so the judge could run here and nowhere else. It takes --json or --out now.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SKIP_DIRS = new Set([
  "node_modules", "target", "bin", "obj", "dist", ".vs", ".git", "research", ".tmp",
  "Library", // Unity's package cache: read, not written
]);
const LANG_OF = new Map([[".mjs", "js"], [".js", "js"], [".rs", "rust"], [".cs", "csharp"]]);

const totals = { js: { lines: 0, bytes: 0, files: 0 }, rust: { lines: 0, bytes: 0, files: 0 }, csharp: { lines: 0, bytes: 0, files: 0 } };
const perFile = [];
const skipped = new Map();

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) {
        skipped.set(path.relative(ROOT, full), entry.name);
        continue;
      }
      walk(full);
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

// The four claims. Each one is a statement about the SHAPE of the repository, which is the
// only kind of statement here that stays true long enough to be worth checking.
const topOf = (rel) => rel.split(path.sep)[0];
const rels = (lang) => perFile.filter((f) => f.lang === lang).map((f) => f.rel);
const claimRows = [];
const failures = [];
function claim(name, ok, detail) {
  claimRows.push({ claim: name, passed: ok, detail: detail ?? null });
  if (!ok) failures.push(name);
  console.log(`  ${name.padEnd(54)} ${ok ? "passed" : "FAILED"}`);
  if (!ok && detail) console.log(`      ${detail}`);
}

const csStray = rels("csharp").filter((rel) => !["workstation", "workstation-unity"].includes(topOf(rel)));
const rsStray = rels("rust").filter((rel) => topOf(rel) !== "rust");
const skippedNames = new Set([...skipped.values()]);
const jsTop = new Set(rels("js").map(topOf));

console.log("");
console.log("=== claims (design/LANGS.txt records what these mean) ===");
claim(
  "C# lives only in the two workstation trees",
  csStray.length === 0,
  csStray.length ? `outside: ${csStray.slice(0, 5).join(", ")}` : null,
);
claim(
  "Rust lives only under rust/",
  rsStray.length === 0,
  rsStray.length ? `outside: ${rsStray.slice(0, 5).join(", ")}` : null,
);
claim(
  "research/ and .tmp/ are present and excluded",
  skippedNames.has("research") && skippedNames.has(".tmp"),
  `excluded third-party/scratch trees seen: ${["research", ".tmp"].filter((n) => skippedNames.has(n)).join(", ") || "none"}`,
);
claim(
  "JS is not a single tree: the judge and the implementation are apart",
  jsTop.has("tools") && jsTop.has("kohane-index-desuno"),
  `JS lives under: ${[...jsTop].sort().join(", ")}`,
);

const payload = {
  rule: "writes-only; excludes build trees, node_modules, research/, .tmp/, Library/",
  root: ROOT,
  total,
  totals,
  perFile,
  claims: claimRows,
};

const argv = process.argv.slice(2);
const outIdx = argv.indexOf("--out");
const outPath = outIdx >= 0 ? argv[outIdx + 1] : null;
if (argv.includes("--json")) {
  console.log("");
  console.log(JSON.stringify(payload, null, 2));
}
if (outPath) {
  const target = path.isAbsolute(outPath) ? outPath : path.resolve(ROOT, outPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(payload, null, 2) + "\n", "utf8");
  console.log("");
  console.log(`wrote ${target}`);
}

if (failures.length) {
  console.log("");
  console.log(`${failures.length} claim(s) failed`);
  process.exitCode = 1;
}
