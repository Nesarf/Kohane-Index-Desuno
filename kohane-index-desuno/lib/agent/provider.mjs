// kohane-index-desuno - the model backend contract behind KID's built-in agent.
//
// One shape serves every backend. A hosted API and a model running on this machine both
// answer `chat()` with `{ content, toolCalls, usage }`, so the loop above never learns which
// one it is talking to. That is the whole point of this file: the loop, the tool bridge and
// the session stay identical whether KID is driven by a remote endpoint or by a local
// weights file, and swapping the backend is a configuration change rather than a second
// code path. The user-facing promise - "接 API 还是接本地模型，输入输出都统一" - is kept or
// broken exactly here.
//
// The wire format is the OpenAI chat-completions shape, because it is the one every local
// runner imitates (Ollama, llama.cpp's server, LM Studio, vLLM) and the one the hosted
// providers speak. "Support local models too" therefore costs one adapter rather than one
// per runtime.
//
// Nothing here imports a runtime-specific network module: `fetch` is global in Node 18+,
// Deno and Bun alike, which is why this layer adds no dependency and no `node:https`.
// No I/O happens until `chat()` is called - constructing a provider is pure.

/** Where each well-known kind listens when no baseUrl is given. */
const KIND_DEFAULT_BASE = {
  deepseek: "https://api.deepseek.com/v1",
  openai: "https://api.openai.com/v1",
  moonshot: "https://api.moonshot.cn/v1",
  ollama: "http://127.0.0.1:11434/v1",
  llamacpp: "http://127.0.0.1:8080/v1",
  lmstudio: "http://127.0.0.1:1234/v1",
  vllm: "http://127.0.0.1:8000/v1",
};

/** Where each kind keeps its key when one is not passed in. */
const KIND_KEY_ENV = {
  deepseek: "DEEPSEEK_API_KEY",
  openai: "OPENAI_API_KEY",
  moonshot: "MOONSHOT_API_KEY",
};

/** A model name that is a reasonable default for each kind (a runner will reject an unknown one). */
const KIND_DEFAULT_MODEL = {
  deepseek: "deepseek-chat",
  openai: "gpt-4o-mini",
  moonshot: "moonshot-v1-8k",
  ollama: "qwen2.5:7b",
  llamacpp: "local-model",
  lmstudio: "local-model",
  vllm: "local-model",
};

/** A backend failure with a machine-readable reason, so the loop can decide what to do next. */
export class ProviderError extends Error {
  /**
   * @param {string} code one of: network | auth | rate | endpoint | no-tools | bad-request | bad-response | aborted
   * @param {string} message what a reader needs to fix it
   * @param {object} [detail] extra fields kept for the session log
   */
  constructor(code, message, detail = {}) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
    this.detail = detail;
  }
}

/** Strip trailing slashes so `baseUrl + "/chat/completions"` never doubles a separator. */
function joinUrl(baseUrl, suffix) {
  return String(baseUrl).replace(/\/+$/, "") + suffix;
}

/** Turn one wire-format tool_call into the loop's shape, keeping an unparsable argument visible. */
function normalizeToolCall(call, index) {
  const fn = (call && call.function) || {};
  const name = typeof fn.name === "string" ? fn.name : "";
  const rawArguments = typeof fn.arguments === "string" ? fn.arguments : "";
  let args = {};
  let parseError = null;
  if (rawArguments.trim() === "") {
    args = {};
  } else {
    try {
      const parsed = JSON.parse(rawArguments);
      args = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      if (parsed !== null && typeof parsed !== "object") parseError = "arguments were not a JSON object";
    } catch (e) {
      parseError = String((e && e.message) || e);
    }
  }
  return {
    id: (call && call.id) || `call_${index}`,
    name,
    arguments: args,
    rawArguments,
    parseError,
  };
}

/**
 * The OpenAI-compatible backend: hosted APIs and every local runner that imitates them.
 *
 * @param {object} spec
 * @param {string} [spec.kind] one of KIND_DEFAULT_BASE's keys, or "custom" with an explicit baseUrl
 * @param {string} [spec.baseUrl] override the kind's default endpoint
 * @param {string} [spec.apiKey] override the kind's environment variable
 * @param {string} [spec.model] model name the endpoint knows
 * @param {boolean} [spec.tools] false to never send a tool table (some local runners reject the field)
 * @param {object} [spec.headers] extra request headers (a gateway that wants its own routing key)
 * @param {number} [spec.timeoutMs] request budget; default 180000
 */
