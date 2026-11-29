#!/usr/bin/env node
// 把 .kbb 变成 synth 能吃的样本表 —— 容器层与合成层之间那一层胶。
//
// synth.mjs 只认「已解码的 PCM 加上 rootKey / loop 点」，它不读容器（capability 里 read 仍是 none）。
// kbb 里存的正好是这三样东西的出处：zones 给 rootKey 与 loop 点，samples 给 PCM（base64 的 kba）。
// 这个模块就把两者接起来，且只接一次 —— 一个样本可能被几十个 zone 共用，PCM 只解一遍，共享引用。
//
// 两件事值得说清：
//   一、voice 以 zone 为单位。一个音色有几十个 zone，各覆盖一段键盘、各有自己的 rootKey；
//       合成器按「哪个音符用哪条样本」来播，所以可用单位是 zone，不是 sample。
//   二、pick() 是按音高选 zone。多个 zone 同时命中时取键窗最窄的那个 —— 采样器都是这个优先级，
//       否则宽窗会把专为某个音高准备的样本盖掉。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const DECODERS = path.join(ROOT, "kohane-index-desuno", "deps", "decoders");
const KBB = pathToFileURL(path.join(DECODERS, "kbb.mjs")).href;
const KBA = pathToFileURL(path.join(DECODERS, "kba.mjs")).href;

const { readKbb } = await import(KBB);
const { decodeKba } = await import(KBA);

const int16ToFloat = (pcm) => {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
  return out;
};

/**
 * 打开一个 .kbb，交回 { voices, order, pick, summary }。
 *
 * voices: 名字 → { pcm, rootKey, sampleRate, loopStart, loopEnd, loKey, hiKey, preset }
 * order:  名字的声明顺序，便于按原样遍历
 * pick:   (pitch) => 名字 | null，键窗最窄者优先
 */
export function voicesFromKbb(kbbPath) {
  const doc = readKbb(fs.readFileSync(kbbPath));

  // 每个唯一样本只解码一次。键用 samples 的下标：名字会重（不同音色里常出现同名采样），
  // 而下标是这份文档里唯一的定位。
  const decoded = new Map();
  for (let si = 0; si < doc.samples.length; si++) {
    const s = doc.samples[si];
    const box = decodeKba(Buffer.from(s.kba, "base64"));
    if (box.channels !== 1) throw new Error(`sample "${s.name}" is ${box.channels}-channel; the synth takes mono`);
    decoded.set(si, { pcm: int16ToFloat(box.pcm), sampleRate: Number(s.rate) || doc.sampleRate || 44100, frames: box.frames });
  }

  // zone 上的 sample 是**原 sf2 的采样索引**，去重之后 samples[] 的下标与它并不相等 ——
  // 两者要靠 refs 对上，容器在去重时把每一份被引用的原索引都记进了 refs。
  // 少了这一步，每个 zone 都会查不到自己的 PCM（实测 Celesta 的 38 个 zone 全落空）。
  const byOriginal = new Map();
  for (let si = 0; si < doc.samples.length; si++) {
    for (const r of doc.samples[si].refs || []) byOriginal.set(r, si);
  }

  const voices = new Map();
  const order = [];
  let zones = 0;
  let dropped = 0;
  for (const p of doc.presets) {
    for (const z of p.zones || []) {
      zones++;
      const si = byOriginal.get(z.sample);
      const src = si === undefined ? null : decoded.get(si);
      if (!src) { dropped++; continue; }
      // voice 名用预置与乐器：两者在 sf2 里都是有意义的名字，而采样名常常只是序号。
      let name = `${p.name}/${z.instrument || `sample ${z.sample}`}`;
      if (voices.has(name)) {
        let n = 2;
        while (voices.has(`${name}#${n}`)) n++;
        name = `${name}#${n}`;
      }
      voices.set(name, {
        pcm: src.pcm,
        rootKey: Number(z.rootKey) || 60,
        sampleRate: src.sampleRate,
        loopStart: Math.max(0, Math.floor(Number(z.loopStart) || 0)),
        loopEnd: Math.max(0, Math.floor(Number(z.loopEnd) || 0)),
        loKey: Number.isInteger(z.loKey) ? z.loKey : 0,
        hiKey: Number.isInteger(z.hiKey) ? z.hiKey : 127,
        preset: p.name,
      });
      order.push(name);
    }
  }

  // 键窗最窄者优先：专为某个音高准备的样本不该被一条宽窗盖掉。
  const width = new Map(order.map((n) => [n, voices.get(n).hiKey - voices.get(n).loKey]));
  const pick = (pitch) => {
    let best = null;
    for (const n of order) {
      const v = voices.get(n);
      if (pitch < v.loKey || pitch > v.hiKey) continue;
      if (best === null || width.get(n) < width.get(best)) best = n;
    }
    return best;
  };

  return {
    voices,
    order,
    pick,
    summary: {
      presets: doc.presets.length,
      zones,
      voices: voices.size,
      dropped,
      pcmFrames: [...decoded.values()].reduce((n, d) => n + d.frames, 0),
      tier: doc.tier,
      name: doc.name,
    },
  };
}

// 直接跑时给一份清单：一个 kbb 里有多少 zone、多少条独立 PCM、键窗覆盖到哪儿。
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const 目标 = process.argv[2];
  if (!目标) {
    console.error("用法：node tools/kbb-voice.mjs <file.kbb>");
    process.exit(2);
  }
  const bank = voicesFromKbb(目标);
  const s = bank.summary;
  console.log(`名字      ${s.name}`);
  console.log(`层        ${s.tier}`);
  console.log(`预置      ${s.presets}`);
  console.log(`zone      ${s.zones}（可用 voice ${s.voices}，落空 ${s.dropped}）`);
  console.log(`PCM 帧    ${s.pcmFrames}`);
  const 低 = Math.min(...bank.order.map((n) => bank.voices.get(n).loKey));
  const 高 = Math.max(...bank.order.map((n) => bank.voices.get(n).hiKey));
  console.log(`键窗      ${低} 到 ${高}`);
  console.log("");
  console.log("前十个 voice：");
  for (const n of bank.order.slice(0, 10)) {
    const v = bank.voices.get(n);
    console.log(
      `  ${n.padEnd(34)} keys ${String(v.loKey).padStart(3)}-${String(v.hiKey).padStart(3)}` +
        `  root ${String(v.rootKey).padStart(3)}  loop ${String(v.loopStart).padStart(7)}-${String(v.loopEnd).padStart(7)}` +
        `  ${v.pcm.length} 帧 @ ${v.sampleRate}`
    );
  }
  console.log("");
  const 采样音高们 = [48, 55, 60, 67, 72, 79];
  for (const p of 采样音高们) {
    const n = bank.pick(p);
    console.log(`  pick(${String(p).padStart(3)}) → ${n === null ? "(无)" : n}`);
  }
}
