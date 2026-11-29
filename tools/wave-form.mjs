#!/usr/bin/env node
// 素材侧第二件：Xfer 那批 .wav 里，哪些是单周期波表、哪些是录音采样。
//
// 判据不能只看文件大小。一个 256 帧的波表与一段很短的采样可以有同样的字节数，所以
// 文件大小只能给出「有没有大件」，说不出形态。WAV 头里有两个数能分开它们：帧数与采样率。
//
//   Serum 的波表是 2048 点一帧。所以「帧数能被 2048 整除」是一条硬线索。
//   录音采样的帧数几乎不可能是 2048 的整数倍 —— 它的长度由演奏决定，不由乐器决定。
//
// 这一件与「有没有余量」无关，因为只读头：一个 64 MB 的 .wav 与一个 2 KB 的波表在这里
// 花的时间一样。全量几千个文件读头是几十秒的事，读全量要好几个 GB。
//
// 输出的是一份分布，不是一句结论。哪一档算波表由读的人定 —— 这个脚本能给的硬事实是
// 「帧数能不能被 2048 整除」「时长落在哪一档」，而「命名里的 Wavetables 目录算不算证据」
// 是人的判断。
//
// 用法：
//   node tools/wave-form.mjs E:\DaShaoHuo\Moved\Xfer
//   node tools/wave-form.mjs <dir> --json
//   node tools/wave-form.mjs <dir> --top 12
import fs from "node:fs";
import path from "node:path";

const 根 = process.argv[2];
if (!根) {
  console.error("用法：node tools/wave-form.mjs <dir> [--json] [--top N]");
  process.exit(2);
}
if (!fs.existsSync(根)) {
  console.error("这个目录不在：" + 根);
  process.exit(2);
}
const 要JSON = process.argv.includes("--json");
const 头数 = (() => {
  const i = process.argv.indexOf("--top");
  return i >= 0 && i + 1 < process.argv.length ? Number(process.argv[i + 1]) : 8;
})();

// WAV 头最多读这么多。常见的块（fmt / data / LIST / smpl / inst / cue）都在这之内；
// 真正的大块是 data 本身，而它的长度写在头里，不必读进去。
const 头长 = 64 * 1024;

// 从 RIFF 里取三样：通道、采样率、data 块的字节数。块要按顺序走 —— 不能假定 fmt 在
// 偏移 12，因为 RIFF 允许在它之前放 LIST 之类的块，而真语料里就有那种文件。
const 读头 = (文件) => {
  const fd = fs.openSync(文件, "r");
  try {
    const buf = Buffer.alloc(头长);
    const 读到 = fs.readSync(fd, buf, 0, 头长, 0);
    if (读到 < 44) return { 坏: "太短" };
    if (buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") {
      return { 坏: "不是 RIFF/WAVE" };
    }
    let 通道 = null, 采样率 = null, 位深 = null, data字节 = null;
    let p = 12;
    while (p + 8 <= 读到) {
      const id = buf.toString("latin1", p, p + 4);
      const 长 = buf.readUInt32LE(p + 4);
      if (id === "fmt " && p + 8 + 16 <= 读到) {
        通道 = buf.readUInt16LE(p + 8 + 2);
        采样率 = buf.readUInt32LE(p + 8 + 4);
        位深 = buf.readUInt16LE(p + 8 + 14);
      } else if (id === "data") {
        data字节 = 长;
        break;   // data 之后不必再走
      }
      // 块按偶数对齐：长度为奇数时后面有一个填充字节。
      p += 8 + 长 + (长 % 2);
      // 头读到头了而 data 还没出现：这个文件的 data 在 64 KB 之外，或者头被截断。
      if (p > 读到) break;
    }
    if (通道 === null || 采样率 === null || 位深 === null) return { 坏: "没有 fmt 块" };
    if (data字节 === null) return { 坏: "data 块在头之外" };
    const 每帧 = 通道 * (位深 / 8);
    if (!Number.isFinite(每帧) || 每帧 <= 0) return { 坏: "位深或通道数不合理" };
    const 帧数 = Math.floor(data字节 / 每帧);
    return { 通道, 采样率, 位深, data字节, 帧数, 秒: 帧数 / 采样率 };
  } finally {
    fs.closeSync(fd);
  }
};

