// The practice caller and the judge through the logged-in Claude Code CLI (`claude -p`, the owner's subscription,
// owner 2026-12-15), the way Forktime's persona evals run (forktime-core agent/src/test/lib/claudeCli.js). The AGENT
// side stays on the API with the model real calls use, through practice.ts's own call loop: swap it and the bench
// measures something else.
//
// `hybridClient` looks like the Anthropic client practice.ts takes: requests for the agent's model go to the API,
// everything else (the caller's lines, the judge's verdicts) to the CLI.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { thinkingMode, withThinking as thinkingFor } from "@outreach/core/call-model";
import { MODEL_RATES } from "@outreach/core/call-cost";

const STRIP = ["CLAUDECODE", "ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY_EVAL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_AGENT_SDK_VERSION", "CLAUDE_PID", "CLAUDE_EFFORT", "AI_AGENT", "MCP_CONNECTION_NONBLOCKING"];

/** The child's environment: the claude.ai login only (an API key would bill the API), no settings of this session. */
function cliEnv(model: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env };
  for (const k of STRIP) delete out[k];
  for (const k of Object.keys(out)) if (k.startsWith("CLAUDE_CODE_") && k !== "CLAUDE_CODE_OAUTH_TOKEN") delete out[k];
  out.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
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
  agent: { requests: number; input: number; cacheWrite: number; cacheRead: number; output: number };
  cli: { calls: number; wouldCostUsd: number };
}

export const newSpend = (): Spend => ({ agent: { requests: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, cli: { calls: 0, wouldCostUsd: 0 } });

/** Haiku 4.5 list prices (USD per million tokens), for the agent side. */
export function agentUsd(s: Spend, model: string): number {
  const a = s.agent;
  const r = MODEL_RATES[model] ?? MODEL_RATES["claude-haiku-4-5"];
  return (a.input * r.input + a.cacheWrite * r.cacheWrite + a.cacheRead * r.cacheRead + a.output * r.output) / 1e6;
}

/**
 * The builder's client for bench builds (owner 2026-12-15: "use my subscription", after two rebuilds cost ~$30 on the
 * eval key). Every structured request (reading, building, line writing, checks) goes to the Claude subscription with
 * the model the builder asked for; anything else (the one Change with AI fix, a tool runner) stays on the API.
 */
export function builderClient(api: Anthropic, spend: Spend): Anthropic {
  const effortOf = (e: unknown): "low" | "medium" | "high" => (e === "low" || e === "medium" || e === "high" ? e : e === "max" || e === "xhigh" ? "high" : "medium");
  const parse = async (params: { model: string; system?: unknown; messages: Anthropic.MessageParam[]; output_config?: { effort?: string; format?: { schema: object; parse: (s: string) => unknown } } }) => {
    const format = params.output_config?.format;
    if (!format) return (api.beta.messages.parse as (p: unknown) => Promise<unknown>)(params);
    const r = await withRetry(() => runCli({ model: params.model, system: systemText(params.system), prompt: params.messages.map((m) => contentText(m.content)).join("\n\n"), schema: format.schema, effort: effortOf(params.output_config?.effort), timeoutMs: 600_000 }));
    spend.cli.calls += 1;
    spend.cli.wouldCostUsd += r.wouldCostUsd;
    const json = r.structured ? JSON.stringify(r.structured) : r.text;
    return { parsed_output: format.parse(json), stop_reason: "end_turn", content: [{ type: "text", text: json }], usage: { input_tokens: 0, output_tokens: 0 } };
  };
  return new Proxy(api, {
    get(target, prop, recv) {
      if (prop !== "beta") return Reflect.get(target, prop, recv);
      const beta = target.beta;
      return new Proxy(beta, {
        get(b, p, r) {
          if (p !== "messages") return Reflect.get(b, p, r);
          return new Proxy(b.messages, {
            get: (m, q, rr) => {
              if (q === "parse") return parse;
              if (q === "toolRunner") spend.agent.requests += 1; // on the eval key: counted so the build can say so
              return Reflect.get(m, q, rr);
            },
          });
        },
      });
    },
  });
}

/**
 * A client for practice.ts: `agentModel` requests go to `api` (the real call model), the rest to the CLI.
 * `callerModel` / `judgeModel` are what the CLI runs for those roles.
 */
export function hybridClient(o: { api: Anthropic; agentModel: string; callerModel: string; judgeModel: string; spend: Spend }): Anthropic {
  const { api, agentModel, callerModel, judgeModel, spend } = o;
  const track = (u: Anthropic.Usage | undefined) => {
    if (!u) return;
    spend.agent.requests += 1;
    spend.agent.input += u.input_tokens;
    spend.agent.output += u.output_tokens;
    spend.agent.cacheWrite += u.cache_creation_input_tokens ?? 0;
    spend.agent.cacheRead += u.cache_read_input_tokens ?? 0;
  };
  const cli = async (args: Parameters<typeof runCli>[0]) => {
    const r = await withRetry(() => runCli(args));
    spend.cli.calls += 1;
    spend.cli.wouldCostUsd += r.wouldCostUsd;
    return r;
  };
  const client = {
    messages: {
      create: async (params: Anthropic.MessageCreateParamsNonStreaming, opts?: Anthropic.RequestOptions) => {
        // The agent's requests always carry tools; the caller's never do (so the agent can be the callers' model too).
        if (params.model === agentModel && (agentModel !== callerModel || params.tools)) {
          // The agent thinks as practice sets it (core call-model, as calls: low). BENCH_AGENT_THINKING=off|low|on overrides.
          const mode = process.env.BENCH_AGENT_THINKING;
          const withThinking = mode ? thinkingFor({ ...params, thinking: undefined, output_config: undefined }, thinkingMode(mode)) : params;
          // BENCH_AGENT_BODY=<json>: request fields for a model practice doesn't know yet (its thinking, effort, max_tokens).
          const body = { ...withThinking, ...(process.env.BENCH_AGENT_BODY ? JSON.parse(process.env.BENCH_AGENT_BODY) : {}) };
          const res = await api.messages.create(body as Anthropic.MessageCreateParamsNonStreaming, opts);
          // BENCH_CAPTURE=<file>: every agent request and its reply, one JSON line each, to replay a turn with new wording.
          if (process.env.BENCH_CAPTURE) fs.appendFileSync(process.env.BENCH_CAPTURE, `${JSON.stringify({ params: body, reply: res.content })}\n`);
          track(res.usage);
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
          if (params.model === agentModel) return (api.beta.messages.parse as (p: unknown) => Promise<unknown>)(params);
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
