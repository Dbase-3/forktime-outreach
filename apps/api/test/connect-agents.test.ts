// Making, changing and publishing agents from an assistant, over POST /mcp as Claude does it: what each permission
// opens, that a draft is all `build` can touch, and that an agent written from outside is checked like any other.

import { createHash, randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import request from "supertest";
import { ApiError } from "../src/common/errors";
import { behaviourHash } from "../src/modules/builder/document-builder";
import { BillingService } from "../src/modules/billing/billing.service";
import { signIn, startApp, withWorkspace } from "./helpers";

let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => ({ app, stop } = await startApp()));
afterAll(() => stop());

type Agent = Awaited<ReturnType<typeof signIn>>;
const http = () => request(app.getHttpServer());
const model = (name: string) => app.get(getModelToken(name));

/** Connected with these switches on; `use` calls a tool. */
async function assistant(agent: Agent, ws: string, can?: string[]) {
  const verifier = randomBytes(32).toString("base64url");
  const redirect_uri = "https://claude.ai/api/mcp/auth_callback";
  const { client_id } = (await http().post("/oauth/register").send({ redirect_uris: [redirect_uri], client_name: "Claude" }).expect(201)).body;
  const { body } = await agent.post(`${ws}/connections`).send({ client_id, redirect_uri, response_type: "code", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...(can ? { can } : {}) }).expect(200);
  const { body: t } = await http().post("/oauth/token").type("form").send({ grant_type: "authorization_code", code: new URL(body.redirect).searchParams.get("code")!, client_id, redirect_uri, code_verifier: verifier }).expect(200);
  return async (name: string, args: unknown = {}) => {
    const r = await http().post("/mcp").set("Authorization", `Bearer ${t.access_token}`).send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }).expect(200);
    const text = r.body.result.content[0].text as string;
    return { error: Boolean(r.body.result.isError), text, data: r.body.result.isError ? null : JSON.parse(text) };
  };
}

const ROOFER = {
  name: "Roof repair desk",
  summary: "Answers calls about leaks and takes the job details.",
  direction: "inbound",
  greeting: "Hi, you've reached {business}, this is {agent}. What's going on with the roof?",
  prompt: "You are {agent}, answering calls for {business}. Calm and practical.",
  steps: [
    { kind: "ask", question: "Is water coming in right now?", field: "Leaking Now", answerType: "yesno" },
    {
      kind: "branch",
      condition: { field: "leaking_now", op: "is_yes" },
      yes: [
        { kind: "action", action: "transfer", detail: "On-call roofer" },
        { kind: "ask", question: "What's the address?", field: "address", answerType: "text" },
        { kind: "end", outcome: "urgent", text: "That's noted, and the team will get back to you." },
      ],
      no: [
        { kind: "ask", question: "How old is the roof, roughly?", field: "roof_age", answerType: "number", required: false },
        {
          kind: "branch",
          condition: { field: "roof_age", op: "between", value: "20", value2: "60" },
          yes: [{ kind: "say", text: "Then an inspection is {inspection_fee}." }],
          no: [],
        },
        { kind: "end", outcome: "enquiry", text: "Thanks for calling, that's noted." },
      ],
    },
  ],
  facts: [{ key: "inspection_fee", label: "Inspection fee", value: "" }],
  callGuide: "When they say: do you do gutters? Reply: Yes, gutters and downpipes too.",
  contactFields: [{ key: "suburb", label: "Suburb" }],
  putThroughTo: [{ name: "On-call roofer", phone: "+61400000001", when: "water is coming in now" }],
  agentName: "Tess",
};

