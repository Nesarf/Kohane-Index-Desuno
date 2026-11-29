// kohane-index-desuno - the library_export tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  appendLog, libraryDir, loadIndex,
} from "../core.mjs";
import fs from "node:fs";
import path from "node:path";

export const library_export =   {
    name: "library_export",
    description:
      "Export the Library to standard JSON (or NDJSON). Sensitive objects stay encrypted (__content is not decrypted), so no plaintext is included. For cross-machine migration, backup, or sharing with other environments. path optional; defaults to a timestamped export-*.json in the library directory.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_export,
    async execute(args) {
      const index = loadIndex();
      const format = args.format === "ndjson" ? "ndjson" : "json";
      // Sensitive objects are exported with their encrypted __content block intact (NOT
      // decrypted, NOT dropped), so a migrated library can still decrypt them later.
      const exportable = index.objects.map((o) => {
        if (o.__content) {
          const { sensitive, ...rest } = o;
          return { ...rest, sensitive: true, __content: o.__content };
        }
        return o;
      });
      const out = args.path || path.join(libraryDir(), `export-${Date.now()}.${format === "ndjson" ? "ndjson" : "json"}`);
      if (format === "ndjson") {
        fs.writeFileSync(out, exportable.map((o) => JSON.stringify(o)).join("\n") + "\n", "utf8");
      } else {
        fs.writeFileSync(out, JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), objects: exportable }, null, 2), "utf8");
      }
      appendLog({ op: "export", type: null, name: null, source: null, disposition: null, detail: `exported ${exportable.length} objects to ${out}` });
      return { ok: true, file: out, count: exportable.length };
    },
  };
