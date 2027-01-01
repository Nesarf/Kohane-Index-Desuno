#!/usr/bin/env node
// melos-study：把一批曲子交给 melos 看乐理，再把结果压成一份能读的画像。
//
// 它补的是 ear-reports 缺的那一半。.ear.json 量的是「多响、多亮、多有动态」—— 五个频段、
// 谱质心、立体声相关、RMS 百分位，全是响度与频谱。报告里没有一个乐理字段：不知道这批曲子
// 什么调、走什么和弦、多快、几拍一小节。而 kid-song.mjs 要的恰好就是这些：一首歌的数据里
// scale、scaleRoot、meta.bpm、progression 四项，乐理这一侧它现在是空着的。
//
// 分工照旧：melos 量，这个脚本只读它的 JSON 并做归纳。所以这里没有任何 DSP，也没有任何
// 「猜调」的规则 —— 判据全在另一侧，这边改判据等于绕过它。
//
// melos 在哪不给默认值。KID 与 melos 是两个仓库，写死一条本机路径，换一台机器就是一个
// 静默跑错目录的基准（tools/batch-bench.mjs 那次踩的就是这个），所以缺了就直接退出。
//
// 用法：
//   MELOS_HOME=<melos 仓库根> node tools/melos-study.mjs <音频目录>
//   node tools/melos-study.mjs <音频目录> --melos <melos 仓库根> [--out <输出目录>] [--quiet]
//
// 产物：
//   <out>/<曲名>.melos.json   每首一份，与 ear-reports/<曲名>.json 并列
//   <out>/corpus.json         一批的画像
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const 仓库根 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function 用法(msg) {
  if (msg) console.error(msg + "\n");
  console.error("用法：node tools/melos-study.mjs <音频目录> --melos <melos 仓库根> [--out <目录>] [--quiet]");
  console.error("     也可以把 melos 仓库根放在环境变量 MELOS_HOME 里，代替 --melos。");
  process.exit(2);
}

function 解析命令行(argv) {
  const a = { 目录: null, melos: process.env.MELOS_HOME ?? null, out: null, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const 项 = argv[i];
    const 取下一个 = () => {
      const v = argv[++i];
      if (v === undefined) 用法(`${项} 后面要跟一个值`);
      return v;
    };
    if (项 === "--melos") { a.melos = 取下一个(); continue; }
    if (项 === "--out") { a.out = 取下一个(); continue; }
    if (项 === "--quiet") { a.quiet = true; continue; }
    if (项 === "--help" || 项 === "-h") 用法();
    if (项.startsWith("-")) 用法(`不认识的开关：${项}`);
    if (a.目录 !== null) 用法(`只接受一个音频目录，多给的是：${项}`);
    a.目录 = 项;
  }
  return a;
}

// 同一首曲子常常同时躺着 .wav 与 .mp3：一个给耳朵，一个给分发。melos 会各自分析一遍，
// 于是同一个调被数两次，画像就偏了 —— 实测 refs/ 这个目录 22 首曲子有 34 个文件。
// 所以按基名收一份，无损优先：这一步在调 melos 之前做，省下的是分析时间，不只是统计口径。
const 扩展优先级 = [".wav", ".aif", ".aiff", ".flac", ".m4a", ".mp3", ".ogg", ".opus"];

function 选源(目录) {
  const 组 = new Map();
  const 走 = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const 全 = path.join(d, e.name);
      if (e.isDirectory()) { 走(全); continue; }
      if (!e.isFile()) continue;
      const 扩 = path.extname(e.name).toLowerCase();
      const 序 = 扩展优先级.indexOf(扩);
      if (序 < 0) continue;
      const 基 = path.join(d, path.basename(e.name, path.extname(e.name)));
      const 目前 = 组.get(基);
      if (!目前 || 序 < 目前.序) 组.set(基, { 全, 序 });
    }
  };
  走(目录);
  // 排序让两次跑同一个目录的顺序一致，画像才可比。
  return [...组.values()].map((v) => v.全).sort();
}

