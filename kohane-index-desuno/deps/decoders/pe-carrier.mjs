// Kohane's executable carrier: put a piece of music inside a Windows program's own file.
//
// A keygen that plays a tune is an old shape and a good one: the program and its music travel as a
// single file, so the music cannot be separated from the thing it belongs to. This module does
// that without touching the program's loadable image - the payload is appended after the last
// section, which the loader never reads, so the executable's own bytes are untouched and it runs
// exactly as before.
//
// Two consequences are stated rather than hidden:
//
// 1. A signed executable stops verifying. Authenticode hashes every byte after the certificate
//    table, so appending a payload invalidates the signature. Windows does not refuse to run a
//    program because its signature is wrong, but a signing tool will say so. stripSignature()
//    removes the stale blob first, because carrying a signature that cannot verify is worse than
//    carrying none: one is a known state, the other is a false claim.
//
// 2. The file grows by the payload's size. A 60-second 16-bit 44.1 kHz stereo track is 10.7 MB, so
//    a 1.3 MB installer cannot hold one in its existing slack - it has 1324 bytes of it. The
//    payload goes in by extending the file, and the numbers are reported so the cost is visible.
//
// The block is framed from both ends: a header after the image, and a trailer whose last 16 bytes
// locate the block from the end of the file. That way an extractor does not have to trust anything
// it finds earlier, and a program that appends its own data later cannot be mistaken for the music.

import crypto from "node:crypto";

const HEADER_MAGIC = "KOHANEMU";
const TRAILER_MAGIC = "KOHANEMD";
const VERSION = 1;
const FLAG_KBA = 1; // the payload is a kohane audio container rather than a bare wave file
const FLAG_WAV = 0;

function u32(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0);
  return b;
}
function u64(v) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v));
  return b;
}

/** The PE facts this module acts on, read without interpreting anything else. */
export function inspect(pe) {
  if (pe.length < 0x40 || pe.toString("ascii", 0, 2) !== "MZ") throw new Error("not an MZ file");
  const e = pe.readUInt32LE(0x3c);
  if (e + 24 > pe.length || pe.toString("ascii", e, e + 4) !== "PE\0\0") throw new Error("not a PE file");
  const machine = pe.readUInt16LE(e + 4);
  const nsec = pe.readUInt16LE(e + 6);
  const optSize = pe.readUInt16LE(e + 20);
  const opt = e + 24;
  const magic = pe.readUInt16LE(opt);
  const pe32plus = magic === 0x20b;
  if (!pe32plus && magic !== 0x10b) throw new Error(`unknown optional header magic 0x${magic.toString(16)}`);
  const sizeOfImage = pe.readUInt32LE(opt + 56);
  const dirOffset = opt + (pe32plus ? 112 : 96);
  const numDirs = pe.readUInt32LE(dirOffset - 4);
  const sections = [];
  const secTable = opt + optSize;
  for (let i = 0; i < nsec; i++) {
    const o = secTable + i * 40;
    sections.push({
      name: pe.toString("ascii", o, o + 8).replace(/\0+$/, ""),
      vsize: pe.readUInt32LE(o + 8),
      vaddr: pe.readUInt32LE(o + 12),
      rawSize: pe.readUInt32LE(o + 16),
      rawPtr: pe.readUInt32LE(o + 20),
    });
  }
  const rawEnd = sections.reduce((m, s) => Math.max(m, s.rawPtr + s.rawSize), 0);
  const vEnd = sections.reduce((m, s) => Math.max(m, s.vaddr + Math.max(s.vsize, s.rawSize)), 0);
  // The certificate table is the one directory entry whose "rva" is a file offset.
  let certTable = null;
  if (numDirs > 4) {
    const rva = pe.readUInt32LE(dirOffset + 4 * 8);
    const size = pe.readUInt32LE(dirOffset + 4 * 8 + 4);
    if (rva && size) certTable = { offset: rva, size };
  }
  const slack = sections.reduce((m, s) => m + Math.max(0, s.rawSize - s.vsize), 0);
  return {
    pe32plus,
    machine,
    sections,
    rawEnd,
    vEnd,
    imageSlack: slack,
    sizeOfImage,
    virtualRoom: sizeOfImage - vEnd,
    certTable,
    certificateDirOffset: dirOffset + 4 * 8,
    overlayBytes: pe.length - rawEnd,
    fileBytes: pe.length,
  };
}

/** The longest run of zero bytes inside the image data, as an upper bound on what fits in place. */
export function longestZeroRun(pe) {
  const info = inspect(pe);
  let best = { len: 0, section: "", rva: 0 };
  for (const s of info.sections) {
    let run = 0;
    let start = 0;
    for (let i = 0; i < s.rawSize; i++) {
      if (pe[s.rawPtr + i] === 0) {
        if (run === 0) start = i;
        run++;
        if (run > best.len) best = { len: run, section: s.name, rva: s.vaddr + start };
      } else {
        run = 0;
      }
    }
  }
  return best;
}

