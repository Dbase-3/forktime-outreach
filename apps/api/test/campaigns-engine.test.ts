// The campaign engine (Phase 4). The real runner, database and call filing; only the
// phone call itself is a fake dialer, and the clock is simulated so days run in seconds.
// Roadmap exit: "a 1,000-contact campaign across three time zones runs unattended,
// respects every window and cap, and survives a worker restart without double-dialling."

import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { outcomesOf } from "@outreach/core/flow-tree";
import { localTime, zonedInstant } from "@outreach/core/dialing";
import type { Flow } from "@outreach/core/types";
import { Types, type Model } from "mongoose";
import { CampaignRunner } from "../src/modules/campaigns/campaign-runner";
import { WebhookSender, webhookSignature } from "../src/modules/notifications/webhook-sender";
import { CampaignTriggers } from "../src/modules/campaigns/campaign-triggers";
import { VoiceService } from "../src/modules/voice/voice.service";
import { SmsSender } from "../src/modules/sms/sms-sender";
import { NEVER_ANSWERED } from "@outreach/core/campaign";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { LiveEvents, type LiveEvent } from "../src/common/live-events";
import { DEV_CODE, startApp, withWorkspace } from "./helpers";

const LINE = "+14375633151";
let app: INestApplication;
let stop: () => Promise<void>;
let runner: CampaignRunner;
let voice: VoiceService;
type AnyModel = Model<Record<string, unknown>>;
let calls: AnyModel, enrollments: AnyModel, contacts: AnyModel, agents: AnyModel, campaigns: AnyModel, workspaces: AnyModel;

// The fixed dates below are in December 2037, not 2026: the same weekdays, but never in the past. People are due from the real
// "now", so a date that has gone by rings nobody (the 2026 ones ran out on 2026-12-08).
beforeAll(async () => {
  process.env.AGENT_RUNTIME_KEY = "k".repeat(40);
  process.env.LIVEKIT_URL = "ws://127.0.0.1:9";
  process.env.LIVEKIT_API_KEY = "test-key";
  process.env.LIVEKIT_API_SECRET = "test-secret-test-secret-test-secret";
  process.env.MINTI_LINE = LINE;
  process.env.MINTI_OUTBOUND_TRUNK = "ST_test";
  process.env.PHONE_CALLS_MAX = "10";
  // Australian mobiles can be texted (Mobile Message, faked below); Telnyx isn't set up, so nothing else can.
  process.env.MOBILE_MESSAGE_API_USERNAME = "mm-user";
  process.env.MOBILE_MESSAGE_API_PASSWORD = "mm-pass";
  process.env.MINTI_SMS_SENDER_AU = "Minti";
  ({ app, stop } = await startApp());
  runner = app.get(CampaignRunner);
  voice = app.get(VoiceService);
  const m = (n: string) => app.get(getModelToken(n)) as AnyModel;
  [calls, enrollments, contacts, agents, campaigns, workspaces] = ["Call", "Enrollment", "Contact", "Agent", "Campaign", "Workspace"].map(m);
});
afterAll(async () => {
  for (const k of ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "MINTI_LINE", "MINTI_OUTBOUND_TRUNK", "PHONE_CALLS_MAX", "MOBILE_MESSAGE_API_USERNAME", "MOBILE_MESSAGE_API_PASSWORD", "MINTI_SMS_SENDER_AU"]) delete process.env[k];
  await stop();
});

/** A sample workspace whose first calling agent is live on the Minti line; its contacts in `list`. */
async function setup(email: string) {
  const w = await withWorkspace(app, email, { sample: true });
  const flows = (await w.agent.get(`${w.ws}/agents`).expect(200)).body as (Flow & { version: number })[];
  const flow = flows.find((f) => f.name === "Service check-in")!; // outbound; collects km_now (a number)
  const line = ((await w.agent.get(`${w.ws}/numbers`)).body as { id: string; shared?: boolean }[]).find((n) => n.shared)!;
  await agents.updateOne({ _id: new Types.ObjectId(flow.id) }, { $set: { numberId: new Types.ObjectId(line.id) } });
  const fresh = (await w.agent.get(`${w.ws}/agents`)).body.find((f: { id: string }) => f.id === flow.id);
  await w.agent.post(`${w.ws}/agents/${flow.id}/publish`).send({ version: fresh.version }).expect(201);
  await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "settings.callingDays": [0, 1, 2, 3, 4, 5, 6], "settings.callingStart": 8, "settings.callingEnd": 21 } });
  const campaign = async (patch: Record<string, unknown>) => {
    const created = (await w.agent.post(`${w.ws}/campaigns`).send({ agentId: flow.id, name: "Test" }).expect(201)).body;
    const res = await w.agent.patch(`${w.ws}/campaigns/${created.id}`).send({ version: created.version, ...patch });
    if (res.status !== 200) throw new Error(`save refused: ${JSON.stringify(res.body).slice(0, 400)}`);
    const saved = res.body;
    return saved as { id: string; version: number };
  };
  const start = async (c: { id: string; version: number }) => {
    const res = await w.agent.post(`${w.ws}/campaigns/${c.id}/start`).send({ version: c.version });
    if (res.status !== 201) throw new Error(`start refused: ${JSON.stringify(res.body).slice(0, 400)}`);
    return res.body;
  };
  const people = (list: string, numbers: string[]) => contacts.insertMany(numbers.map((phoneE164, i) => ({ workspaceId: new Types.ObjectId(w.id), name: `${list} ${i}`, phone: phoneE164, phoneE164, groups: [list], fields: {} })));
  return { w, flow, line, campaign, start, people };
}

const ended = (callId: unknown, endReason: string, outcome = "", saved: Record<string, string> = {}) =>
  voice.applyEvents(new Types.ObjectId(String(callId)), { events: [...Object.entries(saved).map(([field, value]) => ({ type: "saved", field, value })), { type: "ended", outcome, summary: "", endReason, durationSec: 60 }] });

