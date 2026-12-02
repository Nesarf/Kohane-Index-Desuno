#!/usr/bin/env node
// Serum 预置的布局普查：一个 .fxp 解压之后到底是一张什么样的表。
//
// 这件事的价值在于回答「哪些位置是参数」，而不是「参数叫什么」—— 后者需要拿 Serum 改一个
// 旋钮再存盘对照，语料里没有这种对照。所以本工具的判据全部落在可复现的测量上：
//
//   1. 信封形状：CcnK / 长度字段 / 插件 id / 名字宽度 / zlib 流的落点
//   2. 解压长度：是不是每个预置都解到同一个字节数
//   3. 槽位分类：常量 / 常量加哨兵 / 参数 / 判不了
//   4. 空间结构：参数位聚成多少段、段怎么并成区块、头 160 个位置有没有步长
//
// 哨兵判据要说明清楚，因为它决定了后面所有数字：一个 float 若是 NaN、无穷、或绝对值超过
// 一千万，就当作「这个预置没写这一格」，从比较里剔除而不是当成一个值。真实参数到不了那个
// 量级（Serum 里最大的物理量是采样计数，十万级），而 Corpus 里的哨兵值从 1e16 到 3.7e19
// 都有，跨了几十个数量级 —— 那不是有人写进去的数字，是内存残留。
//
// 用法：
//   node tools/serum-layout-census.mjs "E:\DaShaoHuo\Moved\Xfer\Serum Presets\Presets"
//   node tools/serum-layout-census.mjs <dir> --want 120 --emit D:\tmp\serum.json
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const argv = process.argv.slice(2);
const takeArg = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const corpus = argv.find((a) => !a.startsWith("--") && !/^\d+$/.test(a));
if (!corpus) {
  console.error('用法：node tools/serum-layout-census.mjs <corpus> [--want N] [--emit path]');
  process.exit(2);
}
if (!fs.existsSync(corpus)) {
  console.error("这个目录不在：" + corpus);
  process.exit(2);
}
const want = Number(takeArg("--want", 60));
const emitPath = takeArg("--emit", null);

const SENTINEL_ABS = 1e7;      // 超过这个量级就不是参数，是内存残留
const ZLIB_HEADS = [[0x78, 0x01], [0x78, 0x9c], [0x78, 0xda]];
const INFLATED = 20704;        // 5,176 个 float32
const SLOTS = INFLATED / 4;
const SERUM_ZLIB_AT = 60;      // zlib 流的文件绝对偏移，名字长度与填充互相抵消

// ---------- 1. 信封普查（只读头部，不解压） ----------

const files = [];
const walk = (dir) => {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { walk(full); continue; }
    if (e.name.toLowerCase().endsWith(".fxp")) files.push(full);
  }
};
walk(corpus);

const pluginIds = new Map();
const nameLens = new Map();
let ccnK = 0;
let notCcnK = 0;
let zlibFound = 0;
let zlibOffsets = new Map();
let sizeFieldAgrees = 0;
let sizeFieldDiffers = 0;

const headBuf = Buffer.alloc(512);
for (const full of files) {
  let n = 0;
  try {
    const fd = fs.openSync(full, "r");
    n = fs.readSync(fd, headBuf, 0, 512, 0);
    fs.closeSync(fd);
  } catch { continue; }
  if (n < 32) continue;
  if (headBuf.toString("latin1", 0, 4) !== "CcnK") { notCcnK++; continue; }
  ccnK++;

  const size = fs.statSync(full).size;
  headBuf.readUInt32BE(4) === size ? sizeFieldAgrees++ : sizeFieldDiffers++;

  const id = headBuf.toString("latin1", 16, 20);
  pluginIds.set(id, (pluginIds.get(id) ?? 0) + 1);

  let nameEnd = 28;
  while (nameEnd < n && headBuf[nameEnd] !== 0) nameEnd++;
  if (nameEnd >= n) continue; // 名字超出 512 字节，极少数，不参与统计
  nameLens.set(nameEnd - 28, (nameLens.get(nameEnd - 28) ?? 0) + 1);

  // zlib 流在 body 前 64 字节里的落点
  for (let i = nameEnd + 1; i < Math.min(n - 1, nameEnd + 1 + 64); i++) {
    if (ZLIB_HEADS.some(([a, b]) => headBuf[i] === a && headBuf[i + 1] === b)) {
      zlibFound++;
      zlibOffsets.set(i - (nameEnd + 1), (zlibOffsets.get(i - (nameEnd + 1)) ?? 0) + 1);
      break;
    }
  }
}

