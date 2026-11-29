// kohane-index-desuno - the library_sessions tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  OBJ_TYPES, ZSTD_AVAILABLE, commitRecord, decodeSessionBuffer, dispositionFor, listSessionSources,
  loadIndex, makeId, readSessionTarget, resolveSessionTarget, sessionHeader, sessionSummary,
  sessionTitle, sessionsDir, timezoneInfo, zipEntryNames,
} from "../core.mjs";
import fs from "node:fs";
import path from "node:path";

export const library_sessions =   {
    name: "library_sessions",
    description: "Read this machine's own harness sessions - the conversation store under $DSH_HOME/sessions (one compressed frame per record) plus any exported session-log ZIP archives found beside it. Use it to find what a past session decided, to pick up where one left off, or to record a session into the Library. op=list enumerates sessions and archive members from headers and titles only; op=read returns a structural summary unless content:true asks for text (bounded); op=tail decodes only the last frames; op=search scans frames for a phrase and returns snippets; op=record writes a session into the Library as a log object (the sensitive-content rule still applies); op=status reports what the store holds. Frames are located by the compression magic and decoded one at a time, so a torn tail is counted rather than guessed, and a runtime without a decoder says so instead of reporting an empty history. Every response carries the host timezone. This is a local read: nothing is uploaded and no session file is modified.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_sessions,
    async execute(args) {
      const op = String(args.op || "list").toLowerCase();
      // An unknown op is refused before anything environmental is consulted: the contract says
      // the refusal must name the accepted ops, and a runtime without a zstd decoder must still
      // refuse an unknown op with that list rather than answer about its decoder.
      if (op !== "status" && op !== "list" && op !== "read" && op !== "tail" && op !== "search" && op !== "record") {
        return { ok: false, op, timezone: timezoneInfo(), note: `unknown op "${args.op}", allowed: list, read, tail, search, record, status` };
      }
      const store = sessionsDir();
      if (!ZSTD_AVAILABLE) {
        return { ok: false, op, store, timezone: timezoneInfo(), note: "this runtime has no zstd decoder (node:zlib.zstdDecompressSync needs Node v22.15+/v23.8+), and sessions are stored compressed - the store cannot be read here" };
      }

      if (op === "status") {
        const exists = fs.existsSync(store);
        const { live, archives } = exists ? listSessionSources(store, 4000) : { live: [], archives: [] };
        let bytes = 0;
        for (const f of [...live, ...archives]) {
          try {
            bytes += fs.statSync(f).size;
          } catch {}
        }
        return {
          ok: true, op, store, exists, sessions: live.length, archives: archives.length, bytes,
          decoder: "zstd", timezone: timezoneInfo(),
          note: exists ? "session store readable" : "no session store under this DSH home",
        };
      }

      if (op === "list") {
        const dir = path.resolve(args.dir ? String(args.dir) : store);
        if (!fs.existsSync(dir)) return { ok: false, op, dir, timezone: timezoneInfo(), note: `not a directory: ${dir}` };
        const maxFiles = Math.min(Math.max(Number(args.maxFiles) || 200, 1), 4000);
        const wantTitles = args.titles !== false;
        const { live, archives } = listSessionSources(dir, maxFiles);
        const entries = [];
        for (const file of live.slice(0, maxFiles)) {
          let st = null;
          try {
            st = fs.statSync(file);
          } catch {
            continue;
          }
          // A title lives in the first records, so only the head of the file is decoded for a list.
          let head = null;
          try {
            const fd = fs.openSync(file, "r");
            const want = Math.min(st.size, 262144);
            const buf = Buffer.alloc(want);
            const got = fs.readSync(fd, buf, 0, want, 0);
            fs.closeSync(fd);
            head = buf.subarray(0, got);
          } catch {}
          let header = {}, title = "", frames = 0, failed = 0;
          if (head) {
            const d = decodeSessionBuffer(head, { maxRecords: wantTitles ? 4000 : 1, maxChars: 4 * 1024 * 1024 });
            frames = d.frames;
            failed = d.failed;
            const first = d.records.find((r) => r && r.type === "session");
            if (first) header = sessionHeader(first);
            if (wantTitles) title = sessionTitle(d.records);
          }
          entries.push({
            session: path.relative(dir, file) || path.basename(file),
            bytes: st.size,
            modified: new Date(st.mtimeMs).toISOString(),
            frames, failed, header, title,
          });
        }
        entries.sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
        const archiveEntries = archives.slice(0, 40).map((file) => {
          let names = [];
          let size = 0;
          try {
            size = fs.statSync(file).size;
            names = zipEntryNames(fs.readFileSync(file), 400).filter((n) => /\.jsonl(\.zstd)?$/i.test(n));
          } catch {}
          return { archive: path.basename(file), bytes: size, members: names.slice(0, 40), memberCount: names.length };
        });
        return {
          ok: true, op, dir, store, sessions: live.length, archives: archives.length,
          entries, archivesDetail: archiveEntries,
          preview: entries.slice(0, 20).map((e) => `${String(e.modified).slice(0, 16)}  ${String(e.title || "(no title)").slice(0, 64)}`).join("\n"),
          timezone: timezoneInfo(),
          note: wantTitles ? "titles read from each session's first records; no transcript text is returned" : "titles skipped",
        };
      }

      if (op === "read" || op === "tail") {
        const resolved = resolveSessionTarget(args.target, args.dir);
        if (!resolved.ok) return { ok: false, op, timezone: timezoneInfo(), note: resolved.note };
        const maxRecords = Math.min(Math.max(Number(args.maxRecords) || (op === "tail" ? 200 : 2000), 1), 200000);
        const maxChars = Math.min(Math.max(Number(args.maxChars) || 20000, 100), 400000);
        const opts = op === "tail"
          ? { lastFrames: Math.min(Math.max(Number(args.frames) || 40, 1), 2000), maxRecords, maxChars }
          : { maxRecords, maxChars, firstFrames: 0 };
        const read = readSessionTarget(resolved, opts);
        if (!read.ok) return { ok: false, op, timezone: timezoneInfo(), note: read.note, members: read.members };
        const summary = sessionSummary(read.records, { content: !!args.content, maxChars });
        return {
          ok: true, op, target: resolved.file || resolved.archive || null, kind: read.kind,
          bytes: read.bytes || null, frames: read.frames, failed: read.failed, truncated: !!read.truncated,
          header: summary.header, title: summary.title, records: summary.records, types: summary.types,
          timeRange: summary.timeRange, messages: summary.messages || [],
          timezone: timezoneInfo(),
          note: args.content
            ? "message text included, bounded by maxChars; a torn tail is counted, never guessed"
            : "structural summary only (pass content:true for message text)",
        };
      }

      if (op === "search") {
        const needle = String(args.query || "").trim();
        if (!needle) return { ok: false, op, timezone: timezoneInfo(), note: "search needs query" };
        const dir = path.resolve(args.dir ? String(args.dir) : store);
        if (!fs.existsSync(dir)) return { ok: false, op, dir, timezone: timezoneInfo(), note: `not a directory: ${dir}` };
        const maxFiles = Math.min(Math.max(Number(args.maxFiles) || 40, 1), 4000);
        const maxHits = Math.min(Math.max(Number(args.maxHits) || 40, 1), 500);
        const { live } = listSessionSources(dir, maxFiles);
        const lower = needle.toLowerCase();
        const hits = [];
        let searched = 0, failed = 0, truncated = false;
        for (const file of live.slice(0, maxFiles)) {
          if (hits.length >= maxHits) {
            truncated = true;
            break;
          }
          searched++;
          const read = readSessionTarget({ kind: "file", file }, { maxRecords: 20000, maxChars: 2 * 1024 * 1024 });
          if (!read.ok) {
            failed++;
            continue;
          }
          const title = sessionTitle(read.records);
          read.records.forEach((rec, index) => {
            if (hits.length >= maxHits) return;
            const text = JSON.stringify(rec);
            const at = text.toLowerCase().indexOf(lower);
            if (at < 0) return;
            hits.push({
              session: path.relative(dir, file) || path.basename(file),
              title,
              record: index,
              type: (rec && rec.type) || null,
              snippet: text.slice(Math.max(0, at - 80), at + needle.length + 120).replace(/\s+/g, " "),
            });
          });
        }
        return {
          ok: true, op, dir, query: needle, searched, found: hits.length, hits, timezone: timezoneInfo(),
          truncated: truncated || undefined,
          note: `scanned ${searched} session file(s), case-insensitive; snippets are the matched records, not full transcripts`,
        };
      }

      if (op === "record") {
        const resolved = resolveSessionTarget(args.target, args.dir);
        if (!resolved.ok) return { ok: false, op, timezone: timezoneInfo(), note: resolved.note };
        const wantContent = args.content !== false;
        const maxChars = Math.min(Math.max(Number(args.maxChars) || 4000, 200), 400000);
        const read = readSessionTarget(resolved, { maxRecords: 20000, maxChars: 4 * 1024 * 1024 });
        if (!read.ok) return { ok: false, op, timezone: timezoneInfo(), note: read.note, members: read.members };
        const summary = sessionSummary(read.records, { content: wantContent, maxChars });
        const type = String(args.type || "log");
        if (!OBJ_TYPES.has(type)) {
          return { ok: false, op, timezone: timezoneInfo(), note: `library_sessions: invalid type "${type}", allowed: ${[...OBJ_TYPES].join(", ")}` };
        }
        const name = (summary.title || path.basename(resolved.file || resolved.archive || "session")).slice(0, 120);
        const source = "session-store";
        const digest = [
          `records: ${summary.records}`,
          summary.header && summary.header.id ? `session: ${summary.header.id}` : null,
          summary.header && summary.header.cwd ? `cwd: ${summary.header.cwd}` : null,
          summary.timeRange ? `time: ${summary.timeRange.from} .. ${summary.timeRange.to}` : null,
          (summary.types || []).slice(0, 8).map((t) => `${t.type} x${t.count}`).join(", "),
          wantContent && summary.messages ? summary.messages.map((m) => `[${m.type}] ${m.text}`).join("\n") : "",
        ].filter(Boolean).join("\n").slice(0, maxChars);
        const obj = {
          id: makeId(type, source, name),
          type,
          name,
          source,
          path: resolved.file || resolved.archive || "",
          description: `session recorded from the local store (${summary.records} record(s))`,
          tags: ["session", "local"],
          summary: digest,
          related: [],
          createdAt: new Date().toISOString(),
        };
        const index = loadIndex();
        const sens = commitRecord(index, obj, dispositionFor(type), "session recorded from local store");
        return {
          ok: true, op, id: obj.id, name, type, records: summary.records, sensitive: sens,
          store: obj.path, timezone: timezoneInfo(),
          note: sens ? "session recorded (sensitive content detected, stored encrypted)" : "session recorded",
        };
      }

      return { ok: false, op, timezone: timezoneInfo(), note: `unknown op "${args.op}", allowed: list, read, tail, search, record, status` };
    }
  };
