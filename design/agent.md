# The built-in agent

KID's 17 tools have always been callable from outside — over MCP, or from a shell. Both of those
require something else to be the thinker: a harness, a person, a script that already knows what to
ask for. This layer removes that requirement. KID can now take a sentence, decide which tools it
needs, run them, read the results and answer.

The difference between "a tool set" and "an agent" is not the number of tools. It is whether there
is a loop: ask the model, run what it asked for, feed the results back, ask again, stop when it
answers instead of calling tools.

## Six files, one loop

| file | job |
| --- | --- |
| `lib/agent/provider.mjs` | one `chat()` shape for every backend |
| `lib/agent/tools.mjs` | present the registry, judge a call, execute it |
| `lib/agent/persona.mjs` | who is speaking, and what it may claim |
| `lib/agent/session.mjs` | durable state in `.kas`, one event per line |
| `lib/agent/index.mjs` | the loop, where the four above meet |
| `cli/agent.mjs` | the entry point a person types into |

Each file was written to be replaceable on its own. A different wire format means another
provider; a different permission model means another bridge; a different personality means another
persona. None of those touch the loop.

## The backend contract

```js
const reply = await provider.chat({ messages, tools, temperature, maxTokens, signal });
// reply.content      string, possibly empty when the model only asked for tools
// reply.toolCalls    [{ id, name, arguments, rawArguments, parseError }]
// reply.finishReason "stop" | "tool_calls" | ...
// reply.usage        { prompt, completion, total }
```

`chat()` throws `ProviderError` with one of eight codes: `network`, `auth`, `rate`, `endpoint`,
`no-tools`, `bad-request`, `bad-response`, `aborted`. Seven of those are failures. `no-tools` is a
statement about the backend — it refuses the tool table — and the loop answers it by changing
protocol rather than giving up.

Constructing a provider is pure: no socket is opened until `chat()` is called, and the offline
backend (`kind: "echo"`) never opens one at all. That is what lets the self-test drive the whole
loop with no network and no key.

The wire format is the OpenAI chat-completions shape. That choice is not brand preference: Ollama,
llama.cpp's server, LM Studio and vLLM all imitate it, and the hosted providers speak it, so
supporting local weights costs one adapter instead of one per runtime.

## Two protocols, negotiated

`table` sends the structured tool table (`tools` + `tool_choice`). This is what a modern backend
wants and what both the hosted API and the current local runners accept.

`text` sends the tool list inside the system prompt and asks the model to emit

```
<tool_call>{"name": "...", "arguments": {...}}</tool_call>
```

then parses those blocks out of the reply. `parseTextToolCalls` also accepts a fenced JSON block,
because models produce both. An unparsable call is not dropped: the problems are reported back to
the model in the same channel, so it can correct itself.

The loop starts in `table` and switches to `text` once — and only once — when a backend answers
HTTP 400 with a message naming tools or functions. One switch is a negotiation; two would be a
loop. This is the step that makes "local models work too" true in practice rather than in a
description: an older runner that has never heard of function calling is usable through the text
protocol.

## The permission ladder

```js
const LEVELS = { none: 0, read: 1, write: 2, danger: 3 };
```

`--allow` sets the highest level that runs unasked. Anything above it is offered to an approval
hook; when there is no hook, the call is refused and the refusal is returned to the model as data
rather than thrown.

What makes a call read-only is decided per operation, not per tool, because several tools have
both kinds. `library_index op=status` and `op=audit` read; the same tool's default `op=rebuild`
writes. The whole-tool read set is short — `library_query`, `library_sniff`, `library_vcs`,
`library_environment`, `library_encoding` — and everything unlisted is treated as a write, which is
the safe direction for a table nobody has reviewed.

Two tools sit at the danger level for reasons worth naming: `library_decrypt` hands out a sealed
object, which is the one thing the sensitive-content rule exists to prevent, and `library_adb` can
install, uninstall or reboot a device.

## The session file

`$DSH_HOME/agent/sessions/<stamp>.kas`, one JSON event per line, appended as the turn happens.

| event | carries |
| --- | --- |
| `header` | provider, model, persona version, allow level, tool count, root |
| `user` | the text |
| `assistant` | content, the tool calls it asked for, finish reason, usage |
| `tool` | call id, name, level, ok, refused, truncated, the shaped result |
| `note` | a protocol switch, a parse problem, a backend error |
| `final` | the answer, how the turn stopped, usage |
| `close` | why the session ended |

Two properties follow from the one-line-per-event choice: a torn final line costs one event rather
than the history, and `loadSession` names the line it could not read instead of silently returning
a shorter session.

`--resume` appends. Opening an existing file with a plain write would destroy the history the caller
asked to continue, so `createSession({ append: true })` reads what is there, keeps the header it
finds, and continues from the highest sequence number already used.

## Results that do not fit

A `library_query` over this machine answers 3,000 rows. Putting that in a context window is not an
option, and dropping it silently is worse. `shapeToolResult` keeps the first 12,000 characters
inline and writes the complete JSON to a scratch file, telling the model the path. `truncated: true`
travels with the result, so a receipt never claims a result was whole.

The spill goes to a fresh `kid-agent-*` directory under `KID_AGENT_SPILL_DIR` (or the system temp
root when that is unset), unless the caller names `--spill-dir` or `spillDir`, in which case it is
written there. The bridge records what it created and `agent.close()` removes those directories or
files; a new bridge also sweeps `kid-agent-*` directories older than seven days (`spillMaxAgeMs`
overrides the age). A caller-owned directory is never removed, only the files this run wrote into it.

## What was measured

Offline (`--dry-run`): the loop runs, one model call, no tool call, no socket.

Remote (hosted API, read-only): two model calls. The first asked for `library_environment`; the
second read its output and answered with harness `cli`, 2134 records, encoding 936, 113 signatures —
the tool's numbers, not invented ones.

Resume: a session with 5 events grew to 9 on resume, with the header still written once.

## What this does not do yet

- **No streaming.** `stream: false` is hardcoded; the loop waits for a complete reply. A long answer
  arrives all at once.
- **Tool calls run in sequence.** A model that asks for three calls in one reply waits for all
  three; nothing runs in parallel.
- **No token budget.** The loop has a step cap (12 model calls) but no context-window management:
  a long enough session will eventually be refused by the backend instead of being trimmed.
- **One wire format.** Anthropic's messages API shapes tool results differently and would need its
  own adapter; the provider boundary is where that goes.
- **No interactive REPL.** `cli/agent.mjs` runs one turn per invocation. A conversation is a session
  file plus `--resume`, not a prompt that keeps drawing.
