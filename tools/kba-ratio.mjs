#!/usr/bin/env node
// 素材侧第四件：转换之后的体积到底落在哪。
//
// 前三条判据都只读文件头，这一条要真的编码 —— 所以它贵，也只该跑一次，把数字留下来。
//
// 做法是抽样而不是全量：源的 26 GB 全转过一遍要很久，而「三档各自的比值落在哪」是
// 一个稳定量，几个分位样本就够看出范围。抽样按体积分位取，因为小样本与大样本的压缩率
// 差得远（一个 0.06 秒的音头与一段 191 秒的分轨不是同一件事）。
//
// 三档的定义在 deps/decoders/kba.mjs 第 16 行：raw 是原样 int16、lossless 是
// deflate(delta(int16))、adpcm 是 IMA 4-bit。所以理论上 adpcm 该在 25% 上下，
// raw 该在 100% 上下 —— 实测的意义是看真语料离理论有多远，而 lossless 那一档
// 完全取决于内容，猜不了。
//
// 用法：
//   node tools/kba-ratio.mjs E:\DaShaoHuo\Moved\Xfer
//   node tools/kba-ratio.mjs <dir> --samples 8 --max-mb 20
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const 根 = process.argv[2];
if (!根) {
  console.error("用法：node tools/kba-ratio.mjs <dir> [--samples N] [--max-mb N]");
  process.exit(2);
}
if (!fs.existsSync(根)) {
  console.error("这个目录不在：" + 根);
  process.exit(2);
}
const 取参 = (名, 缺) => {
  const i = process.argv.indexOf(名);
  return i >= 0 && i + 1 < process.argv.length ? Number(process.argv[i + 1]) : 缺;
};
const 样本数 = 取参("--samples", 6);
const 上限MB = 取参("--max-mb", 20);
const 档们 = ["raw", "lossless", "adpcm"];

// 收集候选。跳过超过上限的：不是为了省空间，是因为一个 64 MB 的分轨编码一遍要几十秒，
// 而它给出的比值与一个 20 MB 的不会有性质上的差别。
const 候选 = [];
const 走 = (目录) => {
  let 项;
  try { 项 = fs.readdirSync(目录, { withFileTypes: true }); } catch { return; }
  for (const e of 项) {
    const 全 = path.join(目录, e.name);
    if (e.isDirectory()) { 走(全); continue; }
    if (!e.isFile() || !/\.wav$/i.test(e.name)) continue;
    let 大小 = 0;
    try { 大小 = fs.statSync(全).size; } catch { continue; }
    if (大小 === 0 || 大小 > 上限MB * 1024 * 1024) continue;
    候选.push({ 文件: 全, 大小 });
  }
};
走(根);
if (候选.length === 0) {
  console.error("这个目录下没有可用作样本的 .wav（上限 " + 上限MB + " MB）");
  process.exit(2);
}
候选.sort((a, b) => a.大小 - b.大小);

// 按体积分位取样。同一个位置可能取到同一个文件（候选很少时），所以去重。
const 取样本 = [];
const 用过的 = new Set();
for (let i = 0; i < 样本数; i++) {
  const 位 = 样本数 === 1 ? 0 : Math.round((i / (样本数 - 1)) * (候选.length - 1));
  const c = 候选[位];
  if (用过的.has(c.文件)) continue;
  用过的.add(c.文件);
  取样本.push(c);
}

const HERE = path.dirname(fileURLToPath(import.meta.url)); // .../tools
const ROOT = path.dirname(HERE);                           // .../kohane-index-desuno
const CORE = pathToFileURL(path.join(ROOT, "kohane-index-desuno", "lib", "core.mjs")).href;
const m = await import(CORE);
const audioTool = m.TOOLS.find((t) => t.name === "library_audio");
if (!audioTool) {
  console.error("core.mjs 里没有 library_audio 这个工具 —— 这一份的接口变了");
  process.exit(2);
}

const 临时 = fs.mkdtempSync(path.join(os.tmpdir(), "kba-ratio-"));
const 行 = [];
try {
  for (const s of 取样本) {
    const 记 = { 文件: path.relative(根, s.文件), 源: s.大小 };
    for (const 档 of 档们) {
      const 出 = path.join(临时, 档 + ".kba");
      let 结果 = null;
      try {
        结果 = await audioTool.execute({ op: "kba", out: 出, source: s.文件, tier: 档 });
      } catch (e) {
        记[档] = { 错: String((e && e.message) || e) };
        continue;
      }
      let 字节 = 0;
      try { 字节 = fs.statSync(出).size; } catch { /* 没写出来就是零 */ }
      记[档] = { 字节, 比: s.大小 ? (字节 / s.大小 * 100) : 0, 结果 };
      fs.rmSync(出, { force: true });
    }
    行.push(记);
    console.log("  " + (记.文件.length > 62 ? "..." + 记.文件.slice(-59) : 记.文件));
    for (const 档 of 档们) {
      const v = 记[档];
      if (!v || v.字节 === undefined) { console.log("    " + 档.padEnd(9) + " 失败：" + ((v && v.错) || "没有输出")); continue; }
      console.log("    " + 档.padEnd(9) + String(v.字节).padStart(10) + " 字节   " + v.比.toFixed(1) + "%");
    }
  }
} finally {
  fs.rmSync(临时, { recursive: true, force: true });
}

// 汇总。给的是范围与均值，不是一句「符合预期」—— 判据的价值在那两个数上。
console.log("");
console.log("汇总（" + 行.length + " 个样本，源 " + (行.reduce((a, r) => a + r.源, 0) / 1024 / 1024).toFixed(2) + " MB）");
for (const 档 of 档们) {
  const 比们 = 行.map((r) => r[档] && r[档].比).filter((x) => typeof x === "number");
  if (比们.length === 0) { console.log("  " + 档.padEnd(9) + " 一个都没成"); continue; }
  const 均 = 比们.reduce((a, b) => a + b, 0) / 比们.length;
  console.log("  " + 档.padEnd(9) + 比们.length + " 个成功   最小 " + Math.min(...比们).toFixed(1) +
    "%   最大 " + Math.max(...比们).toFixed(1) + "%   均值 " + 均.toFixed(1) + "%");
}