export function openaiCompatible(spec = {}) {
  const kind = spec.kind || "openai";
  const baseUrl = String(
    spec.baseUrl || KIND_DEFAULT_BASE[kind] || ""
  ).replace(/\/+$/, "");
  if (!baseUrl) {
    throw new ProviderError(
      "bad-request",
      `openaiCompatible: kind "${kind}" has no default endpoint - pass baseUrl explicitly`,
      { kind }
    );
  }
  const keyEnv = KIND_KEY_ENV[kind];
  const apiKey = spec.apiKey || (keyEnv ? process.env[keyEnv] : "") || "";
  const model = spec.model || KIND_DEFAULT_MODEL[kind] || "local-model";
  const toolsAllowed = spec.tools !== false;
  const timeoutMs = Number.isFinite(spec.timeoutMs) ? spec.timeoutMs : 180000;
  const extraHeaders = spec.headers || {};

  return {
    /** How this backend is named in a session header and in the receipt. */
    label: `${kind}:${model}`,
    kind,
    model,
    baseUrl,
    /** True when this backend accepts a structured tool table; the loop uses it to choose a protocol. */
    acceptsToolTable: toolsAllowed,

    /**
     * One request, one answer. Never throws for a model that simply chose not to call a tool -
     * that is a normal reply. Throws ProviderError only when the exchange itself failed.
     *
     * @param {object} req
     * @param {Array} req.messages wire-format messages
     * @param {Array} [req.tools] wire-format tool table (ignored when acceptsToolTable is false)
     * @param {number} [req.temperature]
     * @param {number} [req.maxTokens]
     * @param {AbortSignal} [req.signal] caller cancellation, combined with the timeout
     */
    async chat(req = {}) {
      const body = { model, messages: req.messages || [], stream: false };
      if (Number.isFinite(req.temperature)) body.temperature = req.temperature;
      if (Number.isFinite(req.maxTokens)) body.max_tokens = req.maxTokens;
      if (toolsAllowed && Array.isArray(req.tools) && req.tools.length) {
        body.tools = req.tools;
        body.tool_choice = req.toolChoice || "auto";
      }

      const headers = { "content-type": "application/json", ...extraHeaders };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      // The timeout is expressed as an AbortSignal so a hung local runner cannot wedge the loop;
      // a caller-supplied signal is honoured too, and aborting either one ends the request.
      const signals = [];
      if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) {
        signals.push(AbortSignal.timeout(timeoutMs));
      }
      if (req.signal) signals.push(req.signal);
      let signal;
      if (signals.length === 1) signal = signals[0];
      else if (signals.length > 1 && typeof AbortSignal.any === "function") signal = AbortSignal.any(signals);
      else signal = signals[0];

      const url = joinUrl(baseUrl, "/chat/completions");
      let res;
      try {
        res = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal,
        });
      } catch (e) {
        const aborted = (e && (e.name === "AbortError" || e.name === "TimeoutError")) || (signal && signal.aborted);
        throw new ProviderError(
          aborted ? "aborted" : "network",
          aborted
            ? `${kind}: request to ${url} was cancelled after ${timeoutMs} ms or by the caller`
            : `${kind}: cannot reach ${url} (${String((e && e.message) || e)})`,
          { url, kind }
        );
      }

      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }

      if (!res.ok) {
        const errObj = json && json.error;
        const detailMsg =
          (errObj && (errObj.message || errObj.type)) ||
          (json && json.message) ||
          text.slice(0, 400) ||
          res.statusText;
        const said = String(detailMsg);
        // A 400 that names tools/function is the runner refusing the tool table rather than
        // refusing the request - the loop answers by falling back to the text protocol.
        if (res.status === 400 && /tool|function/i.test(said)) {
          throw new ProviderError(
            "no-tools",
            `${kind}: this endpoint rejects the tool table (${said.slice(0, 200)}) - falling back to the text protocol`,
            { status: res.status, kind }
          );
        }
        if (res.status === 401 || res.status === 403) {
          throw new ProviderError(
            "auth",
            `${kind}: not authorised (HTTP ${res.status}) - ${apiKey ? `the key from ${keyEnv || "spec.apiKey"} was refused` : `no key was supplied; set ${keyEnv || "apiKey"}`}`,
            { status: res.status, kind }
          );
        }
        if (res.status === 404) {
          throw new ProviderError(
            "endpoint",
            `${kind}: ${url} is not a chat-completions endpoint (HTTP 404) - check baseUrl and model "${model}"`,
            { status: res.status, kind, url }
          );
        }
        if (res.status === 429) {
          throw new ProviderError(
            "rate",
            `${kind}: rate limited or out of quota (HTTP 429) - ${said.slice(0, 200)}`,
            { status: res.status, kind }
          );
        }
        throw new ProviderError(
          "bad-request",
          `${kind}: the endpoint refused the request (HTTP ${res.status}) - ${said.slice(0, 300)}`,
          { status: res.status, kind, body: said.slice(0, 1000) }
        );
      }

      const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
      if (!choice) {
        throw new ProviderError(
          "bad-response",
          `${kind}: the reply carries no choices[0] - ${text.slice(0, 300) || "empty body"}`,
          { kind, url }
        );
      }
      const message = choice.message || {};
      const content =
        typeof message.content === "string"
          ? message.content
          : Array.isArray(message.content)
            ? message.content.map((p) => (p && (p.text || p.content)) || "").join("")
            : "";
      const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      const toolCalls = rawCalls.map(normalizeToolCall).filter((c) => c.name);

      return {
        content,
        toolCalls,
        finishReason: choice.finish_reason || null,
        // The wire-format assistant message, kept verbatim so the loop can echo it back in the
        // next request without reconstructing a shape the endpoint might reject.
        assistantMessage: message,
        usage: {
          prompt: (json.usage && json.usage.prompt_tokens) || 0,
          completion: (json.usage && json.usage.completion_tokens) || 0,
          total: (json.usage && json.usage.total_tokens) || 0,
        },
        raw: json,
      };
    },
  };
}