// 收集。用 readdirSync 递归而不是先列全再筛：Xfer 有 23,838 个文件，一次列全会占不少内存，
// 而这里只关心 .wav。
const 文件们 = [];
const 走 = (目录) => {
  let 项;
  try {
    项 = fs.readdirSync(目录, { withFileTypes: true });
  } catch {
    return;   // 权限或坏链接：跳过，不计入分母
  }
  for (const e of 项) {
    const 全 = path.join(目录, e.name);
    if (e.isDirectory()) 走(全);
    else if (e.isFile() && /\.wav$/i.test(e.name)) 文件们.push(全);
  }
};
走(根);

const 记录 = [];
const 坏们 = [];
for (const f of 文件们) {
  const h = 读头(f);
  if (h.坏) { 坏们.push({ 文件: f, 原因: h.坏 }); continue; }
  let 大小 = 0;
  try { 大小 = fs.statSync(f).size; } catch { /* 大小只用于统计，取不到就记零 */ }
  记录.push({ ...h, 文件: f, 大小, 名: path.basename(f), 目录: path.basename(path.dirname(f)) });
}

// 分档。档不是「结论」，是给读的人一个能核对的分法。
const 是2048整 = (r) => r.帧数 > 0 && r.帧数 % 2048 === 0;
const 档 = (r) => {
  if (是2048整(r) && r.帧数 <= 2048 * 1024) return "帧数2048整（波表候选）";
  if (是2048整(r)) return "帧数2048整但极长";
  if (r.秒 < 0.05) return "短于50毫秒（音头/单周期非2048）";
  if (r.秒 < 1) return "50毫秒到1秒（短采样）";
  return "1秒以上（录音采样）";
};
const 分档 = new Map();
for (const r of 记录) {
  const k = 档(r);
  const v = 分档.get(k) || { 数量: 0, 字节: 0 };
  v.数量++; v.字节 += r.大小;
  分档.set(k, v);
}

const 总字节 = 记录.reduce((a, r) => a + r.大小, 0);
const 最大 = [...记录].sort((a, b) => b.大小 - a.大小).slice(0, 头数);

if (要JSON) {
  console.log(JSON.stringify({
    根, 扫到: 文件们.length, 读得出头: 记录.length, 坏: 坏们.length,
    总字节, 分档: [...分档].map(([k, v]) => ({ 档: k, ...v })),
    最大, 坏样本: 坏们.slice(0, 8),
  }, null, 2));
  process.exit(0);
}

const 兆 = (n) => (n / 1024 / 1024).toFixed(2) + " MB";
console.log("目录      " + 根);
console.log("扫到      " + 文件们.length + " 个 .wav，读得出头 " + 记录.length + " 个，坏 " + 坏们.length + " 个");
console.log("合计      " + 兆(总字节));
console.log("");
console.log("分档");
for (const [k, v] of [...分档].sort((a, b) => b[1].数量 - a[1].数量)) {
  const 比 = (v.字节 / (总字节 || 1) * 100).toFixed(1);
  console.log("  " + k.padEnd(30) + String(v.数量).padStart(6) + " 个   " +
    兆(v.字节).padStart(10) + "   字节占比 " + 比 + "%");
}
console.log("");
console.log("最大的 " + 最大.length + " 个");
for (const r of 最大) {
  console.log("  " + 兆(r.大小).padStart(10) + "  " + r.采样率 + "Hz " + r.通道 + "ch " + r.位深 + "bit  " +
    String(r.帧数).padStart(10) + " 帧  " + r.秒.toFixed(2) + "s  " + r.目录 + "/" + r.名);
}
if (坏们.length) {
  console.log("");
  console.log("读不出头的（前 8 个）");
  for (const b of 坏们.slice(0, 8)) console.log("  " + b.原因 + "  " + b.文件);
}
