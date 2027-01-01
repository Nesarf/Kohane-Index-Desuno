// kohane-index-desuno - the tool bridge between KID's registry and a model.
//
// Three jobs, kept apart on purpose:
//
//   1. Present.  Turn the 17 registered tools into the shape a model understands, and - for a
//      backend that refuses a structured tool table - into a text protocol it can imitate.
//   2. Judge.    Decide whether a call may run without asking. A tool that only reads is free;
//      a tool that writes needs approval; a tool that can decrypt a secret or act on a device
//      needs explicit approval and says so in the refusal.
//   3. Execute.  Run it, turn the result into something a model can read, and keep a full copy
//      when the result is too large to put in the context window.
//
// The registry itself is not modified: this file reads TOOLS and never extends it, so the CLI,
// the MCP server and the agent all keep answering from the same table.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TOOLS, safeStringify } from "../core.mjs";

/** Tools whose every operation only reads. */
const WHOLE_READ = new Set([
  "library_query",
  "library_sniff",
  "library_vcs",
  "library_environment",
  "library_encoding",
]);

/** Tools that can reach outside this process in a way a reviewer must see before it happens. */
const DANGEROUS = new Map([
  ["library_adb", "it talks to a device: install/uninstall/reboot/push can change or destroy that device's state"],
  ["library_decrypt", "it decrypts a sealed object, which is the one thing the sensitive-content rule exists to stop"],
]);

/** Per-tool read-only operations. Anything not listed is treated as a write. */
const READ_OPS = {
  library_index: ["status", "audit"],
  library_detect: ["scan", "list"],
  library_flp: ["summary", "events", "verify"],
  library_audio: ["peaks", "sweep", "info", "score"],
  library_format: ["list", "scan", "deps"],
  library_plugin: ["list", "show", "roles", "scan", "discover", "unlinked", "numbered", "provenance"],
  library_sessions: ["list", "read", "tail", "search", "status"],
};

/**
 * The operation a tool runs when the caller names none. It matters because it decides the
 * permission level of a bare call: `library_index` with no op rebuilds the index (a write),
 * while `library_flp` with no op only summarises a project (a read).
 */
const DEFAULT_OP = {
  library_index: "rebuild",
  library_flp: "summary",
  library_audio: "peaks",
  library_detect: "scan",
  library_format: "list",
  library_plugin: "list",
  library_sessions: "list",
  library_vcs: "status",
  library_query: "query",
};

/** The ladder of what an agent may do without being asked. */
const LEVELS = { none: 0, read: 1, write: 2, danger: 3 };

/**
 * Classify one call. A read is a read only when the operation is named in READ_OPS; every
 * unlisted operation, and every write-ish tool with no operation at all, comes back as "write".
 * The bias is deliberate: an unknown operation on a tool that can write is a write.
 *
 * @param {string} name tool name
 * @param {object} [args] the arguments the model produced
 * @returns {"read"|"write"|"danger"}
 */
export function classifyToolCall(name, args = {}) {
  if (DANGEROUS.has(name)) return "danger";
  if (WHOLE_READ.has(name)) return "read";
  const op = typeof args.op === "string" && args.op ? args.op : DEFAULT_OP[name] || "";
  const readOps = READ_OPS[name];
  if (readOps && readOps.includes(op)) return "read";
  return "write";
}

/** The OpenAI wire format for one tool. */
function wireTool(tool) {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  };
}

/** The wire-format tool table for the whole registry, or a subset by name. */
export function wireToolTable(tools = TOOLS, only = null) {
  const wanted = Array.isArray(only) && only.length ? new Set(only) : null;
  return tools.filter((t) => !wanted || wanted.has(t.name)).map(wireTool);
}

/**
 * Render the tool table as text for a backend that will not accept a structured one. The format
 * is kept deliberately dull - a name, its parameters, one line of purpose - because the model has
 * to imitate it, and a clever format is a format models get wrong.
 */
export function renderToolPrompt(tools = TOOLS, only = null) {
  const wanted = Array.isArray(only) && only.length ? new Set(only) : null;
  const rows = tools
    .filter((t) => !wanted || wanted.has(t.name))
    .map((t) => {
      const props = (t.inputSchema && t.inputSchema.properties) || {};
      const required = new Set((t.inputSchema && t.inputSchema.required) || []);
      const params = Object.keys(props)
        .map((k) => `${k}${required.has(k) ? "" : "?"}`)
        .join(", ");
      const firstLine = String(t.description || "").split("\n")[0].slice(0, 220);
      return `- ${t.name}(${params})\n    ${firstLine}`;
    });
  return [
    "You may call these tools. To call one, emit a single block and nothing after it:",
    "",
    '<tool_call>{"name": "<tool name>", "arguments": {<arguments>}}</tool_call>',
    "",
    "Emit one block per call. Wait for the result before calling again.",
    "",
    "Tools:",
    ...rows,
  ].join("\n");
}

