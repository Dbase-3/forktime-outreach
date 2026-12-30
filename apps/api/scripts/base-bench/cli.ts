// Everything the bench asks a model, on the logged-in Claude subscription (`claude -p`), never an API key (owner
// 2026-12-30). `runCli` = one prompt, for the caller and the judge; the AGENT side, whole conversations with tools, goes
// through scripts/claude-subscription/client.cjs (`subscription()`), on the model real calls use and through practice.ts's
// own call loop. Runs from before 2026-12-30 had the agent on the API: compare only runs made the same way.
//
// `benchClient` looks like the Anthropic client practice.ts takes and sends each request to the right one.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { thinkingMode, withThinking as thinkingFor } from "@outreach/core/call-model";

export type SubscriptionClient = Anthropic & { use: { requests: number; wouldCostUsd: number }; report: () => string };

/** scripts/claude-subscription/client.cjs, found from wherever this file was compiled to (or the folder it runs in). */
const { subscriptionClient, childEnv } = ((): { subscriptionClient: () => SubscriptionClient; childEnv: () => NodeJS.ProcessEnv } => {
  for (const start of [__dirname, process.cwd()])
    for (let d = start; d !== path.dirname(d); d = path.dirname(d)) {
      const file = path.join(d, "scripts/claude-subscription/client.cjs");
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      if (fs.existsSync(file)) return require(file);
    }
  throw new Error("scripts/claude-subscription/client.cjs not found: run this from apps/api");
})();
export const subscription = subscriptionClient;

/** The child's environment: the claude.ai login only, never a key (the subscription client's own rule). */
function cliEnv(model: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = childEnv();
  // Haiku 5 thinks by default; a caller doesn't need to (and is slower with it).
  if (/haiku-5/.test(model)) Object.assign(out, { MAX_THINKING_TOKENS: "0", CLAUDE_CODE_EXTRA_BODY: JSON.stringify({ thinking: { type: "disabled" } }) });
  return out;
}

let workDir: string | null = null;
const emptyDir = () => (workDir && fs.existsSync(workDir) ? workDir : (workDir = fs.mkdtempSync(path.join(os.tmpdir(), "minti-bench-cli-"))));

export interface CliResult {
  text: string;
  structured: unknown;
  /** What the call would have cost on the API (the CLI reports it; nothing is billed). */
  wouldCostUsd: number;
}

export function runCli(o: { model: string; system: string; prompt: string; schema?: object; effort?: "low" | "medium" | "high"; timeoutMs?: number }): Promise<CliResult> {
  const args = ["-p", "--model", o.model, "--system-prompt", o.system, "--tools", "", "--output-format", "json", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", ""];
  if (o.schema) args.push("--json-schema", JSON.stringify(o.schema));
  if (o.effort) args.push("--effort", o.effort);
  return new Promise((resolve, reject) => {
    const child = spawn("claude", args, { cwd: emptyDir(), env: cliEnv(o.model), stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`claude -p timed out after ${o.timeoutMs ?? 180_000} ms`));
    }, o.timeoutMs ?? 180_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const line = out.trim().split("\n").reverse().find((l) => l.trim().startsWith("{"));
      let data: { is_error?: boolean; subtype?: string; result?: string; structured_output?: unknown; total_cost_usd?: number } | null = null;
      try {
        data = line ? JSON.parse(line) : null;
      } catch {
        data = null;
      }
      if (!data || data.is_error || data.subtype !== "success") return reject(new Error(`claude -p failed (exit ${code}): ${(data?.result ?? out ?? "").slice(0, 300)} ${err.trim().slice(0, 300)}`));
      resolve({ text: String(data.result ?? ""), structured: data.structured_output ?? null, wouldCostUsd: Number(data.total_cost_usd) || 0 });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(o.prompt);
  });
}

async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 4000 * (i + 1)));
    }
  }
  throw last;
}

const systemText = (s: unknown): string => (typeof s === "string" ? s : Array.isArray(s) ? s.map((b: { text?: string }) => b.text ?? "").join("\n\n") : "");
const contentText = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type: string; text?: string }) => (b.type === "text" ? (b.text ?? "") : "")).join(" ") : "");

/**
 * Only the words a caller says. Two-person callers (staff, then the owner) sometimes wrote notes about the scene
 * ("Kevin's turn is done, so I'm answering as Rachel now.", "Brittany: Sure, hang on…"), which the agent then heard:
 * 5 of 7 staff_puts_through calls in round 3. Note paragraphs are dropped and a leading "Name:" label is cut.
 */
const NOTE = /\b(turn|in character|on-character|answering as|the cue|the agent|Ava's question|stays in|my line|'s line)\b/i;
export function spokenOnly(text: string): string {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const kept = paras.filter((p) => !NOTE.test(p));
  const quoted = text.match(/"([^"]{2,})"/g);
  let out = kept.length ? kept.join(" ") : quoted ? quoted[0].slice(1, -1) : text.trim();
  out = out.replace(/^\s*(?:[A-Z][a-z]+(?: [A-Z][a-z]+)?)\s*:\s*/, "").replace(/^"(.*)"$/s, "$1");
  return out.trim();
}

