// kohane-index-desuno - the library_flp tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import { decodeFlpNotes, flpEventText, flpToScore, parseFlpEvents, readFlpChannels, readFlpContainer, summarizeFlp, verifyFlpRoundTrip, writeFlpNotes, writeFlpPlaylist } from "../flp.mjs";
import path from "node:path";

export const library_flp =   {
    name: "library_flp",
    description: "Read and write FL Studio projects as a KID-native capability, with no FL runtime involved. op=summary (default) reports the container facts (format, declared channel count, ppq), the tempo and writer version, how many channel blocks / mixer tracks / effect slots / plugin blobs the stream holds, how many notes it contains, and the pattern, sampler and track names it carries. op=notes decodes the note blocks into actual notes - tick, channel, length, pitch, velocity and the per-note fields that were measured - so the contents of a project can be read and not only its structure; pass pattern to see one, or limit to cap the notes printed per pattern. op=score turns the decoded notes into a kohane-score document the synth can play, with one part per channel and tick converted to seconds through the project's own ppq and tempo; pass pattern for one pattern exactly, or omit it to lay the patterns end to end, and read the returned assumptions to see which of the two it did and why. op=notes-write replaces or extends one pattern's notes and writes the project back out, carrying every other record through byte for byte - which is how a project can be edited without understanding the playlist it carries. op=playlist-write rewrites the measured field at offset 0 of named playlist records and carries every other byte through - which is how a project whose arrangement is stated from the outside gets produced, and it does not claim to decode event 233. op=verify parses the project, serializes it again and compares the result against the original bytes - the check that proves the framing, the string encoding and the container sizes are exact. op=events lists the record stream with a readable rendering for the ids this project has evidence for, keeping unknown ids verbatim. op=rewrite writes the project back out. Unknown event ids are always preserved rather than dropped, so a read/write cycle never loses data it did not understand.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_flp,
    async execute(args) {
      // The op is settled before the path: an unknown op is a wrong request whatever else is
      // missing, and answering "missing path" to it hides the one thing the caller got wrong.
      const op = args.op || "summary";
      if (!["summary", "verify", "events", "rewrite", "notes", "score", "notes-write", "playlist-write"].includes(op)) {
        return { ok: false, note: `unknown op "${op}", allowed: summary, verify, events, rewrite, notes, score, notes-write, playlist-write` };
      }
      const target = args.path;
      if (!target) return { ok: false, note: `op=${op} needs path (an FL Studio project: .flp, or any FLhd container)` };
      try {
        if (op === "summary") return summarizeFlp(target);
        if (op === "verify" || op === "rewrite") {
          if (!args.out) return { ok: false, note: `op=${op} needs out` };
          const r = verifyFlpRoundTrip(target, args.out);
          return { ...r, op, path: target, out: args.out };
        }
        if (op === "events") {
          const c = readFlpContainer(target);
          const all = parseFlpEvents(c.data);
          const limit = Math.min(Math.max(args.limit || 40, 1), 5000);
          const listed = all.slice(0, limit).map((e, i) => {
            const text = flpEventText(e);
            return { index: i, id: e.id, size: e.size, known: text !== null, text };
          });
          return { ok: true, op, path: target, eventCount: all.length, listed };
        }
        if (op === "notes") {
          const decoded = decodeFlpNotes(target);
          const limit = Math.min(Math.max(args.limit || 40, 1), 5000);
          const wanted = Number.isInteger(args.pattern) ? args.pattern : null;
          const patterns = decoded.patterns
            .filter((p) => wanted === null || p.order === wanted)
            .map((p) => ({
              order: p.order,
              patternIndex: p.patternIndex,
              patternName: p.patternName,
              bytes: p.bytes,
              noteCount: p.notes.length,
              notes: p.notes.slice(0, limit),
              truncated: p.notes.length > limit,
            }));
          if (wanted !== null && patterns.length === 0) {
            return {
              ok: false,
              op,
              path: target,
              note: `no pattern ${wanted}: this project has ${decoded.patternCount} (order 0..${decoded.patternCount - 1})`,
            };
          }
          return {
            ok: true,
            op,
            path: target,
            ppq: decoded.ppq,
            patternCount: decoded.patternCount,
            patternNames: decoded.patternNames,
            namesAligned: decoded.namesAligned,
            noteCount: decoded.noteCount,
            channels: decoded.channels,
            range: decoded.range,
            remainderBytes: decoded.remainderBytes,
            limit,
            patterns,
          };
        }
        if (op === "score") {
          const score = flpToScore(target, { pattern: args.pattern, bpm: args.bpm, title: args.title, arrangement: args.arrangement });
          // The channels the score actually used, so a caller can see what each part is without
          // reading the project again: the part name came from here, and so did whether the lane is a
          // sampled instrument or a synth the score can only approximate. The join is done by
          // recomputing the same fallback the score used rather than by guessing at a second rule.
          const channelsUsed = readFlpChannels(target)
            .map((c) => {
              const declared = (c.name || "").trim();
              const base = declared || `ch${c.iid}`;
              const part = score.parts.includes(base) ? base
                : score.parts.includes(`${base}#${c.iid}`) ? `${base}#${c.iid}`
                : null;
              return { iid: c.iid, kind: c.kind, name: c.name, samplerPath: c.samplerPath, pluginName: c.pluginName, part };
            })
            .filter((c) => c.part !== null);
          return {
            ok: true,
            op,
            path: target,
            score,
            noteCount: score.notes.length,
            partCount: score.parts.length,
            channels: channelsUsed,
            channelCount: channelsUsed.length,
            assumptions: score.assumptions,
          };
        }
        if (op === "notes-write") {
          // The shape is checked here rather than inside the writer so the refusal names the field the
          // caller got wrong: a note without a tick or a pitch is a wrong request, not a write fault.
          if (!args.out) return { ok: false, note: "op=notes-write needs out" };
          if (!Number.isInteger(args.pattern)) return { ok: false, note: "op=notes-write needs pattern (a pattern index from op=notes)" };
          if (!Array.isArray(args.notes)) return { ok: false, note: "op=notes-write needs notes, an array of {tick, channel, note}" };
          for (let i = 0; i < args.notes.length; i++) {
            const n = args.notes[i] || {};
            if (!Number.isFinite(n.tick)) return { ok: false, note: `note ${i} has no tick` };
            if (!Number.isFinite(n.channel)) return { ok: false, note: `note ${i} has no channel` };
            if (!Number.isFinite(n.note)) return { ok: false, note: `note ${i} has no note` };
          }
          const r = writeFlpNotes(target, args.out, args.pattern, args.notes, { keep: args.keep });
          return { ok: r.ok && r.selfIdentical, op, path: target, out: args.out, ...r };
        }
        if (op === "playlist-write") {
          // Same split as notes-write: the shape is checked here so a refusal names the field the
          // caller got wrong, while the writer owns the record boundary and the byte accounting.
          if (!args.out) return { ok: false, note: "op=playlist-write needs out" };
          if (!Array.isArray(args.entries)) return { ok: false, note: "op=playlist-write needs entries, an array of {index, position}" };
          if (args.entries.length === 0) return { ok: false, note: "op=playlist-write needs at least one entry" };
          for (let i = 0; i < args.entries.length; i++) {
            const entry = args.entries[i] || {};
            if (!Number.isInteger(entry.index)) return { ok: false, note: `entry ${i} has no index (a record number from op=events)` };
            if (!Number.isInteger(entry.position)) return { ok: false, note: `entry ${i} has no position` };
          }
          const r = writeFlpPlaylist(target, args.out, args.entries);
          return { ok: r.ok && r.selfIdentical, op, path: target, out: args.out, ...r };
        }
        return { ok: false, note: `unknown op "${op}", allowed: summary, verify, events, rewrite, notes, score, notes-write, playlist-write` };
      } catch (e) {
        return { ok: false, note: String((e && e.message) || e) };
      }
    }
  };