/**
 * Pull tool calls out of a text reply, for backends driven by renderToolPrompt().
 * Two shapes are accepted because both are common in the wild: the <tool_call> block above, and
 * a ```tool fenced JSON block. Anything that does not parse is returned in `problems` rather
 * than dropped, so the loop can tell the model what it got wrong.
 *
 * @param {string} text
 * @returns {{ calls: Array<{id: string, name: string, arguments: object, rawArguments: string, parseError: string|null}>, problems: string[] }}
 */
export function parseTextToolCalls(text) {
  const src = String(text || "");
  const calls = [];
  const problems = [];
  const push = (raw) => {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (e) {
      problems.push(`unparsable tool call (${String((e && e.message) || e)}): ${trimmed.slice(0, 200)}`);
      return;
    }
    const name = parsed && (parsed.name || parsed.tool || parsed.function);
    if (typeof name !== "string" || !name) {
      problems.push(`tool call has no name: ${trimmed.slice(0, 200)}`);
      return;
    }
    const args = (parsed && (parsed.arguments || parsed.args || parsed.input)) || {};
    if (args && typeof args === "object" && !Array.isArray(args)) {
      calls.push({
        id: `textcall_${calls.length}`,
        name,
        arguments: args,
        rawArguments: trimmed,
        parseError: null,
      });
    } else {
      problems.push(`tool call arguments are not an object: ${trimmed.slice(0, 200)}`);
    }
  };

  for (const m of src.matchAll(/<tool_call>([\s\S]*?)<\/tool_call>/gi)) push(m[1]);
  for (const m of src.matchAll(/```(?:tool|tool_call|json)\s*\n([\s\S]*?)```/gi)) {
    // Only a fenced block that names a tool counts; a fenced JSON example in prose does not.
    if (/"name"\s*:/.test(m[1])) push(m[1]);
  }

  return { calls, problems };
}

/** True when a reply is only a tool block (so its text must not be shown as the final answer). */
export function isToolOnlyReply(text) {
  const bare = String(text || "")
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/```(?:tool|tool_call|json)\s*\n[\s\S]*?```/gi, "")
    .trim();
  return bare === "";
}

/**
 * Keep a tool result inside a size a context window can hold, without lying about it.
 * A small result comes back whole. A large one comes back as its head plus a pointer to the
 * file that holds every byte, which is what makes a 3,000-row library query usable at all.
 *
 * @param {*} value whatever the tool returned
 * @param {object} [opts]
 * @param {number} [opts.maxChars] how much to keep inline; default 12000
 * @param {string} [opts.spillDir] where the full copy goes; default a fresh directory under os.tmpdir()
 * @param {string} [opts.label] name used in the spill file
 */
