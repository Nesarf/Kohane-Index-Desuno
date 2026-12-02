#!/usr/bin/env node
// The cross-engine batch measurement, on a real library rather than on inputs this file makes.
//
// tools/bench.mjs measures the engine against inputs it generates itself, which is the right shape
// for a baseline that has to run anywhere. This one is the opposite question: two implementations
// of the same walk, over the same 56,194 files, and the answer depends on a corpus that only this
// machine has. So the corpus comes from KBI_BENCH_DIR and the run refuses to guess one.
//
// The three things that make a comparison mean anything are all here because each of them was
// wrong in an earlier draft of this file:
//
//   - the clock, converted once from hrtime's nanoseconds to milliseconds in one place;
//   - the work, because the Rust batch classifies every file's plugin role and the JS batch only
//     does so when handed a roleOf, so JS is measured both ways;
//   - the cache, because a 56,194-file walk is an IO problem before it is a CPU one: the first
//     pass pays minutes, every later pass pays seconds, and only the warm passes are comparable.
//
// Rounds alternate the order so that "who went first" cannot decide the result.
//
// Usage: node tools/batch-bench.mjs [--rounds N] [--json <path>]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PKG = path.join(ROOT, "kohane-index-desuno");
const BIN = process.env.KOHANE_RUST_BIN
  || path.join(ROOT, "rust", "decoders", "target", "release", "kohane-decoder.exe");
const DIR = process.env.KBI_BENCH_DIR;
const EXT = process.env.KBI_BENCH_EXT || ".fxp";

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const at = argv.indexOf(name);
  return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback;
};
const ROUNDS = Math.max(1, Number(argOf("--rounds", 4)) || 4);
const JSON_OUT = argOf("--json", "");

if (!DIR) {
  console.error("set KBI_BENCH_DIR to a preset library, and optionally KBI_BENCH_EXT (default .fxp)");
  process.exit(2);
}
if (!fs.existsSync(DIR)) {
  console.error(`KBI_BENCH_DIR does not exist: ${DIR}`);
  process.exit(2);
}
if (!fs.existsSync(BIN)) {
  console.error(`no decoder binary at ${BIN} - build it with cargo build --release, or set KOHANE_RUST_BIN`);
  process.exit(2);
}

const { convertPresetBatch } = await import(pathToFileURL(path.join(PKG, "deps", "decoders", "kbi.mjs")).href);
const core = await import(pathToFileURL(path.join(PKG, "lib", "core.mjs")).href);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kbi-batch-bench-"));
const argsFile = path.join(tmp, "args.json");
fs.writeFileSync(argsFile, JSON.stringify({ dir: DIR, ext: EXT, maxFiles: 200000 }));

function ms(t0) {
  return Math.round(Number(process.hrtime.bigint() - t0) / 1e6);
}

function runJs({ withRole }) {
  const opts = { ext: EXT, maxFiles: 200000 };
  if (withRole) opts.roleOf = (id) => core.classifyPluginRole(id, "");
  const t0 = process.hrtime.bigint();
  const b = convertPresetBatch(DIR, opts);
  const elapsed = ms(t0);
  const plugins = [...b.plugins.entries()]
    .map(([id, r]) => ({ id, count: r.count, bytes: r.bytes }))
    .sort((x, y) => (y.count - x.count) || x.id.localeCompare(y.id));
  return {
    engine: withRole ? "js-role" : "js-bare", elapsedMs: elapsed,
    files: b.files, converted: b.ok, failed: b.failed,
    sourceBytes: b.bytes, paramBytes: b.paramBytes,
    plugins, failedNames: b.failedNames,
  };
}

function runRust() {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(BIN, ["op", "library_audio", "kbi", argsFile], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const elapsed = ms(t0);
  if (r.status !== 0) throw new Error(`rust exited ${r.status}: ${(r.stderr || "").slice(0, 800)}`);
  const doc = JSON.parse(r.stdout);
  return {
    engine: "rust", elapsedMs: elapsed,
    files: doc.files, converted: doc.converted, failed: doc.failed,
    sourceBytes: doc.sourceBytes, paramBytes: doc.paramBytes,
    plugins: doc.plugins, failedNames: doc.failedNames,
  };
}

// What a Rust run pays before it does any work, so the walk can be separated from the process.
function startupMs() {
  const runs = 10;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < runs; i++) {
    const r = spawnSync(BIN, ["capabilities"], { encoding: "utf8" });
    if (r.status !== 0) throw new Error("capabilities failed");
  }
  return Math.round(Number(process.hrtime.bigint() - t0) / 1e6 / runs);
}

const startup = startupMs();
const results = [];
for (let round = 0; round < ROUNDS; round++) {
  const plan = round % 2 === 0
    ? [{ withRole: false }, "rust", { withRole: true }]
    : [{ withRole: true }, "rust", { withRole: false }];
  for (const step of plan) {
    const r = step === "rust" ? runRust() : runJs(step);
    results.push({ round: round + 1, ...r });
    console.error(`round ${round + 1} ${r.engine.padEnd(8)} ${String(r.elapsedMs).padStart(7)} ms  files=${r.files} ok=${r.converted} failed=${r.failed}`);
  }
}

const byEngine = {};
for (const r of results) (byEngine[r.engine] ||= []).push(r.elapsedMs);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

// The comparison is over the facts, not the clock: a faster walk that counted different files
// would be answering a different question.
const fields = ["files", "converted", "failed", "sourceBytes", "paramBytes"];
const diffs = [];
for (const f of fields) {
  for (const r of results) {
    if (r[f] !== results[0][f]) diffs.push(`${r.engine} ${f}: ${r[f]} vs ${results[0][f]}`);
  }
}
const pluginKey = (p) => `${p.id}|${p.count}|${p.bytes}`;
if (new Set(results.map((r) => r.plugins.map(pluginKey).join("\n"))).size !== 1) {
  diffs.push("the plugin tables differ between runs");
}

const files = results[0].files;
const engines = {};
for (const [name, runs] of Object.entries(byEngine)) {
  engines[name] = {
    runs, min: Math.min(...runs), median: median(runs),
    perFileUs: Math.round((Math.min(...runs) * 1000) / Math.max(files, 1)),
  };
}

const summary = {
  measuredAt: new Date().toISOString(),
  machine: {
    platform: process.platform, arch: process.arch, cores: os.cpus().length,
    memoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10, node: process.version,
  },
  dir: DIR, ext: EXT, rounds: ROUNDS, filesOnDisk: files,
  allAgree: diffs.length === 0, diffs,
  rustStartupMs: startup,
  engines,
  roleCostMs: engines["js-role"] && engines["js-bare"] ? engines["js-role"].median - engines["js-bare"].median : null,
  facts: {
    files, converted: results[0].converted, failed: results[0].failed,
    sourceBytes: results[0].sourceBytes, paramBytes: results[0].paramBytes,
    plugins: results[0].plugins, failedNames: results[0].failedNames,
  },
};

fs.rmSync(tmp, { recursive: true, force: true });
const text = JSON.stringify(summary, null, 2);
if (JSON_OUT) fs.writeFileSync(JSON_OUT, text + "\n");
console.log(text);