const hist = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]);
console.log(`语料 ${files.length} 个 .fxp`);
console.log(`  CcnK 信封 ${ccnK} 个，非 CcnK ${notCcnK} 个`);
console.log(`  长度字段等于文件大小 ${sizeFieldAgrees} 个，不等于 ${sizeFieldDiffers} 个`);
console.log(`  插件 id: ${hist(pluginIds).map(([k, v]) => `${k}:${v}`).join("  ")}`);
console.log(`  名字长度: ${hist(nameLens).slice(0, 8).map(([k, v]) => `${k}字节:${v}`).join("  ")}`);
console.log(`  body 前 64 字节里找到 zlib 头 ${zlibFound} 个`);
console.log(`  zlib 落点分布（相对 body 起点）: ${hist(zlibOffsets).slice(0, 12).map(([k, v]) => `${k}:${v}`).join("  ")}`);

// ---------- 2. 采样并解压 ----------

const vectors = [];
const bodySizes = [];
let inflateFail = 0;
let wrongLength = 0;
let viaFixed = 0;
let viaScan = 0;

for (const full of files) {
  if (vectors.length >= want) break;
  let buf;
  try { buf = fs.readFileSync(full); } catch { continue; }
  if (buf.toString("latin1", 0, 4) !== "CcnK") continue;
  let nameEnd = 28;
  while (nameEnd < buf.length && buf[nameEnd] !== 0) nameEnd++;
  if (nameEnd >= buf.length) continue;
  const body = buf.subarray(nameEnd + 1);
  bodySizes.push(body.length);

  // Serum 的 zlib 流固定在文件的绝对偏移 60：名字长度与它前面的填充互相抵消，
  // 所以「相对 body 的落点」看起来在变，绝对位置一次都没动（9,597 个 XfsX 实测）。
  const zAt = (() => {
    const abs = SERUM_ZLIB_AT - (nameEnd + 1);
    if (abs >= 0 && abs < body.length - 1 && ZLIB_HEADS.some(([a, b]) => body[abs] === a && body[abs + 1] === b)) {
      viaFixed++;
      return abs;
    }
    for (let i = 0; i < Math.min(body.length - 1, 64); i++) {
      if (ZLIB_HEADS.some(([a, b]) => body[i] === a && body[i + 1] === b)) { viaScan++; return i; }
    }
    return -1;
  })();
  if (zAt < 0) { inflateFail++; continue; }
  let out;
  try { out = zlib.inflateSync(body.subarray(zAt)); } catch { inflateFail++; continue; }
  if (out.length !== INFLATED) { wrongLength++; continue; }
  const f = new Float32Array(SLOTS);
  for (let i = 0; i < SLOTS; i++) f[i] = out.readFloatLE(i * 4);
  vectors.push({ name: path.basename(full), f, bodyBytes: body.length, zlibAt: zAt });
}

console.log(`\n采样 ${vectors.length} 个（解压失败 ${inflateFail}，长度不对 ${wrongLength}）`);
if (bodySizes.length) {
  const sorted = [...bodySizes].sort((a, b) => a - b);
  console.log(`  body 字节数 最小 ${sorted[0]} 中位 ${sorted[Math.floor(sorted.length / 2)]} 最大 ${sorted[sorted.length - 1]}`);
}
const zAts = [...new Set(vectors.map((v) => v.zlibAt))].sort((a, b) => a - b);
console.log(`  解压后长度全是 ${INFLATED} 字节？${vectors.every((v) => v.f.length === SLOTS) ? "是" : "否"}（= ${SLOTS} 个 float32）`);
console.log(`  流的落点：走固定偏移 ${SERUM_ZLIB_AT} 的 ${viaFixed} 个，走扫描的 ${viaScan} 个`);
console.log(`  采样里相对 body 的落点: ${zAts.join(", ")}（这些落点全等于 ${SERUM_ZLIB_AT} 减去名字长度）`);

// ---------- 3. 槽位分类 ----------

const isSentinel = (x) => !Number.isFinite(x) || Math.abs(x) > SENTINEL_ABS;

/** 以中位数为锚，剔掉绝对值超界与离群过远的值；返回留下的与剔掉的个数。 */
const refine = (raw) => {
  const finite = raw.filter((x) => Number.isFinite(x));
  if (!finite.length) return { kept: [], junk: raw.length, med: 0 };
  const sorted = [...finite].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const kept = [];
  let junk = raw.length - finite.length;
  for (const x of raw) {
    if (!Number.isFinite(x)) continue;
    if (Math.abs(x) > SENTINEL_ABS) { junk++; continue; }
    if (Math.abs(x - med) > 1e6 * (Math.abs(med) + 1)) { junk++; continue; }
    kept.push(x);
  }
  return { kept, junk, med };
};

const constant = [];
const noiseOnly = [];
const params = [];
const suspect = [];