export function shapeToolResult(value, opts = {}) {
  const maxChars = Number.isFinite(opts.maxChars) ? opts.maxChars : 12000;
  const text = safeStringify(value, 2);
  if (typeof text !== "string") return { text: String(text), truncated: false, bytes: 0 };
  if (text.length <= maxChars) {
    return { text, truncated: false, bytes: Buffer.byteLength(text, "utf8") };
  }
  const bytes = Buffer.byteLength(text, "utf8");
  let note = "";
  try {
    const dir = opts.spillDir || fs.mkdtempSync(path.join(os.tmpdir(), "kid-agent-"));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${String(opts.label || "result").replace(/[^\w.-]+/g, "_")}.json`);
    fs.writeFileSync(file, text, "utf8");
    note = `\n\n[truncated: ${text.length} of ${text.length} characters shown; the complete result (${bytes} bytes) is at ${file}]`;
  } catch (e) {
    note = `\n\n[truncated: the complete result could not be written to disk (${String((e && e.message) || e)})]`;
  }
  return {
    text: text.slice(0, maxChars) + note,
    truncated: true,
    bytes,
    spillDir: opts.spillDir || null,
  };
}

/**
 * Build the bridge the loop talks to.
 *
 * @param {object} [opts]
 * @param {Array} [opts.tools] the registry to expose; default the whole KID registry
 * @param {string[]} [opts.only] limit to these tool names
 * @param {"none"|"read"|"write"|"danger"} [opts.allow] the highest level that runs unasked; default "read"
 * @param {(req: {name: string, args: object, level: string, reason: string}) => boolean|Promise<boolean>} [opts.approve]
 *        asked for every call above `allow`; returning false refuses that one call
 * @param {number} [opts.maxResultChars] inline budget per result; default 12000
 * @param {string} [opts.spillDir] where oversized results are written
 * @param {(event: object) => void} [opts.onCall] observer, called before and after each execution
 */
export function createToolBridge(opts = {}) {
  const registry = Array.isArray(opts.tools) && opts.tools.length ? opts.tools : TOOLS;
  const only = Array.isArray(opts.only) && opts.only.length ? opts.only : null;
  const allowed = LEVELS[opts.allow] !== undefined ? opts.allow : "read";
  const allowedLevel = LEVELS[allowed];
  const approve = typeof opts.approve === "function" ? opts.approve : null;
  const maxResultChars = Number.isFinite(opts.maxResultChars) ? opts.maxResultChars : 12000;
  const spillDir = opts.spillDir || null;
  const onCall = typeof opts.onCall === "function" ? opts.onCall : null;

  const visible = registry.filter((t) => !only || only.includes(t.name));
  const byName = new Map(visible.map((t) => [t.name, t]));

  /**
   * Decide one call. Returns { ok, level, reason } and never throws.
   */
  async function decide(name, args) {
    const tool = byName.get(name);
    if (!tool) {
      return {
        ok: false,
        level: "none",
        reason: `there is no tool named "${name}" here; available: ${visible.map((t) => t.name).join(", ")}`,
      };
    }
    const level = classifyToolCall(name, args);
    const dangerReason = DANGEROUS.get(name);
    if (LEVELS[level] <= allowedLevel) {
      return { ok: true, level, reason: "" };
    }
    const reason =
      level === "danger" && dangerReason
        ? `${name} is a danger-level tool (${dangerReason}) and this session allows up to "${allowed}"`
        : `${name} with op "${args && args.op}" is a ${level}-level call and this session allows up to "${allowed}"`;
    if (!approve) return { ok: false, level, reason };
    let granted = false;
    try {
      granted = await approve({ name, args, level, reason });
    } catch (e) {
      return { ok: false, level, reason: `${reason}; the approval hook failed (${String((e && e.message) || e)})` };
    }
    return granted
      ? { ok: true, level, reason: `approved by the caller's hook (${reason})` }
      : { ok: false, level, reason: `${reason}; the caller refused it` };
  }

  /**
   * Run one call and return a result the model can read. The returned object always carries
   * `ok`, so a refusal is data the loop can hand back rather than an exception it must catch.
   */
  async function run(call) {
    const name = String((call && call.name) || "");
    const args = (call && call.arguments) || {};
    const startedAt = Date.now();
    if (onCall) onCall({ phase: "before", name, args });

    if (call && call.parseError) {
      const text = `KID refused the call: its arguments were not valid JSON (${call.parseError}). Re-emit the call with a JSON object.`;
      if (onCall) onCall({ phase: "after", name, ok: false, ms: 0 });
      return { ok: false, name, level: "none", text, refused: true };
    }

    const verdict = await decide(name, args);
    if (!verdict.ok) {
      const text = `KID refused the call: ${verdict.reason}. Nothing was executed.`;
      if (onCall) onCall({ phase: "after", name, ok: false, level: verdict.level, ms: Date.now() - startedAt });
      return { ok: false, name, level: verdict.level, text, refused: true };
    }

    const tool = byName.get(name);
    let value;
    try {
      value = await tool.execute(args);
    } catch (e) {
      const text = `KID tool ${name} failed: ${String((e && e.message) || e)}`;
      if (onCall) onCall({ phase: "after", name, ok: false, level: verdict.level, ms: Date.now() - startedAt });
      return { ok: false, name, level: verdict.level, text, error: String((e && e.message) || e) };
    }

    const shaped = shapeToolResult(value, { maxChars: maxResultChars, spillDir, label: name });
    if (onCall) {
      onCall({ phase: "after", name, ok: true, level: verdict.level, ms: Date.now() - startedAt, truncated: shaped.truncated });
    }
    return {
      ok: true,
      name,
      level: verdict.level,
      text: shaped.text,
      truncated: shaped.truncated,
      bytes: shaped.bytes,
      value,
      note: verdict.reason || undefined,
    };
  }

  return {
    /** The tools this bridge will expose to a model. */
    get tools() {
      return visible;
    },
    /** Their wire-format table. */
    wire() {
      return wireToolTable(visible);
    },
    /** Their text-protocol rendering. */
    prompt() {
      return renderToolPrompt(visible);
    },
    /** Classify without executing, for a receipt or a plan. */
    classify(name, args) {
      return classifyToolCall(name, args);
    },
    decide,
    run,
    /** What this bridge is allowed to do, for a session header. */
    describe() {
      return {
        allow: allowed,
        toolCount: visible.length,
        tools: visible.map((t) => t.name),
        approve: Boolean(approve),
      };
    },
  };
}

export { LEVELS, READ_OPS, DANGEROUS, DEFAULT_OP };
