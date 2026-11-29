// Carry a piece of music inside a Windows program's own file.
//
//   node tools/carrier.mjs inspect <program.exe>
//   node tools/carrier.mjs embed   <program.exe> <music.wav> <out.exe> [--name text] [--keep-signature]
//   node tools/carrier.mjs extract <program.exe> <out.wav>
//   node tools/carrier.mjs strip   <program.exe> <out.exe>
//
// The payload goes after the last section, which the loader never reads, so the program's own code
// and data are untouched. What does change is the signature: Authenticode hashes the bytes after the
// certificate table, so a payload makes it unverifiable. embed strips the signature by default,
// because a signature that cannot verify is a false claim rather than a feature.

import fs from "node:fs";
import path from "node:path";
import { embed, extract, inspect, longestZeroRun, stripSignature } from "../kohane-index-desuno/deps/decoders/pe-carrier.mjs";

const [, , cmd, ...rest] = process.argv;
const flags = new Set(rest.filter((a) => a.startsWith("--")));
const args = rest.filter((a) => !a.startsWith("--"));
const nameFlag = (() => {
  const i = rest.indexOf("--name");
  return i >= 0 && rest[i + 1] ? rest[i + 1] : undefined;
})();

function human(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function report(pe) {
  const info = inspect(pe);
  const room = longestZeroRun(pe);
  return {
    bytes: pe.length,
    format: info.pe32plus ? "PE32+" : "PE32",
    machine: `0x${info.machine.toString(16)}`,
    sections: info.sections.map((s) => ({ name: s.name, raw: s.rawSize, virtual: s.vsize })),
    imageSlack: info.imageSlack,
    longestZeroRun: room,
    virtualRoom: info.virtualRoom,
    signature: info.certTable ? { offset: info.certTable.offset, size: info.certTable.size, atTail: info.certTable.offset + info.certTable.size === pe.length } : null,
    overlay: info.overlayBytes,
  };
}

if (cmd === "inspect") {
  const [target] = args;
  if (!target) throw new Error("inspect needs a program path");
  console.log(JSON.stringify(report(fs.readFileSync(target)), null, 2));
} else if (cmd === "strip") {
  const [target, out] = args;
  if (!target || !out) throw new Error("strip needs <program.exe> <out.exe>");
  const r = stripSignature(fs.readFileSync(target));
  fs.writeFileSync(out, r.buf);
  console.log(JSON.stringify({ out, bytes: r.buf.length, removed: r.removed, trimmed: r.trimmed }));
} else if (cmd === "embed") {
  const [target, music, out] = args;
  if (!target || !music || !out) throw new Error("embed needs <program.exe> <music.wav> <out.exe>");
  const pe = fs.readFileSync(target);
  const payload = fs.readFileSync(music);
  const info = inspect(pe);
  let carrier = pe;
  let stripped = null;
  if (info.certTable && !flags.has("--keep-signature")) {
    const s = stripSignature(pe);
    carrier = s.buf;
    stripped = { removed: s.removed, trimmed: s.trimmed };
  }
  const kind = path.extname(music).toLowerCase() === ".kba" ? "kba" : "wav";
  const r = embed(carrier, payload, { name: nameFlag ?? path.basename(music, path.extname(music)), kind });
  fs.writeFileSync(out, r.buf);
  const check = extract(r.buf);
  console.log(JSON.stringify({
    out,
    carrierBytes: pe.length,
    outputBytes: r.buf.length,
    payloadBytes: r.payloadBytes,
    payloadSha256: r.sha256,
    blockBytes: r.blockBytes,
    signature: stripped ? `stripped ${stripped.removed} bytes` : info.certTable ? "kept (it will not verify)" : "none to strip",
    name: check.name,
    kind: check.kind,
    readBackMatches: check.sha256 === r.sha256,
    headroom: `the payload is ${(payload.length / Math.max(1, longestZeroRun(pe).len)).toFixed(0)}x the largest unused run inside the image, so it is carried as an appended block rather than hidden in slack`,
  }, null, 2));
} else if (cmd === "extract") {
  const [target, out] = args;
  if (!target) throw new Error("extract needs <program.exe> [out.wav]");
  const r = extract(fs.readFileSync(target));
  if (out) fs.writeFileSync(out, r.payload);
  console.log(JSON.stringify({ name: r.name, kind: r.kind, bytes: r.payload.length, sha256: r.sha256, blockStart: r.blockStart, written: out ? path.resolve(out) : null }));
} else {
  console.error(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(0, 9).join("\n"));
  process.exit(2);
}
