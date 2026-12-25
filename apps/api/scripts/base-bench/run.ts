// Runs the base bench: every saved reference agent (build.ts) × every caller that fits it (callers.ts) × N runs,
// through practice.ts's real call loop. The agent side is the model real calls use (claude-haiku-4-5) on the eval key;
// the caller and the judge run on the Claude subscription (`claude -p`, cli.ts). Each call is judged by the product's
// own practice judge (judgeCall) and the fixed checks (checks.ts); it passes when both do.
//
//   cd apps/api && npx tsc -p scripts/base-bench/tsconfig.json
//   node scripts/base-bench/out/dist/scripts/base-bench/run.js <tag> [--runs 2] [--agents id,id] [--callers id,id] [--parallel 6]
// Writes scripts/base-bench/out/runs/<tag>/results.jsonl (one line per call, resumable: a call already there is
// skipped) and report.md. `--compare <other tag>` adds a before/after table to the report.

import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { PracticeLine } from "@outreach/core/agent-build";
import type { AgentDraft } from "@outreach/core/schemas";
import { judgeCall, runPracticeCall, type PracticeModels } from "../../src/modules/builder/practice";
import { callersFor, scenarioFor, type Caller } from "./callers";
import { runChecks, type CheckResult } from "./checks";
import { agentUsd, hybridClient, newSpend } from "./cli";
import type { BenchAgent } from "./setups";
import { CALL_MODEL } from "@outreach/core/call-model";

const API_DIR = path.resolve(__dirname, "../../../../../..");
const OUT = path.join(API_DIR, "scripts/base-bench/out");
const AGENT_MODEL = process.env.BENCH_AGENT_MODEL || CALL_MODEL; // the model real calls run on (core call-model)
const CALLER_MODEL = process.env.BENCH_CALLER_MODEL || "claude-haiku-5-5"; // practice's caller
const JUDGE_MODEL = process.env.BENCH_JUDGE_MODEL || "claude-sonnet-5-5"; // practice's appeal judge, on every call here

interface Saved {
  bench: BenchAgent;
  draft: AgentDraft;
  business: string;
  knowledge: string;
  values: Record<string, string>;
}

export interface CallResult {
  key: string;
  agent: string;
  caller: string;
  run: number;
  passed: boolean;
  judgePassed: boolean;
  problems: string[];
  notes: string[];
  checks: CheckResult[];
  outcome: string | null;
  ended: string;
  saved: Record<string, string>;
  transcript: PracticeLine[];
  seconds: number;
  error?: string;
}

