// kohane-index-desuno - the durable half of a KID agent session.
//
// The loop keeps its state in memory, but a session that forgets everything on exit cannot be
// resumed, reviewed, or shown to anyone after the fact. This file is the small durable layer
// that fixes that: one JSONL file, one event per line, appended as the session happens.
//
// Why JSONL rather than one JSON document: an append is atomic enough to survive a crash, and a
// torn final line costs one event instead of the whole history. `load()` names the torn line
// instead of pretending it was intact - a session file that quietly drops a record is worse
// than one that says which record it lost.
//
// The extension is `.kas` (kohane agent session), which joins the existing `.kbs` / `.kbm` /
// `.kbb` / `.kba` / `.kbv` / `.kbw` / `.kpb` family. Nothing here interprets those formats; the
// prefix is shared because one product owns them, not because the bytes are alike.

import fs from "node:fs";
import path from "node:path";

import { dshHome } from "../core.mjs";

/** Bump when the event vocabulary changes shape in a way an older reader cannot follow. */
export const SESSION_FORMAT = 1;

/** Where sessions live when the caller names no file. */
export function sessionsRoot() {
  return path.join(dshHome(), "agent", "sessions");
}

/** A filesystem-safe stamp, so two sessions in the same second do not collide. */
function stamp(date = new Date()) {
  const iso = date.toISOString().replace(/[-:]/g, "").replace(/\..+$/, "");
  return `${iso}-${String(date.getMilliseconds()).padStart(3, "0")}`;
}

/**
 * Open a session for writing. The file is created immediately, with the header as its first
 * line, so a reader never finds a session file that cannot say what it was.
 *
 * @param {object} [opts]
 * @param {string} [opts.file] explicit path; default `$DSH_HOME/agent/sessions/<stamp>.kas`
 * @param {object} [opts.header] what the session was: provider, model, persona, allow level, root
 */
export function createSession(opts = {}) {
  const file =
    opts.file ||
    path.join(sessionsRoot(), `${stamp()}.kas`);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  const events = [];
  let seq = 0;
  let closed = false;

  // Resuming must append, never rewrite. Opening an existing session with writeFileSync would
  // destroy the very history the caller asked to continue, so a resume reads what is there, keeps
  // its header, and carries on from the highest sequence number already used.
  const resuming = opts.append === true && fs.existsSync(file);
  let header;
  if (resuming) {
    const existing = loadSession(file);
    header = existing.header || {
      kind: "header",
      seq: 0,
      at: new Date().toISOString(),
      format: SESSION_FORMAT,
      ...(opts.header || {}),
    };
    events.push(...existing.events);
    seq = events.reduce((max, e) => (Number.isFinite(e.seq) && e.seq > max ? e.seq : max), -1) + 1;
  } else {
    header = {
      kind: "header",
      seq: seq++,
      at: new Date().toISOString(),
      format: SESSION_FORMAT,
      ...(opts.header || {}),
    };
    fs.writeFileSync(file, JSON.stringify(header) + "\n", "utf8");
    events.push(header);
  }

  /** Append one event. Returns the event as stored, so a caller can log the same object. */
  function append(kind, body = {}) {
    if (closed) throw new Error(`session ${file} is closed`);
    const event = { kind, seq: seq++, at: new Date().toISOString(), ...body };
    fs.appendFileSync(file, JSON.stringify(event) + "\n", "utf8");
    events.push(event);
    return event;
  }

  return {
    file,
    get events() {
      return events;
    },
    get headerValue() {
      return header;
    },
    append,
    user(text, extra = {}) {
      return append("user", { text: String(text), ...extra });
    },
    assistant(body) {
      return append("assistant", body);
    },
    tool(body) {
      return append("tool", body);
    },
    note(text, extra = {}) {
      return append("note", { text: String(text), ...extra });
    },
    final(body) {
      return append("final", body);
    },
    /** The wire messages this session has produced so far, for a resumed run. */
    messages() {
      return messagesFromEvents(events);
    },
    close(body = {}) {
      if (closed) return null;
      closed = true;
      const event = { kind: "close", seq: seq++, at: new Date().toISOString(), ...body, events: events.length };
      fs.appendFileSync(file, JSON.stringify(event) + "\n", "utf8");
      events.push(event);
      return event;
    },
  };
}

/**
 * Read a session file back. A line that does not parse is reported in `problems` and skipped;
 * the rest of the session is still usable, which is the reason for the line-per-event format.
 *
 * @param {string} file
 * @returns {{file: string, header: object|null, events: object[], problems: string[], messages: object[]}}
 */
export function loadSession(file) {
  const text = fs.readFileSync(file, "utf8");
  const events = [];
  const problems = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || typeof parsed.kind !== "string") {
        problems.push(`line ${i + 1}: not a session event`);
        continue;
      }
      events.push(parsed);
    } catch (e) {
      problems.push(`line ${i + 1}: ${String((e && e.message) || e)}`);
    }
  }
  const header = events.length && events[0].kind === "header" ? events[0] : null;
  return { file, header, events, problems, messages: messagesFromEvents(events) };
}

/**
 * Rebuild wire-format messages from stored events.
 *
 * The mapping is deliberately lossless in the direction that matters for correctness: an
 * assistant turn keeps the tool calls it asked for, and each tool result is attached to the id
 * of the call it answers, so a resumed session is a legal chat-completions history rather than
 * a transcript the endpoint would reject.
 *
 * @param {object[]} events
 */
export function messagesFromEvents(events) {
  const messages = [];
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    if (event.kind === "user") {
      messages.push({ role: "user", content: String(event.text || "") });
    } else if (event.kind === "assistant") {
      const message = { role: "assistant", content: String(event.content || "") };
      const calls = Array.isArray(event.toolCalls) ? event.toolCalls : [];
      if (calls.length) {
        message.tool_calls = calls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: typeof c.rawArguments === "string" ? c.rawArguments : JSON.stringify(c.arguments || {}) },
        }));
      }
      messages.push(message);
    } else if (event.kind === "tool") {
      messages.push({
        role: "tool",
        tool_call_id: String(event.callId || ""),
        content: String(event.text || ""),
      });
    } else if (event.kind === "note" && event.role === "system") {
      messages.push({ role: "system", content: String(event.text || "") });
    }
  }
  return messages;
}

/** A one-line description of a session file, for `kid-agent --list`. */
export function describeSessionFile(file) {
  const loaded = loadSession(file);
  const header = loaded.header || {};
  const finals = loaded.events.filter((e) => e.kind === "final");
  const last = finals.length ? finals[finals.length - 1] : null;
  return {
    file,
    startedAt: header.at || null,
    provider: header.provider || null,
    model: header.model || null,
    persona: header.persona || null,
    allow: header.allow || null,
    turns: loaded.events.filter((e) => e.kind === "user").length,
    toolCalls: loaded.events.filter((e) => e.kind === "tool").length,
    final: last ? String(last.text || "").slice(0, 120) : null,
    problems: loaded.problems.length,
  };
}

export { stamp };