/** practice.ts's caller chat (the agent's lines as `user`, the caller's own as `assistant`) as one -p prompt. */
function callerPrompt(messages: Anthropic.MessageParam[], system: string): string {
  const lines = messages.map((m) => `${m.role === "assistant" ? "YOU" : "THEM"}: ${contentText(m.content).trim()}`);
  // The caller's own script again, right before the line (round 3, 2026-12-15): on long calls Haiku 5.5 drifted from
  // it ("if they don't give a number, say fair enough and book" became "no price, no meeting" and a hang-up), so the
  // bench was scoring callers it never asked for.
  const part = system.match(/Who you are and what you'll do: ([\s\S]*?)\n\n/)?.[1]?.trim();
  // Round 4: "carry on from where the call is now" (two-person callers restarted with "Hi, Rachel speaking" every turn).
  const reminder = part ? ["", `Your part for the whole call, which you follow (don't add objections or conditions it doesn't give you; carry on from where the call is now: steps you've done are done, and you never say a line of them again): ${part}`] : [];
  return ["The call so far (THEM is the other side of the call; YOU is you):", "", ...lines, ...reminder, "", "Say your next line. Reply with only the words you say aloud, with no speaker label. Any name, email or number you give is made up for this test (an email like name@example.com), never a real one you know. End with [hangs up] when you hang up."].join("\n");
}

export interface Spend {
  calls: number;
  /** What the caller's and judge's calls would have cost on the API. Nothing is billed. */
  wouldCostUsd: number;
}

export const newSpend = (): Spend => ({ calls: 0, wouldCostUsd: 0 });

/**
 * A client for practice.ts: `agentModel` requests go to `agent` (the subscription client), the rest through `runCli`.
 * `callerModel` / `judgeModel` are what those roles run on.
 */
export function benchClient(o: { agent: Anthropic; agentModel: string; callerModel: string; judgeModel: string; spend: Spend }): Anthropic {
  const { agent, agentModel, callerModel, judgeModel, spend } = o;
  const cli = async (args: Parameters<typeof runCli>[0]) => {
    const r = await withRetry(() => runCli(args));
    spend.calls += 1;
    spend.wouldCostUsd += r.wouldCostUsd;
    return r;
  };
  const client = {
    messages: {
      create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
        // The agent's requests always carry tools; the caller's never do (so the agent can be the callers' model too).
        if (params.model === agentModel && (agentModel !== callerModel || params.tools)) {
          // The agent thinks as practice sets it (core call-model, as calls: low). BENCH_AGENT_THINKING=off|low|on overrides.
          const mode = process.env.BENCH_AGENT_THINKING;
          const withThinking = mode ? thinkingFor({ ...params, thinking: undefined, output_config: undefined }, thinkingMode(mode)) : params;
          // BENCH_AGENT_BODY=<json>: request fields for a model practice doesn't know yet (its thinking, effort, max_tokens).
          const body = { ...withThinking, ...(process.env.BENCH_AGENT_BODY ? JSON.parse(process.env.BENCH_AGENT_BODY) : {}) };
          const res = await agent.messages.create(body as Anthropic.MessageCreateParamsNonStreaming);
          // BENCH_CAPTURE=<file>: every agent request and its reply, one JSON line each, to replay a turn with new wording.
          if (process.env.BENCH_CAPTURE) fs.appendFileSync(process.env.BENCH_CAPTURE, `${JSON.stringify({ params: body, reply: res.content })}\n`);
          return res;
        }
        // The practice caller.
        const r = await cli({ model: callerModel, system: systemText(params.system), prompt: callerPrompt(params.messages, systemText(params.system)), timeoutMs: 120_000 });
        const text = spokenOnly(r.text.replace(/^\s*(?:YOU|CALLER)\s*:\s*/i, ""));
        return { id: "cli", type: "message", role: "assistant", model: callerModel, content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 0, output_tokens: 0 } };
      },
    },
    beta: {
      messages: {
        // The judge (and anything else that asks for structured output).
        parse: async (params: { model: string; system?: unknown; messages: Anthropic.MessageParam[]; output_config?: { format?: { schema: object; parse: (s: string) => unknown } } }) => {
          if (params.model === agentModel) return (agent.beta.messages.parse as (p: unknown) => Promise<unknown>)(params);
          const format = params.output_config?.format;
          if (!format) throw new Error("bench: a structured request without a format");
          const r = await cli({ model: judgeModel, system: systemText(params.system), prompt: params.messages.map((m) => contentText(m.content)).join("\n\n"), schema: format.schema, effort: "medium", timeoutMs: 240_000 });
          const json = r.structured ? JSON.stringify(r.structured) : r.text;
          return { parsed_output: format.parse(json), stop_reason: "end_turn", content: [] };
        },
      },
    },
  };
  return client as unknown as Anthropic;
}
