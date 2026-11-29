// kohane-index-desuno - the library_query tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  OBJ_TYPES, loadIndex,
} from "../core.mjs";
import path from "node:path";

export const library_query =   {
    name: "library_query",
    description:
      "Search recorded objects in the cross-workspace Library. Filter by keyword (matches name/description/summary/source), type, and tags. Used to: let new conversations inherit past records, research/learn what tools a workspace used, and locate a path/service/record.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_query,
    async execute(args) {
      if (args.type && !OBJ_TYPES.has(args.type)) {
        throw new Error(`library_query: invalid type "${args.type}", allowed: ${[...OBJ_TYPES].join(", ")}`);
      }
      const index = loadIndex();
      const q = (args.query || "").toLowerCase().trim();
      const limit = Math.min(Math.max(args.limit || 20, 1), 100);
      let results = index.objects;
      if (args.type && OBJ_TYPES.has(args.type)) {
        results = results.filter((o) => o.type === args.type);
      }
      if (Array.isArray(args.tags) && args.tags.length) {
        const tags = args.tags.map((t) => String(t).toLowerCase());
        results = results.filter((o) => tags.every((t) => (o.tags || []).some((x) => String(x).toLowerCase() === t)));
      }
      if (q) {
        results = results.filter((o) =>
          [o.name, o.description, o.summary, o.source, o.path, (o.tags || []).join(" ")]
            .join(" ")
            .toLowerCase()
            .includes(q)
        );
      }
      // Sensitive objects expose only metadata (sensitive:true + public fields); no auto-decrypt
      // and no leaking of the __content cipher block.
      const safeAll = results
        .map((o) => {
          if (o.sensitive || o.sens === 1) {
            return { id: o.id, type: o.type, name: o.name, source: o.source, sensitive: true, createdAt: o.createdAt };
          }
          const { __content, ...rest } = o;
          return rest;
        })
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      // Pagination cursor: stable-sorted safeAll, offset anchored by "items already fetched".
      const pageSize = Math.min(Math.max(args.pageSize || limit, 1), 100);
      const offset = args.cursor ? parseInt(args.cursor, 10) || 0 : 0;
      const page = safeAll.slice(offset, offset + pageSize);
      const nextCursor = offset + pageSize < safeAll.length ? String(offset + pageSize) : null;
      return { count: safeAll.length, nextCursor, results: page };
    },
  };