for (let i = 0; i < SLOTS; i++) {
  const raw = vectors.map((v) => v.f[i]);
  if (raw.every((x) => Object.is(x, raw[0]))) { constant.push(i); continue; }
  const { kept, junk, med } = refine(raw);
  if (kept.length < raw.length / 2) { suspect.push({ i, kept: kept.length, junk }); continue; }
  if (kept.length > 0 && kept.every((x) => x === kept[0])) { noiseOnly.push({ i, junk, value: kept[0] }); continue; }

  let min = kept[0], max = kept[0], integral = true, unit = true;
  for (const x of kept) {
    if (x < min) min = x;
    if (x > max) max = x;
    if (!Number.isInteger(x)) integral = false;
    if (x < 0 || x > 1) unit = false;
  }
  params.push({ i, min, max, integral, unit, junk, med, distinct: new Set(kept).size });
}

console.log(`\n槽位 ${SLOTS} 个：常量 ${constant.length}，常量加哨兵 ${noiseOnly.length}，参数 ${params.length}，判不了 ${suspect.length}`);
const switches = params.filter((p) => p.integral && p.min >= 0 && p.max <= 1);
console.log(`  参数里：0..1 之间 ${params.filter((p) => p.unit).length}（其中只取 0/1 的开关 ${switches.length}），超出 0..1 ${params.filter((p) => !p.unit).length}`);
const bucket = (n) => (n <= 1 ? "1" : n <= 3 ? "2-3" : n <= 10 ? "4-10" : n <= 30 ? "11-30" : "31+");
const dHist = new Map();
for (const p of params) dHist.set(bucket(p.distinct), (dHist.get(bucket(p.distinct)) ?? 0) + 1);
console.log(`  不同取值个数: ${["1", "2-3", "4-10", "11-30", "31+"].map((b) => `${b}:${dHist.get(b) ?? 0}`).join("  ")}`);

// 判不了的那些长什么样
if (suspect.length) {
  const kHist = new Map();
  for (const s of suspect) kHist.set(s.kept, (kHist.get(s.kept) ?? 0) + 1);
  console.log(`  判不了的 ${suspect.length} 个，其中「有值」个数分布: ${hist(kHist).slice(0, 8).map(([k, v]) => `${k}个:${v}`).join("  ")}`);
}

// ---------- 4. 空间结构 ----------

const runs = [];
const pos = params.map((p) => p.i).sort((a, b) => a - b);
let s0 = pos[0], s1 = pos[0], c = 1;
for (let k = 1; k < pos.length; k++) {
  if (pos[k] === s1 + 1) { s1 = pos[k]; c++; continue; }
  runs.push({ start: s0, end: s1, count: c });
  s0 = pos[k]; s1 = pos[k]; c = 1;
}
runs.push({ start: s0, end: s1, count: c });
console.log(`\n参数位聚成 ${runs.length} 段（最长 ${Math.max(...runs.map((r) => r.count))} 个）`);

// 段并成区块：间隙小于 40 的归一块
const GAP = 40;
const blocks = [];
const byStart = [...runs].sort((a, b) => a.start - b.start);
let cur = { start: byStart[0].start, end: byStart[0].end, count: byStart[0].count, runs: 1 };
for (let k = 1; k < byStart.length; k++) {
  const r = byStart[k];
  if (r.start - cur.end - 1 <= GAP) { cur.end = r.end; cur.count += r.count; cur.runs++; continue; }
  blocks.push(cur);
  cur = { start: r.start, end: r.end, count: r.count, runs: 1 };
}
blocks.push(cur);
console.log(`  间隙 ${GAP} 以内并为一块：${blocks.length} 块`);
for (const b of blocks) {
  console.log(`    ${String(b.start).padStart(5)}-${String(b.end).padStart(5)}  跨 ${String(b.end - b.start + 1).padStart(5)}  参数 ${String(b.count).padStart(3)}  段 ${b.runs}`);
}

// 头 160 个位置的步长检验
const head = Math.min(180, SLOTS);
const byMod = Array.from({ length: 5 }, () => ({ total: 0, param: 0 }));
const paramSet = new Set(pos);
for (let i = 0; i < head; i++) {
  byMod[i % 5].total++;
  if (paramSet.has(i)) byMod[i % 5].param++;
}
console.log(`\n前 ${head} 个位置按 i%5 分组（参数位/总位置）:`);
byMod.forEach((v, m) => console.log(`  余${m}: ${v.param}/${v.total}  ${((v.param / v.total) * 100).toFixed(0)}%`));

// ---------- 5. 落盘 ----------

if (emitPath) {
  const dir = path.dirname(emitPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(emitPath, JSON.stringify({
    corpus,
    sampled: vectors.length,
    slots: SLOTS,
    zlibAt: zAts,
    constant: constant.length,
    noiseOnly,
    params,
    suspect,
    runs,
    blocks,
  }, null, 1));
  console.log(`\n槽位表写入 ${emitPath}`);
}
