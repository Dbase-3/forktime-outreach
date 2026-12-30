// An Anthropic client for TEST scripts that runs on the logged-in Claude subscription (`claude -p`), never an API key
// (owner 2026-12-30: no test on any API key; the shared account ran out that day). Same shape as the SDK's client, so a
// script only swaps the client: messages.create (tools, a conversation in the middle, stream), beta.messages.parse
// (structured answers) and beta.messages.toolRunner. Nothing here can reach the API: every key is taken out of the
// child's environment, and a run stops if the CLI says it's on a key or on paid extra usage.
//
//   const { subscriptionClient } = require("<repo>/scripts/claude-subscription/client.cjs");
//   const client = subscriptionClient();  …  console.log(client.report());
//
// How a request is sent: the conversation so far is written as a saved CLI session and resumed with the last message,
// tools go in through tools-server.cjs (the CLI stops at the first reply; the script runs the tool itself).
// Not the same as a call, so compare runs with each other and not with older API runs: tools are named
// mcp__t__<name> to the model, the CLI puts one line of its own before the instructions and a few notes ahead
// of the conversation (the folder, the model, the date and then the call's own date), tools go in A to Z, and max_tokens isn't
// applied. Times include the CLI starting (about a second), so they say nothing about how fast a call is.
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PREFIX = "mcp__t__";
const PARALLEL = Number(process.env.SUBSCRIPTION_PARALLEL || 8);
const TIMEOUT_MS = 600_000;
/** The CLI wants instructions even when the request has none. */
const NO_SYSTEM = "Do what the message asks.";

/** Stops the script: trying again would bill someone, or fail the same way. */
class StopError extends Error {}

/** The child's environment: the claude.ai login only, none of this session's settings. */
function childEnv(from = process.env) {
  const env = { ...from };
  for (const k of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE|AWS_BEARER_TOKEN_BEDROCK$|AI_AGENT$|MCP_)/.test(k) && k !== "CLAUDE_CODE_OAUTH_TOKEN" && k !== "CLAUDE_CONFIG_DIR") delete env[k];
  return { ...env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1", ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: "200000" };
}

const systemText = (s) => (typeof s === "string" ? s : Array.isArray(s) ? s.map((b) => b.text ?? "").join("\n\n") : "");
const blocksOf = (c) => (typeof c === "string" ? [{ type: "text", text: c }] : c);

/** A block as the CLI's session keeps it: our tool names prefixed, no cache marks. */
function sentBlock({ cache_control: _mark, ...b }) {
  return b.type === "tool_use" ? { type: "tool_use", id: b.id, name: PREFIX + b.name, input: b.input } : b;
}

