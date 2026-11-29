// kohane-index-desuno - the library_record tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  OBJ_TYPES, appendLog, clampField, commitRecord, decryptSensitive, dispositionFor,
  fingerprint, fingerprintObject, loadIndex, makeId, mediaFingerprint,
} from "../core.mjs";

export const library_record =   {
    name: "library_record",
    description:
      "Record a valuable object (tool, file, environment, product, knowledge, work record, etc.) encountered during work into the cross-workspace Library. Examples: an executable tool found in a workspace, a path/port/service in use, a produced file, a research conclusion or work record. Record one object per call; source and type are required.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_record,
    async execute(args) {
      if (!OBJ_TYPES.has(args.type)) {
        throw new Error(`library_record: invalid type "${args.type}", allowed: ${[...OBJ_TYPES].join(", ")}`);
      }
      if (!args.name || !args.source) {
        throw new Error("library_record: name and source are required");
      }
      const index = loadIndex();
      const name = clampField(args.name, "name");
      const source = clampField(args.source, "source");
      const path = clampField(args.path || "", "path");
      const description = clampField(args.description || "", "description");
      const tags = (args.tags || []).filter((t) => typeof t === "string");
      const summary = clampField(args.summary || "", "summary");
      const related = (args.links || []).filter((l) => typeof l === "string");

      // Change detection: find the same-key existing object (type+name+source). A sensitive
      // object is stored as an encrypted meta, so decrypt it before fingerprinting, otherwise
      // comparison would be wrong (sensitive objects would be repeatedly misjudged as changed).
      // Anchor change detection on the LATEST same-key object, not the first match. The
      // verify-type changed path appends a fresh version (index.harness consolidates versions),
      // so the first match can be a stale prior version - comparing against it would make every
      // subsequent call look "changed" and duplicate endlessly.
      const sameKey = index.objects.filter(
        (o) => o.type === args.type && o.name === name && o.source === source
      );
      const rawExisting = sameKey.length
        ? sameKey.reduce((a, b) => (String((b.createdAt || "")).localeCompare(String((a.createdAt || ""))) > 0 ? b : a))
        : null;
      const existing = rawExisting && rawExisting.__content
        ? decryptSensitive(rawExisting.__content)
        : rawExisting;
      const newFp = fingerprint({ path, description, summary, tags, related });
      const disposition = dispositionFor(args.type);

      if (existing && fingerprintObject(rawExisting) !== newFp) {
        // Content changed -> route by type.
        if (disposition === "verify") {
          // Auto-verifiable (tool/plugin/env): record the change, notify DSH to check and report to the user.
          const obj = {
            id: makeId(args.type, source, name),
            type: args.type,
            name,
            source,
            path,
            description,
            tags,
            summary,
            related,
            createdAt: new Date().toISOString(),
            changedAt: new Date().toISOString(),
          };
          const sens = commitRecord(index, obj, disposition, "content changed, recorded and notify DSH to check");
          return {
            id: obj.id,
            ok: true,
            count: index.objects.length,
            changed: true,
            disposition: "verify",
            message: `"${name}" differs from the last indexed result; a new version was recorded${sens ? " (sensitive content detected, stored encrypted)" : ""}. Please have DSH check the object's actual state (path/service/version consistency) and report the result to the user.`,
          };
        }
        // Immutable-file class: do not auto-overwrite; force user confirmation.
        // [1] Media evidence: for media-type immutable files, probe metadata via silent
        // ffprobe/MediaInfo and attach the evidence for the user to judge.
        const MEDIA_TYPES = new Set(["image", "audio", "video", "document", "file"]);
        let mediaNote = "";
        if (MEDIA_TYPES.has(args.type) && path) {
          const mf = await mediaFingerprint(path);
          if (mf.ok) mediaNote = `\nMedia evidence: ${mf.detail}`;
          else mediaNote = `\nMedia evidence: unavailable (${mf.detail})`;
        }
        appendLog({ op: "record", type: args.type, name, source, disposition, detail: "content changed, awaiting user confirmation" + (mediaNote ? " (with media evidence)" : "") });
        return {
          id: rawExisting.id,
          ok: false,
          count: index.objects.length,
          changed: true,
          disposition: "confirm",
          message: `"${name}" differs from the last indexed result (immutable-file class). Not auto-overwriting; the user must confirm the change or explain it before it is written/discarded.${mediaNote}Report the judgment to the user.`,
        };
      }

      // Unchanged or first record.
      if (existing) {
        // Already exists and unchanged -> do not rewrite or duplicate; just return.
        appendLog({ op: "record", type: args.type, name, source, disposition, detail: "unchanged (not re-recorded)" });
        return { id: rawExisting.id, ok: true, count: index.objects.length, changed: false, disposition, sensitive: !!(rawExisting && rawExisting.__content) };
      }
      // First record: write.
      const obj = {
        id: makeId(args.type, source, name),
        type: args.type,
        name,
        source,
        path,
        description,
        tags,
        summary,
        related,
        createdAt: new Date().toISOString(),
      };
      const sens = commitRecord(index, obj, disposition, "first record");
      return { id: obj.id, ok: true, count: index.objects.length, changed: false, disposition, sensitive: sens };
    },
  };
