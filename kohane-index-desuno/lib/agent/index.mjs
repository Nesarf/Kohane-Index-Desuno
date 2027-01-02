// kohane-index-desuno - the agent loop that makes KID driveable without a harness.
//
// This is the piece the other four files were built for: backend contract (provider.mjs),
// tool bridge (tools.mjs), identity (persona.mjs) and durable state (session.mjs) meet here.
// The shape of one turn is deliberately boring, because a loop that is clever about control
// flow is a loop nobody can debug:
//
//   user text
//     -> ask the backend, with the tool table or the text protocol
//     -> if it asked for tools: run them, feed the results back, ask again
//     -> if it answered: that is the final answer, stop
//
// Two details are worth their lines. First, the tool protocol is negotiated rather than
// assumed: a local runner that rejects the `tools` field is not an error, it is a backend that
// needs the text protocol, and the loop switches once and keeps going. Second, every step is
// appended to a session file as it happens, so an interrupted run leaves a readable history
// rather than a hole.
//
// Nothing here reaches the network itself - it calls the provider. Nothing here decides what a
// tool may do - it asks the bridge. That separation is what lets a test drive the whole loop
// with the offline provider.

import { resolveProvider, ProviderError } from "./provider.mjs";
import { createToolBridge, parseTextToolCalls, isToolOnlyReply } from "./tools.mjs";
import { buildSystemPrompt, PERSONA_VERSION } from "./persona.mjs";
import { createSession } from "./session.mjs";

/** How many model calls one turn may spend before the loop gives up and says so. */
const DEFAULT_MAX_STEPS = 12;

/** One protocol switch per turn is a negotiation; two would be a loop. */
const MAX_PROTOCOL_SWITCHES = 1;

function addUsage(a, b) {
  return {
    prompt: (a.prompt || 0) + ((b && b.prompt) || 0),
    completion: (a.completion || 0) + ((b && b.completion) || 0),
    total: (a.total || 0) + ((b && b.total) || 0),
  };
}

/**
 * Build an agent.
 *
 * @param {object} [opts]
 * @param {string|object} [opts.provider] backend description (see provider.mjs resolveProvider)
 * @param {Array} [opts.tools] tool registry to expose; default the whole KID registry
 * @param {string[]} [opts.only] limit the exposed tools by name
 * @param {"none"|"read"|"write"|"danger"} [opts.allow] highest level that runs unasked; default "read"
 * @param {Function} [opts.approve] asked for every call above `allow`
 * @param {string} [opts.root] working directory recorded in the prompt and the session header
 * @param {"zh"|"ja"|"en"} [opts.language] default "zh"
 * @param {"full"|"plain"} [opts.flavor] default "full"
 * @param {string[]} [opts.notes] extra system-prompt lines
 * @param {number} [opts.maxSteps] model calls per turn; default 12
 * @param {number} [opts.temperature]
 * @param {number} [opts.maxTokens]
 * @param {number} [opts.maxResultChars] inline budget per tool result; default 12000
 * @param {string} [opts.spillDir] where oversized tool results are written
 * @param {number} [opts.spillMaxAgeMs] age after which stale spill dirs are swept at startup; default 7 days
 * @param {object} [opts.session] a session from session.mjs; default a fresh file
 * @param {string} [opts.sessionFile] explicit session path
 * @param {boolean} [opts.appendSession] append to an existing session file instead of rewriting it
 * @param {(event: object) => void} [opts.onEvent] observer for streaming a UI
 */
