// Kohane's single-instrument container (.kbi): one patch, kohane's own words.
//
// The design (research/notes/2026-10-15-kpb-design.md) replaces a single .fxp preset or one
// SoundFont preset with a .kbi. What a patch IS - a name, a role in kohane's own vocabulary, and
// the parameters - is carried here; WHOSE patch it was is not, because a delivered kohane file
// carries no third-party product names. The parameter body is kept byte-faithful for now (the
// semantic mapping is per-plugin reverse-engineering work), with a recipe field reserved for the
// day the parameters are understood well enough to be written as a kohane synthesis recipe.
//
// Three preset file shapes convert in: the FL FPCh preset (CcnK envelope), the plain four-char
// plugin id plus binary body (the FabFilter .ffp shape), whose name comes from the file name, and
// the Apple .aupreset (an XML plist whose <data> is the parameter body in base64). The third one
// needs no macOS to read or to carry across; turning its bytes into named parameters would need
// the platform that wrote them, so it stays byte-faithful like the other two.
import fs from "node:fs";
import { parseFpch } from "./fxp.mjs";

export function writeKbi(instrument = {}) {
  const name = typeof instrument.name === "string" && instrument.name ? instrument.name : "untitled instrument";
  const role = typeof instrument.role === "string" && instrument.role ? instrument.role : "unknown";
  const body = {
    name,
    kind: instrument.kind === "bank" ? "bank" : "preset",
    role,
    source: typeof instrument.source === "string" && instrument.source ? instrument.source : "preset",
    // The four-character engine id and the 28-byte envelope header the preset arrived in. Both are
    // format facts rather than product names - the id is four characters of an engine's own word for
    // itself - and both are needed to write the preset back: the header carries bytes at 12..15 and
    // 20..27 whose meaning is not decoded, and a writer that rebuilt them from the four known facts
    // would be inventing the unknown ones.
    plugin: typeof instrument.plugin === "string" && instrument.plugin ? instrument.plugin : undefined,
    envelope: typeof instrument.envelope === "string" && instrument.envelope ? instrument.envelope : undefined,
    fileBytes: Number.isFinite(instrument.fileBytes) && instrument.fileBytes > 0 ? Math.round(instrument.fileBytes) : undefined,
    params: typeof instrument.params === "string" ? instrument.params : "",
    paramBytes: Number.isFinite(instrument.paramBytes) && instrument.paramBytes > 0 ? Math.round(instrument.paramBytes) : 0,
    recipe: instrument.recipe && typeof instrument.recipe === "object" ? instrument.recipe : undefined,
  };
  return Buffer.from(JSON.stringify({ format: "kohane-instrument", version: 1, ...body }), "utf8");
}

export function readKbi(buf) {
  let doc;
  try { doc = JSON.parse(Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf)); }
  catch { throw new Error("not a kohane instrument (the bytes are not the container's JSON envelope)"); }
  if (!doc || doc.format !== "kohane-instrument") throw new Error("not a kohane instrument (missing the kohane-instrument marker)");
  if (doc.version !== 1) throw new Error(`not a kohane instrument (unknown version ${JSON.stringify(doc.version)})`);
  if (typeof doc.name !== "string" || !doc.name) throw new Error("not a kohane instrument (no name)");
  if (typeof doc.params !== "string") throw new Error("not a kohane instrument (params is not a payload)");
  return {
    format: doc.format, version: doc.version,
    name: doc.name,
    kind: doc.kind === "bank" ? "bank" : "preset",
    role: typeof doc.role === "string" && doc.role ? doc.role : "unknown",
    source: typeof doc.source === "string" && doc.source ? doc.source : "preset",
    plugin: typeof doc.plugin === "string" && doc.plugin ? doc.plugin : "",
    envelope: typeof doc.envelope === "string" && doc.envelope ? doc.envelope : "",
    params: doc.params,
    paramBytes: Number.isFinite(doc.paramBytes) ? doc.paramBytes : 0,
    fileBytes: Number.isFinite(doc.fileBytes) && doc.fileBytes > 0 ? Math.round(doc.fileBytes) : 0,
    recipe: doc.recipe && typeof doc.recipe === "object" ? doc.recipe : undefined,
  };
}

/** Rebuild an FL preset from a .kbi: the envelope header it arrived with, its name, and its body.
 *
 *  This is the write-back half of the preset path, and it is deliberately narrow. Two things travel
 *  as they were found rather than being recomputed:
 *
 *    - the header, because `parseFpch` decodes four facts and leaves the rest alone - the bytes at
 *      12..15 and 20..27 are per-plugin bookkeeping - so a writer that reconstructed them would be
 *      inventing the unknown ones;
 *    - the size field at offset 4, because two real presets disagree about what it means. In a
 *      Sylenth1 preset it is the file's length minus its 8-byte prefix; in a Serum preset it is the
 *      file's own length. A rule that picked one of those would be right for one engine and wrong
 *      for the other, which is the kind of quiet wrongness a preset loader reports as a corrupt
 *      file much later.
 *
 *  So the writer serves the round trip exactly: same name, same body, same header, same length. A
 *  caller that changes the name or the body changes the length, and this field would then have to
 *  mean something this crate does not decode; that is refused rather than guessed, with the two
 *  lengths named.
 */
