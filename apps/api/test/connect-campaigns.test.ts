// Contacts and campaigns from an assistant, over POST /mcp as Claude does it: what each switch opens, that setting a
// campaign up rings nobody, and that a start only works on what a fresh preview showed. The runner is the real one;
// only the phone is a fake.

import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import type { Flow } from "@outreach/core/types";
import { Types, type Model } from "mongoose";
import { CampaignPreview } from "../src/modules/campaigns/campaign-preview";
import { CampaignRunner } from "../src/modules/campaigns/campaign-runner";
import { assistant, startApp, withWorkspace } from "./helpers";

const LINE = "+14375633151";
const ENV = { AGENT_RUNTIME_KEY: "k".repeat(40), LIVEKIT_URL: "ws://127.0.0.1:9", LIVEKIT_API_KEY: "test-key", LIVEKIT_API_SECRET: "test-secret-test-secret-test-secret", MINTI_LINE: LINE, MINTI_OUTBOUND_TRUNK: "ST_test", PHONE_CALLS_MAX: "10" };
let app: INestApplication;
let stop: () => Promise<void>;
let runner: CampaignRunner;
let placed: { to: string }[] = [];
const model = (n: string) => app.get(getModelToken(n)) as Model<Record<string, unknown>>;

beforeAll(async () => {
  Object.assign(process.env, ENV);
  ({ app, stop } = await startApp());
  runner = app.get(CampaignRunner);
  runner.dialer = { place: async (o) => void placed.push(o) };
});
afterAll(async () => {
  for (const k of Object.keys(ENV)) delete process.env[k];
  await stop();
});
beforeEach(() => (placed = []));
// One test's campaign never rings during the next.
afterEach(async () => {
  await model("Campaign").updateMany({ status: "running" }, { $set: { status: "paused" } });
  await model("Call").updateMany({ live: true }, { $set: { live: false } });
});

