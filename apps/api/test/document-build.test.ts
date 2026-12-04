// "Start from a document" (owner 2026-12-03): the whole pipeline with a fake AI client and a fake practice engine.
// Development documents are the solar / dental / plumbing briefs in test/fixtures/agent-docs (never a client's).

import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Types, type Model } from "mongoose";
import type { AgentSpecT } from "@outreach/core/agent-document";
import type { AgentBuildOut } from "@outreach/core/agent-build";
import { BUILDS_PER_DAY, DocumentBuilder, betterThan, keepFacts, scenariosFromResults, tidyChanges } from "../src/modules/builder/document-builder";
import { BUILD_DIED } from "../src/common/build-lock";
import { practise } from "../src/modules/builder/practice";
import { BuilderService } from "../src/modules/builder/builder.service";
import { startApp, withWorkspace } from "./helpers";

jest.mock("../src/modules/builder/practice", () => ({
  practise: jest.fn(async (_c: unknown, _m: unknown, o: { round: 1 | 2; scenarios?: { id: string; title: string; caller: string; expect: string }[] }) => {
    const scenarios = o.scenarios ?? [
      { id: "p1", title: "Homeowner books", caller: "Owner, keen", expect: "Books" },
      { id: "p2", title: "Asks for the price", caller: "Owner, wants a price", expect: "No price" },
    ];
    // Round 1: the price call fails; after the fixes (round 2) it passes.
    return { scenarios, results: scenarios.map((s) => ({ id: s.id, title: s.title, caller: s.caller, passed: o.round === 2 || s.id !== "p2", round: o.round, problems: o.round === 1 && s.id === "p2" ? ["Quoted a price of $15,000."] : [], transcript: [{ who: "agent", text: "Hi" }], outcome: "booked" })) };
  }),
}));

const doc = readFileSync(join(__dirname, "fixtures/agent-docs/solar-appointment-setter.txt"), "utf8");
const spec: AgentSpecT = {
  name: "Solar appointment setter", summary: "Books home energy consultations.", direction: "outbound", company: "BrightRoof Solar", agentName: "Riley", language: "English",
  voice: { gender: "any", accent: "Australian" }, timezone: "America/Phoenix", goal: "Book a 20-minute consultation.", persona: "Warm, local.", opening: "Hi, is this {first_name}?",
  flow: [{ stage: "Opening", detail: "Confirm the homeowner." }, { stage: "Booking", detail: "Offer two times." }], objections: [{ when: "Too expensive", answer: "Tax credits and $0 down." }, { when: "What do I get?", answer: "A {{Voucher Type}} within a week." }], rules: ["Never promise savings."],
  facts: [{ key: "license_number", label: "ROC license number", value: "", why: "when asked for the license" }, { key: "callback_number", label: "Call-back number", value: "(480) 555-0100", why: "in the voicemail" }, { key: "Voucher Type", label: "Voucher type", value: "", why: "when explaining the guarantee" }, { key: "sms_sender_id", label: "SMS sender ID", value: "", why: "on follow-up texts" }],
  contactFields: [{ key: "city", label: "City", example: "Mesa" }],
  fields: [{ key: "monthly_bill", label: "Monthly bill", type: "number", description: "Summer bill" }], outcomes: [{ tag: "booked", meaning: "Booked" }], voicemail: "Hi, it's Riley from BrightRoof Solar.",
  calling: { days: [1, 2, 3, 4, 5, 6], startHour: 10, endHour: 19, theirTime: true, attempts: 3, retryHours: 72, voicemail: "leave_message", notes: "No calls on public holidays.\nRest a number for 90 days after 3 tries." },
  qaChecks: [{ label: "AI disclosed", description: "Said it's an AI." }], toConfirm: ["Whether calls are recorded"], needsTools: ["calendar_booking", "do_not_call_register"],
};
const draft = {
  name: "Solar setter", summary: "Books consultations.", direction: "outbound", greeting: "Hi {first_name|there}, this is {agent}, an AI assistant with {business}.", prompt: "You are {agent}. Our license is {license_number}.",
  steps: [{ kind: "ask", question: "Are you the homeowner?", field: "homeowner", answerType: "yesno", choices: [] }, { kind: "end", outcome: "booked", text: "Thanks, an advisor will confirm by email." }],
  dataFields: [{ key: "monthly_bill", label: "Monthly bill", type: "number", description: "Summer bill", required: false }], checks: [], afterCall: [], agentName: "Riley", business: "BrightRoof Solar", language: "English",
};