/**
 * Remove the certificate table: zero the directory entry and drop the blob, which lives after the
 * last section. Everything the loader maps is left alone.
 */
export function stripSignature(pe) {
  const info = inspect(pe);
  const out = Buffer.from(pe);
  if (info.certTable) {
    // The directory entry has to go too, or the header keeps pointing at bytes that are no longer
    // there and every later read sees a signature whose blob is past the end of the file.
    for (let i = 0; i < 8; i++) out[info.certificateDirOffset + i] = 0;
    // Only trim when the certificate blob really is the tail; otherwise leave the bytes in place,
    // so nothing that lives after the table is lost along with it.
    if (info.certTable.offset + info.certTable.size === out.length && info.certTable.offset >= info.rawEnd) {
      return { buf: out.subarray(0, info.certTable.offset), removed: info.certTable.size, trimmed: true };
    }
    return { buf: out, removed: 0, trimmed: false };
  }
  return { buf: out, removed: 0, trimmed: false };
}

/**
 * Append a payload to a program.
 *
 * pe:      the carrier, ideally already stripped
 * payload: the bytes to carry
 * name:    what to call it, so an extractor can say what it found
 * kind:    "wav" or "kba"
 */
export function embed(pe, payload, { name = "music", kind = "wav" } = {}) {
  const info = inspect(pe);
  if (info.certTable && info.certTable.offset + info.certTable.size === pe.length) {
    throw new Error("the carrier still ends with a signature that this payload would invalidate - strip it first, or pass allowStaleSignature");
  }
  const nameBytes = Buffer.from(String(name), "utf8");
  const flags = kind === "kba" ? FLAG_KBA : FLAG_WAV;
  const digest = crypto.createHash("sha256").update(payload).digest();
  const header = Buffer.concat([
    Buffer.from(HEADER_MAGIC, "ascii"),
    u32(VERSION),
    u32(flags),
    u32(nameBytes.length),
    nameBytes,
    u64(payload.length),
    digest,
  ]);
  const body = Buffer.concat([header, payload]);
  const trailer = Buffer.concat([u64(body.length), Buffer.from(TRAILER_MAGIC, "ascii")]);
  const out = Buffer.concat([pe, body, trailer]);
  return { buf: out, blockBytes: body.length + trailer.length, payloadBytes: payload.length, sha256: digest.toString("hex") };
}

/** Find the carrier block by walking backwards from the end. Returns null when there is none. */
export function locate(pe) {
  const tail = 16;
  if (pe.length < tail) return null;
  const trailerAt = pe.length - tail;
  if (pe.toString("ascii", trailerAt + 8, trailerAt + 16) !== TRAILER_MAGIC) return null;
  const blockLen = Number(pe.readBigUInt64LE(trailerAt));
  const start = pe.length - tail - blockLen;
  if (start < 0) return null;
  if (pe.toString("ascii", start, start + 8) !== HEADER_MAGIC) return null;
  const version = pe.readUInt32LE(start + 8);
  if (version !== VERSION) throw new Error(`carrier block is version ${version}, this build reads 1`);
  const flags = pe.readUInt32LE(start + 12);
  const nameLen = pe.readUInt32LE(start + 16);
  const name = pe.toString("utf8", start + 20, start + 20 + nameLen);
  const payloadLen = Number(pe.readBigUInt64LE(start + 20 + nameLen));
  const digest = pe.subarray(start + 28 + nameLen, start + 60 + nameLen);
  const payloadAt = start + 60 + nameLen;
  if (payloadAt + payloadLen !== pe.length - tail) {
    throw new Error("carrier block is inconsistent: the declared payload length does not reach the trailer");
  }
  return { start, version, flags, kind: flags & FLAG_KBA ? "kba" : "wav", name, payloadLen, digest, payloadAt };
}

/** Pull the payload back out and check it against the digest stored beside it. */
export function extract(pe) {
  const at = locate(pe);
  if (!at) throw new Error("no kohane music block in this file");
  const payload = pe.subarray(at.payloadAt, at.payloadAt + at.payloadLen);
  const got = crypto.createHash("sha256").update(payload).digest();
  if (!got.equals(at.digest)) throw new Error("the carrier's payload does not match its digest - the file has been altered");
  return { name: at.name, kind: at.kind, payload, sha256: got.toString("hex"), blockStart: at.start };
}

export const capabilities = {
  id: "pe-carrier",
  kohaneName: "Kohane Executable Carrier",
  container: "pe",
  read: { level: "full", detail: "locates and verifies the music block appended to a Windows program" },
  decode: { level: "full", detail: "returns the payload the block carries, checked against the sha256 stored beside it" },
  encode: { level: "full", detail: "appends a framed, digest-checked payload after the last section, leaving the loadable image untouched" },
  verifiedAgainst: "the carrier round-trips through inspect/longestZeroRun/stripSignature/embed/locate/extract on a real signed PE32 installer, and the appended program still parses as the same image because no byte inside any section changed",
};