/** The conversation → what goes in the saved session, and the last words to send. Pure. */
function splitMessages(messages) {
  const last = messages.at(-1);
  if (!last || last.role !== "user") throw new StopError("A subscription request must end with a user message (no prefilled replies).");
  const before = messages.slice(0, -1).map((m) => ({ role: m.role, content: blocksOf(m.content).filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking").map(sentBlock) })).filter((m) => m.content.length);
  const blocks = blocksOf(last.content).map(sentBlock);
  const results = blocks.filter((b) => b.type === "tool_result");
  const words = blocks.filter((b) => b.type !== "tool_result");
  // A tool result goes in the session AND is sent: the CLI drops the copy, so the request ends on the result itself, as on
  // a call. Only sent, it's replaced by "[Tool call interrupted…]"; only in the session, something else has to be sent,
  // and the model answers it ("." included).
  if (results.length) before.push({ role: "user", content: results });
  return { before, send: words.length ? words : results };
}

/** The day the request is about: the first date its instructions give (a call lists today and the days after), else today. */
const dayOf = (system) => /\b20\d\d-\d\d-\d\d\b/.exec(systemText(system))?.[0] ?? null;

/** The saved session's lines. `notes` = the CLI's own notes, put ahead of the call: on their words, they changed the answer. */
function sessionLines({ before, notes, day, id, cwd, model }) {
  let parent = null;
  const lines = [];
  const add = (l) => {
    const uuid = crypto.randomUUID();
    lines.push(JSON.stringify({ ...l, parentUuid: parent, isSidechain: false, userType: "external", cwd, sessionId: id, uuid, timestamp: new Date().toISOString() }));
    parent = uuid;
  };
  const assistant = (content, m, extra = {}) => add({ ...extra, type: "assistant", message: { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: m, content, stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } });
  for (const n of notes) add(n);
  // The CLI's date note is the real day, and a call set on another day was rung back on the real one's tomorrow.
  if (day) add({ type: "user", isMeta: true, message: { role: "user", content: `<system-reminder>\nIn this conversation today's date is ${day}.\n</system-reminder>` } });
  for (const m of before) {
    if (m.role === "assistant") assistant(m.content, model);
    else add({ type: "user", message: { role: "user", content: m.content } });
  }
  // A session that ends on a user message gets a made-up "No response requested." from the agent; after an error line
  // (which the CLI never sends to the model) it doesn't.
  if (before.at(-1)?.role === "user") assistant([{ type: "text", text: "-" }], "<synthetic>", { isApiErrorMessage: true });
  return lines;
}

/** Request settings the CLI has no flag for. */
function extraBody(p) {
  const body = {};
  if (p.temperature !== undefined) body.temperature = p.temperature;
  if (p.thinking?.type === "disabled") body.thinking = { type: "disabled" };
  if (p.tool_choice) body.tool_choice = p.tool_choice.name ? { ...p.tool_choice, name: PREFIX + p.tool_choice.name } : p.tool_choice;
  return body;
}

/**
 * The CLI's stream-json output → the model's FIRST finished reply, the result line, and any reason to stop. Pure.
 * First, silence included: when a reply is empty (right on a call, after a booking say) the CLI asks again by itself
 * ("Your previous response had no visible output…"), and that second answer is one no caller would ever hear.
 */
function readOutput(stdout) {
  const replies = new Map();
  let streaming = null;
  let first = null;
  let result = null;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === "system" && e.subtype === "init" && e.apiKeySource && e.apiKeySource !== "none") throw new StopError(`claude -p is using an API key (${e.apiKeySource}), not the subscription. Stopped.`);
    if (e.type === "rate_limit_event" && e.rate_limit_info?.isUsingOverage) throw new StopError("The subscription's limit is used up and this would be billed as extra usage. Stopped.");
    if (e.type === "result") result = e;
    if (e.type === "stream_event" && e.event?.type === "message_start") replies.set((streaming = e.event.message.id), []);
    if (e.type === "stream_event" && e.event?.type === "message_delta" && e.event.delta?.stop_reason) first ??= streaming;
    if (e.type === "assistant") {
      const content = replies.get(e.message?.id); // unknown = the CLI's own lines (an error)
      for (const b of (content && e.message.content) || []) {
        if (b.type === "text") content.push({ type: "text", text: b.text });
        if (b.type === "tool_use") content.push({ type: "tool_use", id: b.id, name: b.name.startsWith(PREFIX) ? b.name.slice(PREFIX.length) : b.name, input: b.input });
      }
    }
  }
  return { reply: first ? { id: first, content: replies.get(first) } : null, result };
}

function subscriptionClient({ bin = "claude" } = {}) {
  const use = { requests: 0, wouldCostUsd: 0 };
  let dirs = null;
  const folders = () => {
    if (dirs) return dirs;
    const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "minti-sub-")));
    const sessions = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects", work.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(sessions, { recursive: true });
    dirs = { work, sessions };
    // Both are ours alone, made just above.
    process.once("exit", () => { for (const d of [work, sessions]) fs.rmSync(d, { recursive: true, force: true }); });
    return dirs;
  };

  let running = 0;
  const waiting = [];
  const limited = async (fn) => {
    if (running >= PARALLEL) await new Promise((r) => waiting.push(r));
    else running++;
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };

  const spawnCli = (args, env, input) =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, args, { cwd: folders().work, env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`claude -p took over ${TIMEOUT_MS / 1000} s`));
      }, TIMEOUT_MS);
      child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
      child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
      child.on("error", (e) => (clearTimeout(timer), reject(e)));
      child.on("close", (code) => (clearTimeout(timer), resolve({ out, err, code })));
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });

  async function once(p, { schema, notes = [], keepNotes } = {}) {
    const { work, sessions } = folders();
    const id = crypto.randomUUID();
    const file = path.join(sessions, `${id}.jsonl`);
    const toolsFile = path.join(work, `${id}.json`);
    const { before, send } = splitMessages(p.messages);
    const env = childEnv();
    const args = ["-p", "--model", p.model, "--system-prompt", systemText(p.system).trim() || NO_SYSTEM, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
    if (p.tools?.length) {
      fs.writeFileSync(toolsFile, JSON.stringify(p.tools.map(({ name, description, input_schema }) => ({ name, description, input_schema }))));
      args.push("--mcp-config", JSON.stringify({ mcpServers: { t: { type: "stdio", command: process.execPath, args: [path.join(__dirname, "tools-server.cjs"), toolsFile] } } }), "--allowedTools", "mcp__t");
    }
    if (schema) args.push("--json-schema", JSON.stringify(schema));
    else args.push("--max-turns", "1");
    if (p.output_config?.effort) args.push("--effort", p.output_config.effort);
    if (before.length) {
      fs.writeFileSync(file, `${sessionLines({ before, notes, day: dayOf(p.system), id, cwd: work, model: p.model }).join("\n")}\n`);
      args.push("--resume", id);
    } else args.push("--session-id", id);
    const body = extraBody(p);
    if (Object.keys(body).length) env.CLAUDE_CODE_EXTRA_BODY = JSON.stringify(body);
    // Off when the request says so, and for a model that only thinks when asked to.
    if (p.thinking?.type === "disabled" || (!p.thinking && /haiku-4/.test(p.model))) env.MAX_THINKING_TOKENS = "0";
    try {
      const { out, err, code } = await spawnCli(args, env, `${JSON.stringify({ type: "user", message: { role: "user", content: send } })}\n`);
      const { reply, result } = readOutput(out);
      // Stopping at the first reply when it calls a tool is what we asked for (error_max_turns).
      const fine = reply && result && (result.subtype === "error_max_turns" ? !schema : result.subtype === "success" && !result.is_error);
      if (!fine) {
        const why = String(result?.result ?? result?.errors?.join("; ") ?? "").slice(0, 300) || err.trim().slice(0, 300) || `exit ${code}`;
        throw /limit|log ?in|authenticat/i.test(why) ? new StopError(`claude -p: ${why}`) : new Error(`claude -p: ${why}`);
      }
      use.requests += 1;
      use.wouldCostUsd += Number(result.total_cost_usd) || 0;
      if (keepNotes) keepNotes(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
      const calls = reply.content.some((b) => b.type === "tool_use");
      return { id: reply.id, type: "message", role: "assistant", model: p.model, content: reply.content, stop_reason: calls ? "tool_use" : "end_turn", stop_sequence: null, usage: result.usage ?? {}, structured: result.structured_output ?? null, text: String(result.result ?? "") };
    } finally {
      fs.rmSync(file, { force: true });
      fs.rmSync(toolsFile, { force: true });
    }
  }

  async function withRetry(fn, tries = 3) {
    for (let i = 1; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (e instanceof StopError || i >= tries) throw e;
        await new Promise((r) => setTimeout(r, 3000 * i));
      }
    }
  }

  // The CLI's notes for a model, read once from a one-word request.
  const known = new Map();
  const notesFor = (model) => {
    if (!known.has(model))
      known.set(model, withRetry(async () => {
        let notes = [];
        await once({ model, system: "Reply with OK.", messages: [{ role: "user", content: "OK?" }] }, { keepNotes: (lines) => (notes = lines.filter((l) => l.type === "attachment" && l.attachment?.type !== "prompt_snapshot")) });
        return notes;
      }));
    return known.get(model);
  };

  const send = (p, o = {}) => limited(async () => {
    const notes = p.messages.length > 1 ? await notesFor(p.model) : [];
    return withRetry(() => once(p, { ...o, notes }));
  });

  const create = async (p) => {
    const { structured: _s, text: _t, ...message } = await send(p);
    return p.stream ? asStream(message) : message;
  };

  const parse = async (p) => {
    const format = p.output_config?.format;
    if (!format) throw new StopError("A structured request needs output_config.format.");
    const r = await send(p, { schema: format.schema });
    const json = r.structured ? JSON.stringify(r.structured) : r.text;
    return { ...r, content: [{ type: "text", text: json }], stop_reason: "end_turn", parsed_output: format.parse ? format.parse(json) : JSON.parse(json) };
  };

  /** The SDK's tool runner: ask, run the tools it called, ask again, until it's done. Resolves to the last message. */
  const toolRunner = async (p) => {
    const { max_iterations = 50, ...rest } = p;
    const messages = [...p.messages];
    for (let i = 1; ; i++) {
      const m = await create({ ...rest, messages });
      const calls = m.content.filter((b) => b.type === "tool_use");
      if (!calls.length || i >= max_iterations) return m;
      const results = [];
      for (const c of calls) {
        const tool = p.tools.find((t) => t.name === c.name);
        try {
          if (!tool) throw new Error(`No tool called ${c.name}`);
          results.push({ type: "tool_result", tool_use_id: c.id, content: await tool.run(tool.parse ? tool.parse(c.input) : c.input) });
        } catch (e) {
          results.push({ type: "tool_result", tool_use_id: c.id, content: `Error: ${e.message}`, is_error: true });
        }
      }
      messages.push({ role: "assistant", content: m.content }, { role: "user", content: results });
    }
  };

  return {
    baseURL: "https://claude-subscription.invalid",
    messages: { create },
    beta: { messages: { create, parse, toolRunner } },
    use,
    report: () => `Claude subscription: ${use.requests} requests, nothing billed (about $${use.wouldCostUsd.toFixed(2)} at API prices).`,
  };
}

/** A finished message as the API's stream events (the LiveKit plugin only reads streams). */
async function* asStream(message) {
  yield { type: "message_start", message: { ...message, content: [], stop_reason: null } };
  for (const [index, b] of message.content.entries()) {
    yield { type: "content_block_start", index, content_block: b.type === "text" ? { type: "text", text: "" } : { ...b, input: {} } };
    yield { type: "content_block_delta", index, delta: b.type === "text" ? { type: "text_delta", text: b.text } : { type: "input_json_delta", partial_json: JSON.stringify(b.input) } };
    yield { type: "content_block_stop", index };
  }
  yield { type: "message_delta", delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: message.usage.output_tokens ?? 0 } };
  yield { type: "message_stop" };
}

module.exports = { subscriptionClient, StopError, childEnv, splitMessages, sessionLines, extraBody, readOutput, asStream, PREFIX };
