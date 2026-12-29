// Step 4 of the AppSumo build (owner 2026-12-11): webhooks after every call, the summary email,
// and an agent's call link.

import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { Types, type Model } from "mongoose";
import request from "supertest";
import { leftMessageEmail } from "../src/modules/auth/emails";
import { Mailer } from "../src/modules/auth/mailer";
import * as dailyCap from "../src/modules/notifications/daily-cap";
import { WebhookSender, webhookSignature } from "../src/modules/notifications/webhook-sender";
import { VoiceService } from "../src/modules/voice/voice.service";
import { startApp, withWorkspace } from "./helpers";

let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => ({ app, stop } = await startApp()));
afterAll(() => stop());

type Sent = { url: string; body: string; headers: Record<string, string> };
let sent: Sent[] = [];
let status = 200;
beforeEach(() => {
  sent = [];
  status = 200;
  app.get(WebhookSender).post = async (url, o) => (sent.push({ url, ...o }), { status });
});
afterEach(() => jest.restoreAllMocks());

const calls = () => app.get(getModelToken("Call")) as Model<Record<string, unknown>>;
const agents = () => app.get(getModelToken("Agent")) as Model<{ draft: Record<string, unknown> }>;

async function workspace(email: string) {
  const w = await withWorkspace(app, email, { sample: true });
  const list = (await w.agent.get(`${w.ws}/agents`)).body as { id: string; name: string }[];
  return { ...w, agentIds: list.map((a) => a.id) };
}

/** A call that has just been filed as ended, then the after-call listeners (as applyEvents does). */
async function ended(ws: string, agentId: string, o: Record<string, unknown> = {}) {
  const call = await calls().create({ workspaceId: new Types.ObjectId(ws), agentId: new Types.ObjectId(agentId), direction: "inbound", fromNumber: "+61412345678", toNumber: "+61299990000", startedAt: new Date(), live: false, test: false, endReason: "caller_hung_up", outcome: "callback_requested", summary: "Sam's tap is leaking.", durationSec: 94, saved: { issue: "Leaking tap" }, ...o });
  await app.get(VoiceService).notifyEnded(call._id as Types.ObjectId);
  return String(call._id);
}

describe("webhooks (Settings → Webhooks)", () => {
  it("adds https addresses only, sends a signed test, and keeps the last answer", async () => {
    const { agent, ws } = await workspace("hooks@example.com");
    await agent.post(`${ws}/webhooks`).send({ url: "http://example.com/x", agentIds: [], enabled: true }).expect(422);
    const hook = (await agent.post(`${ws}/webhooks`).send({ url: "https://hooks.example.com/minti", agentIds: [], enabled: true }).expect(201)).body;
    const test = (await agent.post(`${ws}/webhooks/${hook.id}/test`).expect(201)).body;
    expect(test).toMatchObject({ ok: true, status: 200, webhook: { last: { ok: true, status: 200 } } });
    expect(JSON.parse(sent[0].body)).toMatchObject({ event: "call.ended", test: true });
    const { secret } = (await agent.get(`${ws}/webhooks/secret`).expect(200)).body;
    const t = Number(/t=(\d+)/.exec(sent[0].headers["x-minti-signature"])![1]);
    expect(sent[0].headers["x-minti-signature"]).toBe(webhookSignature(secret, sent[0].body, t));
    // The campaigns' secret is the same one.
    expect((await agent.get(`${ws}/campaigns/webhook-secret`).expect(200)).body.secret).toBe(secret);

    status = 500;
    expect((await agent.post(`${ws}/webhooks/${hook.id}/test`).expect(201)).body).toMatchObject({ ok: false, status: 500, error: "It answered 500." });
    expect((await agent.get(`${ws}/webhooks`).expect(200)).body.webhooks[0].last).toMatchObject({ ok: false, status: 500 });
    await agent.delete(`${ws}/webhooks/${hook.id}`).expect(200);
    expect((await agent.get(`${ws}/webhooks`).expect(200)).body.webhooks).toEqual([]);
  });

  it("every finished call goes to the webhooks that want that agent, and to the agent's own after-call webhook", async () => {
    const { agent, ws, id, agentIds } = await workspace("hooks2@example.com");
    const [a1, a2] = agentIds;
    await agent.post(`${ws}/webhooks`).send({ url: "https://all.example.com/hook", agentIds: [], enabled: true }).expect(201);
    await agent.post(`${ws}/webhooks`).send({ url: "https://other.example.com/hook", agentIds: [a2], enabled: true }).expect(201);
    await agent.post(`${ws}/webhooks`).send({ url: "https://off.example.com/hook", agentIds: [], enabled: false }).expect(201);
    const a = await agents().findById(a1).lean();
    await agents().updateOne({ _id: a1 }, { $set: { "draft.afterCall": [...(((a!.draft.afterCall as unknown[]) ?? []) as unknown[]), { id: "w1", kind: "send_webhook", integration: "webhook", fields: [], detail: "POST everything to https://own.example.com/minti." }] } });

    const callId = await ended(id, a1, { config: (await agents().findById(a1).lean())!.draft, test: true });
    expect(sent.map((s) => s.url).sort()).toEqual(["https://all.example.com/hook", "https://own.example.com/minti"]);
    const body = JSON.parse(sent[0].body);
    expect(body).toMatchObject({ event: "call.ended", test: true, agent: { id: a1 }, call: { id: callId, direction: "inbound", answered: true, summary: "Sam's tap is leaking.", answers: { issue: "Leaking tap" } } });
    const lines = ((await calls().findById(callId).lean())!.transcript as { text: string }[]).map((l) => l.text);
    expect(lines).toEqual(expect.arrayContaining(["Sent to your webhook all.example.com (200)", "After the call: sent to own.example.com (200)"]));
    expect(lines.some((l) => /for the team to do/.test(l))).toBe(false);

    // A refusal is noted on the webhook (the queue tries again in production).
    sent = [];
    status = 503;
    await ended(id, a2);
    expect(sent.map((s) => s.url).sort()).toEqual(["https://all.example.com/hook", "https://other.example.com/hook"]);
    const hooks = (await agent.get(`${ws}/webhooks`).expect(200)).body.webhooks as { url: string; last: { ok: boolean; status: number } | null }[];
    expect(hooks.find((h) => h.url.includes("other"))!.last).toMatchObject({ ok: false, status: 503 });
    expect(hooks.find((h) => h.url.includes("off"))!.last).toBeNull();
  });
});

