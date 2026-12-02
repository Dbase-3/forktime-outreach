// Judge again the practice calls an earlier bench run saved (no new calls): to check a change to the judge against
// calls already marked by hand. Costs cents (eval key).
//
//   (compile like practice-bench.ts)
//   API_DIR=$PWD NODE_PATH=$PWD/node_modules node <dir>/scripts/practice-rejudge.js <agent.json> <bench-out.json> <out.json> [id,id,…]

import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { AgentDraft } from "@outreach/core/schemas";
import type { PracticeResult } from "@outreach/core/agent-build";
import { judgeCall, type PracticeScenario } from "../src/modules/builder/practice";

const API_DIR = path.resolve(process.env.API_DIR || process.cwd());
const JUDGE = process.env.JUDGE_MODEL || "claude-sonnet-5-5";

function evalKey(): string {
  const line = fs.readFileSync(path.join(API_DIR, ".env"), "utf8").split("\n").find((l) => l.startsWith("ANTHROPIC_API_KEY_EVAL="));
  const key = line?.slice("ANTHROPIC_API_KEY_EVAL=".length).trim().replace(/^["']|["']$/g, "");
  if (!key) throw new Error("ANTHROPIC_API_KEY_EVAL isn't in apps/api/.env");
  return key;
}

async function main() {
  const [agentFile, benchFile, outFile, only] = process.argv.slice(2);
  const { draft, knowledge } = JSON.parse(fs.readFileSync(agentFile, "utf8")) as { draft: AgentDraft; knowledge?: string };
  const bench = JSON.parse(fs.readFileSync(benchFile, "utf8")) as { scenarios: PracticeScenario[]; results: PracticeResult[] };
  const ids = only ? new Set(only.split(",")) : null;
  const client = new Anthropic({ apiKey: evalKey() });
  const out: { id: string; title: string; before: boolean; passed: boolean; problems: string[]; notes: string[] }[] = [];
  await Promise.all(
    bench.results.filter((r) => !ids || ids.has(r.id)).map(async (r) => {
      const scenario = bench.scenarios.find((s) => s.id === r.id)!;
      // What the call saved, read back off its [system] lines (the bench keeps the transcript, not the saved map).
      const saved = Object.fromEntries(r.transcript.flatMap((l) => { const m = l.who === "action" ? /^Saved (.+?): (.+)$/.exec(l.text) : null; return m ? [[m[1], m[2]]] : []; }));
      const v = await judgeCall(client, JUDGE, { draft, scenario, transcript: r.transcript, outcome: r.outcome, saved, values: scenario.values, knowledge });
      out.push({ id: r.id, title: r.title, before: r.passed, ...v });
    }),
  );
  out.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
  for (const r of out) console.log(`${r.id} ${r.passed ? "PASS" : "FAIL"} (was ${r.before ? "PASS" : "FAIL"}) ${r.title}${r.problems.map((p) => `\n    ! ${p}`).join("")}${r.notes.map((p) => `\n    · ${p}`).join("")}`);
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
