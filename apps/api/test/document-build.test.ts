// Creating an agent from typed text or a document (one path), and rehearsing it (owner 2026-12-03, built 2026-12-05):
// the whole pipeline with a fake AI client and a fake practice engine.
// Development documents are the solar / dental / plumbing briefs in test/fixtures/agent-docs (never a client's).

import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Types, type Model } from "mongoose";
import type { AgentSpecT } from "@outreach/core/agent-document";
import type { AgentBuildOut } from "@outreach/core/agent-build";
import { BUILDS_PER_DAY, CREATIONS_PER_DAY, DocumentBuilder, betterThan, keepFacts, scenariosFromResults, tidyChanges } from "../src/modules/builder/document-builder";
import { REHEARSALS_PER_AGENT_PER_DAY } from "@outreach/core/agent-build";
import { BUILD_DIED } from "../src/common/build-lock";
import { practise } from "../src/modules/builder/practice";
import { BuilderService } from "../src/modules/builder/builder.service";
import { startApp, withWorkspace } from "./helpers";
import { startingPeople } from "@outreach/core/agent-setup";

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
const readTexts: string[] = [];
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
          if (/read a business.s brief/.test(system)) return (asked.push(/conversation part/.test(p.messages[0].content) ? "understand:talk" : "understand:data"), readTexts.push(p.messages[0].content), { stop_reason: "end_turn", parsed_output: spec });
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
    return { draft: {} as never, changes: ["Said the advisor works out the price", ...(/not-the-owner|'not the owner'/.test(turn.message) ? ["Added the not-the-owner branch"] : [])], reply: "Done.", needs: [] };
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

/** A new agent from the solar document (no rehearsal): its id. */
async function created(agent: unknown, ws: string, text = doc): Promise<string> {
  const a = agent as { post: (p: string) => { send: (b: unknown) => { expect: (n: number) => Promise<{ body: { buildId: string } }> } } };
  const b = await finished(agent as never, ws, (await a.post(`${ws}/agents/from-document`).send({ text }).expect(202)).body.buildId);
  expect(b.status).toBe("done");
  return b.report!.agentId!;
}
const rehearse = async (agent: unknown, ws: string, agentId: string) => finished(agent as never, ws, (await (agent as { post: (p: string) => { send: (b: unknown) => { expect: (n: number) => Promise<{ body: { buildId: string } }> } } }).post(`${ws}/agents/${agentId}/practice`).send({}).expect(202)).body.buildId);

