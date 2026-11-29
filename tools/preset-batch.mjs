#!/usr/bin/env node
// 预置抽取器的全量实测：一个目录下的 .fxp / .ffp / .aupreset 到底有多少真的能转成 .kbi。
//
// 前三件素材判据都是「读头」，这一件是真的解析每一个文件 —— 因为要回答的问题就是
// 「转换器认识这一批吗」。一个 56,194 个预设的语料里，只要有 3% 的形状没被认出来，
// 那个数字就该在动手转换之前先看到，而不是在转换跑到一半时才发现。
//
// 判据落在三个数上：扫到多少个、成功多少个、失败的前几个叫什么与为什么。失败样本是
// 最要紧的输出 —— 一个说不出原因的失败率没有用，而一个带着原因的前几名能立刻指向
// 「哪一种形状没认出来」。
//
// 只统计事实，不写文件：这一件的目的是量，转换是调用者的事。
//
// 用法：
//   node tools/preset-batch.mjs D:\Sylenth1
//   node tools/preset-batch.mjs <dir> --ext .fxp --limit 100000
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const 根 = process.argv[2];
if (!根) {
  console.error("用法：node tools/preset-batch.mjs <dir> [--ext .fxp] [--limit N]");
  process.exit(2);
}
if (!fs.existsSync(根)) {
  console.error("这个目录不在：" + 根);
  process.exit(2);
}
const 取参 = (名, 缺) => {
  const i = process.argv.indexOf(名);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : 缺;
};
const 扩展名 = 取参("--ext", ".fxp");
const 上限 = Number(取参("--limit", 200000));

const HERE = path.dirname(fileURLToPath(import.meta.url)); // .../tools
const ROOT = path.dirname(HERE);                           // .../kohane-index-desuno
const KBI = pathToFileURL(path.join(ROOT, "kohane-index-desuno", "deps", "decoders", "kbi.mjs")).href;
const { convertPresetBatch, convertPresetToKbi } = await import(KBI);

// 先数一遍：convertPresetBatch 自己会走目录，但它只回「文件数」，不回「目录里一共多少个
// 这种扩展名的文件」。两个数一比才知道上限有没有截断。
let 盘上 = 0;
const 数 = (目录) => {
  let 项;
  try { 项 = fs.readdirSync(目录, { withFileTypes: true }); } catch { return; }
  for (const e of 项) {
    const 全 = path.join(目录, e.name);
    if (e.isDirectory()) { 数(全); continue; }
    if (e.isFile() && e.name.toLowerCase().endsWith(扩展名.toLowerCase())) 盘上++;
  }
};
数(根);

const 起 = Date.now();
const 报 = convertPresetBatch(根, { ext: 扩展名, maxFiles: 上限 });
const 秒 = ((Date.now() - 起) / 1000).toFixed(1);

const 兆 = (n) => (n / 1024 / 1024).toFixed(2) + " MB";
console.log("目录      " + 根);
console.log("扩展名    " + 扩展名);
console.log("盘上      " + 盘上 + " 个（上限 " + 上限 + "）");
console.log("走过      " + 报.files + " 个，成功 " + 报.ok + "，失败 " + 报.failed);
console.log("用时      " + 秒 + " 秒");
console.log("源字节    " + 兆(报.bytes));
console.log("参数体    " + 兆(报.paramBytes) + "（占源 " + (报.bytes ? (报.paramBytes / 报.bytes * 100).toFixed(1) : "0") + "%）");
console.log("成功率    " + (报.files ? (报.ok / 报.files * 100).toFixed(2) : "0") + "%");

const 插件们 = [...报.plugins].sort((a, b) => b[1].count - a[1].count);
console.log("");
console.log("插件 id 分布（前 15）");
for (const [id, v] of 插件们.slice(0, 15)) {
  const 显 = JSON.stringify(id);
  console.log("  " + 显.padEnd(28) + String(v.count).padStart(7) + " 个   " + 兆(v.bytes));
}
if (插件们.length > 15) console.log("  …… 另有 " + (插件们.length - 15) + " 种");

if (报.failedNames.length) {
  console.log("");
  console.log("失败样本（前 " + 报.failedNames.length + " 个）");
  for (const f of 报.failedNames) console.log("  " + f);
}

// 有一件事 convertPresetBatch 看不见：它把「认出了四字符 id」当成成功，而一个不是预设
// 的二进制文件也可能碰巧前四字节是可打印字符。所以再抽一个成功的样本，把它转成文档并
// 打印形状 —— 若 source 落在意料之外的档，那说明「成功」这个词在这里的含义需要收窄。
const 首 = (() => {
  let 找 = null;
  const 走 = (目录) => {
    if (找) return;
    let 项;
    try { 项 = fs.readdirSync(目录, { withFileTypes: true }); } catch { return; }
    for (const e of 项) {
      if (找) return;
      const 全 = path.join(目录, e.name);
      if (e.isDirectory()) { 走(全); continue; }
      if (e.isFile() && e.name.toLowerCase().endsWith(扩展名.toLowerCase())) 找 = 全;
    }
  };
  走(根);
  return 找;
})();
if (首) {
  try {
    const doc = convertPresetToKbi({ bytes: fs.readFileSync(首), role: "unknown" });
    console.log("");
    console.log("首个样本的形状");
    console.log("  文件    " + path.basename(首));
    console.log("  source  " + doc.source);
    console.log("  name    " + doc.name);
    console.log("  参数体  " + doc.paramBytes + " 字节");
  } catch (e) {
    console.log("");
    console.log("首个样本读不出来：" + String((e && e.message) || e));
  }
}