export function createAgent(opts = {}) {
  const provider = resolveProvider(opts.provider);
  const language = opts.language || "zh";
  const flavor = opts.flavor || "full";
  const maxSteps = Number.isFinite(opts.maxSteps) && opts.maxSteps > 0 ? opts.maxSteps : DEFAULT_MAX_STEPS;

  const bridge = createToolBridge({
    tools: opts.tools,
    only: opts.only,
    allow: opts.allow || "read",
    approve: opts.approve,
    maxResultChars: opts.maxResultChars,
    spillDir: opts.spillDir,
    spillMaxAgeMs: opts.spillMaxAgeMs,
    onCall: (e) => emit({ type: "tool", ...e }),
  });

  const systemText = buildSystemPrompt({
    bridge,
    root: opts.root,
    language,
    flavor,
    notes: opts.notes,
  });

  const session =
    opts.session ||
    createSession({
      file: opts.sessionFile,
      append: opts.appendSession,
      header: {
        provider: provider.label,
        model: provider.model,
        persona: PERSONA_VERSION,
        language,
        flavor,
        allow: bridge.describe().allow,
        toolCount: bridge.describe().toolCount,
        root: opts.root || null,
      },
    });

  /** Wire-format messages, without the system prompt (which is prepended per request). */
  const messages = [];
  /** "table" until a backend refuses the tool table; then "text". */
  let protocol = provider.acceptsToolTable ? "table" : "text";
  let toolCallsTotal = 0;
  const usageTotal = { prompt: 0, completion: 0, total: 0 };

  function emit(event) {
    if (typeof opts.onEvent === "function") {
      try {
        opts.onEvent(event);
      } catch {
        // An observer that throws must not take the turn down with it.
      }
    }
  }

  /** The tool instruction, in whichever form the negotiated protocol needs. */
  function systemForProtocol() {
    if (protocol === "table") return systemText;
    return `${systemText}\n\n${bridge.prompt()}`;
  }

  function wireMessages() {
    return [{ role: "system", content: systemForProtocol() }, ...messages];
  }

  /** Feed a tool result back in the shape the current protocol can accept. */
  function pushToolResult(callId, name, text) {
    if (protocol === "table") {
      messages.push({ role: "tool", tool_call_id: callId, content: text });
    } else {
      // The text protocol has no tool_call ids on the wire, so the result is a plain user
      // message that names the tool. The model reads it; the endpoint accepts it.
      messages.push({ role: "user", content: `[result of ${name}]\n${text}` });
    }
  }

  /**
   * Run one turn: everything the caller says, plus every tool call the model asks for, until a
   * model reply carries no tool call. Resolves with the answer and what it cost.
   *
   * @param {string} input what the user said
   * @param {object} [turnOpts]
   * @param {AbortSignal} [turnOpts.signal]
   */
  async function send(input, turnOpts = {}) {
    const text = String(input == null ? "" : input);
    session.user(text);
    messages.push({ role: "user", content: text });
    emit({ type: "user", text });

    const steps = [];
    const turnUsage = { prompt: 0, completion: 0, total: 0 };
    let switches = 0;

    for (let step = 0; step < maxSteps; step++) {
      const request = {
        messages: wireMessages(),
        temperature: opts.temperature,
        maxTokens: opts.maxTokens,
        signal: turnOpts.signal,
      };
      if (protocol === "table") request.tools = bridge.wire();

      let reply;
      try {
        reply = await provider.chat(request);
      } catch (e) {
        const code = e && e.code;
        if (code === "no-tools" && protocol === "table" && switches < MAX_PROTOCOL_SWITCHES) {
          switches += 1;
          protocol = "text";
          session.note(`backend ${provider.label} refused the tool table; switching to the text protocol`, {
            role: "system",
            reason: String((e && e.message) || e),
          });
          emit({ type: "protocol", protocol, reason: String((e && e.message) || e) });
          step -= 1; // the refused request never reached the model, so it costs no step
          continue;
        }
        session.note(`backend error: ${String((e && e.message) || e)}`, {
          role: "system",
          code: code || "error",
        });
        emit({ type: "error", code: code || "error", message: String((e && e.message) || e) });
        throw e;
      }

      turnUsage.prompt += reply.usage.prompt;
      turnUsage.completion += reply.usage.completion;
      turnUsage.total += reply.usage.total;

      let calls = Array.isArray(reply.toolCalls) ? reply.toolCalls.slice() : [];
      let content = String(reply.content || "");
      let problems = [];

      if (protocol === "text") {
        const parsed = parseTextToolCalls(content);
        if (parsed.calls.length) calls = parsed.calls;
        problems = parsed.problems;
        if (problems.length) {
          // Say what went wrong to the model, in the same channel it used, rather than failing.
          session.note(`text protocol problems: ${problems.join("; ")}`, { role: "system" });
          messages.push({ role: "user", content: `Your tool call could not be read: ${problems.join("; ")}` });
        }
      }

      steps.push({
        step,
        protocol,
        contentLength: content.length,
        toolCalls: calls.map((c) => ({ name: c.name, arguments: c.arguments })),
        usage: reply.usage,
      });

      if (!calls.length) {
        const stopped = content.trim() ? "final" : "empty";
        session.assistant({ content, toolCalls: [], finishReason: reply.finishReason, usage: reply.usage });
        messages.push({ role: "assistant", content });
        session.final({ text: content, stopped, usage: turnUsage, steps: steps.length });
        emit({ type: "final", text: content, stopped, usage: turnUsage });
        usageTotal.prompt += turnUsage.prompt;
        usageTotal.completion += turnUsage.completion;
        usageTotal.total += turnUsage.total;
        return {
          text: content,
          stopped,
          steps,
          toolCalls: toolCallsTotal,
          usage: turnUsage,
          usageTotal: { ...usageTotal },
          sessionFile: session.file,
          protocol,
        };
      }

      // The model asked for tools. Store the assistant turn with the calls it made, so the next
      // request - and the session file - carry the ids the results will answer.
      session.assistant({
        content,
        toolCalls: calls.map((c) => ({
          id: c.id,
          name: c.name,
          arguments: c.arguments,
          rawArguments: c.rawArguments,
        })),
        finishReason: reply.finishReason,
        usage: reply.usage,
      });
      if (protocol === "table") {
        const message = { role: "assistant", content };
        message.tool_calls = calls.map((c) => ({
          id: c.id,
          type: "function",
          function: {
            name: c.name,
            arguments: typeof c.rawArguments === "string" ? c.rawArguments : JSON.stringify(c.arguments || {}),
          },
        }));
        messages.push(message);
      } else {
        messages.push({ role: "assistant", content });
      }

      for (const call of calls) {
        toolCallsTotal += 1;
        const result = await bridge.run(call);
        session.tool({
          callId: call.id,
          name: call.name,
          level: result.level,
          ok: result.ok,
          refused: Boolean(result.refused),
          error: result.error || null,
          truncated: Boolean(result.truncated),
          text: result.text,
        });
        emit({ type: "toolResult", name: call.name, ok: result.ok, refused: Boolean(result.refused) });
        pushToolResult(call.id, call.name, result.text);
      }
    }

    // The step budget ran out with the model still asking for tools. That is a real answer about
    // what happened, so it is reported as one rather than silently returning the last tool output.
    const exhausted =
      language === "ja"
        ? `モデル呼び出しの上限（${maxSteps} 回）に達しました。最後のツール結果は上のとおりです。`
        : language === "en"
          ? `The model-call budget (${maxSteps}) ran out while tools were still being requested. The last tool results stand as shown.`
          : `模型调用次数用完了上限（${maxSteps} 次），最后一批工具结果就是上面那些。`;
    session.final({ text: exhausted, stopped: "max-steps", usage: turnUsage, steps: steps.length });
    emit({ type: "final", text: exhausted, stopped: "max-steps", usage: turnUsage });
    usageTotal.prompt += turnUsage.prompt;
    usageTotal.completion += turnUsage.completion;
    usageTotal.total += turnUsage.total;
    return {
      text: exhausted,
      stopped: "max-steps",
      steps,
      toolCalls: toolCallsTotal,
      usage: turnUsage,
      usageTotal: { ...usageTotal },
      sessionFile: session.file,
      protocol,
    };
  }

  return {
    send,
    /** What this agent is: backend, protocol, permissions, session file. */
    describe() {
      return {
        provider: provider.label,
        protocol,
        persona: PERSONA_VERSION,
        session: session.file,
        ...bridge.describe(),
      };
    },
    get messages() {
      return messages.slice();
    },
    get session() {
      return session;
    },
    get bridge() {
      return bridge;
    },
    get systemPrompt() {
      return systemForProtocol();
    },
    close(body = {}) {
      try {
        bridge.close();
      } catch {
        // Removing a spill directory must never keep a session from closing.
      }
      return session.close({ usage: usageTotal, toolCalls: toolCallsTotal, ...body });
    },
  };
}

export { ProviderError };
export { resolveProvider, openaiCompatible, echoProvider } from "./provider.mjs";
export { createToolBridge, classifyToolCall, wireToolTable, renderToolPrompt, parseTextToolCalls, shapeToolResult, cleanupSpillDirs, spillBaseDir } from "./tools.mjs";
export { kohanePersona, buildSystemPrompt, PERSONA_VERSION } from "./persona.mjs";
export { createSession, loadSession, messagesFromEvents, describeSessionFile, sessionsRoot, SESSION_FORMAT } from "./session.mjs";
