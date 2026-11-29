// kohane-index-desuno - the library_flp tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import { flpEventText, parseFlpEvents, readFlpContainer, summarizeFlp, verifyFlpRoundTrip } from "../flp.mjs";
import path from "node:path";

export const library_flp =   {
    name: "library_flp",
    description: "Read and write FL Studio projects as a KID-native capability, with no FL runtime involved. op=summary (default) reports the container facts (format, declared channel count, ppq), the tempo and writer version, how many channel blocks / mixer tracks / effect slots / plugin blobs the stream holds, and the pattern, sampler and track names it carries. op=verify parses the project, serializes it again and compares the result against the original bytes - the check that proves the framing, the string encoding and the container sizes are exact. op=events lists the record stream with a readable rendering for the ids this project has evidence for, keeping unknown ids verbatim. op=rewrite writes the project back out. Unknown event ids are always preserved rather than dropped, so a read/write cycle never loses data it did not understand.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_flp,
    async execute(args) {
      // The op is settled before the path: an unknown op is a wrong request whatever else is
      // missing, and answering "missing path" to it hides the one thing the caller got wrong.
      const op = args.op || "summary";
      if (!["summary", "verify", "events", "rewrite"].includes(op)) {
        return { ok: false, note: `unknown op "${op}", allowed: summary, verify, events, rewrite` };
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
        return { ok: false, note: `unknown op "${op}", allowed: summary, verify, events, rewrite` };
      } catch (e) {
        return { ok: false, note: String((e && e.message) || e) };
      }
    }
  };