// 「C Mixolydian」拆成根音与调式。melos 的答案就是这个形状，这里只做切分，不改判断。
function 拆调(答案) {
  const m = /^([A-G]#?)\s+(\S+)$/.exec(String(答案 ?? "").trim());
  if (!m) return { root: null, mode: null };
  return { root: m[1], mode: m[2] };
}

function 中位数(数) {
  if (!数.length) return null;
  const s = [...数].sort((x, y) => x - y);
  const 中 = s.length >> 1;
  return s.length % 2 ? s[中] : Math.round(((s[中 - 1] + s[中]) / 2) * 1000) / 1000;
}

function 计数(项, 取) {
  const 表 = new Map();
  for (const x of 项) {
    const k = 取(x);
    if (k === null || k === undefined) continue;
    表.set(k, (表.get(k) ?? 0) + 1);
  }
  return [...表.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .map(([值, 次数]) => ({ 值, 次数 }));
}

// 一批曲子的乐理画像。用途是回答「这个语料常见什么样」，不是给出一个「正确答案」——
// 所以每一项都是分布，只有 bpm 与时长给中位数，因为那两个是连续量。
function 归纳(结果) {
  const 成 = 结果.filter((r) => r.ok && r.key);
  const 失败 = 结果.filter((r) => !r.ok);

  const 调式 = 计数(成, (r) => 拆调(r.key.answer).mode);
  const 根音 = 计数(成, (r) => 拆调(r.key.answer).root);
  const 拍号 = 计数(成, (r) => (r.meter?.beatsPerBar ? r.meter.timeSignature : null));
  const 速度 = 成.map((r) => r.tempo?.bpm).filter((v) => typeof v === "number");
  const 时长 = 成.map((r) => r.signal?.durationSec).filter((v) => typeof v === "number");

  // 和弦词汇：每首的 held 表按占比加权，压成「这个和弦在语料里占多少时间」。
  // 不除以首数 —— 十五秒的前奏与三分钟的副歌不该同权，而 melos 给的 seconds 已经是时长。
  const 和弦秒 = new Map();
  const 和弦首 = new Map();
  for (const r of 成) {
    for (const h of r.chords?.held ?? []) {
      和弦秒.set(h.chord, (和弦秒.get(h.chord) ?? 0) + (h.seconds ?? 0));
      和弦首.set(h.chord, (和弦首.get(h.chord) ?? 0) + 1);
    }
  }
  const 和弦词汇 = [...和弦秒.entries()]
    .map(([和弦, 秒]) => ({ 和弦, 秒: Math.round(秒), 出现在: 和弦首.get(和弦) ?? 0 }))
    .sort((a, b) => b.秒 - a.秒)
    .slice(0, 16);

  // 循环：每首最常见的四和弦循环各记一条。语料里重复出现的那个循环就是这一批的语汇。
  const 循环 = 成
    .map((r) => {
      const 四 = r.chords?.cycles?.length4?.[0] ?? r.chords?.cycles?.length3?.[0];
      return 四 ? { 曲: path.basename(r.file), 循环: 四.cycle, 次: 四.times } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.次 - a.次);

  return {
    曲数: 结果.length,
    成: 成.length,
    失败: 失败.map((r) => ({ 曲: path.basename(r.file), 原因: r.error })),
    调式,
    根音,
    拍号,
    速度: 速度.length
      ? {
          中位: 中位数(速度),
          最低: Math.min(...速度),
          最高: Math.max(...速度),
          分布: 计数(速度.map((v) => Math.round(v / 10) * 10), (v) => v),
        }
      : null,
    时长秒: 时长.length ? { 中位: 中位数(时长), 最短: Math.min(...时长), 最长: Math.max(...时长) } : null,
    和弦词汇,
    最常循环: 循环.slice(0, 8),
    每首: 成.map((r) => {
      const { root, mode } = 拆调(r.key.answer);
      return {
        曲: path.basename(r.file),
        调: r.key.answer,
        根音: root,
        调式: mode,
        覆盖率: r.key.coverage,
        与色度交叉核对: r.key.crossCheck?.agrees ?? null,
        速度: r.tempo?.bpm ?? null,
        拍号: r.meter?.beatsPerBar ? r.meter.timeSignature : null,
        时长: r.signal?.durationSec ?? null,
        和弦数: r.chords?.held?.length ?? 0,
        最常见和弦: r.chords?.held?.[0]?.chord ?? null,
        段落边界: r.structure?.boundaries?.length ?? null,
      };
    }),
  };
}

function main() {
  const 参数 = 解析命令行(process.argv.slice(2));
  if (!参数.目录) 用法("要给一个音频目录。");
  if (!参数.melos) {
    用法("没有 melos 的位置。这个脚本不猜它 —— 拿一个默认值，换一台机器就是静默跑错目录的基准。");
  }

  const 目录 = path.resolve(参数.目录);
  if (!fs.existsSync(目录) || !fs.statSync(目录).isDirectory()) 用法(`这个目录不在：${目录}`);

  const cli = path.join(path.resolve(参数.melos), "cli", "melos.mjs");
  if (!fs.existsSync(cli)) {
    用法(`melos 的入口不在：${cli}\n给的是仓库根吗？入口应当在这个根下的 cli/melos.mjs。`);
  }

  const 输出 = 参数.out ? path.resolve(参数.out) : path.join(仓库根, "research", "fl-studio", "ear-reports", "melos");
  fs.mkdirSync(输出, { recursive: true });

  const 源 = 选源(目录);
  if (!源.length) {
    用法(`这个目录下没有 ${扩展优先级.join(" ")} 任何一种音频：${目录}`);
  }
  if (!参数.quiet) console.log(`${源.length} 首（目录里的其它格式按基名收掉了），交给 melos：`);

  const 汇总临时 = path.join(输出, ".corpus-run.json");
  const 跑 = spawnSync(process.execPath, [cli, ...源, "--op", "report", "--out", 汇总临时], {
    encoding: "utf8",
    stdio: 参数.quiet ? ["ignore", "inherit", "ignore"] : "inherit",
    windowsHide: true,
  });
  if (跑.error) {
    console.error(`melos 起不来：${跑.error.message}`);
    return 2;
  }
  if (!fs.existsSync(汇总临时)) {
    console.error(`melos 没有写出结果（退出码 ${跑.status}）。这一步不继续：拿不到 JSON 就没有可归纳的东西。`);
    return 1;
  }

  const 汇总 = JSON.parse(fs.readFileSync(汇总临时, "utf8"));
  fs.rmSync(汇总临时, { force: true });

  // 每首一份 sidecar，名字与 ear-reports/<曲名>.json 对齐，这样两边能按名字配对。
  for (const r of 汇总.results) {
    const 曲名 = path.basename(r.file, path.extname(r.file));
    fs.writeFileSync(path.join(输出, `${曲名}.melos.json`), JSON.stringify(r, null, 1) + "\n");
  }

  const 画像 = 归纳(汇总.results);
  画像.工具 = { melosOp: 汇总.op, melosMs: 汇总.ms, melos版本: 汇总.version, 分析于: 汇总.startedAt };
  fs.writeFileSync(path.join(输出, "corpus.json"), JSON.stringify(画像, null, 1) + "\n");

  // 印出来给跑的人看。数出来的东西要先能被人扫一眼，才谈得上被别的东西用。
  const 印 = (...行) => console.log(...行);
  印(`曲 ${画像.曲数} 首：${画像.成} 成，${画像.失败.length} 失败。melos 花了 ${汇总.ms} ms。`);
  if (画像.失败.length) for (const f of 画像.失败) 印(`  失败 ${f.曲}：${f.原因}`);
  印("");
  if (画像.调式.length) 印(`调式 ${画像.调式.map((x) => `${x.值} ${x.次数}`).join("  ")}`);
  if (画像.根音.length) 印(`主音 ${画像.根音.map((x) => `${x.值} ${x.次数}`).join("  ")}`);
  if (画像.拍号.length) 印(`拍号 ${画像.拍号.map((x) => `${x.值} ${x.次数}`).join("  ")}`);
  if (画像.速度) {
    印(`速度 中位 ${画像.速度.中位} BPM（${画像.速度.最低} 到 ${画像.速度.最高}）`);
    印(`     ${画像.速度.分布.map((x) => `${x.值} ${x.次数}`).join("  ")}`);
  }
  if (画像.时长秒) 印(`时长 中位 ${画像.时长秒.中位} s（${画像.时长秒.最短} 到 ${画像.时长秒.最长}）`);
  印("");
  印("和弦词汇（秒，是这批曲子里这个和弦累计在响的时间）：");
  for (const c of 画像.和弦词汇.slice(0, 8)) 印(`  ${c.和弦.padEnd(10)} ${String(c.秒).padStart(6)} s  出现在 ${c.出现在} 首`);
  印("");
  印("最常循环：");
  for (const c of 画像.最常循环.slice(0, 5)) 印(`  ${c.循环.padEnd(28)} x${c.次}  ${c.曲}`);
  印("");
  印(`写好 ${输出}`);
  印("  <曲名>.melos.json 每首一份");
  印("  corpus.json       这一批的画像");
  return 画像.成 === 0 ? 1 : 0;
}

process.exitCode = main();