describe("summary emails (Settings → Notifications)", () => {
  it("off by default; on for calls to the business's numbers, emails the owners; not test calls or calls out", async () => {
    const { agent, ws, id, agentIds } = await workspace("emails@example.com");
    const summary = jest.spyOn(app.get(Mailer), "sendCallSummary").mockResolvedValue(1);
    expect((await agent.get(`${ws}/notifications`).expect(200)).body).toEqual({ prefs: { callEmails: "off", callBacks: true, recipients: [] }, admins: ["emails@example.com"] });
    await ended(id, agentIds[0]);
    expect(summary).not.toHaveBeenCalled();
    await agent.put(`${ws}/notifications`).send({ callEmails: "calls_in", callBacks: true, recipients: [] }).expect(200);

    await ended(id, agentIds[0]);
    expect(summary).toHaveBeenCalledTimes(1);
    const [to, o] = summary.mock.calls[0];
    expect(to).toEqual(["emails@example.com"]);
    expect(o).toMatchObject({ direction: "inbound", who: "+61412345678", summary: "Sam's tap is leaking.", duration: "1 min 34 s", outcome: "Callback requested", answers: [{ value: "Leaking tap" }] });

    await ended(id, agentIds[0], { test: true });
    await ended(id, agentIds[0], { direction: "outbound", endReason: "agent_ended" });
    expect(summary).toHaveBeenCalledTimes(1);

    // Every answered call, to chosen addresses; still never an unanswered one.
    await agent.put(`${ws}/notifications`).send({ callEmails: "all", callBacks: true, recipients: ["Front@Shop.com", "front@shop.com"] }).expect(200);
    await ended(id, agentIds[0], { direction: "outbound", endReason: "agent_ended" });
    await ended(id, agentIds[0], { direction: "outbound", endReason: "no_answer" });
    expect(summary).toHaveBeenCalledTimes(2);
    expect(summary.mock.calls[1][0]).toEqual(["front@shop.com"]);

    await agent.put(`${ws}/notifications`).send({ callEmails: "off", callBacks: true, recipients: [] }).expect(200);
    await ended(id, agentIds[0]);
    expect(summary).toHaveBeenCalledTimes(2);
  });

  describe("a caller's message is emailed (owner 2026-12-25)", () => {
    // No Jev key in tests: what the call noted decides (core left-message.ts; Jev's own read is measured on the bench).
    const said = [{ who: "agent", text: "Hi, how can I help?" }, { who: "caller", text: "Tell the owner the gate's broken." }];

    it("who, the number, what they said and the call; sent once per call, under the shared daily cap", async () => {
      const { ws, id, agentIds, agent } = await workspace("messages@example.com");
      await agent.put(`${ws}/notifications`).send({ callEmails: "off", callBacks: true, recipients: [] }).expect(200);
      const message = jest.spyOn(app.get(Mailer), "sendLeftMessage").mockResolvedValue(1);
      const callBack = jest.spyOn(app.get(Mailer), "sendCallBack").mockResolvedValue(1);
      const callId = await ended(id, agentIds[0], { outcome: "message_taken", transcript: said, saved: { name: "Sam Lee", issue: "The gate is broken" } });
      expect(callBack).not.toHaveBeenCalled();
      expect(message).toHaveBeenCalledTimes(1);
      expect(message.mock.calls[0][0]).toEqual(["messages@example.com"]);
      expect(message.mock.calls[0][1]).toMatchObject({ callId, who: "Sam Lee", number: "+61412345678", summary: "Sam's tap is leaking.", answers: expect.arrayContaining([expect.objectContaining({ value: "The gate is broken" })]) });
    });

    it("someone in danger: emailed though nothing was taken, never dropped by the day's limit, and said in the summary when that's on", async () => {
      const { ws, id, agentIds, agent } = await workspace("danger@example.com");
      const message = jest.spyOn(app.get(Mailer), "sendLeftMessage").mockResolvedValue(1);
      const summary = jest.spyOn(app.get(Mailer), "sendCallSummary").mockResolvedValue(1);
      await agent.put(`${ws}/notifications`).send({ callEmails: "off", callBacks: true, recipients: [] }).expect(200);
      const cap = jest.spyOn(dailyCap, "claimCallEmail").mockResolvedValue(false);
      const callId = await ended(id, agentIds[0], { outcome: "emergency", transcript: said, saved: {} });
      expect(message).toHaveBeenCalledTimes(1);
      expect(message.mock.calls[0][1]).toMatchObject({ callId, emergency: true, number: "+61412345678" });
      await ended(id, agentIds[0], { outcome: "emergency", transcript: said, test: true });
      await agent.put(`${ws}/notifications`).send({ callEmails: "calls_in", callBacks: true, recipients: [] }).expect(200);
      await ended(id, agentIds[0], { outcome: "emergency", transcript: said });
      expect(message).toHaveBeenCalledTimes(1);
      expect(summary).toHaveBeenCalledTimes(1);
      expect(summary.mock.calls[0][1].notes.join(" ")).toMatch(/may be in danger/);
      cap.mockRestore();
    });

    it("the emergency email says so, and never that you'll get back to them", () => {
      const o = { to: "a@b.com", workspace: "Northside", agent: "Ava", who: "+61412345678", number: "+61412345678", summary: "They smelled gas.", answers: [], callUrl: "https://x/c", appUrl: "https://x" };
      const e = leftMessageEmail({ ...o, emergency: true });
      expect(e.subject).toBe("Northside: emergency call from +61412345678");
      expect(e.text).toMatch(/may be in danger[\s\S]*They smelled gas/);
      expect(e.html).not.toMatch(/get back to them/);
      expect(leftMessageEmail(o).subject).toBe("Northside: message from +61412345678");
    });

    it("nothing for a booking, a call that noted nothing, a call out, a test call, a campaign, or with the switch off", async () => {
      const { ws, id, agentIds, agent } = await workspace("no-messages@example.com");
      const message = jest.spyOn(app.get(Mailer), "sendLeftMessage").mockResolvedValue(1);
      await agent.put(`${ws}/notifications`).send({ callEmails: "off", callBacks: true, recipients: [] }).expect(200);
      await ended(id, agentIds[0], { outcome: "booked", transcript: said, saved: { name: "Sam", booked: "Yes", booked_time: "Friday at 9 am" } });
      await ended(id, agentIds[0], { outcome: "other", transcript: said, saved: {} });
      await ended(id, agentIds[0], { outcome: "other", transcript: said, direction: "outbound" });
      await ended(id, agentIds[0], { outcome: "other", transcript: said, test: true });
      await ended(id, agentIds[0], { outcome: "other", transcript: said, campaignId: new Types.ObjectId() });
      await agent.put(`${ws}/notifications`).send({ callEmails: "off", callBacks: false, recipients: [] }).expect(200);
      await ended(id, agentIds[0], { outcome: "message_taken", transcript: said });
      // The summary email already carries it.
      await agent.put(`${ws}/notifications`).send({ callEmails: "calls_in", callBacks: true, recipients: [] }).expect(200);
      await ended(id, agentIds[0], { outcome: "message_taken", transcript: said });
      expect(message).not.toHaveBeenCalled();
    });
  });

  it("a call-back request rides in the summary; with summaries off, the call-back email still goes (unless that's off too)", async () => {
    const { agent, ws, id, agentIds } = await workspace("callbacks@example.com");
    const summary = jest.spyOn(app.get(Mailer), "sendCallSummary").mockResolvedValue(1);
    const callBack = jest.spyOn(app.get(Mailer), "sendCallBack").mockResolvedValue(1);
    await agent.put(`${ws}/notifications`).send({ callEmails: "calls_in", callBacks: true, recipients: [] }).expect(200);
    await ended(id, agentIds[0], { outcome: "call_back_later", callBackAt: new Date("2037-12-08T22:30:00Z") });
    expect(summary).toHaveBeenCalledTimes(1);
    expect(summary.mock.calls[0][1].notes[0]).toMatch(/^Asked to be called back around .* their time\. Please call them\.$/);
    expect(callBack).not.toHaveBeenCalled();

    await agent.put(`${ws}/notifications`).send({ callEmails: "off", callBacks: true, recipients: [] }).expect(200);
    await ended(id, agentIds[0], { outcome: "call_back_later" });
    expect(callBack).toHaveBeenCalledTimes(1);

    await agent.put(`${ws}/notifications`).send({ callEmails: "off", callBacks: false, recipients: [] }).expect(200);
    await ended(id, agentIds[0], { outcome: "call_back_later" });
    expect(callBack).toHaveBeenCalledTimes(1);
  });

  it("stops at the day's limit, and sends a sample of the latest call to whoever asks", async () => {
    const { agent, ws, id, agentIds } = await workspace("limit@example.com");
    const summary = jest.spyOn(app.get(Mailer), "sendCallSummary").mockResolvedValue(1);
    await agent.put(`${ws}/notifications`).send({ callEmails: "calls_in", callBacks: true, recipients: [] }).expect(200);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    await app.get(getModelToken("Workspace")).updateOne({ _id: id }, { $set: { callEmailsSent: { day, count: 200 } } });
    await ended(id, agentIds[0]);
    expect(summary).not.toHaveBeenCalled();

    const res = (await agent.post(`${ws}/notifications/sample`).expect(201)).body;
    expect(res).toMatchObject({ sent: true, to: "limit@example.com", callId: expect.any(String) });
    expect(summary.mock.calls[0][0]).toEqual(["limit@example.com"]);
    expect(summary.mock.calls[0][1]).toMatchObject({ sample: true });
  });

  it("refuses an address that isn't one", async () => {
    const { agent, ws } = await workspace("bad@example.com");
    await agent.put(`${ws}/notifications`).send({ callEmails: "all", callBacks: true, recipients: ["nope"] }).expect(422);
  });
});

