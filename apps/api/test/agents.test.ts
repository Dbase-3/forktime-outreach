import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { Types } from "mongoose";
import { startApp, withWorkspace } from "./helpers";

let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => ({ app, stop } = await startApp()));
afterAll(() => stop());

async function numberFor(agent: Awaited<ReturnType<typeof withWorkspace>>["agent"], ws: string) {
  const offers = (await agent.post(`${ws}/numbers/search`).send({ country: "AU", kind: "local", area: "2" }).expect(201)).body;
  return (await agent.post(`${ws}/numbers`).send({ country: "AU", kind: "local", area: "2", e164: offers[0].e164 }).expect(201)).body;
}

describe("agents", () => {
  it("creates from a template or from scratch, with the workspace's time zone", async () => {
    const { agent, ws } = await withWorkspace(app, "a1@example.com");
    const fromTemplate = (await agent.post(`${ws}/agents`).send({ templateId: "appointment_booking", name: "Desk" }).expect(201)).body;
    expect(fromTemplate).toMatchObject({ name: "Desk", status: "draft", timezone: "Australia/Sydney", version: 1 });
    expect(fromTemplate.steps.length).toBeGreaterThan(0);
    const blank = (await agent.post(`${ws}/agents`).send({ name: "Golden Falcon" }).expect(201)).body;
    expect(blank.steps).toEqual([]);
    await agent.post(`${ws}/agents`).send({ templateId: "nope" }).expect(422);
    await agent.post(`${ws}/agents`).send({ templateId: "front_desk", name: "Desk 2" }).expect(422); // no longer a template
  });

  it("goes live only through the same checks as the screen, and needs a number", async () => {
    const { agent, ws } = await withWorkspace(app, "a2@example.com");
    const a = (await agent.post(`${ws}/agents`).send({ templateId: "appointment_booking", name: "Desk" })).body;
    const noNumber = await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: a.version }).expect(422);
    expect(noNumber.body.error.details.issues[0]).toMatch(/phone number/);
    const n = await numberFor(agent, ws);
    const withNumber = (await agent.put(`${ws}/agents/${a.id}/number`).send({ version: a.version, numberId: n.id }).expect(200)).body;
    const live = (await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: withNumber.version }).expect(201)).body;
    expect(live.status).toBe("live");
    expect(live.publishedVersionId).toBeTruthy();
    const versions = (await agent.get(`${ws}/agents/${a.id}/versions`).expect(200)).body;
    expect(versions.versions.map((v: { n: number }) => v.n)).toEqual([1]);
    expect(live.publishedVersion).toBe(1);
    // The owner supplies the wording, and an empty welcome still blocks publishing.
    const edited = (await agent.patch(`${ws}/agents/${a.id}`).send({ version: live.version, draft: { greeting: "Hi there!" } }).expect(200)).body;
    const republished = (await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: edited.version }).expect(201)).body;
    expect(republished.greeting).toBe("Hi there!");
    const blank = (await agent.patch(`${ws}/agents/${a.id}`).send({ version: republished.version, draft: { greeting: "" } }).expect(200)).body;
    const refused = await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: blank.version }).expect(422);
    expect(refused.body.error.details.issues).toContain("Add what the agent says first.");
  });

  it("History: each version says who, their note, what changed and how its calls went; Discard and Restore put the draft back", async () => {
    const { agent, ws, id } = await withWorkspace(app, "a2h@example.com");
    const n = await numberFor(agent, ws);
    const a = (await agent.post(`${ws}/agents`).send({ templateId: "appointment_booking", name: "Desk", numberId: n.id })).body;
    const v1 = (await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: a.version }).expect(201)).body;
    const edited = (await agent.patch(`${ws}/agents/${a.id}`).send({ version: v1.version, draft: { greeting: "Hi there!", prompt: "Be brief." } }).expect(200)).body;
    expect(edited.unpublishedChanges).toBe(true);
    let h = (await agent.get(`${ws}/agents/${a.id}/versions`).expect(200)).body;
    expect(h.pending).toEqual(["Welcome message", "Instructions"]);
    const v2 = (await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: edited.version, note: " Shorter welcome " }).expect(201)).body;
    expect(v2).toMatchObject({ publishedVersion: 2, unpublishedChanges: false });
    // Real calls on each version (a test call runs the draft and isn't counted).
    const calls = app.get(getModelToken("Call"));
    const base = { workspaceId: new Types.ObjectId(id), agentId: new Types.ObjectId(a.id), direction: "outbound", startedAt: new Date() };
    await calls.create([
      { ...base, agentVersionId: new Types.ObjectId(v1.publishedVersionId), outcome: "meeting_booked" },
      { ...base, agentVersionId: new Types.ObjectId(v1.publishedVersionId), endReason: "no_answer", outcome: "no_answer" },
      { ...base, agentVersionId: new Types.ObjectId(v2.publishedVersionId), outcome: "not_interested" },
      { ...base, test: true, outcome: "meeting_booked" },
    ]);
    h = (await agent.get(`${ws}/agents/${a.id}/versions`).expect(200)).body;
    expect(h.pending).toEqual([]);
    expect(h.versions).toMatchObject([
      { n: 2, note: "Shorter welcome", changes: ["Welcome message", "Instructions"], live: true, by: "a2h@example.com", calls: { total: 1, answered: 1, wins: 0 } },
      { n: 1, note: "", changes: [], live: false, calls: { total: 2, answered: 1, wins: 1 } },
    ]);
    // Restore v1 into the draft: it stays live on v2 until published.
    const restored = (await agent.post(`${ws}/agents/${a.id}/versions/${h.versions[1].id}/restore`).send({ version: v2.version }).expect(201)).body;
    expect(restored).toMatchObject({ greeting: v1.greeting, prompt: v1.prompt, status: "live", publishedVersion: 2, unpublishedChanges: true });
    await agent.post(`${ws}/agents/${a.id}/versions/${h.versions[1].id}/restore`).send({ version: v2.version }).expect(409); // stale
    // Discard: back to what calls use (v2).
    const discarded = (await agent.post(`${ws}/agents/${a.id}/discard`).send({ version: restored.version }).expect(201)).body;
    expect(discarded).toMatchObject({ greeting: "Hi there!", prompt: "Be brief.", unpublishedChanges: false });
    // Never published: nothing to discard to; another agent's version can't be restored.
    const other = (await agent.post(`${ws}/agents`).send({ name: "Other" })).body;
    await agent.post(`${ws}/agents/${other.id}/discard`).send({ version: other.version }).expect(409);
    await agent.post(`${ws}/agents/${other.id}/versions/${h.versions[1].id}/restore`).send({ version: other.version }).expect(404);
  });

  it("agents share a number: the first one on it answers, until someone else or nobody is picked (owner 2027-01-02)", async () => {
    const { agent, ws } = await withWorkspace(app, "a3@example.com");
    const n = await numberFor(agent, ws);
    const answers = async () => (await agent.get(`${ws}/numbers`).expect(200)).body.find((x: { id: string }) => x.id === n.id).answeredBy;
    const pick = (agentId: string | null) => agent.put(`${ws}/numbers/${n.id}/answer`).send({ agentId });
    const version = async (id: string) => (await agent.get(`${ws}/agents/${id}`).expect(200)).body.version;
    const give = async (id: string, numberId: string | null) => agent.put(`${ws}/agents/${id}/number`).send({ version: await version(id), numberId });
    const a = (await agent.post(`${ws}/agents`).send({ templateId: "appointment_booking", name: "Desk", numberId: n.id }).expect(201)).body;
    const b = (await agent.post(`${ws}/agents`).send({ name: "Second" }).expect(201)).body;
    expect((await give(b.id, n.id)).status).toBe(200);
    const c = (await agent.post(`${ws}/agents`).send({ name: "Third", numberId: n.id }).expect(201)).body;
    expect(c.numberId).toBe(n.id);
    expect(await answers()).toBe(a.id); // joining changes nobody's calls

    // Only an agent on the number can be picked; nobody is a choice too.
    expect((await pick(b.id)).body.answeredBy).toBe(b.id);
    expect((await pick(null)).body.answeredBy).toBeNull();
    const off = (await agent.post(`${ws}/agents`).send({ name: "Elsewhere" }).expect(201)).body;
    expect((await pick(off.id)).status).toBe(422);
    expect((await pick("a".repeat(24))).status).toBe(404);

    // The one that answers leaves: nobody does, never another agent unasked. The last one gone: the next agent answers again.
    await pick(b.id).expect(200);
    expect((await give(b.id, null)).status).toBe(200);
    expect(await answers()).toBeNull();
    await pick(c.id).expect(200);
    await agent.delete(`${ws}/agents/${c.id}`).expect(200);
    expect(await answers()).toBeNull();

    const live = (await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: await version(a.id) }).expect(201)).body;
    await agent.put(`${ws}/agents/${a.id}/number`).send({ version: live.version, numberId: null }).expect(409); // a live agent keeps its number
    await give(b.id, n.id);
    expect((await agent.delete(`${ws}/numbers/${n.id}`).expect(409)).body.error.message).toMatch(/^(Desk and Second|Second and Desk) use this number/);

    await agent.post(`${ws}/agents/${a.id}/unpublish`).send({ version: await version(a.id) }).expect(201);
    await give(a.id, null);
    await give(b.id, null);
    expect(await answers()).toBeUndefined();
    await give(a.id, n.id);
    expect(await answers()).toBe(a.id);
  });

  it("an agent meant to answer calls is told when another one answers its number", async () => {
    const { agent, ws } = await withWorkspace(app, "a3b@example.com");
    const n = await numberFor(agent, ws);
    await agent.post(`${ws}/agents`).send({ name: "Chaser", numberId: n.id }).expect(201);
    const desk = (await agent.post(`${ws}/agents`).send({ templateId: "appointment_booking", name: "Desk", numberId: n.id }).expect(201)).body;
    const better = async () => (await agent.get(`${ws}/agents/${desk.id}/check`).expect(200)).body.better.map((x: { message: string }) => x.message).filter((m: string) => /answers? calls to/.test(m));
    expect(await better()).toEqual([expect.stringMatching(/^Chaser answers calls to .*Overview → Phone number/)]);
    await agent.put(`${ws}/numbers/${n.id}/answer`).send({ agentId: desk.id }).expect(200);
    expect(await better()).toEqual([]);
  });

  it("the old one-agent-per-number index, made again by an older API on the same database, doesn't stop sharing", async () => {
    const { agent, ws } = await withWorkspace(app, "a3c@example.com");
    const n = await numberFor(agent, ws);
    const col = app.get(getModelToken("Agent")).collection;
    await col.deleteMany({}); // the index can't be made while agents share
    await col.createIndex({ numberId: 1 }, { unique: true, name: "numberId_1", partialFilterExpression: { numberId: { $type: "objectId" } } });
    await agent.post(`${ws}/agents`).send({ name: "One", numberId: n.id }).expect(201);
    await agent.post(`${ws}/agents`).send({ name: "Two", numberId: n.id }).expect(201);
    expect((await col.indexes()).map((i: { name: string }) => i.name)).not.toContain("numberId_1");
  });

  it("saves drafts with a version, and validates them", async () => {
    const { agent, ws } = await withWorkspace(app, "a4@example.com");
    const a = (await agent.post(`${ws}/agents`).send({ name: "Draft" })).body;
    const saved = (await agent.patch(`${ws}/agents/${a.id}`).send({ version: a.version, draft: { prompt: "You are {agent}." } }).expect(200)).body;
    expect(saved.version).toBe(a.version + 1);
    await agent.patch(`${ws}/agents/${a.id}`).send({ version: a.version, draft: { prompt: "Old tab" } }).expect(409);
    await agent.patch(`${ws}/agents/${a.id}`).send({ version: saved.version, draft: { agent: { ...a.agent, speed: 3 } } }).expect(422);
  });

  it("duplicates as a draft with no number; deleting frees the number but not while a campaign runs", async () => {
    const { agent, ws, id } = await withWorkspace(app, "a5@example.com");
    const n = await numberFor(agent, ws);
    const a = (await agent.post(`${ws}/agents`).send({ templateId: "appointment_booking", name: "Desk", numberId: n.id })).body;
    const copy = (await agent.post(`${ws}/agents/${a.id}/duplicate`).expect(201)).body;
    expect(copy).toMatchObject({ name: "Desk copy", status: "draft" });
    expect(copy.numberId).toBeUndefined();
    const campaigns = app.get(getModelToken("Campaign"));
    await campaigns.create({ workspaceId: new Types.ObjectId(id), status: "running", config: { name: "Calling", agentId: a.id } });
    const blocked = await agent.delete(`${ws}/agents/${a.id}`).expect(409);
    expect(blocked.body.error.message).toMatch(/Calling/);
    await campaigns.updateMany({}, { $set: { status: "paused" } });
    await agent.delete(`${ws}/agents/${a.id}`).expect(200);
    await agent.get(`${ws}/agents/${a.id}`).expect(404);
    // The number is free again.
    const c = (await agent.post(`${ws}/agents`).send({ name: "Takes it", numberId: n.id }).expect(201)).body;
    expect(c.numberId).toBe(n.id);
  });
});

describe("fields", () => {
  it("won't remove a field in use, and asks before changing a used field's type", async () => {
    const { agent, ws } = await withWorkspace(app, "f1@example.com", { sample: true });
    const del = await agent.delete(`${ws}/fields/purchase_date`).expect(409);
    expect(del.body.error.details.uses.join(" ")).toMatch(/when to call/);
    await agent.patch(`${ws}/fields/purchase_date`).send({ type: "text" }).expect(409);
    await agent.patch(`${ws}/fields/purchase_date`).send({ type: "text", confirm: true }).expect(200);
    await agent.post(`${ws}/fields`).send({ key: "phone", label: "Phone", type: "text" }).expect(409);
    await agent.post(`${ws}/fields`).send({ key: "favourite_colour", label: "Favourite colour", type: "text" }).expect(201);
    await agent.delete(`${ws}/fields/favourite_colour`).expect(200);
  });
});
