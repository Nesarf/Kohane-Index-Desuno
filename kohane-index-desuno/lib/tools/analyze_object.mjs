// kohane-index-desuno - the analyze_object tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import {
  analyzeObject, fingerprint,
} from "../core.mjs";
import path from "node:path";

export const analyze_object =   {
    name: "analyze_object",
    description: "Unified external analysis entry: describe a file, directory or project by invoking the matching analyzer - Unity project structure (zero editor launch), Blender .blend header and optional scene statistics, media fingerprint (ffprobe/MediaInfo), and magic-byte type. Unity projects are analysed without launching the editor; Blender scene statistics need the Blender CLI and only run when deep:true. Prefer this over guessing what a path is.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        path: { type: "string", description: "Absolute path of the file, directory or project to analyse" },
        deep: { type: "boolean", description: "Opt into heavyweight analysis (e.g. launch the Blender CLI for scene statistics); default false" },
      },
      required: ["path"],
    },
    execute: (args) => analyzeObject(args.path, { deep: !!(args && args.deep) }),
  };