export function writeFxp(instrument = {}) {
  const source = instrument.source;
  if (source !== "fxp" && source !== "fxb") {
    throw new Error(`not an FL preset (this instrument came from ${source || "an unnamed shape"})`);
  }
  if (typeof instrument.envelope !== "string" || !instrument.envelope) {
    throw new Error("not an FL preset (this .kbi carries no envelope header, so the preset cannot be rebuilt)");
  }
  const header = Buffer.from(instrument.envelope, "base64");
  if (header.length !== 28) {
    throw new Error(`not an FL preset (the envelope header is ${header.length} bytes, not 28)`);
  }
  if (header.toString("latin1", 0, 4) !== "CcnK") {
    throw new Error("not an FL preset (the envelope header does not start with CcnK)");
  }
  const nameBytes = Buffer.from(typeof instrument.name === "string" ? instrument.name : "", "latin1");
  const body = Buffer.from(typeof instrument.params === "string" ? instrument.params : "", "base64");
  const total = header.length + nameBytes.length + 1 + body.length;
  if (Number.isFinite(instrument.fileBytes) && instrument.fileBytes > 0 && instrument.fileBytes !== total) {
    throw new Error(
      `not an FL preset (this would be ${total} bytes, the preset it came from was ${instrument.fileBytes} - ` +
        "the size field's meaning differs between engines, so a change in length cannot be written back here)",
    );
  }
  const out = Buffer.alloc(total);
  header.copy(out, 0);
  nameBytes.copy(out, header.length);
  out.writeUInt8(0, header.length + nameBytes.length);
  body.copy(out, header.length + nameBytes.length + 1);
  return out;
}

/** Read one Apple .aupreset: an XML property list whose <data> holds the effect's parameter body
 *  in base64, plus the four-character words that say which AudioUnit wrote it.
 *
 *  Where the machine matters and where it does not:
 *    - reading needs no macOS. The file is plain XML, and its <data> is already base64.
 *    - carrying the body across needs no macOS either: it is copied byte for byte, exactly as the
 *      .fxp path does. That is the honest level this container has always claimed.
 *    - turning those bytes into NAMED parameters does need the platform that wrote them. The
 *      layout under the header is AudioUnit's own, and the only reliable way to enumerate it is to
 *      ask a host on that platform for the parameter tree. Until someone does that, this stays
 *      byte-faithful and no recipe is written - which is the same line the module already draws.
 *
 *  The four-character words come back as integers in the plist, so they are decoded here rather
 *  than in the caller. They are FACTS for a report; they do not go into the .kbi, because a
 *  delivered kohane file carries no third-party product names. */
export function parseAupreset(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const text = buf.toString("utf8");
  if (!/^\s*<\?xml/.test(text) || !/<plist/.test(text)) {
    throw new Error("not an aupreset (no XML plist header)");
  }
  const 取整数 = (key) => {
    const m = new RegExp("<key>\\s*" + key + "\\s*</key>\\s*<integer>\\s*(-?\\d+)\\s*</integer>").exec(text);
    return m ? Number(m[1]) : null;
  };
  const 取串 = (key) => {
    const m = new RegExp("<key>\\s*" + key + "\\s*</key>\\s*<string>([^<]*)</string>").exec(text);
    return m ? m[1] : null;
  };
  const 数据块 = /<key>\s*data\s*<\/key>\s*<data>([\s\S]*?)<\/data>/.exec(text);
  if (!数据块) throw new Error("not an aupreset (no <data> body)");
  const params = 数据块[1].replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(params)) throw new Error("not an aupreset (the <data> body is not base64)");
  const 四字符 = (n) => {
    if (!Number.isFinite(n) || n < 0 || n > 0xFFFFFFFF) return null;
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0, 0);
    const s = b.toString("latin1");
    return /^[\x20-\x7e]{4}$/.test(s) ? s : null;
  };
  const manufacturer = 取整数("manufacturer");
  const type = 取整数("type");
  const subtype = 取整数("subtype");
  return {
    name: 取串("name"),
    manufacturer, type, subtype,
    manufacturerCode: 四字符(manufacturer),
    typeCode: 四字符(type),
    subtypeCode: 四字符(subtype),
    params,
    paramBytes: Buffer.from(params, "base64").length,
    version: 取整数("version"),
    renderQuality: 取整数("render-quality"),
  };
}

/** Convert one preset file's bytes into a .kbi document; `role` is kohane's own classification
 *  (the caller decides it - this module never names a product), `name` overrides the file's own. */