let app: INestApplication;
let stop: () => Promise<void>;
let agents: Model<Record<string, unknown>>, campaigns: Model<Record<string, unknown>>, knowledge: Model<Record<string, unknown>>, builds: Model<Record<string, unknown>>;
const asked: string[] = [];
const changes: string[] = [];
const buildMessages: string[] = [];

beforeAll(async () => {
  process.env.ANTHROPIC_API_KEY_EVAL = "sk-test-not-real";
  ({ app, stop } = await startApp());
  const fake = {
    beta: {
      messages: {
        parse: async (p: { system: unknown; messages: { content: string }[] }) => {
          const system = JSON.stringify(p.system);
          if (/read a business.s brief/.test(system)) return (asked.push(/conversation part/.test(p.messages[0].content) ? "understand:talk" : "understand:data"), { stop_reason: "end_turn", parsed_output: spec });
          if (/built from a business's own document/.test(system)) return (asked.push("build"), buildMessages.push(p.messages[0].content), { stop_reason: "end_turn", parsed_output: draft });
          asked.push("review");
          return { stop_reason: "end_turn", parsed_output: { gaps: [{ what: "The 'not the owner' branch is missing", fix: "Add it" }] } };
        },
      },
    },
  };
  (app.get(BuilderService) as unknown as { client: () => unknown }).client = () => fake;
  jest.spyOn(app.get(BuilderService), "change").mockImplementation(async (_ws, _id, turn) => {
    changes.push(turn.message);
    return { draft: {} as never, changes: [/Practice calls/.test(turn.message) ? "Said the advisor works out the price" : "Added the not-the-owner branch"], reply: "Done.", needs: [] };
  });
  const m = (n: string) => app.get(getModelToken(n)) as Model<Record<string, unknown>>;
  [agents, campaigns, knowledge, builds] = ["Agent", "Campaign", "Knowledge", "AgentBuild"].map(m);
});
afterAll(async () => {
  await stop();
  delete process.env.ANTHROPIC_API_KEY_EVAL;
});

async function finished(agent: { get: (p: string) => Promise<{ body: AgentBuildOut }> }, ws: string, id: string): Promise<AgentBuildOut> {
  for (let i = 0; i < 100; i++) {
    const b = (await agent.get(`${ws}/agent-builds/${id}`)).body;
    if (b.status === "done" || b.status === "failed") return b;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("build never finished");
}

describe("start from a document (owner 2026-12-03)", () => {
  it("reads it, builds the agent with its facts, call guide and campaign, checks it, practises, fixes, and reports", async () => {
    const { agent, ws, id } = await withWorkspace(app, "doc-build@example.com");
    const res = await agent.post(`${ws}/agents/from-document`).send({ text: doc, fileName: "solar.txt" }).expect(202);
    const b = await finished(agent as never, ws, res.body.buildId);
    expect(b.status).toBe("done");
    expect(asked).toEqual(["understand:talk", "understand:data", "build", "review"]);
    const report = b.report!;
    const a = (await agents.findById(report.agentId).lean()) as unknown as { draft: Record<string, any>; workspaceId: Types.ObjectId };
    expect(String(a.workspaceId)).toBe(id);
    expect(a.draft).toMatchObject({ timezone: "America/Phoenix", business: "BrightRoof Solar", facts: [{ key: "license_number", label: "ROC license number", value: "" }, { key: "callback_number", label: "Call-back number", value: "(480) 555-0100" }, { key: "voucher_type", label: "Voucher type", value: "" }], agent: { name: "Riley", language: "English" } });
    expect(a.draft.agent.voiceId).toMatch(/^(el|fish)_/);
    // The call guide is attached; the draft campaign holds the document's calling settings and isn't started.
    expect(a.draft.knowledgeIds).toEqual([report.knowledgeId]);
    const guide = String((await knowledge.findById(report.knowledgeId).lean())!.content);
    expect(guide).toMatch(/When they say: Too expensive/);
    expect((await campaigns.findById(report.campaignId).lean())!).toMatchObject({ status: "draft", config: { agentId: report.agentId, days: [1, 2, 3, 4, 5, 6], startHour: 10, endHour: 19, attempts: 3, retryHours: 72, voicemail: "leave_message", voicemailText: "Hi, it's Riley from BrightRoof Solar." } });
    // What the owner fills in, confirms, and what Lisna can't do.
    // Only blanks the agent can say: in a line (going live needs it), or in an answer its call guide gives. The
    // SMS sender ID, which nothing says, isn't asked for and isn't on the agent (first production build: 10 of 15).
    expect(report.fillIn).toEqual([{ key: "license_number", label: "ROC license number", why: "when asked for the license", when: "calls" }, { key: "voucher_type", label: "Voucher type", why: "when explaining the guarantee", when: "asked" }]);
    expect(a.draft.facts.map((f: { key: string }) => f.key)).toEqual(["license_number", "callback_number", "voucher_type"]);
    expect(guide).toMatch(/Reply: A \{voucher_type\} within a week\./);
    expect(guide).toMatch(/Call-back number: \{callback_number\}/);
    expect(report.toConfirm).toEqual(["Whether calls are recorded"]);
    // What the agent does in place of what a call can't do, and the calling rules the owner keeps.
    expect(report.instead).toEqual([]);
    expect(report.campaign).toEqual({ summary: "Mon to Sat, 10 am to 7 pm in each person's own time · up to 3 tries, 3 days apart · leaves a voicemail message", rules: ["Wash your list against the national do-not-call register before importing it.", "No calls on public holidays.", "Rest a number for 90 days after 3 tries."] });
    expect([b.kind, b.agentId]).toEqual(["document", report.agentId]);
    // Fixed after the review, then after the failed practice call; every call ran again and the fixes were kept (better).
    expect(report.fixed).toEqual(["Added the not-the-owner branch", "Said the advisor works out the price"]);
    expect(changes[1]).toMatch(/In "Asks for the price": Quoted a price of \$15,000\./);
    // The fixer is given the business's own material as the authority, so it can't forbid the document's own replies.
    expect(changes[1]).toMatch(/Never write a rule that forbids something the material tells the agent to say/);
    expect(changes[1]).toMatch(/The business's own material:[\s\S]*When they say: Too expensive\nReply: Tax credits and \$0 down\./);
    expect(report.practice).toMatchObject({ passed: 2, total: 2, before: 1 });
    expect(report.practice!.results.map((r) => [r.id, r.round, r.passed])).toEqual([["p1", 2, true], ["p2", 2, true]]);
    // The document's text isn't kept once read.
    expect((await builds.findById(b.id).select("+text").lean())!.text).toBeUndefined();
    // "Was the agent changed after this build?" (owner 2026-12-03: clicked "Fix all 4", saw the same four again: the
    // calls shown were from before the change and nothing said so). Filling in a fact doesn't count; an edit does.
    expect((await agent.get(`${ws}/agent-builds/${b.id}`).expect(200)).body.agentChanged).toBe(false);
    await agent.put(`${ws}/agents/${report.agentId}/facts`).send({ values: { license_number: "ROC 341872" } }).expect(200);
    expect((await agent.get(`${ws}/agent-builds/${b.id}`).expect(200)).body.agentChanged).toBe(false);
    const now = (await agent.get(`${ws}/agents/${report.agentId}`).expect(200)).body;
    await agent.patch(`${ws}/agents/${report.agentId}`).send({ version: now.version, draft: { prompt: "You are Riley. Be brief." } }).expect(200);
    expect((await agent.get(`${ws}/agent-builds?agentId=${report.agentId}`).expect(200)).body[0].agentChanged).toBe(true);
    // The editor finds it from the agent.
    expect((await agent.get(`${ws}/agent-builds?agentId=${report.agentId}`).expect(200)).body.map((x: { id: string }) => x.id)).toEqual([b.id]);
  });

  it("refuses what it can't build from, and a restarted job never builds twice", async () => {
    const { agent, ws, id } = await withWorkspace(app, "doc-refuse@example.com");
    expect((await agent.post(`${ws}/agents/from-document`).send({ text: "Call people." })).status).toBe(422);
    expect((await agent.post(`${ws}/agents/from-document`).send({ text: "x".repeat(120_001) })).status).toBe(422);
    const b = await builds.create({ workspaceId: new Types.ObjectId(id), kind: "document", text: doc, status: "understanding", startedAt: new Date() });
    await app.get(DocumentBuilder).run(b._id as Types.ObjectId);
    expect((await builds.findById(b._id).lean())!).toMatchObject({ status: "failed", error: expect.stringMatching(/interrupted/) });
  });

  it("a workspace can start only so many builds in a day (each one is real AI spend)", async () => {
    const { agent, ws, id } = await withWorkspace(app, "doc-cap@example.com");
    await builds.insertMany(Array.from({ length: BUILDS_PER_DAY }, () => ({ workspaceId: new Types.ObjectId(id), kind: "practice", status: "done", startedAt: new Date() })));
    const res = await agent.post(`${ws}/agents/from-document`).send({ text: doc });
    expect([res.status, res.body.error.code]).toEqual([429, "slow_down"]);
    expect(await builds.countDocuments({ workspaceId: new Types.ObjectId(id) })).toBe(BUILDS_PER_DAY);
  });

  it("builds with the opening and closings the owner picked, word for word (owner 2026-12-05)", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-lines@example.com");
    const lines = { greeting: "Hi {first_name|there}, it's {agent} from {business}. Got thirty seconds?", success: "Lovely, you're set for {booked_time}.", notNow: "No worries at all, thanks for your time." };
    const res = await agent.post(`${ws}/agents/from-document`).attach("file", Buffer.from(doc), "solar-brief.txt").field("lines", JSON.stringify(lines)).expect(202);
    const b = await finished(agent as never, ws, res.body.buildId);
    expect(b.status).toBe("done");
    // The build model is told the lines; the greeting is put in exactly whatever it wrote.
    expect(buildMessages.at(-1)).toMatch(/Use them word for word:\n- greeting: Hi \{first_name\|there\}, it's \{agent\} from \{business\}\. Got thirty seconds\?/);
    expect(buildMessages.at(-1)).toMatch(/No worries at all, thanks for your time\./);
    const a = (await agents.findById(b.report!.agentId).lean()) as unknown as { draft: { greeting: string } };
    expect(a.draft.greeting).toBe(lines.greeting);
    // Unreadable lines are ignored: the build writes its own.
    const res2 = await agent.post(`${ws}/agents/from-document`).send({ text: doc, lines: "{not json" }).expect(202);
    const b2 = await finished(agent as never, ws, res2.body.buildId);
    expect(buildMessages.at(-1)).not.toMatch(/word for word/);
    expect(((await agents.findById(b2.report!.agentId).lean()) as unknown as { draft: { greeting: string } }).draft.greeting).toBe(draft.greeting);
  });

  it("a .txt upload works like pasted text", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-upload@example.com");
    const res = await agent.post(`${ws}/agents/from-document`).attach("file", Buffer.from(doc), "solar-brief.txt").expect(202);
    const b = await finished(agent as never, ws, res.body.buildId);
    expect([b.status, b.fileName]).toEqual(["done", "solar-brief.txt"]);
  });
});

describe("the report's list of fixes", () => {
  it("a reworked workflow is one line, not every step touched", () => {
    const steps = ["Removed a step: Ask “Name?”", "Added a step: Ask “Name?”", "Removed a step: End", "Added a step: End", "Changed a step: Say “Hi”"];
    expect(tidyChanges([...steps, "Updated the instructions", "Updated the instructions"])).toEqual(["Reworked the workflow (5 step changes)", "Updated the instructions"]);
    expect(tidyChanges(["Added a step: End", "Updated the instructions"])).toEqual(["Added a step: End", "Updated the instructions"]);
  });
});

describe("fixes are kept only when the practice calls got better (2026-12-03: a fix forbade the document's own price answer)", () => {
  const r = (passed: boolean, problems: string[] = []) => ({ id: "x", title: "t", caller: "c", passed, round: 1 as const, problems, transcript: [], outcome: null });
  it("better = more calls pass, or as many with fewer problems", () => {
    expect(betterThan([r(true), r(true)], [r(true), r(false, ["a"])])).toBe(true);
    expect(betterThan([r(true), r(false, ["a"])], [r(true), r(false, ["a", "b"])])).toBe(true);
    expect(betterThan([r(true), r(false, ["a"])], [r(true), r(false, ["a"])])).toBe(false);
    expect(betterThan([r(false, ["a"]), r(false, ["b"])], [r(true), r(false, ["a", "b", "c"])])).toBe(false);
  });

  it("a fix that didn't help is undone: the agent goes back as it was and the report shows the first run", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-nofix@example.com");
    const mock = practise as unknown as jest.Mock;
    const usual = mock.getMockImplementation()!;
    // The price call fails before and after the fix.
    mock.mockImplementation(async (c: unknown, m: unknown, o: { round: 1 | 2 }) => {
      const out = await usual(c, m, { ...o, round: 1 });
      return { ...out, results: out.results.map((x: { round: number }) => ({ ...x, round: o.round })) };
    });
    const change = jest.spyOn(app.get(BuilderService), "change").mockImplementation(async (_ws, _id, turn) => ({ draft: (/Practice calls/.test(turn.message) ? { prompt: "A WORSE PROMPT" } : {}) as never, changes: ["Updated the instructions"], reply: "Done.", needs: [] }));
    try {
      const res = await agent.post(`${ws}/agents/from-document`).send({ text: doc }).expect(202);
      const b = await finished(agent as never, ws, res.body.buildId);
      expect(b.status).toBe("done");
      expect(b.report!.fixed).toEqual(["Updated the instructions"]); // the checking fix only
      expect(b.report!.practice).toMatchObject({ passed: 1, total: 2 });
      expect(b.report!.practice!.before).toBeUndefined();
      expect(b.report!.practice!.results.map((x) => x.round)).toEqual([1, 1]);
      expect(((await agents.findById(b.report!.agentId).lean()) as unknown as { draft: { prompt: string } }).draft.prompt).not.toBe("A WORSE PROMPT");
    } finally {
      mock.mockImplementation(usual);
      change.mockRestore();
    }
  });
});

describe("an agent is locked while a build works on it (owner 2026-12-03: \"things should be locked as it's working\")", () => {
  it("edits are refused, filling in business facts is allowed, and a build that died lets go", async () => {
    const { agent, ws, id } = await withWorkspace(app, "doc-lock@example.com");
    const a = (await agent.post(`${ws}/agents`).send({ name: "Setter" }).expect(201)).body;
    await agents.updateOne({ _id: new Types.ObjectId(a.id) }, { $set: { "draft.facts": [{ key: "abn", label: "ABN", value: "" }, { key: "fee", label: "Fee", value: "$99" }] } });
    const build = await builds.create({ workspaceId: new Types.ObjectId(id), agentId: new Types.ObjectId(a.id), kind: "practice", status: "practising", progress: "Practice call 4 of 10", startedAt: new Date() });

    // Every way of changing the agent answers 409 "building"; nothing is charged or changed.
    const refused = await Promise.all([
      agent.patch(`${ws}/agents/${a.id}`).send({ version: a.version, draft: { name: "Changed" } }),
      agent.post(`${ws}/agents/${a.id}/publish`).send({ version: a.version }),
      agent.delete(`${ws}/agents/${a.id}`),
      agent.post(`${ws}/agents/${a.id}/builder`).send({ message: "Make it friendlier", history: [] }),
      agent.post(`${ws}/agents/${a.id}/translate`).send({ language: "Hindi" }),
      agent.post(`${ws}/agents/${a.id}/practice`),
    ]);
    expect(refused.map((r) => [r.status, r.body.error?.code])).toEqual(Array.from({ length: 6 }, () => [409, "building"]));
    expect((await agent.get(`${ws}/agents/${a.id}`).expect(200)).body.name).toBe("Setter");

    // The one edit allowed: values for facts the agent has (another key is ignored).
    const filled = (await agent.put(`${ws}/agents/${a.id}/facts`).send({ values: { abn: " 12 345 678 901 ", nope: "x" } }).expect(200)).body;
    expect(filled.facts).toEqual([{ key: "abn", label: "ABN", value: "12 345 678 901" }, { key: "fee", label: "Fee", value: "$99" }]);

    // The screen follows the build from the agent.
    const [running] = (await agent.get(`${ws}/agent-builds?agentId=${a.id}`).expect(200)).body as AgentBuildOut[];
    expect(running).toMatchObject({ id: String(build._id), kind: "practice", agentId: a.id, status: "practising", progress: "Practice call 4 of 10" });

    // No progress for 20 minutes: the build is taken as dead, and the agent can be changed again.
    await builds.collection.updateOne({ _id: build._id as Types.ObjectId }, { $set: { updatedAt: new Date(Date.now() - 21 * 60_000) } });
    const [dead] = (await agent.get(`${ws}/agent-builds?agentId=${a.id}`).expect(200)).body as AgentBuildOut[];
    expect([dead.status, dead.error]).toEqual(["failed", BUILD_DIED]);
    const now = (await agent.get(`${ws}/agents/${a.id}`).expect(200)).body;
    expect((await agent.patch(`${ws}/agents/${a.id}`).send({ version: now.version, draft: { name: "Changed" } }).expect(200)).body.name).toBe("Changed");
  });

  it("what the build writes keeps facts filled in meanwhile", () => {
    const built = [{ key: "abn", label: "ABN", value: "" }, { key: "fee", label: "Fee", value: "$99" }];
    expect(keepFacts(built, [{ key: "abn", label: "ABN", value: "12 345" }, { key: "fee", label: "Fee", value: "" }, { key: "gone", label: "Gone", value: "x" }])).toEqual([{ key: "abn", label: "ABN", value: "12 345" }, { key: "fee", label: "Fee", value: "$99" }]);
    expect(keepFacts(undefined, built)).toBeUndefined();
  });
});

describe("practising again plays the same callers (owner 2026-12-03: \"does it run all the practice calls or the ones that were not passed?\")", () => {
  it("replays the last report's callers so each call compares with last time; `fresh` writes new ones", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-replay@example.com");
    const mock = practise as unknown as jest.Mock;
    // No automatic fix in these runs, so each is one round: the price call (p2) fails every time.
    const noFix = jest.spyOn(app.get(BuilderService), "change").mockResolvedValue({ draft: {} as never, changes: [], reply: "", needs: [] });
    const first = await finished(agent as never, ws, (await agent.post(`${ws}/agents/from-document`).send({ text: doc }).expect(202)).body.buildId);
    expect(first.report!.practice!.sameCallers).toBeUndefined();
    const agentId = first.report!.agentId!;
    // The callers were kept with the build.
    expect(((await builds.findById(first.id).lean())!.scenarios as { id: string }[]).map((x) => x.id)).toEqual(["p1", "p2"]);

    mock.mockClear();
    const again = await finished(agent as never, ws, (await agent.post(`${ws}/agents/${agentId}/practice`).send({}).expect(202)).body.buildId);
    expect(again.status).toBe("done");
    // The new run was given those same callers, and each call says how it went last time.
    expect(mock.mock.calls.map((c) => (c[2].scenarios as { id: string }[] | undefined)?.map((x) => x.id))).toEqual([["p1", "p2"]]);
    expect(again.report!.practice).toMatchObject({ sameCallers: true, total: 2 });
    expect(again.report!.practice!.results.map((r) => [r.id, r.passed, r.previously])).toEqual([["p1", true, "passed"], ["p2", false, "failed"]]);

    mock.mockClear();
    const fresh = await finished(agent as never, ws, (await agent.post(`${ws}/agents/${agentId}/practice`).send({ fresh: true }).expect(202)).body.buildId);
    expect(mock.mock.calls[0][2].scenarios).toBeUndefined(); // new callers are written
    expect(fresh.report!.practice!.sameCallers).toBeUndefined();
    expect(fresh.report!.practice!.results.every((r) => r.previously === undefined)).toBe(true);
    noFix.mockRestore();
  });

  it("\"Check my fixes\" plays only the calls that went wrong, with no checks and no fixes (owner 2026-12-03: \"this is a never ending loop… going to cost us a lot of money\")", async () => {
    const { agent, ws, id } = await withWorkspace(app, "doc-check@example.com");
    const mock = practise as unknown as jest.Mock;
    const change = jest.spyOn(app.get(BuilderService), "change").mockResolvedValue({ draft: {} as never, changes: [], reply: "", needs: [] });
    const first = await finished(agent as never, ws, (await agent.post(`${ws}/agents/from-document`).send({ text: doc }).expect(202)).body.buildId);
    const agentId = first.report!.agentId!;
    expect(first.report!.practice).toMatchObject({ passed: 1, total: 2 }); // p2 went wrong

    mock.mockClear();
    change.mockClear();
    asked.length = 0;
    const check = await finished(agent as never, ws, (await agent.post(`${ws}/agents/${agentId}/practice`).send({ only: "failed" }).expect(202)).body.buildId);
    expect([check.status, check.kind, check.check]).toEqual(["done", "practice", true]);
    // One round, the one call that went wrong; no review of the agent, no automatic fix.
    expect(mock.mock.calls.map((c) => (c[2].scenarios as { id: string }[]).map((x) => x.id))).toEqual([["p2"]]);
    expect(asked).toEqual([]);
    expect(change).not.toHaveBeenCalled();
    // The report is still of all the calls: the one that passed is carried over, the replayed one says how it went before.
    expect(check.report!.practice).toMatchObject({ total: 2, sameCallers: true });
    expect(check.report!.practice!.results.map((r) => [r.id, r.passed, Boolean(r.carried), r.previously])).toEqual([["p1", true, true, undefined], ["p2", false, false, "failed"]]);
    // A later full run still gets every caller, not just the one the check replayed.
    mock.mockClear();
    await finished(agent as never, ws, (await agent.post(`${ws}/agents/${agentId}/practice`).send({}).expect(202)).body.buildId);
    expect((mock.mock.calls[0][2].scenarios as { id: string }[]).map((x) => x.id)).toEqual(["p1", "p2"]);

    // Full runs on one agent are limited in a day; checking fixes still works.
    await builds.insertMany(Array.from({ length: 3 }, () => ({ workspaceId: new Types.ObjectId(id), agentId: new Types.ObjectId(agentId), kind: "practice", status: "done", startedAt: new Date() })));
    const refused = await agent.post(`${ws}/agents/${agentId}/practice`).send({});
    expect([refused.status, refused.body.error.code]).toEqual([429, "slow_down"]);
    expect(refused.body.error.message).toMatch(/check your fixes instead/);
    await finished(agent as never, ws, (await agent.post(`${ws}/agents/${agentId}/practice`).send({ only: "failed" }).expect(202)).body.buildId);
    change.mockRestore();
  });

  it("a report from before callers were kept can still be replayed: who each caller was is in its result", () => {
    const r = (id: string, caller: string) => ({ id, title: `Call ${id}`, caller, passed: false, round: 1 as const, problems: ["x"], transcript: [], outcome: null });
    expect(scenariosFromResults([r("p1", "You are Tony, a cafe owner."), r("p2", ""), r("p1", "duplicate")])).toEqual([{ id: "p1", title: "Call p1", caller: "You are Tony, a cafe owner.", expect: "Handles this caller the way its instructions and call guide say, and ends the call the right way." }]);
  });
});

