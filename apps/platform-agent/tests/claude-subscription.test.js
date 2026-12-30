// The test scripts' client (scripts/claude-subscription): on the subscription only, and what it sends is what was asked.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");
const { subscriptionClient, childEnv, splitMessages, sessionLines, extraBody, readOutput, asStream } = require(`${ROOT}/scripts/claude-subscription/client.cjs`);
const jsonl = (...events) => events.map((e) => JSON.stringify(e)).join("\n");
const ok = { type: "result", subtype: "success", result: "Hi", usage: {}, total_cost_usd: 0.01 };

describe("never an API key", () => {
  it("takes every key and this session's settings out of the child's environment", () => {
    const env = childEnv({ PATH: "/bin", ANTHROPIC_API_KEY: "x", ANTHROPIC_API_KEY_EVAL: "x", ANTHROPIC_AUTH_TOKEN: "x", ANTHROPIC_BASE_URL: "x", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDECODE: "1", CLAUDE_CODE_OAUTH_TOKEN: "login", CLAUDE_CONFIG_DIR: "/c" });
    expect(Object.keys(env).filter((k) => /ANTHROPIC|BEDROCK|CLAUDECODE/.test(k))).toEqual([]);
    expect(env).toMatchObject({ PATH: "/bin", CLAUDE_CODE_OAUTH_TOKEN: "login", CLAUDE_CONFIG_DIR: "/c" });
  });

  it("stops when the CLI is on a key or on paid extra usage", () => {
    expect(() => readOutput(jsonl({ type: "system", subtype: "init", apiKeySource: "ANTHROPIC_API_KEY" }, ok))).toThrow(/API key/);
    expect(() => readOutput(jsonl({ type: "rate_limit_event", rate_limit_info: { isUsingOverage: true } }, ok))).toThrow(/extra usage/);
    expect(readOutput(jsonl({ type: "system", subtype: "init", apiKeySource: "none" }, ok)).result.result).toBe("Hi");
  });

  it("doesn't try again after that", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sub-test-"));
    const bin = path.join(dir, "claude");
    fs.writeFileSync(bin, `#!/bin/sh\necho x >> "${dir}/calls"\necho '{"type":"system","subtype":"init","apiKeySource":"ANTHROPIC_API_KEY"}'\n`, { mode: 0o755 });
    await expect(subscriptionClient({ bin }).messages.create({ model: "claude-haiku-4-5", messages: [{ role: "user", content: "hi" }] })).rejects.toThrow(/API key/);
    expect(fs.readFileSync(`${dir}/calls`, "utf8").trim().split("\n")).toHaveLength(1);
    fs.rmSync(dir, { recursive: true });
  });

  it("no test script opens a client on a key", () => {
    // deploy.sh and setup-env.mjs only write settings; test-call.js is a real voice call and refuses without API_SPEND_OK=yes.
    const allowed = new Set(["apps/platform-agent/scripts/deploy.sh", "scripts/setup-env.mjs"]);
    const files = ["scripts", "apps/agent/scripts", "apps/api/scripts", "apps/platform-agent/scripts"].flatMap((d) => (fs.existsSync(`${ROOT}/${d}`) ? fs.readdirSync(`${ROOT}/${d}`, { recursive: true }).map((f) => `${d}/${f}`) : []));
    const bad = files.filter((f) => !/\/(out|node_modules)\//.test(f) && !f.startsWith("scripts/claude-subscription/") && fs.statSync(`${ROOT}/${f}`).isFile() && !allowed.has(f)).filter((f) => /ANTHROPIC_API_KEY|new Anthropic\(|api\.anthropic\.com/.test(fs.readFileSync(`${ROOT}/${f}`, "utf8")));
    expect(bad).toEqual([]);
    expect(fs.readFileSync(`${ROOT}/apps/platform-agent/scripts/test-call.js`, "utf8")).toContain('process.env.API_SPEND_OK !== "yes"');
  });
});