describe("creating an agent: one path for typed text and documents (owner 2026-12-03: \"don't consider document creation something else, it's just an uploading mode\")", () => {
  it("reads it and builds the agent with its facts, call guide and campaign; no calls, no fixes", async () => {
    const { agent, ws, id } = await withWorkspace(app, "doc-build@example.com");
    asked.length = 0;
    const mock = practise as unknown as jest.Mock;
    mock.mockClear();
    const res = await agent.post(`${ws}/agents/from-document`).send({ text: doc, fileName: "solar.txt" }).expect(202);
    const b = await finished(agent as never, ws, res.body.buildId);
    expect(b.status).toBe("done");
    // Read (two parts at once) and built: nothing else. No practice calls, no review, no fixes.
    expect(asked).toEqual(["understand:talk", "understand:data", "build"]);
    expect(mock).not.toHaveBeenCalled();
    const report = b.report!;
    expect([report.practice, report.fixed, report.rehearsal]).toEqual([null, [], undefined]);
    const a = (await agents.findById(report.agentId).lean()) as unknown as { draft: Record<string, any>; workspaceId: Types.ObjectId };
    expect(String(a.workspaceId)).toBe(id);
    expect(a.draft).toMatchObject({ timezone: "America/Phoenix", business: "BrightRoof Solar", facts: [{ key: "license_number", label: "ROC license number", value: "" }, { key: "callback_number", label: "Call-back number", value: "(480) 555-0100" }, { key: "voucher_type", label: "Voucher type", value: "" }], agent: { name: "Riley", language: "English" } });
    expect(a.draft.agent.voiceId).toMatch(/^(el|fish)_/);
    // The call guide is attached; the draft campaign holds the document's calling settings and isn't started.
    expect(a.draft.knowledgeIds).toEqual([report.knowledgeId]);
    const guide = String((await knowledge.findById(report.knowledgeId).lean())!.content);
    expect(guide).toMatch(/When they say: Too expensive/);
    expect((await campaigns.findById(report.campaignId).lean())!).toMatchObject({ status: "draft", config: { agentId: report.agentId, days: [1, 2, 3, 4, 5, 6], startHour: 10, endHour: 19, attempts: 3, retryHours: 72, voicemail: "leave_message", voicemailText: "Hi, it's Riley from BrightRoof Solar." } });
    // Only blanks the agent can say: in a line (going live needs it), or in an answer its call guide gives. The
    // SMS sender ID, which nothing says, isn't asked for and isn't on the agent (first production build: 10 of 15).
    expect(report.fillIn).toEqual([{ key: "license_number", label: "ROC license number", why: "when asked for the license", when: "calls" }, { key: "voucher_type", label: "Voucher type", why: "when explaining the guarantee", when: "asked" }]);
    expect(a.draft.facts.map((f: { key: string }) => f.key)).toEqual(["license_number", "callback_number", "voucher_type"]);
    expect(guide).toMatch(/Reply: A \{voucher_type\} within a week\./);
    expect(guide).toMatch(/Call-back number: \{callback_number\}/);
    expect(report.toConfirm).toEqual(["Whether calls are recorded"]);
    expect(report.instead).toEqual([]);
    expect(report.campaign).toEqual({ summary: "Mon to Sat, 10 am to 7 pm in each person's own time · up to 3 tries, 3 days apart · leaves a voicemail message", rules: ["Wash your list against the national do-not-call register before importing it.", "No calls on public holidays.", "Rest a number for 90 days after 3 tries."] });
    expect([b.kind, b.agentId]).toEqual(["document", report.agentId]);
    // The text isn't kept once read.
    expect((await builds.findById(b.id).select("+text").lean())!.text).toBeUndefined();
    // The editor finds it from the agent.
    expect((await agent.get(`${ws}/agent-builds?agentId=${report.agentId}`).expect(200)).body.map((x: { id: string }) => x.id)).toEqual([b.id]);
  });

  it("a workflow mistake the build made is fixed once before the agent is shown (no calls for it)", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-mistake@example.com");
    const end = draft.steps[1] as { text: string };
    const was = end.text;
    end.text = "Thanks! We'll text you the details tonight.";
    changes.length = 0;
    try {
      const b = await finished(agent as never, ws, (await agent.post(`${ws}/agents/from-document`).send({ text: "Call lapsed dental patients and book a check-up." }).expect(202)).body.buildId);
      expect(b.status).toBe("done");
      expect(changes).toHaveLength(1);
      expect(changes[0]).toMatch(/A check of this agent[\s\S]*offers to send a text/);
      expect(b.report!.fixed.length).toBeGreaterThan(0);
      expect(b.report!.practice).toBeNull();
    } finally {
      end.text = was;
    }
  });

  it("a sentence typed in the box goes the same way; a file can come with notes", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-typed@example.com");
    readTexts.length = 0;
    const typed = await finished(agent as never, ws, (await agent.post(`${ws}/agents/from-document`).send({ text: "Call new leads and book a demo." }).expect(202)).body.buildId);
    expect([typed.status, typed.fileName]).toEqual(["done", null]);
    expect(readTexts[0]).toMatch(/Call new leads and book a demo\./);
    // A document, and what they typed beside it: read together.
    const both = await finished(agent as never, ws, (await agent.post(`${ws}/agents/from-document`).attach("file", Buffer.from(doc), "solar-brief.txt").field("text", "Our ROC license is 341872.").expect(202)).body.buildId);
    expect([both.status, both.fileName]).toEqual(["done", "solar-brief.txt"]);
    expect(readTexts.at(-1)).toMatch(/BrightRoof[\s\S]*Also from the owner:\nOur ROC license is 341872\./);
  });

  it("the step-by-step builder's setup: read with the text, its people and who it talks to put on the agent word for word (owner 2026-12-12)", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-setup@example.com");
    const modes = startingPeople("restaurant", "outbound");
    const transfer = { id: "t_sales", name: "Sales", phone: "+61400000000", when: "they want to buy now" };
    const setup = { direction: "outbound", industry: "restaurant", modes, hooks: [{ id: "rush", label: "Rush", text: "I'll keep this to thirty seconds." }], gatekeeper: [], transfers: [transfer], messages: [] };
    const steps = draft.steps;
    draft.steps = [{ kind: "action", action: "transfer", detail: "Put them through to Sales", integration: "" } as never, ...steps];
    readTexts.length = 0;
    buildMessages.length = 0;
    try {
      const b = await finished(agent as never, ws, (await agent.post(`${ws}/agents/from-document`).send({ text: "Call restaurants and book a demo.", setup }).expect(202)).body.buildId);
      expect(b.status).toBe("done");
      expect(readTexts[0]).toMatch(/From the owner's step-by-step setup[\s\S]*Staff: how to tell[\s\S]*thirty seconds/);
      expect(buildMessages[0]).toMatch(/It can put calls through to:\n- Sales/);
      const a = (await agents.findById(b.report!.agentId).lean()) as unknown as { draft: Record<string, any> };
      expect(a.draft.modes.map((m: { name: string }) => m.name)).toEqual(["Staff", "Owner or manager"]);
      expect(a.draft.transfers).toEqual([transfer]);
      expect(a.draft.steps[0]).toMatchObject({ action: "transfer", transferId: "t_sales" });
      // The call guide doesn't say it can't put calls through.
      const guide = String((await knowledge.findById(b.report!.knowledgeId).lean())!.content);
      expect(guide).not.toMatch(/put the caller through/);
      expect(guide).toMatch(/send a text/);
      // A setup that doesn't read is refused, not ignored.
      expect((await agent.post(`${ws}/agents/from-document`).send({ text: "Call restaurants and book a demo.", setup: { direction: "sideways" } })).status).toBe(422);
    } finally {
      draft.steps = steps;
    }
  });

  it("refuses what it can't build from, and a restarted job never builds twice", async () => {
    const { agent, ws, id } = await withWorkspace(app, "doc-refuse@example.com");
    expect((await agent.post(`${ws}/agents/from-document`).send({ text: "hi" })).status).toBe(422);
    expect((await agent.post(`${ws}/agents/from-document`).send({ text: "x".repeat(120_001) })).status).toBe(422);
    const b = await builds.create({ workspaceId: new Types.ObjectId(id), kind: "document", text: doc, status: "understanding", startedAt: new Date() });
    await app.get(DocumentBuilder).run(b._id as Types.ObjectId);
    expect((await builds.findById(b._id).lean())!).toMatchObject({ status: "failed", error: expect.stringMatching(/interrupted/) });
  });

  it("a workspace can create only so many agents in a day, and rehearse only so many", async () => {
    const { agent, ws, id } = await withWorkspace(app, "doc-cap@example.com");
    await builds.insertMany(Array.from({ length: CREATIONS_PER_DAY }, () => ({ workspaceId: new Types.ObjectId(id), kind: "document", status: "done", startedAt: new Date() })));
    const res = await agent.post(`${ws}/agents/from-document`).send({ text: doc });
    expect([res.status, res.body.error.code]).toEqual([429, "slow_down"]);
    expect(await builds.countDocuments({ workspaceId: new Types.ObjectId(id) })).toBe(CREATIONS_PER_DAY);
    const a = (await agent.post(`${ws}/agents`).send({ name: "Setter" }).expect(201)).body;
    await builds.insertMany(Array.from({ length: BUILDS_PER_DAY }, () => ({ workspaceId: new Types.ObjectId(id), kind: "practice", status: "done", startedAt: new Date() })));
    const r2 = await agent.post(`${ws}/agents/${a.id}/practice`).send({});
    expect([r2.status, r2.body.error.code]).toEqual([429, "slow_down"]);
  });

  it("builds with the opening and closings the owner picked, word for word (owner 2026-12-05)", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-lines@example.com");
    const lines = { greeting: "Hi {first_name|there}, it's {agent} from {business}. Got thirty seconds?", success: "Lovely, you're set for {booked_time}.", notNow: "No worries at all, thanks for your time." };
    const res = await agent.post(`${ws}/agents/from-document`).attach("file", Buffer.from(doc), "solar-brief.txt").field("lines", JSON.stringify(lines)).expect(202);
    const b = await finished(agent as never, ws, res.body.buildId);
    expect(b.status).toBe("done");
    // The build model is told the lines; the greeting is put in exactly whatever it wrote.
    expect(buildMessages.at(-1)).toMatch(/Use them word for word \(only a business detail that has a \{key\} is written as its \{key\}\):\n- greeting: Hi \{first_name\|there\}, it's \{agent\} from \{business\}\. Got thirty seconds\?/);
    expect(buildMessages.at(-1)).toMatch(/No worries at all, thanks for your time\./);
    const a = (await agents.findById(b.report!.agentId).lean()) as unknown as { draft: { greeting: string } };
    expect(a.draft.greeting).toBe(lines.greeting);
    // Unreadable lines are ignored: the build writes its own.
    const res2 = await agent.post(`${ws}/agents/from-document`).send({ text: doc, lines: "{not json" }).expect(202);
    const b2 = await finished(agent as never, ws, res2.body.buildId);
    expect(buildMessages.at(-1)).not.toMatch(/word for word/);
    expect(((await agents.findById(b2.report!.agentId).lean()) as unknown as { draft: { greeting: string } }).draft.greeting).toBe(draft.greeting);
  });

  it("the owner's answers about the business are facts on the agent, word for word, and told to whatever writes it (2026-12-25)", async () => {
    const { agent, ws } = await withWorkspace(app, "doc-answers@example.com");
    readTexts.length = buildMessages.length = 0;
    const setup = { direction: "inbound", industry: "trades", answers: [{ id: "public_holidays", pick: "no" }, { id: "areas_covered", text: "Mesa and Tempe" }, { id: "calls_people_back" }] };
    const b = await finished(agent as never, ws, (await agent.post(`${ws}/agents/from-document`).send({ text: doc, setup }).expect(202)).body.buildId);
    const a = (await agents.findById(b.report!.agentId).lean()) as unknown as { draft: Record<string, any> };
    expect(a.draft.facts.slice(0, 2)).toEqual([{ key: "public_holidays", label: "Public holidays", value: "Closed on public holidays." }, { key: "areas_covered", label: "Areas covered", value: "Mesa and Tempe" }]);
    expect(a.draft.facts.map((f: { key: string }) => f.key)).not.toContain("calls_people_back"); // skipped
    expect(String((await knowledge.findById(b.report!.knowledgeId).lean())!.content)).toMatch(/Public holidays: \{public_holidays\}/); // read on every call
    expect(readTexts[0]).toMatch(/Areas covered: Mesa and Tempe/);
    expect(buildMessages[0]).toMatch(/Areas covered: Mesa and Tempe/);
  });
});