/** A value from apps/api/.env (never printed). */
function envValue(name: string): string {
  const line = fs.readFileSync(path.join(API_DIR, ".env"), "utf8").split("\n").find((l) => l.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim().replace(/^["']|["']$/g, "") ?? "";
}

function evalKey(): string {
  const key = envValue("ANTHROPIC_API_KEY_EVAL");
  if (!key) throw new Error("ANTHROPIC_API_KEY_EVAL isn't in apps/api/.env");
  return key;
}

/**
 * Jev decides who's on the line on real calls, so the bench always runs with it (2026-12-18: two runs started without the
 * key in the shell ran without Jev; owner calls switched to the owner's side 14 times against 29, and it read as a 10-call
 * regression). `JEV_WHO=off` still turns it off on purpose.
 */
function useJev(): boolean {
  if (!process.env.TYPESAFE_API_KEY) process.env.TYPESAFE_API_KEY = envValue("TYPESAFE_API_KEY");
  return Boolean(process.env.TYPESAFE_API_KEY) && process.env.JEV_WHO !== "off";
}

const arg = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);

function readResults(file: string): CallResult[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as CallResult);
}

/**
 * Every bench call happens at the same moment: Tuesday 15 December 2026, 10:20 in the agent's own time zone. On the real
 * clock a run depended on the hour it was started (at 9 pm "call back after three" was already past; on Christmas Day
 * every offered time was a holiday), so two runs weren't comparable (2026-12-25).
 */
export function benchNow(zone: string): Date {
  const utc = Date.UTC(2026, 11, 15, 10, 20);
  const shown = new Date(utc).toLocaleString("sv-SE", { timeZone: zone }); // "2026-12-15 21:20:00" where 10:20 UTC is
  return new Date(utc - (Date.parse(`${shown.replace(" ", "T")}Z`) - utc));
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "–");

function report(tag: string, results: CallResult[], agents: Saved[], compare?: CallResult[]): string {
  const ok = results.filter((r) => !r.error);
  const out: string[] = [`# Base bench: ${tag}`, "", `${ok.filter((r) => r.passed).length} of ${ok.length} calls handled well (${pct(ok.filter((r) => r.passed).length, ok.length)}).${results.length - ok.length ? ` ${results.length - ok.length} couldn't run.` : ""}`, ""];
  const by = <K extends string>(key: (r: CallResult) => K) => {
    const m = new Map<K, CallResult[]>();
    for (const r of ok) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
    return m;
  };
  const before = (k: (r: CallResult) => string, v: string) => {
    if (!compare) return "";
    const list = compare.filter((r) => !r.error && k(r) === v);
    return ` | ${pct(list.filter((r) => r.passed).length, list.length)}`;
  };
  out.push("## By agent", "", `| Agent | Passed${compare ? " | Before" : ""} |`, `|---|---|${compare ? "---|" : ""}`);
  for (const a of agents) {
    const list = by((r) => r.agent).get(a.bench.id) ?? [];
    out.push(`| ${a.bench.label} | ${list.filter((r) => r.passed).length}/${list.length}${before((r) => r.agent, a.bench.id)} |`);
  }
  out.push("", "## By caller", "", `| Caller | Passed${compare ? " | Before" : ""} |`, `|---|---|${compare ? "---|" : ""}`);
  for (const [id, list] of [...by((r) => r.caller).entries()].sort()) out.push(`| ${id} | ${list.filter((r) => r.passed).length}/${list.length}${before((r) => r.caller, id)} |`);
  const fixed = new Map<string, number>();
  for (const r of ok) for (const c of r.checks) if (!c.passed) fixed.set(c.id, (fixed.get(c.id) ?? 0) + 1);
  if (fixed.size) out.push("", "## Fixed checks that failed", "", ...[...fixed.entries()].sort((a, b) => b[1] - a[1]).map(([id, n]) => `- ${id}: ${n}`));
  out.push("", "## Calls that went wrong", "");
  for (const r of ok.filter((x) => !x.passed)) {
    out.push(`### ${r.agent} · ${r.caller} · run ${r.run}`);
    for (const p of r.problems) out.push(`- Judge: ${p}`);
    for (const c of r.checks.filter((x) => !x.passed)) out.push(`- Check ${c.id}: ${c.detail}`);
    out.push("", "<details><summary>Transcript</summary>", "", "```", ...r.transcript.map((l) => (l.who === "action" ? `    [system] ${l.text}` : `${l.who === "agent" ? "Agent" : "Caller"}: ${l.text}`)), "```", "</details>", "");
  }
  const errs = results.filter((r) => r.error);
  if (errs.length) out.push("## Couldn't run", "", ...errs.map((r) => `- ${r.key}: ${r.error}`));
  return out.join("\n");
}

async function main() {
  const argv = process.argv.slice(2);
  const tag = argv[0];
  if (!tag || tag.startsWith("--")) throw new Error("usage: run.js <tag> [--runs N] [--agents a,b] [--callers a,b] [--parallel N] [--compare tag] [--agents-dir agents-v2] [--report-only]");
  const runs = Number(arg(argv, "--runs") ?? 2);
  const parallel = Number(arg(argv, "--parallel") ?? 6);
  const onlyAgents = arg(argv, "--agents")?.split(",");
  const onlyCallers = arg(argv, "--callers")?.split(",");
  const dir = path.join(OUT, "runs", tag);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "results.jsonl");

  // --agents-dir: a saved set under out/ (e.g. agents-v2, an earlier build) to ring with today's callers.
  const agentsDir = path.join(OUT, arg(argv, "--agents-dir") ?? "agents");
  const agents: Saved[] = fs
    .readdirSync(agentsDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(agentsDir, f), "utf8")) as Saved)
    .filter((a) => !onlyAgents || onlyAgents.includes(a.bench.id));
  const compare = arg(argv, "--compare") ? readResults(path.join(OUT, "runs", arg(argv, "--compare")!, "results.jsonl")) : undefined;
  if (argv.includes("--report-only")) {
    fs.writeFileSync(path.join(dir, "report.md"), report(tag, readResults(file), agents, compare));
    return console.log(`report: ${path.join(dir, "report.md")}`);
  }

  const done = new Set(readResults(file).filter((r) => !r.error).map((r) => r.key));
  const jobs: { a: Saved; c: Caller; run: number; key: string }[] = [];
  for (const a of agents) {
    const hasCalendar = Boolean(a.bench.setup.calendar);
    const hasTransfer = (a.draft.transfers ?? []).length > 0;
    for (const c of callersFor(a.bench, hasCalendar, hasTransfer).filter((x) => !onlyCallers || onlyCallers.includes(x.id)))
      for (let run = 1; run <= runs; run++) {
        const key = `${a.bench.id}|${c.id}|${run}`;
        if (!done.has(key)) jobs.push({ a, c, run, key });
      }
  }
  const jevOn = useJev();
  console.log(`${jobs.length} calls to run (${done.size} already done) on ${agents.length} agents, ${parallel} at a time. Agent ${AGENT_MODEL} (API), caller ${CALLER_MODEL} and judge ${JUDGE_MODEL} (subscription). Jev ${jevOn ? "on" : "OFF (no TYPESAFE_API_KEY, or JEV_WHO=off): not how calls run"}.`);

  const spend = newSpend();
  const client = hybridClient({ api: new Anthropic({ apiKey: evalKey(), maxRetries: 4 }), agentModel: AGENT_MODEL, callerModel: CALLER_MODEL, judgeModel: JUDGE_MODEL, spend });
  const models: PracticeModels = { agent: AGENT_MODEL, caller: CALLER_MODEL, judge: JUDGE_MODEL };
  let finished = 0;
  let passed = 0;

  const one = async (j: (typeof jobs)[number]) => {
    const t0 = Date.now();
    const { a, c } = j;
    const scenario = scenarioFor(c, a.bench, a.values);
    const now = benchNow(a.bench.timezone);
    let result: CallResult;
    try {
      const call = await runPracticeCall(client, models, { draft: a.draft, business: a.business, values: a.values, knowledge: a.knowledge, scenario, maxTurns: 16, now, ...(a.bench.world.local ? { calendar: { closed: a.bench.world.local.closed, today: true } } : {}) });
      const verdict = await judgeCall(client, JUDGE_MODEL, { draft: a.draft, scenario, transcript: call.transcript, outcome: call.outcome, saved: call.saved, values: { ...a.values, ...(scenario.values ?? {}) }, knowledge: a.knowledge, now });
      const checks = runChecks({ draft: a.draft, hook: a.bench.setup.hook, caller: c, transcript: call.transcript, outcome: call.outcome, saved: call.saved, ended: call.ended, hasCalendar: Boolean(a.bench.setup.calendar), hasTransfer: (a.draft.transfers ?? []).length > 0, ownerFirst: a.bench.world.person.split(" ")[0], inbound: a.bench.setup.direction === "inbound", today: new Intl.DateTimeFormat("en-AU", { weekday: "long", timeZone: a.bench.timezone }).format(now) });
      const ok = verdict.passed && checks.every((x) => x.passed);
      result = { key: j.key, agent: a.bench.id, caller: c.id, run: j.run, passed: ok, judgePassed: verdict.passed, problems: verdict.problems, notes: verdict.notes, checks, outcome: call.outcome, ended: call.ended, saved: call.saved, transcript: call.transcript, seconds: Math.round((Date.now() - t0) / 1000) };
    } catch (e) {
      result = { key: j.key, agent: a.bench.id, caller: c.id, run: j.run, passed: false, judgePassed: false, problems: [], notes: [], checks: [], outcome: null, ended: "", saved: {}, transcript: [], seconds: Math.round((Date.now() - t0) / 1000), error: e instanceof Error ? e.message : String(e) };
    }
    fs.appendFileSync(file, `${JSON.stringify(result)}\n`);
    finished += 1;
    if (result.passed) passed += 1;
    const why = result.error ? `ERROR ${result.error.slice(0, 120)}` : result.passed ? "ok" : [...result.problems.map((p) => `judge: ${p}`), ...result.checks.filter((x) => !x.passed).map((x) => `${x.id}: ${x.detail}`)].join(" | ").slice(0, 220);
    console.log(`[${finished}/${jobs.length}] ${result.passed ? "PASS" : "FAIL"} ${j.key} (${result.seconds}s) ${why}  · agent $${agentUsd(spend, AGENT_MODEL).toFixed(2)}`);
  };

  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, jobs.length) }, async () => {
      while (next < jobs.length) await one(jobs[next++]);
    }),
  );
  const all = readResults(file);
  fs.writeFileSync(path.join(dir, "report.md"), report(tag, all, agents, compare));
  console.log(`\n${passed}/${finished} passed this session. Agent side (API): $${agentUsd(spend, AGENT_MODEL).toFixed(2)} over ${spend.agent.requests} requests. Caller + judge (subscription): ${spend.cli.calls} calls, would have been $${spend.cli.wouldCostUsd.toFixed(2)} on the API.`);
  console.log(`report: ${path.join(dir, "report.md")}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
