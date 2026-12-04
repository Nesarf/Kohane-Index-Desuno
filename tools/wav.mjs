// wav: the one RIFF reader the measuring tools share.
//
// ear-analyze and band-corr both need to open a render and pull interleaved frames out of it. When
// this lived in ear-analyze only, a second copy was already on its way into the next tool - the same
// shape spectrum.mjs was created to stop. The formats listed here are the ones this repository
// actually writes: signed 16- and 24-bit PCM and 32-bit float. Anything else throws by name rather
// than returning a silent zero, because a meter that reads a wrong format as silence is worse than
// no meter.

import fs from "node:fs";

export function readWav(file) {
  const b = fs.readFileSync(file);
  if (b.length < 44 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`${file}: not a RIFF/WAVE file`);
  }
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= b.length) {
    const id = b.toString("ascii", pos, pos + 4);
    const size = b.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") {
      fmt = {
        format: b.readUInt16LE(body),
        channels: b.readUInt16LE(body + 2),
        sampleRate: b.readUInt32LE(body + 4),
        bits: b.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      data = { start: body, size: Math.min(size, b.length - body) };
      break;
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error(`${file}: missing fmt or data chunk`);
  return { ...fmt, buf: b, dataStart: data.start, dataSize: data.size };
}

// One interleaved frame as a number in -1..1. Takes a raw index, not a frame index: with two
// channels, frame n lives at 2n and 2n+1. Callers that want frames use frameCount / frameAt below.
export function sampler(w) {
  const { format, bits, buf, dataStart } = w;
  if (format === 1 && bits === 16) {
    return (i) => {
      const o = dataStart + i * 2;
      return buf.readInt16LE(o) / 32768;
    };
  }
  if (format === 1 && bits === 24) {
    return (i) => {
      const o = dataStart + i * 3;
      let v = buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16);
      if (v & 0x800000) v -= 0x1000000;
      return v / 8388608;
    };
  }
  if (format === 3 && bits === 32) {
    return (i) => {
      const o = dataStart + i * 4;
      return buf.readFloatLE(o);
    };
  }
  throw new Error(`unsupported wav: format ${format}, ${bits} bits`);
}

// How many frames the data chunk holds, counting interleaved channels as one frame.
export function frameCount(w) {
  return Math.floor(w.dataSize / (w.bits / 8) / w.channels);
}

// A stereo reader over a buffer of totalFrames. Returns { left, right }, each a Float32Array.
// A mono file is placed at the centre of both channels, which is what a mono render means.
export function stereoChannels(w, totalFrames) {
  const get = sampler(w);
  const ch = w.channels;
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);
  if (ch === 1) {
    for (let i = 0; i < totalFrames; i++) {
      const v = get(i);
      left[i] = v;
      right[i] = v;
    }
    return { left, right };
  }
  for (let i = 0; i < totalFrames; i++) {
    left[i] = get(i * ch);
    right[i] = get(i * ch + 1);
  }
  return { left, right };
}
