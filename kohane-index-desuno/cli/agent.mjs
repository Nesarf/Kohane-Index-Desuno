#!/usr/bin/env node
// kohane-index-desuno - run KID's own agent from a terminal.
//
// This is the entry point that makes the built-in agent usable without a harness: it takes a
// sentence, resolves a backend, runs the loop, prints what happened, and leaves a session file
// behind. The same command drives a hosted API and a model running on this machine - only the
// flags differ - which is the whole point of the provider layer underneath.
//
// Usage:
//   node cli/agent.mjs "帮我看看这个目录里有什么" --provider ollama --model qwen2.5:7b
//   node cli/agent.mjs "README 里写了几个工具" --provider deepseek --allow read
//   node cli/agent.mjs --dry-run "自检一遍回路"
//   node cli/agent.mjs --whoami
//   node cli/agent.mjs --list-sessions
//   node cli/agent.mjs --resume <session.kas> "接着说下去"
//
// Exit codes: 0 the turn produced an answer, 1 the backend or the loop failed, 2 bad usage.

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { createAgent } from "../lib/agent/index.mjs";
import { sessionsRoot, describeSessionFile, loadSession } from "../lib/agent/session.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, "..");

/** Flags that take no value. */
const BOOLEAN_FLAGS = new Set(["json", "dry-run", "whoami", "list-sessions", "yes", "plain", "help", "quiet"]);

function parseArgv(tokens) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const body = token.slice(2);
    const eq = body.indexOf("=");
    if (eq >= 0) {
      flags[body.slice(0, eq)] = body.slice(eq + 1);
      continue;
    }
    if (BOOLEAN_FLAGS.has(body)) {
      flags[body] = true;
      continue;
    }
    const next = tokens[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[body] = next;
      i += 1;
    } else {
      flags[body] = true;
    }
  }
  return { flags, positionals };
}

function usage() {
  return [
    "kohane-index-desuno agent (kohane as KID's built-in agent)",
    "",
    "Usage:",
    '  node cli/agent.mjs "<what you want>" [flags]',
    '  echo "<text>" | node cli/agent.mjs - [flags]',
    "",
    "Backend:",
    "  --provider <kind>     deepseek | openai | moonshot | ollama | llamacpp | lmstudio | vllm | echo",
    "  --base-url <url>      override the endpoint (any OpenAI-compatible server)",
    "  --model <name>        model the endpoint knows",
    "  --api-key <key>       prefer the provider's own environment variable",
    "  --dry-run             use the offline backend: proves the loop without a socket",
    "",
    "Permission:",
    "  --allow <level>       none | read (default) | write | danger",
    "  --yes                 approve every write without asking (danger still needs --allow danger)",
    "  --only <a,b,c>        expose only these tools",
    "",
    "Spill:",
    "  --spill-dir <dir>     where oversized results go; default KID_AGENT_SPILL_DIR, then the system temp root",
    "",
    "Session:",
    "  --session <file>      write the session here",
    "  --resume <file>       continue an existing session",
    "  --list-sessions       list what is stored",
    "",
    "Speaking:",
    "  --language <zh|ja|en> default zh",
    "  --plain               drop the bearing, keep the conduct",
    "  --root <dir>          working directory recorded in the prompt",
    "  --max-steps <n>       model calls per turn (default 12)",
    "",
    "Output:",
    "  --json                print one JSON object instead of prose",
    "  --whoami              print what this agent is and exit",
    "",
    "Note: an approval prompt asks about one tool call at a time and is never answered for you.",
  ].join("\n");
}

/** Ask one yes/no question on the terminal. Only ever called when stdin is interactive. */
function askYesNo(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question(`${question} [y/N] `, (answer) => {
      rl.close();
      resolve(/^\s*(y|yes)\s*$/i.test(answer || ""));
    });
  });
}

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function printSessionList() {
  const dir = sessionsRoot();
  if (!fs.existsSync(dir)) {
    console.log(`no sessions under ${dir} yet`);
    return;
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".kas"))
    .map((f) => path.join(dir, f));
  if (!files.length) {
    console.log(`no sessions under ${dir} yet`);
    return;
  }
  const rows = files.map(describeSessionFile).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  for (const row of rows) {
    const when = row.startedAt ? row.startedAt.replace("T", " ").replace(/\..+$/, "") : "unknown time";
    console.log(`${when}  ${row.provider || "?"}/${row.model || "?"}  turns=${row.turns} calls=${row.toolCalls}  ${path.basename(row.file)}`);
    if (row.final) console.log(`    ${row.final.replace(/\s+/g, " ").slice(0, 100)}`);
    if (row.problems) console.log(`    ${row.problems} unreadable line(s)`);
  }
}

