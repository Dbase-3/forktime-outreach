// Compare call models (or measure run-to-run noise) on ONE agent with the SAME practice callers.
// The caller and the judge never change; only the model playing the agent does. Costs dollars (eval key).
//
//   cd apps/api && npx tsc scripts/practice-bench.ts --outDir <dir> --module nodenext --moduleResolution nodenext \
//     --target es2023 --esModuleInterop --skipLibCheck --rootDir .
//   API_DIR=$PWD NODE_PATH=$PWD/node_modules node <dir>/scripts/practice-bench.js <agent.json> <out.json> <agent-model> [scenarios-from.json] [count]
//
// agent.json: { draft, business, knowledge, timezone?, spec? } (an agent's draft or live version, its business name,
// its attached knowledge as text). scenarios-from.json: an earlier out.json, whose practice callers are reused.
// Reads ANTHROPIC_API_KEY_EVAL from apps/api/.env (never printed).

import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { AgentSpecT } from "@outreach/core/agent-document";
import type { AgentDraft } from "@outreach/core/schemas";
import { businessOf } from "@outreach/core/variables";
import { practise, type PracticeScenario } from "../src/modules/builder/practice";

const API_DIR = path.resolve(process.env.API_DIR || process.cwd());
// The builds' defaults (env.ts): callers and first judge on Haiku 5.5, Sonnet 5.5 re-checking failures and writing callers.
const CALLER = process.env.CALLER_MODEL || "claude-haiku-5-5";
const JUDGE = process.env.JUDGE_MODEL || "claude-haiku-5-5";
const APPEAL = process.env.APPEAL_MODEL ?? "claude-sonnet-5-5"; // "" = no second opinion

function evalKey(): string {
  const line = fs.readFileSync(path.join(API_DIR, ".env"), "utf8").split("\n").find((l) => l.startsWith("ANTHROPIC_API_KEY_EVAL="));
  const key = line?.slice("ANTHROPIC_API_KEY_EVAL=".length).trim().replace(/^["']|["']$/g, "");
  if (!key) throw new Error("ANTHROPIC_API_KEY_EVAL isn't in apps/api/.env");
  return key;
}

type Usage = { calls: number; input: number; output: number; cacheWrite: number; cacheRead: number };

async function main() {
  const [agentFile, outFile, agentModel, reuseFile, countArg] = process.argv.slice(2);
  if (!agentFile || !outFile || !agentModel) throw new Error("usage: practice-bench.js <agent.json> <out.json> <agent-model> [scenarios-from.json] [count]");
  const input = JSON.parse(fs.readFileSync(agentFile, "utf8")) as { draft: AgentDraft; business: string; knowledge: string; timezone?: string; spec?: AgentSpecT | null };
  const count = Number(countArg || 10);
  const reuse = reuseFile && reuseFile !== "-" ? (JSON.parse(fs.readFileSync(reuseFile, "utf8")) as { scenarios: PracticeScenario[] }).scenarios.slice(0, count) : undefined;
  const used: Record<string, Usage> = {};
  const track = (model: string, u: Anthropic.Usage | undefined) => {
    if (!u) return;
    const m = (used[model] ??= { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
    m.calls += 1;
    m.input += u.input_tokens;
    m.output += u.output_tokens;
    m.cacheWrite += u.cache_creation_input_tokens ?? 0;
    m.cacheRead += u.cache_read_input_tokens ?? 0;
  };
  const real = new Anthropic({ apiKey: evalKey() });
  // How long the agent's model takes per round (text only: no speech in or out), for a rough speed comparison.
  const agentMs: number[] = [];
  // Every request the agent's side made and what came back (CAPTURE=1): replay one with new wording (scripts/turn-replay.cjs).
  const requests: { params: unknown; content: unknown }[] = [];
  const client = {
    messages: {
      create: async (p: Anthropic.MessageCreateParamsNonStreaming, opts?: Anthropic.RequestOptions) => {
        const t = Date.now();
        const r = await real.messages.create(p, opts);
        if (p.model === agentModel && p.tools?.length) {
          agentMs.push(Date.now() - t);
          if (process.env.CAPTURE) requests.push({ params: p, content: r.content });
        }
        track(p.model, r.usage);
        return r;
      },
    },
    beta: { messages: { parse: async (p: Parameters<typeof real.beta.messages.parse>[0]) => { const r = await real.beta.messages.parse(p); track(p.model, r.usage as Anthropic.Usage); return r; } } },
  } as unknown as Anthropic;

  const draft = input.draft;
  const business = businessOf(draft as never, input.business) || "the business";
  const zone = draft.timezone || input.timezone || "UTC";
  const today = new Intl.DateTimeFormat("en-AU", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date()).replace(",", "");
  const values: Record<string, string> = { agent: draft.agent.name, business, today, ...Object.fromEntries((draft.facts ?? []).map((f) => [f.key, f.value || `[${f.label}]`])) };
  const t0 = Date.now();
  const out = await practise(client, { agent: agentModel, caller: CALLER, judge: JUDGE, appeal: APPEAL || undefined, writer: "claude-sonnet-5-5" }, {
    spec: input.spec ?? null,
    draft,
    business,
    values,
    knowledge: input.knowledge ?? "",
    round: 1,
    count,
    scenarios: reuse,
    onProgress: (t) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${agentModel}: ${t}`),
  });
  const sorted = [...agentMs].sort((a, b) => a - b);
  const pct = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0);
  const speed = { rounds: sorted.length, medianMs: pct(0.5), p90Ms: pct(0.9) };
  const passed = out.results.filter((r) => r.passed).length;
  for (const r of out.results) console.log(`- ${r.id} ${r.passed ? "PASS" : "FAIL"} ${r.title} (outcome ${r.outcome ?? "none"})${r.problems.map((p) => `\n    * ${p}`).join("")}`);
  console.log(`\n${agentModel}: ${passed} of ${out.results.length} passed · ${((Date.now() - t0) / 1000).toFixed(0)} s · agent model round: median ${speed.medianMs} ms, p90 ${speed.p90Ms} ms`);
  console.log(JSON.stringify(used));
  // Standard rates per million tokens (platform.claude.com pricing, read 2026-12-04; Haiku 5.5 = prompts under 100k).
  const RATES: Record<string, [number, number, number, number]> = {
    "claude-haiku-4-5": [1, 5, 1.25, 0.1],
    "claude-haiku-5-5": [0.1, 0.5, 0.125, 0.01],
    "claude-sonnet-5-5": [2, 10, 2.5, 0.1],
  };
  const usd = Object.entries(used).reduce((sum, [m, u]) => {
    const r = RATES[m];
    return r ? sum + (u.input * r[0] + u.output * r[1] + u.cacheWrite * r[2] + u.cacheRead * r[3]) / 1e6 : sum;
  }, 0);
  console.log(`cost about $${usd.toFixed(3)}${Object.keys(used).some((m) => !RATES[m]) ? " (some models have no rate here)" : ""}`);
  fs.writeFileSync(outFile, JSON.stringify({ agentModel, passed, total: out.results.length, speed, used, ...out, ...(requests.length ? { requests } : {}) }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
