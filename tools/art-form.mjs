#!/usr/bin/env node
// 素材侧第三件：那一批 .png 封面与随附文档，够不够格进束。
//
// 要回答的问题只有一个：进束、降采样成索引图、还是不带。回答它需要的读数很少 ——
// 图有多大（像素）与有多重（字节），以及文档那一侧一共多少。这三样都在文件头里，
// 所以这一件与「有没有余量」无关：6,507 张图不必解码任何一张。
//
// PNG 的 IHDR 是固定位置：签名 8 字节之后是 "IHDR"，宽度在偏移 16、高度在偏移 20，
// 各 4 字节大端。所以读 33 个字节就够判尺寸，而一个 4 MB 的封面与一个 2 KB 的图标
// 在这里花的时间一样。
//
// 输出的是一份分布，不是一句结论。哪一档算「太大」由读的人定 —— 这个脚本能给的硬事实
// 是尺寸与字节，而「一张 1024 见方的封面降成 128 还认不认得出」不是它能判的。
//
// 用法：
//   node tools/art-form.mjs E:\DaShaoHuo\Moved\Xfer
//   node tools/art-form.mjs <dir> --json
import fs from "node:fs";
import path from "node:path";

const 根 = process.argv[2];
if (!根) {
  console.error("用法：node tools/art-form.mjs <dir> [--json]");
  process.exit(2);
}
if (!fs.existsSync(根)) {
  console.error("这个目录不在：" + 根);
  process.exit(2);
}
const 要JSON = process.argv.includes("--json");

// 文档那一侧认得这么多。它们不是「要不要降采样」的问题，而是「带不带」的问题，
// 所以单独统计，不混进图的分布里。
const 文档类 = [".txt", ".md", ".pdf", ".nfo", ".rtf", ".doc", ".docx", ".html", ".htm"];

const 读PNG = (文件) => {
  const fd = fs.openSync(文件, "r");
  try {
    const buf = Buffer.alloc(33);
    const 读到 = fs.readSync(fd, buf, 0, 33, 0);
    if (读到 < 33) return { 坏: "太短" };
    // 八个签名字节决定了它真的是 PNG，而不是一个改了扩展名的别的东西。
    const 签名 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (!buf.subarray(0, 8).equals(签名)) return { 坏: "不是 PNG 签名" };
    if (buf.toString("latin1", 12, 16) !== "IHDR") return { 坏: "第一块不是 IHDR" };
    const 宽 = buf.readUInt32BE(16);
    const 高 = buf.readUInt32BE(20);
    const 位深 = buf[24];
    const 色型 = buf[25];
    if (宽 === 0 || 高 === 0) return { 坏: "宽或高为零" };
    return { 宽, 高, 位深, 色型 };
  } finally {
    fs.closeSync(fd);
  }
};

const 图们 = [];
const 文档们 = [];
const 坏们 = [];
const 走 = (目录) => {
  let 项;
  try {
    项 = fs.readdirSync(目录, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of 项) {
    const 全 = path.join(目录, e.name);
    if (e.isDirectory()) { 走(全); continue; }
    if (!e.isFile()) continue;
    const 低 = e.name.toLowerCase();
    if (低.endsWith(".png")) 图们.push(全);
    else if (文档类.some((x) => 低.endsWith(x))) 文档们.push(全);
  }
};
走(根);

const 图记录 = [];
for (const f of 图们) {
  const h = 读PNG(f);
  if (h.坏) { 坏们.push({ 文件: f, 原因: h.坏 }); continue; }
  let 大小 = 0;
  try { 大小 = fs.statSync(f).size; } catch { /* 取不到就记零，只影响字节统计 */ }
  图记录.push({ ...h, 文件: f, 大小, 名: path.basename(f), 目录: path.basename(path.dirname(f)) });
}

const 文档记录 = [];
for (const f of 文档们) {
  let 大小 = 0;
  try { 大小 = fs.statSync(f).size; } catch { /* 同上 */ }
  文档记录.push({ 文件: f, 大小, 名: path.basename(f) });
}

// 尺寸分档：以长边为准，因为封面常常是方的，但也有一头特别长的。
const 长边 = (r) => Math.max(r.宽, r.高);
const 档 = (r) => {
  const L = 长边(r);
  if (L <= 128) return "长边 128 以内（图标级）";
  if (L <= 512) return "长边 129 到 512（索引图级）";
  if (L <= 1024) return "长边 513 到 1024（封面级）";
  return "长边超过 1024（大图）";
};
const 分档 = new Map();
for (const r of 图记录) {
  const k = 档(r);
  const v = 分档.get(k) || { 数量: 0, 字节: 0 };
  v.数量++; v.字节 += r.大小;
  分档.set(k, v);
}

// 同一套预设常常带一整套封面，所以「目录里有多少张」与「有多少个不同目录」是两个数。
const 目录集 = new Map();
for (const r of 图记录) {
  const k = r.目录;
  目录集.set(k, (目录集.get(k) || 0) + 1);
}
const 大目录 = [...目录集].sort((a, b) => b[1] - a[1]).slice(0, 6);

const 图字节 = 图记录.reduce((a, r) => a + r.大小, 0);
const 文档字节 = 文档记录.reduce((a, r) => a + r.大小, 0);

if (要JSON) {
  console.log(JSON.stringify({
    根,
    图: { 扫到: 图们.length, 读得出头: 图记录.length, 坏: 坏们.length, 字节: 图字节 },
    文档: { 数量: 文档记录.length, 字节: 文档字节 },
    分档: [...分档].map(([k, v]) => ({ 档: k, ...v })),
    最大目录: 大目录,
    坏样本: 坏们.slice(0, 8),
  }, null, 2));
  process.exit(0);
}

const 兆 = (n) => (n / 1024 / 1024).toFixed(2) + " MB";
console.log("目录      " + 根);
console.log("图        " + 图们.length + " 个 .png，读得出头 " + 图记录.length + " 个，坏 " + 坏们.length + " 个，合计 " + 兆(图字节));
console.log("文档      " + 文档记录.length + " 个，合计 " + 兆(文档字节));
console.log("");
console.log("按长边分档");
for (const [k, v] of [...分档].sort((a, b) => b[1].数量 - a[1].数量)) {
  const 比 = (v.字节 / (图字节 || 1) * 100).toFixed(1);
  console.log("  " + k.padEnd(28) + String(v.数量).padStart(6) + " 个   " +
    兆(v.字节).padStart(10) + "   字节占比 " + 比 + "%");
}
console.log("");
console.log("图最多的几个目录");
for (const [k, n] of 大目录) console.log("  " + String(n).padStart(5) + " 张  " + k);
if (坏们.length) {
  console.log("");
  console.log("读不出头的（前 8 个）");
  for (const b of 坏们.slice(0, 8)) console.log("  " + b.原因 + "  " + b.文件);
}