describe("an agent's call link", () => {
  it("is the agent's own link campaign, made once, waiting to be started", async () => {
    const { agent, ws, agentIds } = await workspace("link@example.com");
    expect((await agent.get(`${ws}/agents/${agentIds[0]}/call-link`).expect(200)).body).toEqual({ campaign: null, url: null });
    const made = (await agent.post(`${ws}/agents/${agentIds[0]}/call-link`).expect(201)).body;
    expect(made.campaign).toMatchObject({ status: "draft", name: expect.stringMatching(/: call link$/), attempts: 2 });
    expect(made.url).toMatch(/\/hooks\/campaigns\/[A-Za-z0-9_-]{20,}$/);
    const again = (await agent.post(`${ws}/agents/${agentIds[0]}/call-link`).expect(201)).body;
    expect(again.campaign.id).toBe(made.campaign.id);
    expect(again.url).toBe(made.url);
    const c = (await agent.get(`${ws}/campaigns/${made.campaign.id}`).expect(200)).body;
    expect(c).toMatchObject({ mode: "always", trigger: { kind: "webhook" }, agentId: agentIds[0] });
    // Not started yet: the link says so.
    const path = new URL(made.url).pathname.replace(/^\/api\/v1/, "");
    const res = await request(app.getHttpServer()).post(path).send({ phone: "+61412345678", name: "Sam" }).expect(409);
    expect(res.body.error.message).toMatch(/hasn't been started/);
    // Another agent has its own.
    const other = (await agent.post(`${ws}/agents/${agentIds[1]}/call-link`).expect(201)).body;
    expect(other.campaign.id).not.toBe(made.campaign.id);
  });
});
