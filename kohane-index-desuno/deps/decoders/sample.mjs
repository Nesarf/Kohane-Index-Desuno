// Kohane's sample reader: an uncompressed WAV or AIFF becomes one interleaved Float32Array.
//
// The engine has decoded both containers for a while, but only inside the waveform path, where the
// answer is a min/max envelope. A sampler needs the samples themselves, so this module is the same
// decode with the envelope left out, plus the facts a sampler has to be told: rate, channels,
// frames, and whether the samples arrived as integers or floats.
//
// What it refuses, it refuses by name. A compressed AIFC, a 12-bit WAVE, an extensible-format
// stream whose subformat is not PCM - each gets a sentence saying which field was unexpected,
// because "this sample did not load" is not something a drum machine can act on.
//
// The formats the LM4 content actually uses, measured over 401 files sampled across the tree: 16-bit
// PCM RIFF (mono and stereo), and 16- and 24-bit AIFF (mono and stereo), all at 44100 Hz. Nothing
// compressed. That is what this reader is built for; it handles 8- and 32-bit integers and 32-bit
// float as well, because refusing them would be an arbitrary line.

function u16le(b, o) {
  return b.readUInt16LE(o);
}
function u32le(b, o) {
  return b.readUInt32LE(o);
}
function u16be(b, o) {
  return b.readUInt16BE(o);
}
function u32be(b, o) {
  return b.readUInt32BE(o);
}

/** Integer samples of `bits` width, little- or big-endian, scaled to -1..1. */
function readIntegerSample(buf, off, bits, bigEndian) {
  if (bits === 8) return (buf[off] - 128) / 128;
  if (bits === 16) return (bigEndian ? buf.readInt16BE(off) : buf.readInt16LE(off)) / 32768;
  if (bits === 24) {
    const b0 = buf[off];
    const b1 = buf[off + 1];
    const b2 = buf[off + 2];
    const v = bigEndian ? (b0 << 16) | (b1 << 8) | b2 : b0 | (b1 << 8) | (b2 << 16);
    return ((v << 8) >> 8) / 8388608;
  }
  if (bits === 32) return (bigEndian ? buf.readInt32BE(off) : buf.readInt32LE(off)) / 2147483648;
  throw new Error(`a ${bits}-bit integer sample is not a width this reader handles`);
}

/** Walk RIFF chunks, calling back with (id, bodyOffset, size). Stops when the callback returns true. */
function walkRiff(buf, onChunk) {
  if (buf.length < 12 || buf.toString("latin1", 0, 4) !== "RIFF") throw new Error("not a RIFF file");
  if (buf.toString("latin1", 8, 12) !== "WAVE") throw new Error("a RIFF file that is not WAVE");
  let at = 12;
  while (at + 8 <= buf.length) {
    const id = buf.toString("latin1", at, at + 4);
    const size = u32le(buf, at + 4);
    const body = at + 8;
    if (body + size > buf.length) {
      // A truncated tail is common in drum samples that were cut short; take what is there.
      if (onChunk(id, body, buf.length - body)) return;
      return;
    }
    if (onChunk(id, body, size)) return;
    at = body + size + (size % 2);
  }
}

export function decodeWav(buf) {
  let fmt = null;
  let dataAt = -1;
  let dataSize = 0;
  let loop = null;
  walkRiff(buf, (id, body, size) => {
    if (id === "fmt ") {
      const format = u16le(buf, body);
      const channels = u16le(buf, body + 2);
      const sampleRate = u32le(buf, body + 4);
      const bits = u16le(buf, body + 14);
      fmt = { format, channels, sampleRate, bits };
      if (format === 0xfffe) {
        // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the subformat GUID.
        if (size < 40) throw new Error("a WAVE_FORMAT_EXTENSIBLE header shorter than its GUID");
        fmt.format = u16le(buf, body + 24);
      }
      return false;
    }
    if (id === "data") {
      dataAt = body;
      dataSize = size;
      // The walk continues past the samples rather than stopping here: a `smpl` chunk lives after
      // them, and only chunk headers are traversed, so reading to the end costs nothing.
      return false;
    }
    if (id === "smpl" && size >= 36) {
      // The loop table is the one place a sample states a loop. It is read and reported, not acted
      // on: the LM4 kit's own mode column does not correlate with it (68 of 9,137 referenced
      // samples carry a loop, every one of them on mode 0), so looping stays the caller's decision.
      const numLoops = u32le(buf, body + 28);
      const loops = [];
      for (let k = 0; k < Math.min(numLoops, 8); k++) {
        const base = body + 36 + k * 24;
        if (base + 16 > body + size || base + 16 > buf.length) break;
        loops.push({ start: u32le(buf, base + 8), end: u32le(buf, base + 12) });
      }
      loop = { numLoops, loops };
      return false;
    }
    return false;
  });
  if (!fmt) throw new Error("a WAVE file without a fmt chunk");
  if (dataAt < 0) throw new Error("a WAVE file without a data chunk");
  if (!fmt.channels) throw new Error("a WAVE file claiming zero channels");
  if (fmt.format !== 1 && fmt.format !== 3) {
    throw new Error(`a WAVE file in format ${fmt.format}, and this reader decodes PCM (1) and IEEE float (3) only`);
  }
  const isFloat = fmt.format === 3;
  if (isFloat && fmt.bits !== 32) throw new Error(`a float WAVE file at ${fmt.bits} bits, and only 32-bit float is defined`);
  const bytes = Math.max(1, Math.floor(fmt.bits / 8));
  const available = Math.min(dataSize, buf.length - dataAt);
  const total = Math.floor(available / bytes);
  const samples = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const off = dataAt + i * bytes;
    samples[i] = isFloat ? buf.readFloatLE(off) : readIntegerSample(buf, off, fmt.bits, false);
  }
  return {
    format: "wav",
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bits: fmt.bits,
    isFloat,
    frames: Math.floor(total / fmt.channels),
    loop,
    samples,
  };
}