describe("the build does the fixing itself, in at most two rounds (owner 2026-12-03: \"ideally we should be able to nail it on the first go\")", () => {
  it("a second round of fixes runs only while the agent is still under good to go", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-rounds@example.com");
    const mock = practise as unknown as jest.Mock;
    const usual = mock.getMockImplementation()!;
    const call = (id: string, passed: boolean, problems: string[] = []) => ({ id, title: `Call ${id}`, caller: "You are X.", passed, round: 1, problems, transcript: [{ who: "agent", text: "Hi" }], outcome: null });
    const scenarios = [{ id: "p1", title: "Call p1", caller: "You are X.", expect: "Books" }, { id: "p2", title: "Call p2", caller: "You are Y.", expect: "No price" }];
    // First run: 1 of 2. After the first fixes: still 1 of 2, with fewer problems (kept, but under good to go). After the second: 2 of 2.
    const runs = [[call("p1", true), call("p2", false, ["a", "b"])], [call("p1", true), call("p2", false, ["a"])], [call("p1", true), call("p2", true)]];
    let n = 0;
    mock.mockImplementation(async () => ({ scenarios, results: runs[Math.min(n++, runs.length - 1)] }));
    const change = jest.spyOn(app.get(BuilderService), "change").mockImplementation(async (_ws, _id, turn) => ({ draft: {} as never, changes: [/Practice calls/.test(turn.message) ? `Practice fix ${n}` : "Checked"], reply: "", needs: [] }));
    try {
      const b = await finished(agent as never, ws, (await agent.post(`${ws}/agents/from-document`).send({ text: doc }).expect(202)).body.buildId);
      expect(b.status).toBe("done");
      expect(n).toBe(3); // first run, and one re-run after each round of fixes
      expect(b.report!.practice).toMatchObject({ passed: 2, total: 2, before: 1 });
      expect(b.report!.fixed).toEqual(["Checked", "Practice fix 1", "Practice fix 2"]);
    } finally {
      mock.mockImplementation(usual);
      change.mockRestore();
    }
  });

  it("no second round once it's good to go, and a round that doesn't help is undone and ends the fixing", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-rounds2@example.com");
    const mock = practise as unknown as jest.Mock;
    const usual = mock.getMockImplementation()!;
    const call = (id: string, passed: boolean) => ({ id, title: `Call ${id}`, caller: "You are X.", passed, round: 1, problems: passed ? [] : ["a"], transcript: [], outcome: null });
    const five = (failing: string[]) => ["p1", "p2", "p3", "p4", "p5"].map((id) => call(id, !failing.includes(id)));
    const scenarios = ["p1", "p2", "p3", "p4", "p5"].map((id) => ({ id, title: `Call ${id}`, caller: "You are X.", expect: "x" }));
    // 3 of 5, then 4 of 5 after the first fixes: good to go, so it stops there though one call still went wrong.
    const runs = [five(["p2", "p4"]), five(["p4"]), five([])];
    let n = 0;
    mock.mockImplementation(async () => ({ scenarios, results: runs[Math.min(n++, runs.length - 1)] }));
    const change = jest.spyOn(app.get(BuilderService), "change").mockResolvedValue({ draft: {} as never, changes: ["Fixed"], reply: "", needs: [] });
    try {
      const b = await finished(agent as never, ws, (await agent.post(`${ws}/agents/from-document`).send({ text: doc }).expect(202)).body.buildId);
      expect(n).toBe(2);
      expect(b.report!.practice).toMatchObject({ passed: 4, total: 5, before: 3 });
    } finally {
      mock.mockImplementation(usual);
      change.mockRestore();
    }
  });
});
