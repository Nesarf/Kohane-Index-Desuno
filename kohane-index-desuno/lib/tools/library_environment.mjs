// kohane-index-desuno - the library_environment tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import {
  detectEnvironment,
} from "../core.mjs";

export const library_environment =   {
    name: "library_environment",
    description: "Detect the current runtime environment: harness (mcp/cli), platform, system encoding, home directory, available tools (ffprobe/mediainfo/adb/uv...), library state, and signature coverage. Use this to know what this plugin can and cannot do here (e.g. missing media tools, encoding warnings).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { harness: { type: "string", description: "Optional harness label; auto-detected if omitted" } },
    },
    execute: (args) => detectEnvironment({ harness: args && args.harness }),
  };