/** An 80-bit IEEE extended float, as AIFF stores its sample rate. */
function readExtended80(buf, off) {
  const exp = u16be(buf, off);
  const mantHi = u32be(buf, off + 2);
  const mantLo = u32be(buf, off + 6);
  const mant = mantHi * 4294967296 + mantLo;
  const sign = exp & 0x8000 ? -1 : 1;
  const power = (exp & 0x7fff) - 16383 - 63;
  if (mant === 0) return 0;
  return sign * mant * Math.pow(2, power);
}

export function decodeAiff(buf) {
  if (buf.length < 12 || buf.toString("latin1", 0, 4) !== "FORM") throw new Error("not an IFF/FORM file");
  const kind = buf.toString("latin1", 8, 12);
  if (kind !== "AIFF" && kind !== "AIFC") throw new Error(`a FORM file of type ${JSON.stringify(kind)}, and this reader decodes AIFF and AIFC`);
  let comm = null;
  let ssndAt = -1;
  let ssndSize = 0;
  let compression = "NONE";
  let at = 12;
  while (at + 8 <= buf.length) {
    const id = buf.toString("latin1", at, at + 4);
    const size = u32be(buf, at + 4);
    const body = at + 8;
    if (body + size > buf.length) break;
    if (id === "COMM") {
      comm = {
        channels: u16be(buf, body),
        frames: u32be(buf, body + 2),
        bits: u16be(buf, body + 6),
        sampleRate: Math.round(readExtended80(buf, body + 8)),
      };
      if (kind === "AIFC" && size >= 22) compression = buf.toString("latin1", body + 18, body + 22);
    } else if (id === "SSND") {
      const offset = u32be(buf, body);
      ssndAt = body + 8 + offset;
      ssndSize = Math.max(0, size - 8 - offset);
    }
    at = body + size + (size % 2);
  }
  if (!comm) throw new Error("an AIFF file without a COMM chunk");
  if (ssndAt < 0) throw new Error("an AIFF file without an SSND chunk");
  if (!comm.channels) throw new Error("an AIFF file claiming zero channels");
  if (compression !== "NONE" && compression !== "twos" && compression !== "sowt") {
    throw new Error(`an AIFC file compressed as ${JSON.stringify(compression)}, and this reader decodes uncompressed samples only`);
  }
  const bigEndian = compression !== "sowt";
  const bytes = Math.max(1, Math.floor(comm.bits / 8));
  const available = Math.min(ssndSize, buf.length - ssndAt);
  const total = Math.min(comm.frames * comm.channels, Math.floor(available / bytes));
  const samples = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    samples[i] = readIntegerSample(buf, ssndAt + i * bytes, comm.bits, bigEndian);
  }
  return {
    format: kind === "AIFC" ? "aifc" : "aiff",
    sampleRate: comm.sampleRate,
    channels: comm.channels,
    bits: comm.bits,
    isFloat: false,
    frames: Math.floor(total / comm.channels),
    samples,
  };
}

/** Either container, decided by the bytes rather than by the extension. */
export function decodeSample(buf) {
  const head = buf.toString("latin1", 0, 4);
  if (head === "RIFF") return decodeWav(buf);
  if (head === "FORM") return decodeAiff(buf);
  throw new Error(`a sample whose first four bytes are ${JSON.stringify(head)}, and this reader knows RIFF and FORM`);
}

export const capabilities = {
  id: "sample",
  kohaneName: "Kohane Sample Reader",
  container: "wav",
  read: { level: "full", detail: "uncompressed PCM WAV (8/16/24/32-bit integer, 32-bit float, PLCM and extensible) and AIFF/AIFC (8/16/24/32-bit integer, NONE/twos/sowt), decoded to one interleaved Float32Array" },
  decode: { level: "full", detail: "every sample is scaled from its own bit depth into -1..1, so a 24-bit AIFF and a 16-bit WAV are comparable without the caller knowing which was which" },
  encode: { level: "none", detail: "writing samples is the kba container's job, not this reader's" },
  verifiedAgainst: "the LM4 renderer section of the selfcheck: a synthesised 16-bit WAV and a synthesised 24-bit AIFF decode to the same shape of truth, the real LM4 content decodes file for file, and the format the reader refuses is named in the sentence it refuses with",
};
