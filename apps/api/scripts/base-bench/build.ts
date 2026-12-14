// Builds the base bench's reference agents with the REAL builder, the way the step-by-step screen does: the welcome
// and the endings from the line writer (the recommended ones, as most people keep them), then
// POST /agents/from-document with the brief, the setup and those lines. It runs the API in this process on a
// throwaway in-memory MongoDB (like the API tests): the live database is never opened, and the process refuses to
// start on any other database. Cal.com is marked connected in that throwaway database (nothing is sent to Cal.com).
//
// The builder's structured calls (reading, building, lines) run on the Claude subscription through `claude -p`
// (`builderClient`, owner 2026-12-15); only a Change with AI fix (a tool runner) still uses the eval key. Run again
// only when the builder changes (its prompts, the setup, the line writer); runs reuse the saved agents.
//
//   cd apps/api && npx tsc -p scripts/base-bench/tsconfig.json
//   node scripts/base-bench/out/dist/scripts/base-bench/build.js [--only id,id] [--force]
// Writes scripts/base-bench/out/agents/<id>.json. Reads only ANTHROPIC_API_KEY_EVAL from apps/api/.env.

import fs from "node:fs";
import path from "node:path";
import { getModelToken } from "@nestjs/mongoose";
import { setupBrief } from "@outreach/core/agent-setup";
import type { AgentDraft } from "@outreach/core/schemas";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import type { Model } from "mongoose";
import request from "supertest";
import { contactKeys } from "../../src/modules/builder/practice";
import { BuilderService } from "../../src/modules/builder/builder.service";
import { builderClient, newSpend, runCli } from "./cli";
import { BENCH_AGENTS, type BenchAgent } from "./setups";

// Compiled to scripts/base-bench/out/dist/scripts/base-bench/: six levels up is apps/api.
const API_DIR = path.resolve(__dirname, "../../../../../..");
const OUT = path.join(API_DIR, "scripts/base-bench/out/agents");