/** A workspace with an agent that's live on a line and makes calls, calling hours wide open, and an assistant. */
async function setup(email: string, can: string[] = ["contacts", "call"]) {
  const w = await withWorkspace(app, email, { sample: true });
  const flows = (await w.agent.get(`${w.ws}/agents`).expect(200)).body as (Flow & { version: number })[];
  const flow = flows.find((f) => f.name === "Service check-in")!;
  const line = ((await w.agent.get(`${w.ws}/numbers`)).body as { id: string; shared?: boolean }[]).find((n) => n.shared)!;
  await model("Agent").updateOne({ _id: new Types.ObjectId(flow.id) }, { $set: { numberId: new Types.ObjectId(line.id) } });
  const fresh = (await w.agent.get(`${w.ws}/agents`)).body.find((f: { id: string }) => f.id === flow.id);
  await w.agent.post(`${w.ws}/agents/${flow.id}/publish`).send({ version: fresh.version }).expect(201);
  await model("Workspace").updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "settings.callingDays": [0, 1, 2, 3, 4, 5, 6], "settings.callingStart": 0, "settings.callingEnd": 24 } });
  return { ...w, flow, use: await assistant(app, w.agent, w.ws, can) };
}
const ALWAYS_OPEN = { days: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"], from_hour: 0, to_hour: 24 };
const RAJ = { name: "Raj Mehta", phone: "0491 570 156" };
const MIA = { name: "Mia Chen", phone: "+61 8 9200 1234" };

describe("contacts", () => {
  it("are closed, reading too, until the person turns them on", async () => {
    const { use } = await setup("closed@c.com", ["build", "publish"]);
    for (const [name, args] of [["list_contacts", {}], ["add_contacts", { people: [RAJ] }], ["create_campaign", { name: "X", agent_id: "a".repeat(24), list: null }]] as const) {
      expect(await use(name, args)).toMatchObject({ error: true, text: expect.stringContaining("/settings/assistants") });
    }
  });

  it("adds people to a list, answers for each one, and finds them again", async () => {
    const { use } = await setup("add@c.com");
    const { data } = await use("add_contacts", { list: "Spring", people: [RAJ, { name: "Nobody", phone: "12" }] });
    expect(data.added).toMatchObject([{ name: "Raj Mehta", phone: "+61491570156" }]);
    expect(data.not_added).toMatchObject([{ name: "Nobody" }]);
    // The same number again, written another way: put on the other list, otherwise as they were.
    const again = await use("add_contacts", { list: "Winter", people: [{ name: "Someone else", phone: "+61491570156" }] });
    expect(again.data.already_here).toMatchObject([{ name: "Raj Mehta" }]);
    const found = await use("list_contacts", { list: "Winter" });
    expect(found.data).toMatchObject({ total: 1, contacts: [{ name: "Raj Mehta", lists: ["Spring", "Winter"] }] });
    expect(found.data.all_lists).toEqual(expect.arrayContaining(["Spring", "Winter"]));
    expect(await use("add_contacts", { people: [{ ...MIA, fields: { shoe_size: "9" } }] })).toMatchObject({ error: true, text: expect.stringContaining("shoe_size") });
    expect((await use("list_contacts", { search: "9200 1234" })).data.total).toBe(0);
  });

  it("changes only what was given, and refuses conditions on a field that isn't there", async () => {
    const { use } = await setup("change@c.com");
    expect((await use("add_contact_field", { label: "Renewal date", type: "date" })).data.key).toBe("renewal_date");
    await use("add_contact_field", { label: "City", type: "text" });
    const id = (await use("add_contacts", { people: [{ ...RAJ, fields: { city: "Perth", renewal_date: "2030-02-01" } }] })).data.added[0].id;
    const before = (await use("get_contact", { contact_id: id })).data;
    const after = (await use("change_contact", { contact_id: id, version: before.version, fields: { city: "" }, email: "raj@example.com" })).data;
    expect(after).toMatchObject({ name: "Raj Mehta", email: "raj@example.com", fields: { renewal_date: "2030-02-01" } });
    expect(after.fields.city).toBeUndefined();
    expect(await use("change_contact", { contact_id: id, version: before.version, name: "Old" })).toMatchObject({ error: true });
    expect(await use("list_contacts", { conditions: { match: "all", rules: [{ field: "citty", op: "is_not", value: "Perth" }] } })).toMatchObject({ error: true, text: expect.stringContaining("citty") });
    expect(await use("list_contacts", { conditions: { match: "all", rules: [{ field: "city", op: "more_than", value: "1" }] } })).toMatchObject({ error: true });
  });

  it("moves people on and off lists, and never without saying who", async () => {
    const { use } = await setup("lists@c.com");
    await use("add_contacts", { list: "A", people: [RAJ, MIA] });
    expect((await use("change_list", { list: "B", do: "add", matching: { list: "A" } })).data).toEqual({ put_on: 2, on_the_list_now: 2 });
    expect((await use("change_list", { list: "B", do: "remove", matching: { search: "Raj" } })).data).toEqual({ taken_off: 1, on_the_list_now: 1 });
    for (const bad of [{}, { matching: {} }]) expect(await use("change_list", { list: "B", do: "add", ...bad })).toMatchObject({ error: true });
  });
});

describe("campaigns", () => {
  it("sets one up in the assistant's words, reads it back the same, and rings nobody", async () => {
    const { use, flow, agent, ws } = await setup("draft@c.com", ["contacts"]);
    await use("add_contacts", { list: "Spring", people: [RAJ, MIA] });
    const asked = { when: { kind: "once", start_at: "2037-12-07T10:00" }, days: ["mon", "wed"], from_hour: 10, to_hour: 13, whose_time: "one_zone", time_zone: "Australia/Brisbane", tries: 3, hours_between_tries: 5, voicemail: "hang_up", follow_ups: [{ when: "never_answered", do: "text", after_days: 1, text: "Sorry we missed you" }] };
    const made = await use("create_campaign", { name: "Spring calls", agent_id: flow.id, list: "Spring", ...asked });
    expect(made.data).toMatchObject({ status: "draft", would_call: 2 });
    expect(made.data.setup.join(" ")).toMatch(/7 Dec.*10:00.*Brisbane time/);
    const read = (await use("get_campaign", { campaign_id: made.data.id })).data;
    expect(read.settings).toMatchObject({ list: "Spring", ...asked });
    // 10 am in Brisbane, whatever clock this server or the business keeps.
    expect((await agent.get(`${ws}/campaigns/${made.data.id}`)).body.startAt).toBe("2037-12-07T00:00:00.000Z");
    const changed = await use("change_campaign", { campaign_id: made.data.id, version: read.version, tries: 1 });
    expect((await use("get_campaign", { campaign_id: made.data.id })).data.settings).toMatchObject({ ...asked, tries: 1 });
    expect(await use("change_campaign", { campaign_id: made.data.id, version: read.version, tries: 2 })).toMatchObject({ error: true });
    const { preview } = (await use("preview_campaign", { campaign_id: made.data.id })).data;
    expect(await use("start_campaign", { campaign_id: made.data.id, preview })).toMatchObject({ error: true, text: expect.stringContaining("/settings/assistants") });
    await runner.tick(new Date());
    expect([changed.error, placed]).toEqual([false, []]);
  });

  it("previews who, how many and when, and starts just that", async () => {
    const { use, flow } = await setup("start@c.com");
    await use("add_contacts", { list: "Spring", people: [RAJ, MIA] });
    await use("never_call", { phone: MIA.phone });
    const { id } = (await use("create_campaign", { name: "Go", agent_id: flow.id, list: "Spring", ...ALWAYS_OPEN })).data;
    const p = (await use("preview_campaign", { campaign_id: id })).data;
    expect(p).toMatchObject({ calls_from: LINE, people_it_would_call: 1, could_be_called_straight_away: 1, who_is_first: [{ name: "Raj Mehta", number: "+61491570156" }], left_out: { on_the_do_not_call_list: 1 } });
    expect(p.first_call).toMatch(/Sydney time/);
    for (const made_up of ["yes", "abc.def", `${Date.now().toString(36)}.${"a".repeat(22)}`]) expect(await use("start_campaign", { campaign_id: id, preview: made_up })).toMatchObject({ error: true });
    expect((await use("start_campaign", { campaign_id: id, preview: p.preview })).data.running).toBe(true);
    await runner.tick(new Date());
    expect(placed.map((x) => x.to)).toEqual(["+61491570156"]);
    expect((await use("pause_campaign", { campaign_id: id })).data.status).toBe("paused");
  });

  it("won't start on a preview that no longer holds: someone joined, the campaign changed, or an hour passed", async () => {
    const { use, flow } = await setup("moved@c.com");
    await use("add_contacts", { list: "Spring", people: [RAJ] });
    const { id } = (await use("create_campaign", { name: "Go", agent_id: flow.id, list: "Spring", ...ALWAYS_OPEN })).data;
    const preview = async () => (await use("preview_campaign", { campaign_id: id })).data.preview as string;
    const first = await preview();
    await use("add_contacts", { list: "Spring", people: [MIA] });
    expect(await use("start_campaign", { campaign_id: id, preview: first })).toMatchObject({ error: true, text: expect.stringContaining("has changed since that preview") });
    const second = await preview();
    const { version } = (await use("get_campaign", { campaign_id: id })).data;
    await use("change_campaign", { campaign_id: id, version, tries: 4 });
    expect((await use("start_campaign", { campaign_id: id, preview: second })).error).toBe(true);
    // One taken off and another put on: the same number of people, but not the same people.
    const third = await preview();
    await use("change_list", { list: "Spring", do: "remove", matching: { search: "Mia" } });
    await use("add_contacts", { list: "Spring", people: [{ name: "Tom", phone: "0491 570 157" }] });
    expect((await use("start_campaign", { campaign_id: id, preview: third })).error).toBe(true);
    const previews = app.get(CampaignPreview);
    const seal = previews.seal(["x"], 1_000);
    expect([previews.holds(seal, ["x"], 60_000), previews.holds(seal, ["y"], 60_000), previews.holds(seal, ["x"], 1_000 + 3_600_001), previews.holds(seal, ["x"], 0)]).toEqual([true, false, false, false]);
    expect((await use("start_campaign", { campaign_id: id, preview: await preview() })).error).toBe(false);
  });

  it("says who waits because the business spoke to them this week, and when they're really due", async () => {
    const { use, flow, id: ws } = await setup("week@c.com");
    const [raj] = (await use("add_contacts", { list: "Spring", people: [RAJ, MIA] })).data.added;
    const spoke = new Date(Date.now() - 2 * 86_400_000);
    await model("Call").create({ workspaceId: new Types.ObjectId(ws), agentId: new Types.ObjectId(flow.id), contactId: new Types.ObjectId(raj.id), direction: "outbound", startedAt: spoke, live: false, test: false, endReason: "caller_hung_up" });
    const { id } = (await use("create_campaign", { name: "Go", agent_id: flow.id, list: "Spring", ...ALWAYS_OPEN })).data;
    const p = (await use("preview_campaign", { campaign_id: id })).data;
    expect(p).toMatchObject({ people_it_would_call: 2, could_be_called_straight_away: 1, waiting_because_you_spoke_to_them_this_week: 1 });
    expect(p.who_is_first.map((x: { name: string }) => x.name)).toEqual(["Mia Chen", "Raj Mehta"]);
  });

  it("gives no way to start one with something to fix, and says what", async () => {
    const { use, flow } = await setup("fix@c.com");
    const { id } = (await use("create_campaign", { name: "Empty", agent_id: flow.id, list: "Nobody", ...ALWAYS_OPEN })).data;
    const p = (await use("preview_campaign", { campaign_id: id })).data;
    expect(p.preview).toBeUndefined();
    expect(p.fix_before_starting.join()).toMatch(/Nobody under Who to call/);
  });

  it("resumes with the people still waiting, not everyone again", async () => {
    const { use, flow } = await setup("resume@c.com");
    await use("add_contacts", { list: "Spring", people: [RAJ, MIA] });
    const { id } = (await use("create_campaign", { name: "Go", agent_id: flow.id, list: "Spring", ...ALWAYS_OPEN, calls_at_once: 1 })).data;
    await use("start_campaign", { campaign_id: id, preview: (await use("preview_campaign", { campaign_id: id })).data.preview });
    await runner.tick(new Date());
    expect(placed).toHaveLength(1);
    await use("pause_campaign", { campaign_id: id });
    await use("add_contacts", { list: "Spring", people: [{ name: "Late", phone: "0491 570 158" }] });
    const p = (await use("preview_campaign", { campaign_id: id })).data;
    expect(p).toMatchObject({ people_it_would_call: 1, already_lined_up: 1 });
    expect(p.who_is_first[0].number).not.toBe(placed[0].to);
  });

  it("asks before a change to contacts makes a running campaign ring them", async () => {
    const { use, flow, agent, ws } = await setup("joins@c.com");
    const { id } = (await use("create_campaign", { name: "Welcome calls", agent_id: flow.id, list: "New", when: { kind: "as_they_join" }, ...ALWAYS_OPEN })).data;
    await use("start_campaign", { campaign_id: id, preview: (await use("preview_campaign", { campaign_id: id })).data.preview });
    const refused = await use("add_contacts", { list: "New", people: [RAJ] });
    expect(refused).toMatchObject({ error: true, text: expect.stringContaining("Welcome calls") });
    expect((await use("list_contacts", { list: "New" })).data.total).toBe(0);
    // Another list isn't its business.
    expect((await use("add_contacts", { list: "Other", people: [RAJ] })).error).toBe(false);
    expect((await use("change_list", { list: "New", do: "add", matching: { list: "Other" } })).error).toBe(true);
    // Without the switch for calls, a yes in the chat isn't enough.
    const lesser = await assistant(app, agent, ws, ["contacts"]);
    expect(await lesser("add_contacts", { list: "New", people: [MIA], calls_them: true })).toMatchObject({ error: true, text: expect.stringContaining("/settings/assistants") });
    expect((await use("add_contacts", { list: "New", people: [MIA], calls_them: true })).error).toBe(false);
    await runner.tick(new Date());
    expect(placed.map((x) => x.to)).toEqual(["+61892001234"]);
    expect(await use("change_campaign", { campaign_id: id, version: (await use("get_campaign", { campaign_id: id })).data.version, tries: 5 })).toMatchObject({ error: true, text: expect.stringContaining("Pause it") });
  });
});