export function convertPresetToKbi({ bytes, name, role = "unknown" }) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  // The Apple .aupreset shape is recognised first, before the four-character-id test below: its
  // first four bytes are "<?xm", which passes that test and would be recorded as a plugin id. The
  // plist header is the reliable marker.
  if (buf.length >= 8 && /^\s*<\?xml/.test(buf.toString("utf8", 0, 64))) {
    const a = parseAupreset(buf);
    return {
      format: "kohane-instrument", version: 1,
      name: name || a.name || "untitled instrument",
      kind: "preset",
      role,
      source: "aupreset",
      params: a.params,
      paramBytes: a.paramBytes,
    };
  }
  if (buf.length >= 4 && buf.toString("latin1", 0, 4) === "CcnK") {
    const p = parseFpch(buf);
    const params = buf.subarray(p.bodyAt, p.bodyAt + p.bodyBytes);
    return {
      format: "kohane-instrument", version: 1,
      name: name || p.name || "untitled instrument",
      kind: p.kind === "bank" ? "bank" : "preset",
      role,
      source: p.kind === "bank" ? "fxb" : "fxp",
      params: params.toString("base64"),
      paramBytes: p.bodyBytes,
      plugin: p.plugin,
      envelope: buf.subarray(0, 28).toString("base64"),
      fileBytes: buf.length,
    };
  }
  // the plain four-char id + binary body shape: the id is the file's own word for itself, the
  // name is the file name, and everything after the id is the parameter body
  if (buf.length < 5) throw new Error("not a preset file (too short)");
  const id = buf.toString("latin1", 0, 4);
  if (!/^[\x20-\x7e]{4}$/.test(id)) throw new Error("not a preset file (no four-character id)");
  return {
    format: "kohane-instrument", version: 1,
    name: name || "untitled instrument",
    kind: "preset",
    role,
    source: "ffp",
    params: buf.subarray(4).toString("base64"),
    paramBytes: buf.length - 4,
  };
}

/** Convert every preset file under a directory; `roleOf(pluginId)` maps a plugin id to kohane's
 *  own classification. Returns facts, not files - writing is the caller's decision. */
export function convertPresetBatch(dir, { ext = ".fxp", maxFiles = 10000, roleOf = null } = {}) {
  const out = { files: 0, ok: 0, failed: 0, bytes: 0, paramBytes: 0, plugins: new Map(), failedNames: [] };
  const walk = (d) => {
    if (out.ok + out.failed >= maxFiles) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.ok + out.failed >= maxFiles) return;
      const p = d + "/" + e.name;
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.toLowerCase().endsWith(ext)) continue;
      out.files++;
      try {
        const bytes = fs.readFileSync(p);
        const name = e.name.slice(0, -ext.length);
        const pluginId = bytes.length >= 4 && bytes.toString("latin1", 0, 4) === "CcnK"
          ? parseFpch(bytes).plugin
          : (/^\s*<\?xml/.test(bytes.toString("utf8", 0, 64))
              ? (() => {
                  // the aupreset's own words, decoded from integers; joined so the report still
                  // shows which AudioUnit family a file came from without inventing a name for it
                  const a = parseAupreset(bytes);
                  const 码 = [a.manufacturerCode, a.typeCode, a.subtypeCode].filter(Boolean).join("/");
                  return 码 || "aupreset";
                })()
              : bytes.toString("latin1", 0, 4));
        const role = typeof roleOf === "function" ? roleOf(pluginId) : "unknown";
        const doc = convertPresetToKbi({ bytes, name, role });
        const rec = out.plugins.get(pluginId) || { count: 0, bytes: 0 };
        rec.count++; rec.bytes += bytes.length;
        out.plugins.set(pluginId, rec);
        out.bytes += bytes.length;
        out.paramBytes += doc.paramBytes;
        out.ok++;
      } catch (err) {
        out.failed++;
        if (out.failedNames.length < 5) out.failedNames.push(`${e.name}: ${String((err && err.message) || err)}`);
      }
    }
  };
  walk(dir);
  return out;
}

export const capabilities = {
  id: "kbi",
  kohaneName: "Kohane Bassline Instrument",
  container: "kbi",
  read: { level: "full", detail: "the instrument document: name, kind, kohane role, source format, and the parameter payload" },
  decode: { level: "none", detail: "a patch is parameters, not audio; the recipe field is reserved for the day the parameters are written as a kohane synthesis recipe" },
  encode: { level: "full", detail: "writes the .kbi document, and converts FL FPCh presets and four-char-id binary presets into it - with kohane's own role vocabulary, never a product name" },
  verifiedAgainst: "the selfcheck kbi preset conversion section: field round trips, FPCh and four-char-id conversions, foreign-byte refusal, and the real Sylenth1 and FabFilter corpora where present",
};