/**
 * An offline backend for tests and for `--dry-run`: it never opens a socket, and answers from a
 * script so a self-check can drive the whole loop (tool calls included) with no network and no key.
 *
 * @param {object} [spec]
 * @param {Array} [spec.script] replies in call order; each is { content } or { toolCalls: [...] }
 * @param {string} [spec.content] the reply used when the script runs out
 */
export function echoProvider(spec = {}) {
  const script = Array.isArray(spec.script) ? spec.script.slice() : [];
  const fallback = typeof spec.content === "string" ? spec.content : "";
  let calls = 0;
  return {
    label: "echo:offline",
    kind: "echo",
    model: "offline",
    baseUrl: "",
    acceptsToolTable: true,
    /** How many times chat() was called, so a test can assert the loop stopped where it should. */
    get callCount() {
      return calls;
    },
    async chat() {
      calls += 1;
      const step = script.length ? script.shift() : null;
      const content = step && typeof step.content === "string" ? step.content : fallback;
      const toolCalls = (step && Array.isArray(step.toolCalls) ? step.toolCalls : []).map((c, i) => ({
        id: c.id || `echo_${calls}_${i}`,
        name: c.name,
        arguments: c.arguments || {},
        rawArguments: JSON.stringify(c.arguments || {}),
        parseError: null,
      }));
      return {
        content,
        toolCalls,
        finishReason: toolCalls.length ? "tool_calls" : "stop",
        assistantMessage: { role: "assistant", content },
        usage: { prompt: 0, completion: 0, total: 0 },
        raw: { echo: true, call: calls },
      };
    },
  };
}

/**
 * Resolve a backend description into a provider object.
 *
 * Accepted forms:
 *   "deepseek"                                  a kind name only
 *   { kind: "ollama", model: "qwen2.5:14b" }    a kind with options
 *   { kind: "custom", baseUrl, model, apiKey }  any OpenAI-compatible endpoint
 *   { kind: "echo", script: [...] }             the offline backend
 *   a provider object already carrying chat()   passed straight through
 *
 * @param {string|object} spec
 */
export function resolveProvider(spec) {
  if (spec && typeof spec.chat === "function") return spec;
  const normalized = typeof spec === "string" ? { kind: spec } : { ...(spec || {}) };
  if (!normalized.kind) {
    // No kind named: prefer a configured hosted key, then a local runner, and say which was chosen
    // through `label` so a receipt never hides the decision.
    if (process.env.DEEPSEEK_API_KEY) normalized.kind = "deepseek";
    else if (process.env.OPENAI_API_KEY) normalized.kind = "openai";
    else normalized.kind = "ollama";
  }
  if (normalized.kind === "echo") return echoProvider(normalized);
  return openaiCompatible(normalized);
}

export { KIND_DEFAULT_BASE, KIND_DEFAULT_MODEL, KIND_KEY_ENV };