describe("the report's list of fixes", () => {
  it("a reworked workflow is one line, not every step touched", () => {
    const steps = ["Removed a step: Ask “Name?”", "Added a step: Ask “Name?”", "Removed a step: End", "Added a step: End", "Changed a step: Say “Hi”"];
    expect(tidyChanges([...steps, "Updated the instructions", "Updated the instructions"])).toEqual(["Reworked the workflow (5 step changes)", "Updated the instructions"]);
    expect(tidyChanges(["Added a step: End", "Updated the instructions"])).toEqual(["Added a step: End", "Updated the instructions"]);
  });
});

describe("Rehearsal (owner 2026-12-03: \"we will show them where it stands now, before and after… it should be one time\")", () => {
  it("plays the calls on the agent as it is, improves what went wrong, plays them again, and reports before and after", async () => {
    const { agent, ws } = await withWorkspace(app, "rehearse@example.com");
    const agentId = await created(agent, ws);
    const before = ((await agents.findById(agentId).lean()) as unknown as { draft: Record<string, unknown> }).draft;
    asked.length = 0;
    changes.length = 0;
    const b = await rehearse(agent, ws, agentId);
    expect([b.status, b.kind]).toEqual(["done", "practice"]);
    // The review of the agent against its document joins the first round of improvements.
    expect(asked).toEqual(["review"]);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatch(/In "Asks for the price": Quoted a price of \$15,000\./);
    expect(changes[0]).toMatch(/The 'not the owner' branch is missing → Add it/);
    // The fixer is given the business's own material as the authority, so it can't forbid the document's own replies.
    expect(changes[0]).toMatch(/Never write a rule that forbids something the material tells the agent to say/);
    expect(changes[0]).toMatch(/The business's own material:[\s\S]*When they say: Too expensive\nReply: Tax credits and \$0 down\./);
    expect(b.report!.rehearsal).toEqual({ before: 50, after: 100, good: true, rounds: 1 });
    expect(b.report!.fixed).toEqual(["Said the advisor works out the price", "Added the not-the-owner branch"]);
    expect(b.callers).toEqual(["Homeowner books", "Asks for the price"]);
    // The draft it started from is kept for Undo.
    expect(((await builds.findById(b.id).lean())!.startDraft as { name: string }).name).toBe(before.name);
    expect(b.undoable).toBe(true);

    // Once per version: the same agent again is refused; filling in a fact isn't a new version.
    await agent.put(`${ws}/agents/${agentId}/facts`).send({ values: { license_number: "ROC 341872" } }).expect(200);
    const again = await agent.post(`${ws}/agents/${agentId}/practice`).send({});
    expect([again.status, again.body.error.code]).toEqual([409, "rehearsed"]);
    expect((await agent.get(`${ws}/agent-builds/${b.id}`).expect(200)).body.agentChanged).toBe(false);

    // Undo: the draft goes back to how it was before the rehearsal, keeping the fact filled in since.
    const undone = (await agent.post(`${ws}/agent-builds/${b.id}/undo`).expect(200)).body as typeof b;
    expect([undone.report!.rehearsal!.undone, undone.undoable]).toEqual([true, undefined]);
    const after = ((await agents.findById(agentId).lean()) as unknown as { draft: { prompt: string; facts: { key: string; value: string }[] } }).draft;
    expect(after.prompt).toBe(before.prompt);
    expect(after.facts.find((f) => f.key === "license_number")!.value).toBe("ROC 341872");
    expect((await agent.post(`${ws}/agent-builds/${b.id}/undo`)).status).toBe(409); // once
  });

  it("an agent changed since the rehearsal can't be undone in one go, and can be rehearsed again with the same callers", async () => {
    const { agent, ws, id } = await withWorkspace(app, "rehearse-again@example.com");
    const agentId = await created(agent, ws);
    const first = await rehearse(agent, ws, agentId);
    const now = (await agent.get(`${ws}/agents/${agentId}`).expect(200)).body;
    await agent.patch(`${ws}/agents/${agentId}`).send({ version: now.version, draft: { prompt: "You are Riley. Be brief." } }).expect(200);
    const changed = (await agent.get(`${ws}/agent-builds/${first.id}`).expect(200)).body;
    expect([changed.agentChanged, changed.undoable]).toEqual([true, undefined]);
    expect((await agent.post(`${ws}/agent-builds/${first.id}/undo`)).status).toBe(409);
    const mock = practise as unknown as jest.Mock;
    mock.mockClear();
    const second = await rehearse(agent, ws, agentId);
    expect(second.status).toBe("done");
    expect((mock.mock.calls[0][2].scenarios as { id: string }[]).map((x) => x.id)).toEqual(["p1", "p2"]);
    expect(second.report!.practice!.sameCallers).toBe(true);
    // A few a day on one agent at most (two so far).
    await builds.insertMany(Array.from({ length: REHEARSALS_PER_AGENT_PER_DAY - 2 }, () => ({ workspaceId: new Types.ObjectId(id), agentId: new Types.ObjectId(agentId), kind: "practice", status: "failed", startedAt: new Date() })));
    const later = (await agent.get(`${ws}/agents/${agentId}`).expect(200)).body;
    await agent.patch(`${ws}/agents/${agentId}`).send({ version: later.version, draft: { prompt: "You are Riley. Be warm." } }).expect(200);
    const capped = await agent.post(`${ws}/agents/${agentId}/practice`).send({});
    expect([capped.status, capped.body.error.code]).toEqual([429, "slow_down"]);
  });

  it("needs the agent's tools connected first: its calls would fail for a reason we already know", async () => {
    const { agent, ws } = await withWorkspace(app, "rehearse-connect@example.com");
    const a = (await agent.post(`${ws}/agents`).send({ name: "Booker" }).expect(201)).body;
    await agents.updateOne({ _id: new Types.ObjectId(a.id) }, { $set: { "draft.steps": [{ id: "s1", kind: "action", action: "book", integration: "calcom", label: "Book" }] } });
    const res = await agent.post(`${ws}/agents/${a.id}/practice`).send({});
    expect([res.status, res.body.error.code, res.body.error.details]).toEqual([422, "needs_connect", { missing: ["Cal.com"] }]);
    // A Book step with no calendar at all: every booking would fall through, so a calendar is asked for first.
    await agents.updateOne({ _id: new Types.ObjectId(a.id) }, { $set: { "draft.steps": [{ id: "s1", kind: "action", action: "book", label: "Book" }] } });
    const bare = await agent.post(`${ws}/agents/${a.id}/practice`).send({});
    expect([bare.status, bare.body.error.details]).toEqual([422, { missing: ["a calendar"] }]);
  });

  it("never changes the owner's welcome, whatever the fixer writes", async () => {
    const { agent, ws } = await withWorkspace(app, "rehearse-welcome@example.com");
    const agentId = await created(agent, ws);
    const welcome = ((await agents.findById(agentId).lean()) as unknown as { draft: { greeting: string } }).draft.greeting;
    const change = jest.spyOn(app.get(BuilderService), "change").mockResolvedValue({ draft: { greeting: "Hi, it's the AI assistant.", prompt: "Better." } as never, changes: ["Welcome message: “Hi, it's the AI assistant.”", "Updated the instructions"], reply: "", needs: [] });
    try {
      const b = await rehearse(agent, ws, agentId);
      expect(b.report!.fixed).toEqual(["Updated the instructions"]);
      const now = ((await agents.findById(agentId).lean()) as unknown as { draft: { greeting: string; prompt: string } }).draft;
      expect([now.greeting, now.prompt]).toEqual([welcome, "Better."]);
      expect(change.mock.calls[0][2].message).toMatch(/The welcome message is the owner's own: never change it/);
    } finally {
      change.mockRestore();
    }
  });

  it("a round that didn't help is undone and the next tries another way; none helped: the agent as it was", async () => {
    const { agent, ws } = await withWorkspace(app, "rehearse-nohelp@example.com");
    const agentId = await created(agent, ws);
    const mock = practise as unknown as jest.Mock;
    const usual = mock.getMockImplementation()!;
    // The price call fails before and after the fix.
    mock.mockImplementation(async (c: unknown, m: unknown, o: { round: 1 | 2 }) => {
      const out = await usual(c, m, { ...o, round: 1 });
      return { ...out, results: out.results.map((x: { round: number }) => ({ ...x, round: o.round })) };
    });
    const change = jest.spyOn(app.get(BuilderService), "change").mockResolvedValue({ draft: { prompt: "A WORSE PROMPT" } as never, changes: ["Updated the instructions"], reply: "Done.", needs: [] });
    try {
      mock.mockClear();
      const b = await rehearse(agent, ws, agentId);
      expect(b.status).toBe("done");
      // Three rounds, each undone; from the second on the fixer is told what was tried.
      expect(mock).toHaveBeenCalledTimes(4);
      expect(change.mock.calls.map((c) => /Already tried[\s\S]*- Updated the instructions/.test(c[2].message))).toEqual([false, true, true]);
      expect([b.report!.fixed, b.report!.rehearsal, b.undoable]).toEqual([[], { before: 50, after: 50, good: false, rounds: 0 }, undefined]);
      expect(b.report!.practice!.before).toBeUndefined();
      expect(((await agents.findById(agentId).lean()) as unknown as { draft: { prompt: string } }).draft.prompt).not.toBe("A WORSE PROMPT");
    } finally {
      mock.mockImplementation(usual);
      change.mockRestore();
    }
  });

  it("better = more calls handled well, or as many with fewer problems", () => {
    const r = (passed: boolean, problems: string[] = []) => ({ id: "x", title: "t", caller: "c", passed, round: 1 as const, problems, transcript: [], outcome: null });
    expect(betterThan([r(true), r(true)], [r(true), r(false, ["a"])])).toBe(true);
    expect(betterThan([r(true), r(false, ["a"])], [r(true), r(false, ["a", "b"])])).toBe(true);
    expect(betterThan([r(true), r(false, ["a"])], [r(true), r(false, ["a"])])).toBe(false);
    expect(betterThan([r(false, ["a"]), r(false, ["b"])], [r(true), r(false, ["a", "b", "c"])])).toBe(false);
  });

  it("keeps improving while it's under good to go, up to three rounds", async () => {
    const { agent, ws } = await withWorkspace(app, "rehearse-rounds@example.com");
    const agentId = await created(agent, ws);
    const mock = practise as unknown as jest.Mock;
    const usual = mock.getMockImplementation()!;
    const call = (id: string, passed: boolean, problems: string[] = []) => ({ id, title: `Call ${id}`, caller: "You are X.", passed, round: 1, problems, transcript: [{ who: "agent", text: "Hi" }], outcome: null });
    const five = (failing: Record<string, number>) => ["p1", "p2", "p3", "p4", "p5"].map((id) => call(id, !(id in failing), Array.from({ length: failing[id] ?? 0 }, (_, i) => `problem ${i}`)));
    const scenarios = ["p1", "p2", "p3", "p4", "p5"].map((id) => ({ id, title: `Call ${id}`, caller: "You are X.", expect: "x" }));
    // 2 of 5 → 3 of 5 → 3 of 5 with fewer problems → 4 of 5 (good to go: stops, one call still went wrong).
    const runs = [five({ p2: 1, p3: 1, p4: 2 }), five({ p3: 1, p4: 2 }), five({ p3: 1, p4: 1 }), five({ p4: 1 }), five({})];
    let n = 0;
    mock.mockImplementation(async () => ({ scenarios, results: runs[Math.min(n++, runs.length - 1)] }));
    const change = jest.spyOn(app.get(BuilderService), "change").mockImplementation(async () => ({ draft: {} as never, changes: [`Fix ${n}`], reply: "", needs: [] }));
    try {
      const b = await rehearse(agent, ws, agentId);
      expect(n).toBe(4); // the first run and one after each of three rounds
      expect(b.report!.rehearsal).toEqual({ before: 40, after: 80, good: true, rounds: 3 });
      expect(b.report!.fixed).toEqual(["Fix 1", "Fix 2", "Fix 3"]);
      // Already good to go after the first run: one round still tries the last calls, then it stops.
      n = 0;
      runs.splice(0, runs.length, five({ p5: 1 }), five({}), five({}));
      const now = (await agent.get(`${ws}/agents/${agentId}`).expect(200)).body;
      await agent.patch(`${ws}/agents/${agentId}`).send({ version: now.version, draft: { prompt: "Changed." } }).expect(200);
      const c = await rehearse(agent, ws, agentId);
      expect(n).toBe(2);
      expect(c.report!.rehearsal).toEqual({ before: 80, after: 100, good: true, rounds: 1 });
    } finally {
      mock.mockImplementation(usual);
      change.mockRestore();
    }
  });
});

describe("an agent is locked while a rehearsal works on it (owner 2026-12-03: \"things should be locked as it's working\")", () => {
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

describe("callers from before they were kept with a rehearsal", () => {
  it("are read back from each result", () => {
    const r = (id: string, caller: string) => ({ id, title: `Call ${id}`, caller, passed: false, round: 1 as const, problems: ["x"], transcript: [], outcome: null });
    expect(scenariosFromResults([r("p1", "You are Tony, a cafe owner."), r("p2", ""), r("p1", "duplicate")])).toEqual([{ id: "p1", title: "Call p1", caller: "You are Tony, a cafe owner.", expect: "Handles this caller the way its instructions and call guide say, and ends the call the right way." }]);
  });
});