describe("what each switch opens", () => {
  it("a connection made before the switches, or with none on, can only look, and says where to turn them on", async () => {
    const { agent, ws } = await withWorkspace(app, "none@a.com");
    const use = await assistant(agent, ws);
    expect((await use("get_writing_guide")).error).toBe(false);
    const no = await use("create_agent", ROOFER);
    expect(no.error).toBe(true);
    expect(no.text).toMatch(/hasn't turned that on.*\/settings\/assistants/s);
    expect(await model("Agent").countDocuments({ "draft.name": ROOFER.name })).toBe(0);
    // Turned on in Settings, the same connection can.
    const [c] = (await agent.get(`${ws}/connections`)).body.connections;
    expect(c.can).toEqual([]);
    expect((await agent.patch(`${ws}/connections/${c.id}`).send({ can: ["build"] }).expect(200)).body.connections[0].can).toEqual(["build"]);
    expect((await use("create_agent", ROOFER)).error).toBe(false);
    expect((await use("publish_agent", { agent_id: "a".repeat(24), version: 1 })).text).toMatch(/real callers hear/);
  });

  it("nobody turns on someone else's, not even the owner, and an unknown one is refused", async () => {
    const { agent: owner, ws } = await withWorkspace(app, "boss@a.com");
    await owner.post(`${ws}/members`).send({ email: "staff@a.com", role: "member" });
    const staff = await signIn(app, "staff@a.com");
    await model("Membership").updateOne({ workspaceId: ws.split("/")[2], userId: (await model("User").findOne({ email: "staff@a.com" }))._id }, { $set: { role: "member" } }, { upsert: true });
    await assistant(staff, ws, ["build"]);
    const [c] = (await owner.get(`${ws}/connections`)).body.connections;
    expect(c).toMatchObject({ mine: false, can: ["build"] });
    await owner.patch(`${ws}/connections/${c.id}`).send({ can: ["build", "publish"] }).expect(404);
    await staff.patch(`${ws}/connections/${c.id}`).send({ can: ["everything"] }).expect(422);
  });
});

describe("the business's time zone", () => {
  it("is the workspace's: the guide and every agent say it, and Claude can set it", async () => {
    const { agent, ws, id } = await withWorkspace(app, "zone@a.com");
    const use = await assistant(agent, ws, ["build"]);
    await model("Workspace").updateOne({ _id: id }, { $set: { "settings.timezone": "Asia/Karachi" } });
    expect((await use("get_writing_guide")).data.guide).toMatch(/every agent here: Asia\/Karachi/);
    const { id: agent_id } = (await use("create_agent", ROOFER)).data;
    const before = (await agent.get(ws).expect(200)).body.settings;
    for (const time_zone of ["Brisbane time", "UTC", "GMT+10"]) expect((await use("set_time_zone", { time_zone })).error).toBe(true);
    expect((await use("set_time_zone", { time_zone: "australia/brisbane" })).data).toMatchObject({ time_zone: "Australia/Brisbane", was: "Asia/Karachi" });
    expect((await agent.get(ws).expect(200)).body.settings).toEqual({ ...before, timezone: "Australia/Brisbane" });
    expect((await use("get_agent", { agent_id })).data.time_zone).toBe("Australia/Brisbane");
  });

  it("with an agent live, callers would hear it: that takes the other switch", async () => {
    const { agent, ws, id } = await withWorkspace(app, "zone-live@a.com");
    const use = await assistant(agent, ws, ["build"]);
    const { id: agent_id } = (await use("create_agent", ROOFER)).data;
    await model("Agent").updateOne({ _id: agent_id }, { $set: { status: "live" } });
    const was = (await agent.get(ws).expect(200)).body.settings.timezone;
    expect((await use("set_time_zone", { time_zone: "Europe/Copenhagen" })).text).toMatch(/real callers hear/);
    expect((await model("Workspace").findById(id).lean()).settings.timezone).toBe(was);
  });
});

describe("writing an agent", () => {
  it("makes a draft from one piece: workflow, call guide, person to put through to, fields, and says what's left", async () => {
    const { agent, ws, id } = await withWorkspace(app, "roof@a.com");
    const use = await assistant(agent, ws, ["build"]);
    expect((await use("get_writing_guide")).data.guide).toMatch(/Voices, by voiceId/);
    const made = await use("create_agent", ROOFER);
    expect(made.error).toBe(false);
    expect(made.data.status).toBe("draft");
    // The blank fee is said on calls and there's no number: both stop it going live.
    expect(made.data.fix_before_it_goes_live.join(" ")).toMatch(/phone number.*Inspection fee/s);
    expect(made.data.ask_the_person_for).toEqual(["Inspection fee ({inspection_fee})"]);
    const f = (await agent.get(`${ws}/agents/${made.data.id}`)).body;
    expect(f).toMatchObject({ status: "draft", direction: "inbound", askRequired: { roof_age: false }, agent: { name: "Tess", language: "English" } });
    expect(f.numberId).toBeUndefined();
    expect(f.steps[0].field).toBe("leaking_now");
    expect(f.steps[1].yes[0].transferId).toBe(f.transfers[0].id);
    expect(f.steps[1].no[1].condition).toMatchObject({ op: "between", value: "20", value2: "60" });
    const doc = await model("Knowledge").findById(f.knowledgeIds[0]);
    expect(doc).toMatchObject({ name: "Roof repair desk: call guide", availableToAll: false });
    expect(await model("FieldDef").findOne({ workspaceId: id, key: "suburb" })).toBeTruthy();
    expect((await use("get_knowledge", { knowledge_id: f.knowledgeIds[0] })).data.text).toMatch(/gutters/);
  });

  it("changes it with edits, all or none, on the version that was read", async () => {
    const { agent, ws } = await withWorkspace(app, "edit@a.com");
    const use = await assistant(agent, ws, ["build"]);
    const { id: agent_id } = (await use("create_agent", ROOFER)).data;
    const read = (await use("get_agent", { agent_id })).data;
    const firstStep = /\[(\w+)\] Ask: Is water/.exec(read.workflow)![1];
    const transfer = /\[(\w+)\] Do: Transfer/.exec(read.workflow)![1];

    const bad = await use("change_agent", { agent_id, version: read.version, edits: [{ do: "set_text", what: "welcome", value: "Changed" }, { do: "remove_step", id: "s_nope" }] });
    expect(bad.text).toMatch(/Change 2 \(remove_step\) can't be done, so nothing was changed: There's no step/);
    expect((await use("get_agent", { agent_id })).data.welcome).toBe(ROOFER.greeting);

    const ok = await use("change_agent", {
      agent_id,
      version: read.version,
      edits: [
        { do: "add_step", position: "before", ref: firstStep, step: { kind: "ask", question: "Who am I speaking with?", field: "caller_name", answerType: "text" } },
        { do: "set_fact", key: "inspection_fee", value: "$180" },
        { do: "set_put_through", name: "Office", phone: "+61400000002", when: "they ask about an invoice" },
        { do: "change_step", id: transfer, detail: "Office" },
        { do: "set_message", name: "Our address", channel: "text", when: "they ask where you are", body: "1 Shed Lane" },
      ],
    });
    expect(ok.data.done).toHaveLength(5);
    expect(ok.data.fix_before_it_goes_live.join(" ")).not.toMatch(/Inspection fee/);
    const f = (await agent.get(`${ws}/agents/${agent_id}`)).body;
    expect(f.steps[0].field).toBe("caller_name");
    // The step follows the person it names now, not the one it was tied to.
    expect(f.steps[2].yes[0].transferId).toBe(f.transfers.find((t: { name: string }) => t.name === "Office").id);
    expect(f.facts).toEqual([{ key: "inspection_fee", label: "Inspection fee", value: "$180" }]);

    const old = await use("change_agent", { agent_id, version: read.version, edits: [{ do: "set_text", what: "welcome", value: "Late" }] });
    expect(old.text).toMatch(/changed since you read it/);
  });

  it("keeps a new language from going live until its lines are rewritten in it", async () => {
    const { agent, ws } = await withWorkspace(app, "lang@a.com");
    const use = await assistant(agent, ws, ["build"]);
    const { id: agent_id, version } = (await use("create_agent", ROOFER)).data;
    const half = (await use("change_agent", { agent_id, version, edits: [{ do: "set_voice", language: "Spanish", voiceId: "fish_carmen" }] })).data;
    expect(half.fix_before_it_goes_live.join(" ")).toMatch(/written in English, but it speaks Spanish/);
    const whole = (await use("change_agent", { agent_id, version: half.version, edits: [{ do: "lines_are_in", language: "Spanish" }] })).data;
    expect(whole.fix_before_it_goes_live.join(" ")).not.toMatch(/written in English/);
  });

  it("is held to the plan like the screens are, and leaves nothing behind when refused", async () => {
    const { agent, ws, id } = await withWorkspace(app, "free@a.com");
    const use = await assistant(agent, ws, ["build"]);
    const plan = jest.spyOn(app.get(BillingService), "assertFree").mockRejectedValueOnce(new ApiError(402, "upgrade", "The free plan has 1 agent."));
    const no = await use("create_agent", ROOFER);
    plan.mockRestore();
    expect(no.text).toMatch(/free plan has 1 agent.*settings\/billing/s);
    for (const m of ["Agent", "Knowledge", "FieldDef"]) expect(await model(m).countDocuments({ workspaceId: id })).toBe(0);
  });
});

describe("rehearsing", () => {
  it("follows the latest rehearsal, shows what was said only when asked, and undoes its improvements", async () => {
    const { agent, ws, id } = await withWorkspace(app, "practice@a.com");
    const use = await assistant(agent, ws, ["build"]);
    const { id: agent_id } = (await use("create_agent", ROOFER)).data;
    expect((await use("get_rehearsal", { agent_id })).data.status).toBe("never rehearsed");
    const call = { id: "c1", title: "Leak at night", caller: "x", passed: true, round: 2, problems: [], transcript: [{ who: "agent", text: "Hi" }, { who: "caller", text: "It's leaking" }], outcome: "urgent" };
    const { draft } = await model("Agent").findById(agent_id).lean();
    const report = { agentId: agent_id, campaignId: null, knowledgeId: null, summary: "", fixed: ["Shorter welcome"], fillIn: [], toConfirm: [], notSupported: [], practice: { passed: 1, total: 1, results: [call], before: 0 }, rehearsal: { before: 0, after: 100, good: true, rounds: 1 } };
    await model("AgentBuild").create({ workspaceId: id, createdBy: id, kind: "practice", agentId: agent_id, status: "done", report, startDraft: { ...draft, greeting: "Before" }, draftHash: behaviourHash(draft) });
    const seen = (await use("get_rehearsal", { agent_id })).data;
    expect(seen).toMatchObject({ status: "finished", calls_handled_well_before: "0%", calls_handled_well_after: "100%", good_to_go: true, minti_improved: ["Shorter welcome"], calls: [{ caller: "Leak at night", went_well: true }] });
    expect(seen.calls[0].transcript).toBeUndefined();
    expect((await use("get_rehearsal", { agent_id, transcripts: true })).data.calls[0].transcript).toEqual(["Agent: Hi", "Caller: It's leaking"]);
    expect((await use("undo_rehearsal", { agent_id })).data.undone).toBe(true);
    expect((await use("get_agent", { agent_id })).data.welcome).toBe("Before");
  });
});

describe("going live", () => {
  it("publishes only what was checked, with a number, and can go back", async () => {
    const { agent, ws } = await withWorkspace(app, "live@a.com", { sample: true });
    const use = await assistant(agent, ws, ["build", "publish"]);
    const made = (await use("create_agent", { ...ROOFER, facts: [{ key: "inspection_fee", value: "$180" }] })).data;
    const early = await use("publish_agent", { agent_id: made.id, version: made.version });
    expect(early.text).toMatch(/Fix these before going live.*phone number/s);

    const number = await model("PhoneNumber").create({ workspaceId: ws.split("/")[2], e164: "+61255550199", display: "02 5555 0199", country: "AU", kind: "local" });
    const set = (await use("set_agent_number", { agent_id: made.id, version: made.version, number_id: String(number._id) })).data;
    expect(set.fix_before_it_goes_live).toEqual([]);
    const live = await use("publish_agent", { agent_id: made.id, version: set.version, note: "First" });
    expect(live.data).toMatchObject({ live: true, version_number: 1, number: "02 5555 0199" });

    // An edit leaves callers on the published version until it's published too; restoring throws it away.
    const now = (await use("check_agent", { agent_id: made.id })).data;
    const edited = (await use("change_agent", { agent_id: made.id, version: now.version, edits: [{ do: "set_text", what: "welcome", value: "Roof desk, hello?" }] })).data;
    expect(edited.publishing_would_change).toEqual(["Welcome message"]);
    const { versions } = (await use("list_agent_versions", { agent_id: made.id })).data;
    expect(versions).toHaveLength(1);
    const back = (await use("restore_agent", { agent_id: made.id, version: edited.version, version_id: versions[0].id })).data;
    expect(back.publishing_would_change).toEqual([]);
    expect((await use("unpublish_agent", { agent_id: made.id, version: back.version })).data.status).toBe("draft");
  });

  it("with only `build`, can't rewrite what a live agent answers from", async () => {
    const { agent, ws } = await withWorkspace(app, "guide@a.com");
    const use = await assistant(agent, ws, ["build"]);
    const { id } = (await use("create_agent", ROOFER)).data;
    const { knowledge } = (await use("get_agent", { agent_id: id })).data;
    const mine = (await use("change_knowledge", { knowledge_id: knowledge[0].id, version: 1, text: "New guide" }));
    expect(mine.error).toBe(false);
    await model("Agent").updateOne({ _id: id }, { $set: { status: "live" } });
    const live = await use("change_knowledge", { knowledge_id: knowledge[0].id, version: mine.data.version, text: "Newer" });
    expect(live.text).toMatch(/real callers hear/);
    expect((await model("Knowledge").findById(knowledge[0].id)).content).toBe("New guide");
  });
});