/** Only the eval key from apps/api/.env; nothing else from that file (it holds the live database). */
function evalKey(): string {
  const line = fs.readFileSync(path.join(API_DIR, ".env"), "utf8").split("\n").find((l) => l.startsWith("ANTHROPIC_API_KEY_EVAL="));
  const key = line?.slice("ANTHROPIC_API_KEY_EVAL=".length).trim().replace(/^["']|["']$/g, "");
  if (!key) throw new Error("ANTHROPIC_API_KEY_EVAL isn't in apps/api/.env");
  return key;
}

/** Clear anything that could reach a live service, then set the throwaway app's environment. */
function isolate(mongoUri: string) {
  for (const k of Object.keys(process.env)) if (/MONGO|REDIS|STRIPE|TELNYX|LIVEKIT|RESEND|MOBILE_MESSAGE|GOOGLE_|MICROSOFT_|EGRESS|SENTRY|MINTI_|ANTHROPIC|INTEGRATIONS_KEY|NUMBER_|CAMPAIGNS/.test(k)) delete process.env[k];
  Object.assign(process.env, { NODE_ENV: "test", MONGODB_URI: mongoUri, DEV_LOGIN_CODE: "123456", RESEND_API_KEY: "", WORKER_IN_PROCESS: "false", JOBS_INLINE: "true", CAMPAIGNS: "off", ANTHROPIC_API_KEY_EVAL: evalKey() });
  if (!/^mongodb:\/\/127\.0\.0\.1:/.test(process.env.MONGODB_URI ?? "")) throw new Error(`refusing to run on ${process.env.MONGODB_URI}`);
}

/** Made-up values for the business details the build left blank and the contact's details the lines use. */
async function sampleValues(a: BenchAgent, draft: AgentDraft): Promise<Record<string, string>> {
  const blanks = (draft.facts ?? []).filter((f) => !f.value.trim()).map((f) => `${f.key} (business detail: ${f.label})`);
  const contact = contactKeys(draft).map((k) => `${k} (on the contact's record)`);
  const keys = [...blanks, ...contact];
  if (!keys.length) return {};
  const w = a.world;
  const r = await runCli({
    model: "claude-sonnet-5-5",
    system: "You fill in realistic sample values for a phone agent's test calls. Answer with the JSON asked for, nothing else.",
    prompt: `Business making the calls: ${a.business} (${draft.description}). Time zone ${a.timezone}.\nThe contact: ${w.person}${w.place ? ` at ${w.place}, ${w.kind} in ${w.city}` : `, ${w.kind} in ${w.city}`}.\n\nGive one short realistic value for each key, as the business would have filled it in (a price in the local currency, a phone number in the local format, a date in words, a place name). Keys:\n${keys.map((k) => `- ${k}`).join("\n")}`,
    schema: { type: "object", properties: { values: { type: "array", items: { type: "object", properties: { key: { type: "string" }, value: { type: "string" } }, required: ["key", "value"] } } }, required: ["values"] },
    timeoutMs: 180_000,
  });
  const list = (r.structured as { values?: { key: string; value: string }[] } | null)?.values ?? [];
  return Object.fromEntries(list.filter((x) => x.value?.trim()).map((x) => [x.key.split(" ")[0], x.value.trim()]));
}

async function main() {
  const argv = process.argv.slice(2);
  const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1].split(",") : null;
  const force = argv.includes("--force");
  fs.mkdirSync(OUT, { recursive: true });
  const todo = BENCH_AGENTS.filter((a) => (!only || only.includes(a.id)) && (force || !fs.existsSync(path.join(OUT, `${a.id}.json`))));
  if (!todo.length) return console.log("Nothing to build (saved agents exist; --force to rebuild).");

  const mongo = await MongoMemoryServer.create({ binary: { version: "7.0.24" } });
  isolate(mongo.getUri("bench"));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createApp } = require("../../src/app.factory") as typeof import("../../src/app.factory");
  const app = await createApp();
  await app.init();
  // The builder's structured calls run on the Claude subscription (owner 2026-12-15); only a tool-runner fix uses the key.
  const spend = newSpend();
  const builder = app.get(BuilderService);
  const apiClient = builder.client();
  const viaCli = builderClient(apiClient, spend);
  builder.client = () => viaCli;
  const integrations = app.get<Model<Record<string, unknown>>>(getModelToken("Integration"));
  const agents = app.get<Model<{ draft: AgentDraft }>>(getModelToken("Agent"));
  const knowledge = app.get<Model<{ name: string; content?: string }>>(getModelToken("Knowledge"));
  const http = request.agent(app.getHttpServer());
  await http.post("/auth/verify").send({ email: "bench@example.com", code: "123456" }).expect(200);

  const one = async (a: BenchAgent) => {
    const t0 = Date.now();
    const wsRes = await http.post("/workspaces").send({ name: a.business, timezone: a.timezone, sample: false }).expect(201);
    const ws = `/w/${wsRes.body.id}`;
    if (a.setup.calendar) await integrations.create({ workspaceId: wsRes.body.id, providerId: "calcom", connected: true, hasKey: true, account: "bench", eventType: { id: 1, name: "15 min meeting", minutes: 15 } });
    const briefFull = `${a.brief}\n${setupBrief(a.setup)}`;
    const opening = await http.post(`${ws}/agent-lines`).send({ brief: briefFull, only: "openings" });
    if (opening.status !== 200) throw new Error(`${a.id}: openings ${opening.status} ${JSON.stringify(opening.body).slice(0, 300)}`);
    const closing = await http.post(`${ws}/agent-lines`).send({ brief: briefFull, only: "closings" });
    if (closing.status !== 200) throw new Error(`${a.id}: closings ${closing.status} ${JSON.stringify(closing.body).slice(0, 300)}`);
    const o = opening.body;
    const c = closing.body;
    const lines = { greeting: o.openings[o.recommended.opening].text, success: c.success[c.recommended.success]?.text ?? "", notNow: c.notNow[c.recommended.notNow]?.text ?? "" };
    const started = await http.post(`${ws}/agents/from-document`).send({ text: a.brief, setup: a.setup, lines });
    if (started.status !== 202) throw new Error(`${a.id}: build ${started.status} ${JSON.stringify(started.body).slice(0, 300)}`);
    let build: { status: string; agentId?: string; report?: { summary?: string; fixed?: string[] }; error?: string } = { status: "" };
    for (let i = 0; i < 120; i++) {
      build = (await http.get(`${ws}/agent-builds/${started.body.buildId}`).expect(200)).body;
      if (build.status === "done" || build.status === "failed") break;
      await new Promise((r) => setTimeout(r, 3000));
    }
    if (build.status !== "done" || !build.agentId) throw new Error(`${a.id}: build ${build.status} ${build.error ?? ""}`);
    const row = await agents.findById(build.agentId).lean();
    const draft = row!.draft;
    const docs = await knowledge.find({ _id: { $in: draft.knowledgeIds } }).lean();
    const guide = docs.map((d) => `# ${d.name}\n${d.content ?? ""}`).join("\n\n");
    const values = await sampleValues(a, draft);
    const file = { bench: a, draft, business: a.business, knowledge: guide, values, lines, buildReport: { summary: build.report?.summary, fixed: build.report?.fixed ?? [] }, builtAt: new Date().toISOString() };
    fs.writeFileSync(path.join(OUT, `${a.id}.json`), JSON.stringify(file, null, 2));
    console.log(`built ${a.id} in ${Math.round((Date.now() - t0) / 1000)} s: "${draft.name}", ${draft.steps.length} top steps, welcome "${draft.greeting.slice(0, 90)}…"`);
  };

  let next = 0;
  const failures: string[] = [];
  await Promise.all(
    Array.from({ length: Math.min(3, todo.length) }, async () => {
      while (next < todo.length) {
        const a = todo[next++];
        try {
          await one(a);
        } catch (e) {
          failures.push(`${a.id}: ${e instanceof Error ? e.message : String(e)}`);
          console.error(`FAILED ${a.id}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }),
  );
  await app.close();
  await mongo.stop();
  console.log(`Subscription: ${spend.cli.calls} builder calls (would have been $${spend.cli.wouldCostUsd.toFixed(2)} on the API). Eval key: ${spend.agent.requests} Change with AI fixes.`);
  if (failures.length) {
    console.error(`${failures.length} failed`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
