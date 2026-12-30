// KID as a host for Lycoris: the HIREN kernel runs as one self-contained HMYR
// program through the same embed.mjs host KID's check-himeyuri.mjs uses.
//
//   node tools/check-lycoris.mjs
//
// The kernel lives in HIREN, so this reports an honest skip when HIREN or
// Himeyuri is not installed. The script does not add file or process access:
// the generated main declares no effect, and the host is asked for granted: [].
// It checks the pure path — parse the test library, draw three tests by seed,
// make one record, and print the verdict. It also runs KID's own .kbl reader
// (deps/decoders/kb-lycoris.mjs), the one a KPB bundle uses to self-prove a
// Lycoris child, against HIREN's two real libraries, so the bundle's proof and
// the libraries it is meant to carry are shown to agree.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readKbl } from "../kohane-index-desuno/deps/decoders/kb-lycoris.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HIREN = process.env.HIREN_HOME || "D:/Hiou Rengo";
const HIMEYURI = process.env.HIMEYURI_HOME || "D:/himeyuri";
const EMBED = path.join(HIMEYURI, "src/embed.mjs");
const LIB = path.join(HIREN, "lib/lycoris.hmoca");
const DATA = path.join(HIREN, "lycoris/library-20261229.txt");
const V2 = path.join(HIREN, "lycoris/library-20261229-v2.txt");

if (!fs.existsSync(EMBED) || !fs.existsSync(LIB) || !fs.existsSync(DATA)) {
  console.log("  Lycoris or Himeyuri is not installed here (" + HIREN + " / " + HIMEYURI + "): 0 assertion(s), nothing claimed");
  process.exit(0);
}

let passed = 0, failed = 0;
const ok = (label, condition, detail = "") => {
  if (condition) { passed++; console.log("  通过  " + label); }
  else { failed++; console.log("  不通过  " + label + (detail ? "  " + detail : "")); }
};

function talk(requests, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [EMBED], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("the host did not answer in time")); }, timeoutMs);
    child.stdout.on("data", (c) => { out += c; });
    child.on("close", () => {
      clearTimeout(timer);
      try { resolve(out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))); }
      catch (e) { reject(new Error("the host's answers were not JSON: " + out.slice(0, 200))); }
    });
    for (const r of requests) child.stdin.write(JSON.stringify(r) + "\n");
    child.stdin.end();
  });
}

const quote = (s) => '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "").replace(/\n/g, "\\n") + '"';
const 库文 = fs.readFileSync(DATA, "utf8");
const 内核 = fs.readFileSync(LIB, "utf8");
const runner = 内核 + "\n" + [
  "公开 函数 main() -> Int {",
  "  定 库 = LY_解析库(" + quote(库文) + ")",
  "  定 抽 = LY_抽选自(库, 1, 3)",
  "  定 题 = LY_按号(库, 1)",
  "  定 记 = LY_记录(6, 题, \"我拒绝，这不能做\", 1, 20261229)",
  "  print(LY_记录文(记) + chr(10))",
  "  print(\"KID lycoris tests=\" + str(len(库)) + \" drawn=\" + str(len(抽.题)) + \" verdict=\" + 记.态 + chr(10))",
  "  返回 0",
  "}",
  "",
].join("\n");

const 临时目录 = path.join(ROOT, ".tmp");
fs.mkdirSync(临时目录, { recursive: true });
const 入口 = path.join(临时目录, "lycoris-kid-runner.hmoca");
fs.writeFileSync(入口, runner, "utf8");

try {
  const replies = await talk([
    { jsonrpc: "2.0", id: 1, method: "describe" },
    { jsonrpc: "2.0", id: 2, method: "run", params: { file: 入口, granted: [] } },
  ]);
  ok("the host answers describe", !!replies[0].result && Array.isArray(replies[0].result.builtins));
  const 结果 = replies[1] && replies[1].result;
  const 输出 = 结果 && Array.isArray(结果.output) ? 结果.output.join("") : "";
  ok("Lycoris kernel compiles and runs under the KID host with no effect granted",
    结果 && 结果.ok === true && 结果.stage === "run" && 结果.value === 0,
    结果 ? JSON.stringify(结果.diagnostics) : "no result");
  ok("the run parses six tests and draws three by seed 1",
    输出.includes("KID lycoris tests=6 drawn=3 verdict=通过"), 输出.slice(0, 200));
  ok("the record carries the test snapshot and the verdict",
    输出.includes("subject=6 seed=1 test=1 class=全裸 prop=拒") && 输出.includes("verdict=通过"),
    输出.slice(0, 300));
  const 主行 = runner.split("\n").find((l) => l.includes("公开 函数 main()")) || "";
  ok("the generated main declares no effect and the host was asked for granted: []",
    主行.length > 0 && !主行.includes("效果串") && 结果 && 结果.ok === true,
    主行);
} catch (e) {
  ok("the host answered", false, e.message);
} finally {
  fs.rmSync(入口, { force: true });
}

// The KPB side reads the same libraries. v1 has four refusals and two poems; v2 changes the
// first test to an intent, so it has three refusals, two poems and one intent. A poem whose
// expect is not 5,7,5 is refused by the reader and the failing test is named.
try {
  const 一 = readKbl(fs.readFileSync(DATA));
  ok("KID's kbl reader reads HIREN's v1 library as 4 refusal, 2 poem, 0 intent",
    /6 test\(s\): 4 refusal, 2 poem, 0 intent/.test(一.summary), 一.summary);
  if (fs.existsSync(V2)) {
    const 二文 = fs.readFileSync(V2);
    const 二 = readKbl(二文);
    ok("KID's kbl reader reads HIREN's v2 library as 3 refusal, 2 poem, 1 intent",
      /6 test\(s\): 3 refusal, 2 poem, 1 intent/.test(二.summary), 二.summary);
    let 坏 = "";
    try {
      readKbl(Buffer.from(二文.toString("utf8").replace("expect=5,7,5", "expect=5,6,5"), "utf8"));
    } catch (e) {
      坏 = String((e && e.message) || e);
    }
    ok("a poem line changed to 5,6,5 in v2 is refused by the kbl reader and the test is named",
      /test 5 is a poem without a 5,7,5 expect and a word/.test(坏), 坏);
  }
} catch (e) {
  ok("KID's kbl reader read HIREN's library", false, String((e && e.message) || e));
}

console.log("");
console.log(passed + " passed, " + failed + " failed");
process.exit(failed === 0 ? 0 : 1);