async function main() {
  const { flags, positionals } = parseArgv(process.argv.slice(2));

  if (flags.help) {
    console.log(usage());
    return 0;
  }
  if (flags["list-sessions"]) {
    printSessionList();
    return 0;
  }

  // Backend: --dry-run is the offline provider, and it must win over any --provider so a test
  // can never accidentally reach the network.
  let providerSpec;
  if (flags["dry-run"]) {
    providerSpec = { kind: "echo", content: "[offline] the loop ran and no socket was opened" };
  } else if (flags.provider) {
    providerSpec = {
      kind: String(flags.provider),
      baseUrl: typeof flags["base-url"] === "string" ? flags["base-url"] : undefined,
      model: typeof flags.model === "string" ? flags.model : undefined,
      apiKey: typeof flags["api-key"] === "string" ? flags["api-key"] : undefined,
    };
  } else {
    providerSpec = undefined; // resolveProvider picks from the environment and says which
  }

  const allow = typeof flags.allow === "string" ? flags.allow : "read";
  const sessionFile = typeof flags.session === "string" ? path.resolve(flags.session) : undefined;
  const resumeFile = typeof flags.resume === "string" ? path.resolve(flags.resume) : undefined;

  if (resumeFile && !fs.existsSync(resumeFile)) {
    console.error(`cannot resume: ${resumeFile} does not exist`);
    return 2;
  }

  const onEvent = flags.quiet || flags.json ? () => {} : (event) => {
    if (event.type === "tool" && event.phase === "before") {
      const args = JSON.stringify(event.args || {});
      process.stderr.write(`  -> ${event.name} ${args.length > 160 ? args.slice(0, 160) + "..." : args}\n`);
    } else if (event.type === "tool" && event.phase === "after" && event.level && event.level !== "read") {
      process.stderr.write(`     ${event.ok ? "done" : "refused or failed"} in ${event.ms} ms (${event.level})\n`);
    } else if (event.type === "protocol") {
      process.stderr.write(`  backend refused the tool table: ${event.reason}\n`);
    }
  };

  const agent = createAgent({
    provider: providerSpec,
    allow,
    only: typeof flags.only === "string" ? String(flags.only).split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    approve:
      flags.yes && allow !== "danger"
        ? async () => true
        : process.stdin.isTTY && !flags.yes
          ? async (req) => {
              process.stderr.write(`\n${req.reason}\n`);
              return askYesNo(`allow ${req.name} (${req.level})?`);
            }
          : undefined,
    root: typeof flags.root === "string" ? path.resolve(String(flags.root)) : PKG,
    spillDir: typeof flags["spill-dir"] === "string" ? path.resolve(String(flags["spill-dir"])) : undefined,
    language: typeof flags.language === "string" ? flags.language : "zh",
    flavor: flags.plain ? "plain" : "full",
    maxSteps: typeof flags["max-steps"] === "string" ? Number(flags["max-steps"]) : undefined,
    sessionFile: sessionFile || resumeFile,
    // A resumed session appends to the file it names; a fresh one writes a new header.
    appendSession: Boolean(resumeFile),
    onEvent,
  });

  if (flags.whoami) {
    const described = agent.describe();
    console.log(JSON.stringify(described, null, 2));
    agent.close({ reason: "whoami" });
    return 0;
  }

  if (resumeFile) {
    const loaded = loadSession(resumeFile);
    if (loaded.problems.length) {
      process.stderr.write(`${loaded.problems.length} line(s) in ${resumeFile} could not be read and were skipped\n`);
    }
    // The resumed agent starts from the recorded history. A session written by an older format
    // still loads; a mismatch is named rather than silently reinterpreted.
    const past = loaded.messages;
    if (past.length) {
      process.stderr.write(`resuming ${path.basename(resumeFile)} with ${past.length} message(s) of history\n`);
      for (const message of past) agent.messages.push(message);
    }
  }

  // The prompt: positionals joined, or "-" meaning stdin.
  let prompt = positionals.join(" ").trim();
  if (prompt === "-" || (!prompt && !process.stdin.isTTY)) {
    prompt = readStdin().trim();
  }
  if (!prompt) {
    if (flags.whoami) return 0;
    console.error("nothing to do: pass a sentence, or pipe one in, or use --whoami / --list-sessions");
    console.error("");
    console.error(usage());
    agent.close({ reason: "empty input" });
    return 2;
  }

  let result;
  try {
    result = await agent.send(prompt);
  } catch (e) {
    const message = String((e && e.message) || e);
    if (flags.json) {
      console.log(JSON.stringify({ ok: false, error: message, code: (e && e.code) || "error", sessionFile: agent.session.file }, null, 2));
    } else {
      console.error(`the turn failed: ${message}`);
      console.error(`session written to ${agent.session.file}`);
    }
    agent.close({ reason: "error", error: message });
    return 1;
  }

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          text: result.text,
          stopped: result.stopped,
          protocol: result.protocol,
          toolCalls: result.toolCalls,
          steps: result.steps,
          usage: result.usage,
          sessionFile: result.sessionFile,
          describe: agent.describe(),
        },
        null,
        2
      )
    );
  } else {
    console.log(result.text);
    if (!flags.quiet) {
      process.stderr.write(
        `\n[${result.toolCalls} tool call(s), ${result.steps.length} model call(s), stopped: ${result.stopped}, protocol: ${result.protocol}]\n`
      );
      process.stderr.write(`[session: ${result.sessionFile}]\n`);
    }
  }

  agent.close({ reason: "turn complete" });
  return 0;
}

const code = await main();
process.exitCode = code;
