// kohane-index-desuno - the library_encoding tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  INDICATIVE_ENCODING_HINTS, appendLog, detectSystemEncoding,
} from "../core.mjs";

export const library_encoding =   {
    name: "library_encoding",
    description:
      "Detect the host's system default encoding and report compatibility plus region-aware indicative guidance (Japan/Korea/Southeast Asia/China-Taiwan/Europe/Latin America). The library always persists as UTF-8; if the system default is NOT UTF-8, external-tool output and file reads may mojibake. Use this to advise the user on how to set UTF-8 so the plugin works without mojibake.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_encoding,
    async execute() {
      const enc = detectSystemEncoding();
      const hints = enc.utf8
        ? [{ region: "all", note: "System default encoding is UTF-8; no adaptation needed." }]
        : INDICATIVE_ENCODING_HINTS.filter((h) => enc.codepage == null || h.codepages.includes(enc.codepage));
      appendLog({ op: "encoding", type: null, name: null, source: null, disposition: null, detail: `detected ${enc.label} (utf8=${enc.utf8})` });
      return { utf8: enc.utf8, codepage: enc.codepage, label: enc.label, hints };
    },
  };