describe("what is sent", () => {
  const call = { type: "tool_use", id: "t1", name: "note", input: { v: "yes" } };
  const result = { type: "tool_result", tool_use_id: "t1", content: "Saved." };

  it("ends on a last tool result, with no words of ours after it", () => {
    const { before, send } = splitMessages([{ role: "user", content: "Hi" }, { role: "assistant", content: [call] }, { role: "user", content: [result] }]);
    expect(before.map((m) => m.content[0].type)).toEqual(["text", "tool_use", "tool_result"]);
    expect(before[1].content[0].name).toBe("mcp__t__note");
    expect(send).toEqual([result]);
  });

  it("sends the words that came beside a tool result as they are", () => {
    const { before, send } = splitMessages([{ role: "user", content: "Hi" }, { role: "assistant", content: [call] }, { role: "user", content: [result, { type: "text", text: "And Tuesday?", cache_control: { type: "ephemeral" } }] }]);
    expect(before.at(-1).content).toEqual([result]);
    expect(send).toEqual([{ type: "text", text: "And Tuesday?" }]);
  });

  it("refuses a prefilled reply", () => {
    expect(() => splitMessages([{ role: "user", content: "Hi" }, { role: "assistant", content: "Sure" }])).toThrow(/end with a user message/);
  });

  it("puts the CLI's notes ahead of the call and closes a session that ends on the caller", () => {
    const lines = sessionLines({ before: [{ role: "user", content: "a" }, { role: "assistant", content: [call] }, { role: "user", content: [result] }], notes: [{ type: "attachment", attachment: { type: "date" } }], id: "s", cwd: "/w", model: "m" }).map((l) => JSON.parse(l));
    expect(lines.map((l) => l.type)).toEqual(["attachment", "user", "assistant", "user", "assistant"]);
    expect(lines.at(-1)).toMatchObject({ isApiErrorMessage: true, message: { model: "<synthetic>" } });
    lines.slice(1).forEach((l, i) => expect(l.parentUuid).toBe(lines[i].uuid));
  });

  it("carries temperature, thinking off and the tool choice", () => {
    expect(extraBody({ temperature: 0.4, thinking: { type: "disabled" }, tool_choice: { type: "none" } })).toEqual({ temperature: 0.4, thinking: { type: "disabled" }, tool_choice: { type: "none" } });
    expect(extraBody({ tool_choice: { type: "tool", name: "note" } })).toEqual({ tool_choice: { type: "tool", name: "mcp__t__note" } });
  });
});

describe("what comes back", () => {
  const start = (id) => ({ type: "stream_event", event: { type: "message_start", message: { id } } });
  const end = (reason = "end_turn") => ({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: reason } } });
  const said = (id, block) => ({ type: "assistant", message: { id, content: [block] } });

  it("is the first reply only, with our tool names", () => {
    const { reply } = readOutput(jsonl(start("m1"), said("m1", { type: "text", text: "One sec." }), said("m1", { type: "tool_use", id: "t", name: "mcp__t__note", input: { v: 1 } }), end("tool_use"), start("m2"), said("m2", { type: "text", text: "later" }), end(), { type: "result", subtype: "error_max_turns", is_error: true }));
    expect(reply.content).toEqual([{ type: "text", text: "One sec." }, { type: "tool_use", id: "t", name: "note", input: { v: 1 } }]);
  });

  it("keeps a silent reply silent when the CLI asks again by itself", () => {
    const { reply } = readOutput(jsonl(start("m1"), end(), { type: "user", message: { content: [{ type: "text", text: "[Your previous response had no visible output.]" }] } }, start("m2"), said("m2", { type: "text", text: "You're all set." }), end(), ok));
    expect(reply).toEqual({ id: "m1", content: [] });
  });

  it("skips a reply that broke off and was sent again", () => {
    const { reply } = readOutput(jsonl(start("m1"), start("m2"), said("m2", { type: "text", text: "Hi" }), end(), ok));
    expect(reply.content).toEqual([{ type: "text", text: "Hi" }]);
  });

  it("streams as the API does", async () => {
    const seen = [];
    for await (const e of asStream({ content: [{ type: "text", text: "Hi" }, { type: "tool_use", id: "t", name: "note", input: { v: 1 } }], stop_reason: "tool_use", usage: {} })) seen.push(e.type);
    expect(seen).toEqual(["message_start", "content_block_start", "content_block_delta", "content_block_stop", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
  });
});