describe("the load test: 1,000 people in three time zones", () => {
  it("runs unattended inside every window and cap, and never dials a try twice, through crashes", async () => {
    const { w, flow, campaign, start, people } = await setup("load@example.com");
    // New York, Chicago, Los Angeles: 334 / 333 / 333 people.
    const areas = [{ code: "212", zone: "America/New_York" }, { code: "312", zone: "America/Chicago" }, { code: "213", zone: "America/Los_Angeles" }];
    await people("Load", Array.from({ length: 1000 }, (_, i) => `+1${areas[i % 3].code}555${1000 + i}`));
    const c = await campaign({ audience: { list: "Load", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, contactTimezone: true, attempts: 3, retryHours: 4, concurrent: 10, maxPerWeek: 1, followUps: [], writeBacks: [] });
    expect((await w.agent.post(`${w.ws}/campaigns/check`).send({ config: (await w.agent.get(`${w.ws}/campaigns/${c.id}`)).body }).expect(201)).body.issues).toEqual([]);
    await start(c);

    // The fake phone: who it rang and when; each call ends on the next tick (or never, for the "crashed" ones).
    let clock = new Date("2037-12-07T00:00:00Z"); // Sunday evening in the US
    runner.now = () => clock;
    const placed: { callId: string; to: string; at: Date }[] = [];
    const live = new Set<string>();
    let maxLive = 0;
    let rng = 7;
    const roll = () => ((rng = (rng * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    runner.dialer = {
      async place(o) {
        if (roll() < 0.03) throw new Error("carrier said no"); // a few calls can't be placed
        placed.push({ ...o, at: clock });
        live.add(o.callId);
        maxLive = Math.max(maxLive, live.size);
      },
    };
    const outcome = outcomesOf(flow)[0] ?? "done";
    const lost = new Set<string>(); // calls whose agent "crashed": they never report
    const endLiveCalls = async () => {
      for (const id of [...live]) {
        live.delete(id);
        if (lost.has(id)) continue;
        const r = roll();
        await ended(id, r < 0.45 ? "caller_hung_up" : r < 0.8 ? "no_answer" : r < 0.92 ? "busy" : "failed", outcome);
      }
    };

    const STEP = 3 * 60_000;
    let crashed = false;
    for (let i = 0; i < 4 * 24 * 20; i++) {
      await endLiveCalls();
      await runner.tick(clock);
      // Halfway through the first day: a worker dies mid-claim, two agents crash mid-call, and two processes tick at once.
      if (!crashed && placed.length > 300) {
        crashed = true;
        const victims = await enrollments.find({ campaignId: new Types.ObjectId(c.id), state: "waiting", nextAttemptAt: { $lte: clock } }).limit(3).lean();
        for (const v of victims) await enrollments.updateOne({ _id: v._id }, { $set: { state: "dialling", lockedUntil: new Date(clock.getTime() + 5 * 60_000) }, $inc: { attempt: 1 } });
        for (const id of [...live].slice(0, 2)) lost.add(id);
        const doc = await campaigns.findById(c.id).lean();
        const r = runner as unknown as { runCampaign: (c: unknown, now: Date) => Promise<void> };
        await Promise.all([r.runCampaign(doc, clock), r.runCampaign(doc, clock), r.runCampaign(doc, clock)]);
      }
      clock = new Date(clock.getTime() + STEP);
      const open = await enrollments.countDocuments({ campaignId: new Types.ObjectId(c.id), state: { $nin: ["done", "skipped"] } });
      if (open === 0 && live.size === 0) break;
    }
    expect(crashed).toBe(true);

    // Everyone was dealt with, and the campaign finished by itself.
    const all = await enrollments.find({ campaignId: new Types.ObjectId(c.id) }).lean();
    expect(all).toHaveLength(1000);
    expect(all.every((e) => e.state === "done")).toBe(true);
    expect((await campaigns.findById(c.id).lean())!.status).toBe("done");

    // Never two calls for one try; never more than three tries; retries at least 4 hours apart.
    const made = await calls.find({ campaignId: new Types.ObjectId(c.id) }).sort({ startedAt: 1 }).lean();
    const tries = new Map<string, { attempt: number; at: number }[]>();
    for (const call of made) tries.set(String(call.enrollmentId), [...(tries.get(String(call.enrollmentId)) ?? []), { attempt: call.attempt as number, at: (call.startedAt as Date).getTime() }]);
    for (const list of tries.values()) {
      expect(list.length).toBeLessThanOrEqual(3);
      expect(list.map((t) => t.attempt)).toEqual(list.map((_, i) => i + 1));
      for (let i = 1; i < list.length; i++) expect(list[i].at - list[i - 1].at).toBeGreaterThanOrEqual(4 * 3_600_000);
    }
    expect(new Set(placed.map((p) => p.callId)).size).toBe(placed.length);

    // Every call inside 9 to 6, Monday to Friday, in that person's own time zone.
    for (const call of made) {
      const zone = areas.find((a) => (call.toNumber as string).startsWith(`+1${a.code}`))!.zone;
      const l = localTime(call.startedAt as Date, zone);
      expect(l.weekday >= 1 && l.weekday <= 5 && l.minutes >= 9 * 60 && l.minutes < 18 * 60).toBe(true);
    }

    // Never more calls at once than the campaign allows.
    expect(maxLive).toBeLessThanOrEqual(10);
    // The weekly cap: at most one answered call per person.
    const answeredPer = new Map<string, number>();
    for (const call of made.filter((x) => x.endReason === "caller_hung_up")) answeredPer.set(String(call.contactId), (answeredPer.get(String(call.contactId)) ?? 0) + 1);
    expect(Math.max(...answeredPer.values())).toBe(1);

    // The counters match the calls; the crashed calls were closed as failed after 25 minutes and settled.
    const doc = await campaigns.findById(c.id).lean();
    expect(doc!.called).toBe(made.length);
    expect(doc!.answered).toBe(made.filter((x) => x.endReason === "caller_hung_up").length);
    expect(made.filter((x) => lost.has(String(x._id))).every((x) => x.endReason === "failed" && x.settled && !x.live)).toBe(true);
    expect(made.every((x) => x.settled && !x.live)).toBe(true);

    // Progress says the same.
    const progress = (await w.agent.get(`${w.ws}/campaigns/${c.id}/progress`).expect(200)).body;
    expect(progress).toMatchObject({ status: "done", people: 1000, done: 1000, waiting: 0, calling: 0, called: made.length });
    expect(progress.recent).toHaveLength(8);
  }, 600_000);
});

describe("the runner's rules", () => {
  it("pauses itself when the agent can't call any more, and says why", async () => {
    const { flow, campaign, start, people } = await setup("pause@example.com");
    await people("P", ["+12125550101"]);
    const c = await campaign({ audience: { list: "P", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [] });
    await start(c);
    await agents.updateOne({ _id: new Types.ObjectId(flow.id) }, { $set: { numberId: null } });
    await runner.tick(new Date("2037-12-08T15:00:00Z"));
    const doc = await campaigns.findById(c.id).lean();
    expect(doc).toMatchObject({ status: "paused" });
    expect(doc!.pausedReason).toMatch(/no phone number/);
  });

  it("keeps running while the live agent's draft is mid-edit: calls use the published version (review 2026-12-02)", async () => {
    const { flow, campaign, start, people } = await setup("draft-edit@example.com");
    await people("DE", ["+12125550102"]);
    const c = await campaign({ audience: { list: "DE", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [] });
    await start(c);
    // The owner clears the welcome to retype it (autosaved): the draft has a problem, the published version doesn't.
    await agents.updateOne({ _id: new Types.ObjectId(flow.id) }, { $set: { "draft.greeting": "" } });
    runner.dialer = { place: async () => undefined };
    await runner.tick(new Date("2037-12-08T15:00:00Z"));
    expect(await campaigns.findById(c.id).lean()).toMatchObject({ status: "running" });
    await campaigns.updateOne({ _id: new Types.ObjectId(c.id) }, { $set: { status: "paused" } }); // don't ring in later tests
  });

  it("won't start on an agent with a sample number; sample campaigns never start by themselves", async () => {
    const { w, flow, campaign } = await setup("sample-number@example.com");
    const sample = await app.get(getModelToken("PhoneNumber")).create({ workspaceId: new Types.ObjectId(w.id), e164: "+61491570999", display: "+61 491 570 999", country: "AU", kind: "mobile" });
    await agents.updateOne({ _id: new Types.ObjectId(flow.id) }, { $set: { numberId: sample._id } });
    const c = await campaign({ followUps: [], writeBacks: [] });
    const res = await w.agent.post(`${w.ws}/campaigns/${c.id}/start`).send({ version: c.version }).expect(422);
    expect(res.body.error.details.issues.join(" ")).toMatch(/sample number, which can't make calls/);
    const seeded = await campaigns.find({ workspaceId: new Types.ObjectId(w.id), status: "running" }).lean();
    expect(seeded).toHaveLength(0);
  });

  it("pauses campaigns marked running before the engine existed", async () => {
    const id = new Types.ObjectId();
    await campaigns.collection.insertOne({ _id: id, workspaceId: new Types.ObjectId(), config: {}, status: "running", called: 0, answered: 0, version: 1, deletedAt: null });
    await (runner as unknown as { pauseOldRunning: () => Promise<void> }).pauseOldRunning();
    expect(await campaigns.findById(id).lean()).toMatchObject({ status: "paused", pausedReason: expect.stringMatching(/really call/) });
  });

  it("skips the do-not-call list, files a failed dial and tries again later, and writes answers back and follows up", async () => {
    const { w, flow, campaign, start, people } = await setup("rules@example.com");
    const [a, b] = await people("R", ["+12125550201", "+12125550202"]);
    const outcome = outcomesOf(flow)[0];
    const c = await campaign({ audience: { list: "R", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], attempts: 2, retryHours: 4, writeBacks: [{ from: "km_now", to: "km" }], followUps: [{ id: "fu", outcome, action: "call", afterDays: 2 }] });
    await start(c);

    let now = new Date("2037-12-08T15:00:00Z"); // Tuesday 10 am in New York
    runner.now = () => now;
    const rang: string[] = [];
    runner.dialer = { place: async (o) => void rang.push(o.to) };
    // Both are enrolled at midnight (nobody is rung then); one goes on the do-not-call list before their turn.
    await runner.tick(new Date("2037-12-08T05:00:00Z"));
    expect(rang).toEqual([]);
    await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "settings.doNotCall": ["+1 212 555 0202"] } });
    await runner.tick(now);
    expect(rang).toEqual(["+12125550201"]);
    expect(await enrollments.findOne({ contactId: b._id }).lean()).toMatchObject({ state: "skipped", result: "do_not_call" });

    // A dial the carrier refuses: filed as failed, tried again 4 hours later.
    const first = await calls.findOne({ contactId: a._id }).lean();
    await ended(first!._id, "failed", "failed");
    expect(await enrollments.findOne({ contactId: a._id, round: "" }).lean()).toMatchObject({ state: "waiting", attempt: 1, nextAttemptAt: new Date(now.getTime() + 4 * 3_600_000) });
    await runner.tick(new Date(now.getTime() + 60 * 60_000));
    expect(rang).toHaveLength(1);

    // The second try is answered: the kilometres land on the contact (as a number) and a follow-up is queued for 2 days later.
    now = new Date(now.getTime() + 4 * 3_600_000);
    await runner.tick(now);
    expect(rang).toHaveLength(2);
    const second = await calls.findOne({ contactId: a._id, attempt: 2 }).lean();
    await ended(second!._id, "caller_hung_up", outcome, { km_now: "25000" });
    expect((await contacts.findById(a._id).lean())!.fields).toMatchObject({ km: 25000 });
    expect(await enrollments.findOne({ contactId: a._id, round: "" }).lean()).toMatchObject({ state: "done", result: outcome });
    const follow = await enrollments.findOne({ contactId: a._id, round: { $regex: /^after:/ } }).lean();
    expect(follow).toMatchObject({ state: "waiting", attempt: 0, nextAttemptAt: new Date(now.getTime() + 2 * 86_400_000) });

    const progress = (await w.agent.get(`${w.ws}/campaigns/${c.id}/progress`).expect(200)).body;
    expect(progress).toMatchObject({ people: 3, waiting: 1, done: 1, skipped: 1, called: 2, answered: 1 });
    expect(progress.results).toEqual(expect.arrayContaining([{ result: outcome, n: 1 }, { result: "do_not_call", n: 1 }]));
  });

  it("texts by outcome and to people never reached, inside the hours, with an opt-out link that works (owner 2026-12-12)", async () => {
    const { w, flow, campaign, start, people } = await setup("texts@example.com");
    const [a, b, us] = await people("T", ["+61412000201", "+61412000202", "+12125550203"]);
    const outcome = outcomesOf(flow)[0];
    const c = await campaign({
      audience: { list: "T", filter: { match: "all", rules: [] } }, anyTime: true, days: [], attempts: 1, concurrent: 3, writeBacks: [],
      followUps: [
        { id: "fu_thanks", outcome, action: "text", afterDays: 0, text: "Thanks {first_name|there}, here's the link: https://example.com/book" },
        { id: "fu_missed", outcome: NEVER_ANSWERED, action: "text", afterDays: 1, text: "Sorry we missed you, {first_name|there}. Reply here or book at https://example.com/book" },
      ],
    });
    await start(c);
    const sms = app.get(SmsSender);
    const real = { ...sms.transport };
    const sent: { to: string; text: string; sender: string }[] = [];
    sms.transport.mobileMessage = async (o) => (sent.push(o), `mm_${sent.length}`);

    let now = new Date("2037-12-08T01:00:00Z");
    runner.now = () => now;
    runner.dialer = { place: async () => undefined };
    await runner.tick(now);
    const callOf = async (id: unknown) => (await calls.findOne({ contactId: id }).lean())!;
    await ended((await callOf(a._id))._id, "caller_hung_up", outcome);
    await ended((await callOf(b._id))._id, "no_answer");
    await ended((await callOf(us._id))._id, "no_answer");

    // The answered one is texted at the next tick; the two never reached wait a day.
    await runner.tick(now);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "+61412000201", sender: "Minti" });
    // Starts with the business's name (the sender must be identifiable), ends with the opt-out link.
    expect(sent[0].text).toMatch(/^.+: Thanks T, here's the link: https:\/\/example\.com\/book\nOpt out: \S+\/o\/[\w-]+$/);
    expect((await callOf(a._id)).transcript).toEqual(expect.arrayContaining([expect.objectContaining({ who: "action", text: "Campaign: sent the follow-up text to +61412000201" })]));

    now = new Date(now.getTime() + 86_400_000);
    await runner.tick(now);
    expect(sent.map((x) => x.to)).toEqual(["+61412000201", "+61412000202"]);
    expect(sent[1].text).toMatch(/Sorry we missed you, T\./);
    // A US number: held (no 10DLC yet), so it isn't sent, and the call says why.
    expect((await callOf(us._id)).transcript).toEqual(expect.arrayContaining([expect.objectContaining({ text: "Campaign: follow-up text not sent (texts to that country aren't switched on yet)" })]));
    await runner.tick(now);
    expect(sent).toHaveLength(2); // each once

    // The opt-out link: shows whose list it is, one tap puts the number on the do-not-call list, on record.
    const code = sent[0].text.split("/o/")[1];
    const page = (await request(app.getHttpServer()).get(`/opt-out/${code}`).expect(200)).body;
    expect(page).toMatchObject({ done: false, number: "•••• 201" });
    await request(app.getHttpServer()).post(`/opt-out/${code}`).expect(200);
    expect(((await workspaces.findById(w.id).lean()) as unknown as { settings: { doNotCall: string[] } }).settings.doNotCall).toContain("+61412000201");
    expect(await app.get(getModelToken("OptOut")).findOne({ e164: "+61412000201", source: "text" })).toBeTruthy();
    expect((await request(app.getHttpServer()).get(`/opt-out/${code}`).expect(200)).body).toMatchObject({ done: true });
    await request(app.getHttpServer()).get("/opt-out/nope!").expect(404);
    // From now on no marketing text reaches them.
    expect(await sms.send({ ws: new Types.ObjectId(w.id), agentId: null, to: "+61412000201", text: "Hi", zone: "UTC", marketing: true })).toEqual({ ok: false, why: "opted_out" });
    Object.assign(sms.transport, real);
  });

  it("keeps calling: each new person in the audience is called once", async () => {
    const { campaign, start, people } = await setup("always@example.com");
    await people("K", ["+12125550301"]);
    const c = await campaign({ mode: "always", trigger: { kind: "added" }, audience: { list: "K", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [] });
    await start(c);
    const rang: string[] = [];
    runner.dialer = { place: async (o) => void rang.push(o.to) };
    let now = new Date("2037-12-08T15:00:00Z");
    runner.now = () => now;
    await runner.tick(now);
    expect(rang).toEqual(["+12125550301"]);
    // Someone joins the list (stamped on the test's clock, as a real edit would be on the real one).
    now = new Date(now.getTime() + 2 * 60_000);
    await contacts.collection.insertOne({ workspaceId: (await contacts.findOne({ phoneE164: "+12125550301" }).lean())!.workspaceId, name: "K new", phone: "+12125550302", phoneE164: "+12125550302", groups: ["K"], fields: {}, deletedAt: null, version: 1, createdAt: now, updatedAt: now });
    await runner.tick(now);
    expect(rang).toEqual(["+12125550301", "+12125550302"]);
    now = new Date(now.getTime() + 2 * 60_000);
    await runner.tick(now);
    expect(rang).toHaveLength(2);
  });
});

describe("after the call: opt-outs, webhooks, voicemail", () => {
  it("someone who asks not to be called again goes on the do-not-call list, on record, and out of every campaign", async () => {
    const { w, campaign, start, people } = await setup("optout@example.com");
    const [p] = await people("O", ["+12125550401"]);
    const base = { audience: { list: "O", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [] };
    const first = await campaign(base);
    const second = await campaign({ ...base, startHour: 15 });
    await start(first);
    await start(second);
    const now = new Date("2037-12-08T15:00:00Z");
    runner.now = () => now;
    runner.dialer = { place: async () => undefined };
    await runner.tick(now);
    const call = await calls.findOne({ contactId: p._id }).lean();
    const before = (await workspaces.findById(w.id).lean())!.version as number; // a Settings tab opened now
    await voice.applyEvents(call!._id as Types.ObjectId, { events: [{ type: "ended", outcome: "other", summary: "Asked us to stop calling.", endReason: "caller_hung_up", durationSec: 20, doNotCall: true }] });

    expect((await workspaces.findById(w.id).lean())!.settings).toMatchObject({ doNotCall: expect.arrayContaining(["+12125550401"]) });
    // That tab saving its older copy is refused (and handed the list with the opt-out), never saved over it.
    const old = (await workspaces.findById(w.id).lean())!.settings as Record<string, unknown>;
    const saved = await w.agent.patch(`${w.ws}/settings`).send({ version: before, settings: { ...old, doNotCall: [] } });
    expect(saved.status).toBe(409);
    expect((await workspaces.findById(w.id).lean())!.settings).toMatchObject({ doNotCall: expect.arrayContaining(["+12125550401"]) });
    expect(await app.get(getModelToken("OptOut")).findOne({ e164: "+12125550401" }).lean()).toMatchObject({ source: "call", callId: call!._id });
    expect(await enrollments.findOne({ campaignId: new Types.ObjectId(second.id), contactId: p._id }).lean()).toMatchObject({ state: "skipped", result: "do_not_call" });
    expect(((await calls.findById(call!._id).lean())!.transcript as { text: string }[]).some((l) => /do-not-call list/.test(l.text))).toBe(true);
  });

  it("every finished call goes to the campaign's webhook, signed with the workspace's secret; a refusal is logged, not thrown", async () => {
    const { w, campaign, start, people } = await setup("webhook@example.com");
    const [p] = await people("H", ["+12125550501"]);
    const c = await campaign({ audience: { list: "H", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [], webhook: "https://hooks.example.com/minti" });
    await start(c);
    const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
    let status = 200;
    app.get(WebhookSender).post = async (url, o) => (sent.push({ url, ...o }), { status });
    const now = new Date("2037-12-08T15:00:00Z");
    runner.now = () => now;
    runner.dialer = { place: async () => undefined };
    await runner.tick(now);
    const call = await calls.findOne({ contactId: p._id }).lean();
    await ended(call!._id, "no_answer");
    await new Promise((r) => setTimeout(r, 50));

    expect(sent).toHaveLength(1);
    const body = JSON.parse(sent[0].body);
    expect(body).toMatchObject({ event: "call.ended", campaign: { id: c.id }, call: { id: String(call!._id), answered: false, endReason: "no_answer", attempt: 1, to: "+12125550501" }, contact: { name: "H 0" } });
    const { secret } = (await w.agent.get(`${w.ws}/campaigns/webhook-secret`).expect(200)).body;
    expect(secret).toMatch(/^whsec_/);
    const t = Number(/t=(\d+)/.exec(sent[0].headers["x-minti-signature"])![1]);
    expect(sent[0].headers["x-minti-signature"]).toBe(webhookSignature(secret, sent[0].body, t));
    expect(((await calls.findById(call!._id).lean())!.transcript as { text: string }[]).some((l) => /sent to your webhook \(200\)/.test(l.text))).toBe(true);

    // The receiver refuses the second try's call: nothing breaks (the queue retries in production).
    status = 500;
    const later = new Date(now.getTime() + 5 * 3_600_000);
    runner.now = () => later;
    await runner.tick(later);
    const retry = await calls.findOne({ contactId: p._id, attempt: 2 }).lean();
    await ended(retry!._id, "caller_hung_up", "done");
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(2);
    expect(await enrollments.findOne({ contactId: p._id }).lean()).toMatchObject({ state: "done" });
  });

  it("a voicemail gets the campaign's message the first time, later tries hang up; Hang up campaigns hang up", async () => {
    const { campaign, start, people } = await setup("voicemail@example.com");
    const [p, q] = await people("V", ["+12125550601", "+12125550602"]);
    const c = await campaign({ audience: { list: "V", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [], attempts: 3, retryHours: 4, voicemail: "leave_message", voicemailText: "Hi {first_name}, it's {agent}. We'll try you again soon." });
    await start(c);
    let now = new Date("2037-12-08T15:00:00Z");
    runner.now = () => now;
    runner.dialer = { place: async () => undefined };
    await runner.tick(now);
    const first = await calls.findOne({ contactId: p._id, attempt: 1 }).lean();
    expect((await voice.runtimeConfig(first!._id as Types.ObjectId)).voicemail).toEqual({ action: "leave_message", text: expect.stringMatching(/^Hi V, it's .+\. We'll try you again soon\.$/) });
    await voice.applyEvents(first!._id as Types.ObjectId, { events: [{ type: "ended", outcome: "voicemail", summary: "Message left.", endReason: "voicemail", durationSec: 20, messageLeft: true }] });
    now = new Date(now.getTime() + 4 * 3_600_000);
    await runner.tick(now);
    const second = await calls.findOne({ contactId: p._id, attempt: 2 }).lean();
    expect((await voice.runtimeConfig(second!._id as Types.ObjectId)).voicemail).toEqual({ action: "hang_up", text: "" });

    // Hang up, if the campaign says so (the other person, in a second campaign set that way).
    const quiet = await campaign({ audience: { list: "V", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [], voicemail: "hang_up" });
    await start(quiet);
    await runner.tick(now);
    const other = await calls.findOne({ contactId: q._id, campaignId: new Types.ObjectId(quiet.id) }).lean();
    expect((await voice.runtimeConfig(other!._id as Types.ObjectId)).voicemail).toEqual({ action: "hang_up", text: "" });
  });
});

describe("when a field changes", () => {
  it("calls people whose field CHANGES to the value after the start, not those who already had it", async () => {
    const { w, campaign, start } = await setup("change@example.com");
    const make = async (name: string, phone: string, tier: string) => (await w.agent.post(`${w.ws}/contacts`).send({ name, phone, groups: ["C"], fields: { tier } }).expect(201)).body as { id: string; version: number };
    await make("Already Gold", "+12125550701", "Gold");
    const silver = await make("Silver Sam", "+12125550702", "Silver");
    const c = await campaign({ mode: "always", trigger: { kind: "field_change", field: "tier", becomes: "gold" }, audience: { list: "C", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [] });
    await start(c);
    const rang: string[] = [];
    runner.dialer = { place: async (o) => void rang.push(o.to) };
    let now = new Date("2037-12-08T15:00:00Z");
    runner.now = () => now;
    await runner.tick(now);
    expect(rang).toEqual([]); // already Gold before the start: not a change

    // Sam goes Silver → Gold (by hand); someone new is added as Gold; an unrelated edit changes nothing.
    await w.agent.patch(`${w.ws}/contacts/${silver.id}`).send({ version: silver.version, fields: { tier: "Gold" } }).expect(200);
    await make("New Gold", "+12125550703", "Gold");
    const other = await make("Still Silver", "+12125550704", "Silver");
    await w.agent.patch(`${w.ws}/contacts/${other.id}`).send({ version: other.version, name: "Still Silver Renamed" }).expect(200);
    now = new Date(now.getTime() + 2 * 60_000);
    await runner.tick(now);
    expect(rang.sort()).toEqual(["+12125550702", "+12125550703"]);

    // Nothing new: nobody else.
    now = new Date(now.getTime() + 2 * 60_000);
    await runner.tick(now);
    expect(rang).toHaveLength(2);
    const log = await app.get(getModelToken("ContactChange")).find({ workspaceId: new Types.ObjectId(w.id) }).lean();
    expect(log.every((r: { field: string }) => r.field === "tier")).toBe(true);
  });

  it("logs nothing when no started campaign watches a field", async () => {
    const { w } = await setup("nolog@example.com");
    await w.agent.post(`${w.ws}/contacts`).send({ name: "A", phone: "+12125550801", groups: [], fields: { tier: "Gold" } }).expect(201);
    expect(await app.get(getModelToken("ContactChange")).countDocuments({ workspaceId: new Types.ObjectId(w.id) })).toBe(0);
  });
});

describe("live updates", () => {
  it("tells the workspace's open screens when a campaign call moves, and nobody else's", async () => {
    const { w, campaign, start, people } = await setup("live@example.com");
    const other = await withWorkspace(app, "live-other@example.com");
    const seen: LiveEvent[] = [];
    const elsewhere: LiveEvent[] = [];
    const live = app.get(LiveEvents);
    const subs = [live.stream(w.id).subscribe((e) => seen.push(e)), live.stream(other.id).subscribe((e) => elsewhere.push(e))];
    const [p] = await people("L", ["+12125550901"]);
    const c = await campaign({ audience: { list: "L", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [] });
    await start(c);
    const now = new Date("2037-12-08T15:00:00Z");
    runner.now = () => now;
    runner.dialer = { place: async () => undefined };
    await runner.tick(now);
    const call = await calls.findOne({ contactId: p._id }).lean();
    await ended(call!._id, "caller_hung_up", "done");
    subs.forEach((x) => x.unsubscribe());
    expect(seen).toEqual(expect.arrayContaining([{ type: "campaign", id: c.id }, { type: "call", id: String(call!._id) }]));
    expect(elsewhere).toEqual([]);
  });

  it("streams them over Server-Sent Events to a signed-in member only", async () => {
    const { id } = await withWorkspace(app, "sse@example.com");
    const login = await request(app.getHttpServer()).post("/auth/verify").send({ email: "sse@example.com", code: DEV_CODE }).expect(200);
    const cookie = (login.headers["set-cookie"] as unknown as string[]).map((c) => c.split(";")[0]).join("; ");
    const server = http.createServer(app.getHttpAdapter().getInstance());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      const anonymous = await new Promise<number>((resolve) => http.get({ port, path: `/w/${id}/events` }, (res) => (resolve(res.statusCode ?? 0), res.destroy())));
      expect(anonymous).toBe(401);
      const text = await new Promise<string>((resolve, reject) => {
        const req = http.get({ port, path: `/w/${id}/events`, headers: { cookie } }, (res) => {
          expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
          let got = "";
          res.on("data", (chunk) => {
            got += String(chunk);
            if (got.includes("campaign")) {
              req.destroy();
              resolve(got);
            }
          });
          setTimeout(() => app.get(LiveEvents).emit(id, { type: "campaign", id: "abc" }), 50);
        });
        req.on("error", (err) => (String(err).includes("socket hang up") ? undefined : reject(err)));
      });
      expect(text).toContain("event: change");
      expect(text).toContain('data: {"type":"campaign","id":"abc"}');
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});

describe("from another app (a GHL workflow step calls the campaign's link)", () => {
  async function linkCampaign(email: string) {
    const ctx = await setup(email);
    const c = await ctx.campaign({ mode: "always", trigger: { kind: "webhook" }, audience: { list: "From GHL", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [] });
    const { url } = (await ctx.w.agent.get(`${ctx.w.ws}/campaigns/${c.id}/link`).expect(200)).body as { url: string };
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    const hit = (body: unknown, query = "") => request(app.getHttpServer()).post(`${path}${query}`).send(body as object);
    return { ...ctx, c, url, path, hit };
  }
  const ghlBody = (over: Record<string, unknown> = {}) => ({ contact_id: "ghl1", first_name: "Sam", last_name: "Lee", full_name: "Sam Lee", email: "sam@example.com", phone: "+12125551001", tags: "lead", workflow: { id: "wf", name: "New lead" }, customData: { purpose: "New lead from the website", delay: "5m", km: "12000" }, ...over });

  it("queues the lead (contact made, fields filled, list joined), with the delay and purpose; repeats aren't queued twice", async () => {
    const { w, c, url, hit, start } = await linkCampaign("link1@example.com");
    expect(url).toMatch(/^http:\/\/localhost:3200\/api\/v1\/hooks\/campaigns\/[A-Za-z0-9_-]{32}$/);
    expect((await hit(ghlBody()).expect(409)).body.error.message).toMatch(/hasn't been started/);
    await start((await w.agent.get(`${w.ws}/campaigns/${c.id}`)).body);

    const t0 = Date.now();
    const res = (await hit(ghlBody()).expect(202)).body;
    expect(res).toMatchObject({ status: "queued", paused: false });
    expect(new Date(res.callAfter).getTime() - t0).toBeGreaterThanOrEqual(5 * 60_000 - 1000);
    const person = await contacts.findById(res.contactId).lean();
    expect(person).toMatchObject({ name: "Sam Lee", email: "sam@example.com", phoneE164: "+12125551001", groups: ["From GHL"], fields: { km: 12000 } });
    expect(await enrollments.findById(res.enrollmentId).lean()).toMatchObject({ source: "link", purpose: "New lead from the website", state: "waiting" });

    // The same lead again (GHL retried, or the workflow fired twice): no second call.
    expect((await hit(ghlBody()).expect(202)).body).toMatchObject({ status: "already_queued", enrollmentId: res.enrollmentId });
    expect(await enrollments.countDocuments({ campaignId: new Types.ObjectId(c.id) })).toBe(1);
  });

  it("says what's wrong with a bad request, skips the do-not-call list, refuses an unknown or renewed link", async () => {
    const { w, c, hit, start, path } = await linkCampaign("link2@example.com");
    await start((await w.agent.get(`${w.ws}/campaigns/${c.id}`)).body);
    expect((await hit({ full_name: "No Number" }).expect(422)).body.error.message).toMatch(/phone number to call/);
    expect((await hit({ phone: "12345" }).expect(422)).body.error.message).toMatch(/isn't a phone number that can be called/);
    await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "settings.doNotCall": ["+12125551002"] } });
    expect((await hit({ phone: "+12125551002" }).expect(202)).body).toMatchObject({ status: "skipped", reason: "do_not_call" });
    // Query-string style works too (a GHL step can put values in the URL).
    expect((await hit({ phone: "+12125551003" }, "?delay=2h&purpose=1-week%20check-in").expect(202)).body.status).toBe("queued");
    expect(await enrollments.findOne({ purpose: "1-week check-in" }).lean()).toBeTruthy();

    await request(app.getHttpServer()).post("/hooks/campaigns/not-a-real-token-at-all-xyz").send({ phone: "+12125551004" }).expect(404);
    await w.agent.post(`${w.ws}/campaigns/${c.id}/link/new`).expect(201);
    await request(app.getHttpServer()).post(path).send({ phone: "+12125551004" }).expect(404);
  });

  it("the call knows why it's made and what was said before", async () => {
    const { w, c, hit, start } = await linkCampaign("link3@example.com");
    await start((await w.agent.get(`${w.ws}/campaigns/${c.id}`)).body);
    const first = (await hit(ghlBody({ phone: "+12125551010", customData: { purpose: "New lead from the website" } })).expect(202)).body;
    let now = new Date("2037-12-08T15:00:00Z");
    runner.now = () => now;
    runner.dialer = { place: async () => undefined };
    await enrollments.updateOne({ _id: new Types.ObjectId(first.enrollmentId) }, { $set: { nextAttemptAt: now } });
    await runner.tick(now);
    const call1 = await calls.findOne({ contactId: new Types.ObjectId(first.contactId) }).lean();
    const h1 = (await voice.runtimeConfig(call1!._id as Types.ObjectId)).history;
    expect(h1).toEqual({ callNumber: 1, lastCall: null, calls: [], known: [], purpose: "New lead from the website" });
    await ended(call1!._id, "caller_hung_up", "not_now", { km_now: "15000", callback_time: "after payday" });
    await calls.updateOne({ _id: call1!._id }, { $set: { summary: "Sam is happy with the car; call back after payday." } });

    // A week later GHL's next step calls the link again.
    await enrollments.collection.updateMany({ contactId: new Types.ObjectId(first.contactId) }, { $set: { createdAt: new Date(Date.now() - 3_600_000) } });
    const second = (await hit(ghlBody({ phone: "+12125551010", customData: { purpose: "1-week check-in" } })).expect(202)).body;
    expect(second.status).toBe("queued");
    now = new Date(now.getTime() + 7 * 86_400_000 + 3_600_000); // a week and an hour: the weekly cap allows it
    runner.now = () => now;
    await enrollments.updateOne({ _id: new Types.ObjectId(second.enrollmentId) }, { $set: { nextAttemptAt: now } });
    await runner.tick(now);
    const call2 = await calls.findOne({ contactId: new Types.ObjectId(first.contactId), _id: { $ne: call1!._id } }).lean();
    const h2 = (await voice.runtimeConfig(call2!._id as Types.ObjectId)).history!;
    expect(h2).toMatchObject({ callNumber: 2, lastCall: "7 days ago", purpose: "1-week check-in" });
    expect(h2.calls).toEqual([{ when: expect.any(String), outcome: "not_now", summary: "Sam is happy with the car; call back after payday." }]);
    expect(h2.known.map((k) => k.value).sort()).toEqual(["15000", "after payday"]);

    // Another campaign's call is about something else: they've spoken, but those answers aren't this call's.
    await calls.updateOne({ _id: call1!._id }, { $set: { campaignId: new Types.ObjectId() } });
    const h3 = (await voice.runtimeConfig(call2!._id as Types.ObjectId)).history!;
    expect(h3).toMatchObject({ callNumber: 2, known: [], purpose: "1-week check-in" });
    expect(h3.calls).toEqual([{ when: expect.any(String), outcome: "not_now", summary: "Sam is happy with the car; call back after payday.", other: true }]);

    // Another agent's call isn't this agent's to know about: agents here can speak for different companies.
    const otherAgent = new Types.ObjectId();
    for (const campaignId of [new Types.ObjectId(), null]) {
      await calls.updateOne({ _id: call1!._id }, { $set: { campaignId, agentId: otherAgent } });
      const h4 = (await voice.runtimeConfig(call2!._id as Types.ObjectId)).history!;
      expect(h4).toMatchObject({ callNumber: 1, lastCall: null, calls: [], known: [], purpose: "1-week check-in" });
    }
    // In the same campaign it is: the owner handed the follow-up to a second agent.
    await calls.updateOne({ _id: call1!._id }, { $set: { campaignId: call2!.campaignId } });
    expect((await voice.runtimeConfig(call2!._id as Types.ObjectId)).history).toMatchObject({ callNumber: 2, known: h2.known, calls: h2.calls });
    // A call with no campaign (they ring in) knows the agent's own calls only.
    await calls.updateOne({ _id: call2!._id }, { $set: { campaignId: null } });
    expect((await voice.runtimeConfig(call2!._id as Types.ObjectId)).history!.calls).toEqual([]);
    await calls.updateOne({ _id: call1!._id }, { $set: { agentId: call2!.agentId } });
    expect((await voice.runtimeConfig(call2!._id as Types.ObjectId)).history).toMatchObject({ callNumber: 2, known: h2.known });
  });
});

describe("who to call is checked again before each dial", () => {
  it("someone who stops matching the conditions, or leaves the list, isn't called", async () => {
    const { campaign, start, people } = await setup("recheck@example.com");
    const [gold, leaver, stays] = await people("Q", ["+12125551201", "+12125551202", "+12125551203"]);
    await contacts.updateMany({ _id: { $in: [gold._id, leaver._id, stays._id] } }, { $set: { "fields.tier": "Gold" } });
    const c = await campaign({ audience: { list: "Q", filter: { match: "all", rules: [{ field: "tier", op: "is", value: "Gold" }] } }, days: [1, 2, 3, 4, 5], followUps: [], writeBacks: [] });
    await start(c);
    const rang: string[] = [];
    runner.dialer = { place: async (o) => void rang.push(o.to) };
    await runner.tick(new Date("2037-12-08T05:00:00Z")); // midnight in New York: enrolled, nobody rung
    await contacts.updateOne({ _id: gold._id }, { $set: { "fields.tier": "Silver" } });
    await contacts.updateOne({ _id: leaver._id }, { $set: { groups: [] } });
    const now = new Date("2037-12-08T15:00:00Z");
    runner.now = () => now;
    await runner.tick(now);
    expect(rang).toEqual(["+12125551203"]);
    expect(await enrollments.findOne({ contactId: gold._id }).lean()).toMatchObject({ state: "skipped", result: "no_longer_matches" });
    expect(await enrollments.findOne({ contactId: leaver._id }).lean()).toMatchObject({ state: "skipped", result: "no_longer_matches" });
  });
});

describe("campaign calling windows", () => {
  it("rings due Australian and US contacts from a Call any time trigger on a Sunday", async () => {
    const { w, campaign, start } = await setup("anytime@example.com");
    const c = await campaign({ mode: "always", trigger: { kind: "webhook" }, anyTime: true, days: [], followUps: [], writeBacks: [] });
    await start(c);
    const url = (await w.agent.get(`${w.ws}/campaigns/${c.id}/link`)).body.url as string;
    const token = new URL(url).pathname.split("/").at(-1)!;
    const triggers = app.get(CampaignTriggers);
    const now = new Date("2037-12-06T06:00:00Z"); // Sunday 5 pm Sydney, 1 am New York.
    runner.now = () => now;
    const au = "+61412345678";
    const us = "+12125551301";
    await triggers.receive(token, {}, { phone: au }, now);
    await triggers.receive(token, { delay: "5m" }, { phone: us }, now);
    const rang: string[] = [];
    runner.dialer = { place: async (o) => void ([au, us].includes(o.to) && rang.push(o.to)) };
    await runner.tick(now);
    expect(rang).toEqual([au]);
    const progress = (await w.agent.get(`${w.ws}/campaigns/${c.id}/progress`).expect(200)).body;
    expect(progress.upNext).toEqual([expect.objectContaining({ zone: "America/New_York", reason: "delay", at: "2037-12-06T06:05:00.000Z" })]);
    await ended((await calls.findOne({ campaignId: new Types.ObjectId(c.id), toNumber: au }).lean())!._id, "caller_hung_up", "done");
    await runner.tick(new Date("2037-12-06T06:05:00Z"));
    expect(rang).toEqual([au, us]);
    await ended((await calls.findOne({ campaignId: new Types.ObjectId(c.id), toNumber: us }).lean())!._id, "caller_hung_up", "done");
  });

  it("waits for a configured Sunday window for an Australian mobile in the workspace time zone", async () => {
    const { w, campaign, start, people } = await setup("ownhours@example.com");
    await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "settings.timezone": "Australia/Sydney" } });
    const mobile = "+61423456789";
    await people("B", [mobile]);
    const c = await campaign({ audience: { list: "B", filter: { match: "all", rules: [] } }, contactTimezone: true, days: [0], startHour: 9, endHour: 10, followUps: [], writeBacks: [] });
    await start(c);
    const rang: string[] = [];
    runner.dialer = { place: async (o) => void (o.to === mobile && rang.push(o.to)) };
    await runner.tick(new Date("2037-12-05T21:55:00Z")); // Sunday 8:55 am Sydney
    expect(rang).toEqual([]);
    const progress = (await w.agent.get(`${w.ws}/campaigns/${c.id}/progress`).expect(200)).body;
    expect(progress.upNext[0]).toMatchObject({ zone: "Australia/Sydney", reason: "campaign_hours", at: "2037-12-05T22:00:00.000Z" });
    await runner.tick(new Date("2037-12-05T22:00:00Z"));
    expect(rang).toEqual([mobile]);
    await ended((await calls.findOne({ campaignId: new Types.ObjectId(c.id), toNumber: mobile }).lean())!._id, "caller_hung_up", "done");
  });

  it("shows when people are really rung: a start past that day's hours waits for the next day and hour that fit (2026-12-21)", async () => {
    const { w, campaign, start, people } = await setup("realtime@example.com");
    await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "settings.timezone": "Asia/Karachi" } });
    const sydney = "+61292000000";
    await people("R", [sydney]);
    // Monday 10 am in Karachi = 4 pm in Sydney (summer time), after Monday's 10 to 1 there.
    const c = await campaign({ audience: { list: "R", filter: { match: "all", rules: [] } }, contactTimezone: true, days: [1], startHour: 10, endHour: 13, startAt: "2037-12-07T05:00:00.000Z", followUps: [], writeBacks: [] });
    await start(c);
    runner.dialer = { place: async () => undefined };
    await runner.tick(new Date("2037-12-06T00:00:00Z"));
    const progress = (await w.agent.get(`${w.ws}/campaigns/${c.id}/progress`).expect(200)).body;
    expect(progress.upNext[0]).toMatchObject({ zone: "Australia/Sydney", reason: "campaign_hours", at: "2037-12-13T23:00:00.000Z" }); // Monday 14th, 10 am Sydney
    expect(progress).toMatchObject({ nextAt: "2037-12-13T23:00:00.000Z", nextZone: "Australia/Sydney" });
    // Paused and moved to midnight Monday Brisbane time: the person lined up moves too, and is rung 10 am Monday in Sydney.
    const running = (await w.agent.get(`${w.ws}/campaigns/${c.id}`).expect(200)).body;
    const paused = (await w.agent.post(`${w.ws}/campaigns/${c.id}/pause`).send({ version: running.version }).expect(201)).body;
    await w.agent.patch(`${w.ws}/campaigns/${c.id}`).send({ version: paused.version, startAt: "2037-12-06T14:00:00.000Z" }).expect(200);
    expect(await enrollments.findOne({ campaignId: new Types.ObjectId(c.id) }).lean()).toMatchObject({ waitReason: "start_time", nextAttemptAt: new Date("2037-12-06T14:00:00.000Z") });
    const moved = (await w.agent.get(`${w.ws}/campaigns/${c.id}/progress`).expect(200)).body;
    expect(moved.upNext[0]).toMatchObject({ reason: "campaign_hours", at: "2037-12-06T23:00:00.000Z" });
  });

  it("rechecks contacts held under the previous country hours while preserving trigger delays", async () => {
    const { w, campaign, start } = await setup("legacy-hours@example.com");
    const c = await campaign({ mode: "always", trigger: { kind: "webhook" }, anyTime: true, followUps: [], writeBacks: [] });
    const running = await start(c);
    const url = (await w.agent.get(`${w.ws}/campaigns/${c.id}/link`)).body.url as string;
    const token = new URL(url).pathname.split("/").at(-1)!;
    const triggers = app.get(CampaignTriggers);
    const now = new Date("2037-12-06T06:00:00Z");
    const nextDay = new Date("2037-12-07T06:00:00Z");
    const queued = await triggers.receive(token, {}, { phone: "+61434567890" }, now);
    const delayed = await triggers.receive(token, { delay: "24h" }, { phone: "+61412345679" }, now);
    await enrollments.updateOne({ _id: queued.enrollmentId }, { $set: { waitReason: "legal_hours", nextAttemptAt: nextDay } });

    await runner["recheckOldWaits"](now);
    expect(await enrollments.findById(queued.enrollmentId).lean()).toMatchObject({ waitReason: "", nextAttemptAt: now });
    expect(await enrollments.findById(delayed.enrollmentId).lean()).toMatchObject({ waitReason: "delay", nextAttemptAt: nextDay });
    await w.agent.post(`${w.ws}/campaigns/${c.id}/pause`).send({ version: running.version }).expect(201);
  });
});

describe("hours changed while paused", () => {
  it("someone waiting for the campaign's hours is checked again on resume", async () => {
    const { w, campaign, start, people } = await setup("resume-hours@example.com");
    await people("R2", ["+923001234569"]);
    const c = await campaign({ audience: { list: "R2", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, followUps: [], writeBacks: [] });
    await start(c);
    const rang: string[] = [];
    runner.dialer = { place: async (o) => void rang.push(o.to) };
    const at3am = new Date("2037-12-07T22:00:00Z");
    runner.now = () => at3am;
    await runner.tick(at3am);
    expect(rang).toEqual([]);
    let doc = (await w.agent.post(`${w.ws}/campaigns/${c.id}/pause`).send({ version: (await w.agent.get(`${w.ws}/campaigns/${c.id}`)).body.version }).expect(201)).body;
    doc = (await w.agent.patch(`${w.ws}/campaigns/${c.id}`).send({ version: doc.version, anyTime: true }).expect(200)).body;
    await w.agent.post(`${w.ws}/campaigns/${c.id}/start`).send({ version: doc.version }).expect(201);
    await runner.tick(at3am);
    expect(rang).toEqual(["+923001234569"]);
  });
});

describe("the weekly limit: across campaigns, but not for links; Call now; changing it", () => {
  it("a person spoken to by another campaign this week waits in a list campaign, is called from a link, and Call now rings them", async () => {
    const { w, campaign, start, people } = await setup("weekly@example.com");
    const [p] = await people("W", ["+923001234570"]);
    const now = new Date("2037-12-08T10:00:00Z");
    runner.now = () => now;
    // Answered yesterday by some other campaign.
    await calls.create({ workspaceId: new Types.ObjectId(w.id), agentId: new Types.ObjectId(), contactId: p._id, direction: "outbound", startedAt: new Date(now.getTime() - 86_400_000), live: false, test: false, endReason: "caller_hung_up", outcome: "done", campaignId: new Types.ObjectId() });
    const rang: string[] = [];
    // Other tests' campaigns are still running in this database: count only this person's calls.
    runner.dialer = { place: async (o) => void (o.to === "+923001234570" && rang.push(o.to)) };

    const list = await campaign({ audience: { list: "W", filter: { match: "all", rules: [] } }, anyTime: true, maxPerWeek: 1, followUps: [], writeBacks: [] });
    await start(list);
    await runner.tick(now);
    expect(rang).toEqual([]);
    let progress = (await w.agent.get(`${w.ws}/campaigns/${list.id}/progress`)).body;
    expect(progress.upNext[0]).toMatchObject({ reason: "weekly_cap" });

    // Raising the limit (paused to edit: a running campaign can't be changed, owner 2026-12-18) takes effect on resume.
    const fresh = (await w.agent.get(`${w.ws}/campaigns/${list.id}`)).body;
    await w.agent.patch(`${w.ws}/campaigns/${list.id}`).send({ version: fresh.version, maxPerWeek: 2 }).expect(409);
    const paused = (await w.agent.post(`${w.ws}/campaigns/${list.id}/pause`).send({ version: fresh.version }).expect(201)).body;
    const raised = (await w.agent.patch(`${w.ws}/campaigns/${list.id}`).send({ version: paused.version, maxPerWeek: 2 }).expect(200)).body;
    await w.agent.post(`${w.ws}/campaigns/${list.id}/start`).send({ version: raised.version }).expect(201);
    await runner.tick(now);
    expect(rang).toEqual(["+923001234570"]);
    await ended((await calls.findOne({ campaignId: new Types.ObjectId(list.id) }).lean())!._id, "caller_hung_up", "done");

    // A link campaign: the sender decides the timing, so the limit doesn't hold them.
    const link = await campaign({ mode: "always", trigger: { kind: "webhook" }, anyTime: true, maxPerWeek: 1, followUps: [], writeBacks: [] });
    await start(link);
    const url = (await w.agent.get(`${w.ws}/campaigns/${link.id}/link`)).body.url as string;
    await request(app.getHttpServer()).post(new URL(url).pathname.replace(/^\/api\/v1/, "")).send({ phone: "+923001234570" }).expect(202);
    await runner.tick(now);
    expect(rang).toEqual(["+923001234570", "+923001234570"]);
    await ended((await calls.findOne({ campaignId: new Types.ObjectId(link.id) }).lean())!._id, "caller_hung_up", "done");

    // A third campaign with set hours that are shut now: Call now rings them anyway, once.
    const shut = await campaign({ audience: { list: "W", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], startHour: 19, endHour: 20, maxPerWeek: 1, followUps: [], writeBacks: [] });
    await start(shut);
    await runner.tick(now);
    progress = (await w.agent.get(`${w.ws}/campaigns/${shut.id}/progress`)).body;
    expect(rang).toHaveLength(2);
    await w.agent.post(`${w.ws}/campaigns/${shut.id}/people/${progress.upNext[0].id}/call-now`).expect(201);
    await runner.tick(now);
    expect(rang).toHaveLength(3);
    expect(await enrollments.findOne({ campaignId: new Types.ObjectId(shut.id) }).lean()).toMatchObject({ state: "calling", callNow: false });
  });
});

describe("edits to a live agent", () => {
  it("are flagged until published; the new voice reaches campaign calls only once published", async () => {
    const { w, flow } = await setup("publish-changes@example.com");
    const get = async () => (await w.agent.get(`${w.ws}/agents`)).body.find((f: { id: string }) => f.id === flow.id);
    let a = await get();
    expect(a).toMatchObject({ status: "live", unpublishedChanges: false });
    a = (await w.agent.patch(`${w.ws}/agents/${flow.id}`).send({ version: a.version, draft: { agent: { ...a.agent, voiceId: "el_mark" } } }).expect(200)).body;
    expect(a.unpublishedChanges).toBe(true);
    const versions: Model<{ config: { agent: { voiceId: string } } }> = app.get(getModelToken("AgentVersion"));
    const live = async () => (await versions.findById((await agents.findById(flow.id).lean())!.publishedVersionId as Types.ObjectId).lean())!.config.agent.voiceId;
    expect(await live()).not.toBe("el_mark");
    a = (await w.agent.post(`${w.ws}/agents/${flow.id}/publish`).send({ version: a.version }).expect(201)).body;
    expect(a.unpublishedChanges).toBe(false);
    expect(await live()).toBe("el_mark");
  });
});

describe("call me back (owner 2026-12-01: Aadeel asked for a call back in an hour and nobody called)", () => {
  it("books one call at the time they asked for, past the campaign's hours and the weekly limit; no time = the retry gap", async () => {
    const { w, campaign, start, people } = await setup("callback@example.com");
    const [p, q] = await people("CB", ["+12125551401", "+12125551402"]); // New York
    const c = await campaign({ audience: { list: "CB", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, maxPerWeek: 1, retryHours: 4, followUps: [], writeBacks: [] });
    await start(c);
    const rang: string[] = [];
    runner.dialer = { place: async (o) => void (o.to.startsWith("+1212555140") && rang.push(o.to)) }; // other tests' campaigns ring too
    const zone = "America/New_York";
    const today = localTime(new Date(), zone);
    const daysToMonday = (8 - today.weekday) % 7 || 7;
    const day = (offset: number) => new Date(Date.UTC(today.year, today.month - 1, today.day + daysToMonday + offset)).toISOString().slice(0, 10);
    const monday10am = zonedInstant(`${day(0)}T10:00`, zone)!;
    runner.now = () => monday10am;
    await runner.tick(monday10am);
    expect(rang.sort()).toEqual(["+12125551401", "+12125551402"]);

    const callOf = async (contactId: unknown) => (await calls.findOne({ contactId }).lean()) as { _id: Types.ObjectId };
    // Asked for 9:30 pm on Tuesday, outside both the campaign's hours and the previous country limit.
    const tuesday930pm = zonedInstant(`${day(1)}T21:30`, zone)!;
    await voice.applyEvents((await callOf(p._id))._id, { events: [{ type: "ended", outcome: "call_back_later", summary: "Busy.", endReason: "caller_hung_up", durationSec: 30, callBack: { at: `${day(1)} 21:30` } }] });
    // Said "call me later" and hung up before giving a time.
    await voice.applyEvents((await callOf(q._id))._id, { events: [{ type: "ended", outcome: "call_back_later", summary: "Busy.", endReason: "caller_hung_up", durationSec: 30 }] });

    expect(await calls.findOne({ contactId: p._id }).lean()).toMatchObject({
      callBackAt: tuesday930pm,
      transcript: expect.arrayContaining([expect.objectContaining({ text: expect.stringMatching(/^Asked to be called back: Tue .*9:30 pm their time$/) })]),
    });
    const back = await enrollments.find({ campaignId: new Types.ObjectId(c.id), round: /^callback:/ }).lean();
    expect(back).toHaveLength(2);
    const pBack = back.find((e) => String(e.contactId) === String(p._id))!;
    const qBack = back.find((e) => String(e.contactId) === String(q._id))!;
    expect(pBack).toMatchObject({ callNow: true, waitReason: "call_back", source: "call_back" });
    expect(pBack.nextAttemptAt).toEqual(tuesday930pm);
    expect(qBack.callNow).toBe(false);
    expect(qBack.nextAttemptAt).toEqual(zonedInstant(`${day(0)}T14:00`, zone));

    rang.length = 0;
    runner.now = () => tuesday930pm;
    await runner.tick(tuesday930pm);
    expect(rang).toEqual(["+12125551401"]);
  });

  it("a call-back missed by more than an hour (campaign paused) waits for the campaign's hours instead of ringing late at night", async () => {
    const { campaign, start, people } = await setup("callback-late@example.com");
    const [p] = await people("CL", ["+12125551411"]); // New York
    const c = await campaign({ audience: { list: "CL", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, maxPerWeek: 1, retryHours: 4, followUps: [], writeBacks: [] });
    await start(c);
    const rang: string[] = [];
    runner.dialer = { place: async (o) => void (o.to === "+12125551411" && rang.push(o.to)) };
    const zone = "America/New_York";
    const today = localTime(new Date(), zone);
    const daysToMonday = (8 - today.weekday) % 7 || 7;
    const day = (offset: number) => new Date(Date.UTC(today.year, today.month - 1, today.day + daysToMonday + offset)).toISOString().slice(0, 10);
    const monday4pm = zonedInstant(`${day(0)}T16:00`, zone)!;
    runner.now = () => monday4pm;
    await runner.tick(monday4pm);
    expect(rang).toEqual(["+12125551411"]);
    const call = (await calls.findOne({ contactId: p._id }).lean()) as { _id: Types.ObjectId };
    // "Call me back in an hour" at 4 pm: due 5 pm. Nothing ticks this campaign until 11 pm (paused, resumed late).
    await voice.applyEvents(call._id, { events: [{ type: "ended", outcome: "call_back_later", summary: "Busy.", endReason: "caller_hung_up", durationSec: 30, callBack: { at: `${day(0)} 17:00` } }] });
    rang.length = 0;
    const monday11pm = zonedInstant(`${day(0)}T23:00`, zone)!;
    runner.now = () => monday11pm;
    await runner.tick(monday11pm);
    expect(rang).toEqual([]);
    const back = await enrollments.findOne({ campaignId: new Types.ObjectId(c.id), round: /^callback:/ }).lean();
    expect(back).toMatchObject({ state: "waiting", waitReason: "campaign_hours" });
    expect(back!.nextAttemptAt).toEqual(zonedInstant(`${day(1)}T09:00`, zone));
    // The API restarts at 11:30 pm (waits are re-checked at start-up): still no call at night (review 2026-12-02).
    const monday1130pm = zonedInstant(`${day(0)}T23:30`, zone)!;
    await (runner as unknown as { recheckOldWaits(now: Date): Promise<void> }).recheckOldWaits(monday1130pm);
    runner.now = () => monday1130pm;
    await runner.tick(monday1130pm);
    expect(rang).toEqual([]);
    const tuesday9am = zonedInstant(`${day(1)}T09:00`, zone)!;
    runner.now = () => tuesday9am;
    await runner.tick(tuesday9am);
    expect(rang).toEqual(["+12125551411"]);
  });
});

describe("each person's own clock (owner 2026-12-04)", () => {
  it("rings by their time zone, else their number, else the campaign's zone for unknown people (US Central), or skips them", async () => {
    await campaigns.updateMany({ status: "running" }, { $set: { status: "paused" } }); // earlier tests' people are due by these dates
    const { w, campaign, start } = await setup("clock@example.com");
    const ws = new Types.ObjectId(w.id);
    // Australian mobiles carry no state: before, they fell back to the workspace's zone.
    const [sydney, unknown, danish] = await contacts.insertMany([
      { workspaceId: ws, name: "Sydney", phone: "+61412555201", phoneE164: "+61412555201", groups: ["Clock"], fields: {}, timezone: "Australia/Sydney" },
      { workspaceId: ws, name: "Unknown", phone: "+61412555202", phoneE164: "+61412555202", groups: ["Clock"], fields: {} },
      { workspaceId: ws, name: "Danish", phone: "+4532125550", phoneE164: "+4532125550", groups: ["Clock"], fields: {} },
    ]);
    const c = await campaign({ audience: { list: "Clock", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, contactTimezone: true, attempts: 1, unknownZone: "us/central" });
    const shown = (await w.agent.get(`${w.ws}/campaigns/${c.id}`).expect(200)).body;
    expect(shown.unknownZone).toBe("America/Chicago"); // stored in its current spelling
    expect(shown.zones).toEqual({ contact: 1, number: 1, unknown: 1, skip: false, counted: 3 });
    await w.agent.patch(`${w.ws}/campaigns/${c.id}`).send({ version: shown.version, unknownZone: "EST" }).expect(422);
    await start(c);

    const rang: string[] = [];
    runner.dialer = { place: async (o) => void rang.push(o.to) };
    // Tue 8 Dec, 00:00 UTC = 11 am in Sydney, 1 am in Copenhagen, 6 pm Monday in Chicago.
    await runner.tick(new Date("2037-12-08T00:00:00Z"));
    expect(rang).toEqual([sydney.phoneE164]);
    // 09:00 UTC = 10 am in Copenhagen, 3 am in Chicago.
    await runner.tick(new Date("2037-12-08T09:00:00Z"));
    expect(rang).toEqual([sydney.phoneE164, danish.phoneE164]);
    // 16:00 UTC = 10 am in Chicago: the Australian mobile with no time zone, on US Central hours.
    await runner.tick(new Date("2037-12-08T16:00:00Z"));
    expect(rang).toEqual([sydney.phoneE164, danish.phoneE164, unknown.phoneE164]);

    // "Skip" instead: someone whose clock can't be told isn't rung at all.
    const other = await campaign({ audience: { list: "Clock", filter: { match: "all", rules: [] } }, days: [1, 2, 3, 4, 5], startHour: 8, endHour: 21, contactTimezone: true, attempts: 1, unknownZone: "skip", maxPerWeek: 7 });
    expect((await w.agent.get(`${w.ws}/campaigns/${other.id}`)).body.zones).toMatchObject({ unknown: 1, skip: true });
    await calls.updateMany({ workspaceId: ws }, { $set: { live: false } });
    await start(other);
    await runner.tick(new Date("2037-12-09T16:00:00Z"));
    expect(await enrollments.findOne({ campaignId: new Types.ObjectId(other.id), contactId: unknown._id }).lean()).toMatchObject({ state: "skipped", result: "no_time_zone" });
  });
});

