// The Minti subscription (owner 2026-12-02): Stripe is faked at the client (no network), but its
// webhook signatures are the real SDK's. Real app, real database, real gates.

import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { Types, type Model } from "mongoose";
import Stripe from "stripe";
import request from "supertest";
import { Mailer } from "../src/modules/auth/mailer";
import { BillingService } from "../src/modules/billing/billing.service";
import { MinutesAlerts } from "../src/modules/billing/minutes-alerts";
import { startApp, withWorkspace } from "./helpers";

const WHSEC = "whsec_minti_test_secret";
let app: INestApplication;
let stop: () => Promise<void>;
let billing: BillingService;
let workspaces: Model<Record<string, unknown>>, calls: Model<Record<string, unknown>>;
const real = new Stripe("sk_test_not_a_real_key");
const made: { sessions: Record<string, unknown>[]; customers: number; open: string[]; expired: string[]; products: number } = { sessions: [], customers: 0, open: [], expired: [], products: 0 };
const subs = new Map<string, unknown>();
/** Customers with a card on file, ones whose card is refused, and the off-session charges made. */
const cards = new Set<string>();
const declined = new Set<string>();
const charges: Record<string, unknown>[] = [];
/** Runs while a card is being charged (the payment has started, the minutes aren't in yet). */
let whileCharging: (() => Promise<void>) | null = null;
const now = Math.floor(Date.now() / 1000);

const fakeStripe = {
  webhooks: real.webhooks,
  prices: { list: async () => ({ data: [{ id: "price_plan", lookup_key: "lisna_monthly" }, { id: "price_extra", lookup_key: "lisna_extra_number" }] }) },
  customers: { create: async (o: { metadata: { workspaceId: string } }) => (made.customers++, { id: `cus_${o.metadata.workspaceId}` }), retrieve: async (id: string) => ({ id, invoice_settings: { default_payment_method: null } }) },
  checkout: {
    sessions: {
      create: async (o: Record<string, unknown>) => {
        made.sessions.push(o);
        if (o.mode === "payment") return { id: `cs_min_${made.sessions.length}`, url: `https://checkout.stripe.test/cs_min_${made.sessions.length}` };
        return { id: "cs_test_1", url: "https://checkout.stripe.test/cs_test_1" };
      },
      retrieve: async (id: string) => {
        if (id.startsWith("cs_min_")) {
          const o = made.sessions[Number(id.slice(7)) - 1] as { client_reference_id: string; metadata: Record<string, string> };
          return { id, mode: "payment", payment_status: "paid", client_reference_id: o.client_reference_id, metadata: o.metadata, payment_intent: `pi_${id}` };
        }
        return { id, client_reference_id: made.sessions.at(-1)?.client_reference_id, subscription: "sub_1" };
      },
      list: async () => ({ data: made.open.map((id) => ({ id })) }),
      expire: async (id: string) => void (made.expired.push(id), (made.open = made.open.filter((x) => x !== id))),
    },
  },
  products: {
    search: async () => ({ data: made.products > 0 ? [{ id: "prod_minutes" }] : [] }),
    create: async () => (made.products++, { id: "prod_minutes" }),
  },
  paymentMethods: { list: async (o: { customer: string }) => ({ data: cards.has(o.customer) ? [{ id: `pm_${o.customer}` }] : [] }) },
  paymentIntents: {
    create: async (o: Record<string, unknown>, opts: { idempotencyKey: string }) => {
      charges.push({ ...o, key: opts.idempotencyKey });
      const during = whileCharging;
      whileCharging = null;
      await during?.();
      if (declined.has(o.customer as string)) throw Object.assign(new Error("Your card was declined."), { statusCode: 402, type: "StripeCardError" });
      return { id: `pi_auto_${charges.length}`, status: "succeeded" };
    },
  },
  subscriptions: { retrieve: async (id: string) => subs.get(id), list: async (o: { customer: string }) => ({ data: [...subs.values()].filter((x) => (x as { customer: string }).customer === o.customer) }) },
  billingPortal: {
    configurations: { list: async () => ({ data: [{ id: "bpc_forktime", metadata: {} }, { id: "bpc_minti", metadata: { app: "lisna" } }] }) },
    sessions: { create: async (o: { configuration: string }) => ({ url: `https://billing.stripe.test/${o.configuration}` }) },
  },
};

const subscription = (id: string, ws: string, status: string, o: { extra?: number; cancel?: boolean } = {}) => ({
  id,
  status,
  customer: `cus_${ws}`,
  currency: "aud",
  metadata: { workspaceId: ws },
  cancel_at_period_end: Boolean(o.cancel),
  cancel_at: null,
  items: { data: [{ price: { lookup_key: "lisna_monthly" }, quantity: 1, current_period_start: now - 86_400, current_period_end: now + 29 * 86_400 }, ...(o.extra ? [{ price: { lookup_key: "lisna_extra_number" }, quantity: o.extra, current_period_start: now - 86_400, current_period_end: now + 29 * 86_400 }] : [])] },
});

function signed(event: unknown) {
  const payload = JSON.stringify(event);
  return { payload, header: real.webhooks.generateTestHeaderString({ payload, secret: WHSEC }) };
}

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_fake";
  process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  process.env.AGENT_RUNTIME_KEY = "k".repeat(40);
  process.env.LIVEKIT_URL = "ws://127.0.0.1:9";
  process.env.LIVEKIT_API_KEY = "test-key";
  process.env.LIVEKIT_API_SECRET = "test-secret-test-secret-test-secret";
  process.env.MINTI_LINE = "+14375633151";
  process.env.MINTI_OUTBOUND_TRUNK = "ST_test";
  ({ app, stop } = await startApp());
  billing = app.get(BillingService);
  (billing as unknown as { client: unknown }).client = fakeStripe;
  workspaces = app.get(getModelToken("Workspace"));
  calls = app.get(getModelToken("Call"));
});
afterAll(async () => {
  await stop();
  for (const k of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "MINTI_LINE", "MINTI_OUTBOUND_TRUNK"]) delete process.env[k];
});

describe("subscriptions (owner 2026-12-02: one plan, 200 a month, 250 minutes)", () => {
  it("a new workspace is on the free plan: one agent, test calls and AI building up to an allowance, nothing live (owner 2026-12-03)", async () => {
    const { agent, ws, id } = await withWorkspace(app, "new-owner@example.com");
    const wsId = new Types.ObjectId(id);
    const info = (await agent.get(`${ws}/billing`).expect(200)).body;
    expect(info).toMatchObject({ required: true, active: false, stage: "free", status: "none", currency: "aud", free: { agents: 0, testSecondsUsed: 0, aiUsed: 0 }, canManage: true });
    // One agent; a second (or a copy) needs the plan.
    const made1 = (await agent.post(`${ws}/agents`).send({ name: "Front desk" }).expect(201)).body;
    for (const res of [await agent.post(`${ws}/agents`).send({ name: "Second" }), await agent.post(`${ws}/agents/${made1.id}/duplicate`)]) {
      expect([res.status, res.body.error?.code]).toEqual([402, "upgrade"]);
      expect(res.body.error.message).toMatch(/free plan has 1 agent/);
    }
    // It can't go live, call a phone, or start a campaign: the plan is needed.
    const live = await agent.post(`${ws}/agents/${made1.id}/publish`).send({ version: made1.version });
    expect([live.status, live.body.error?.code]).toEqual([402, "upgrade"]);
    expect(live.body.error.message).toMatch(/Going live needs the Minti plan/);
    expect((await agent.post(`${ws}/agents/${made1.id}/phone-call`).send({ to: "+61400000001" })).status).toBe(402);
    // AI building is counted (the builder's own errors after the count don't matter here); past 25 it's refused.
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.freeAi": 24 } });
    await agent.post(`${ws}/billing/ai-use`).expect(200);
    const ai = await agent.post(`${ws}/billing/ai-use`);
    expect([ai.status, ai.body.error?.code]).toEqual([402, "upgrade"]);
    expect(ai.body.error.message).toMatch(/25 AI builds/);
    // Browser test calls up to 30 minutes in all.
    await calls.create({ workspaceId: wsId, agentId: new Types.ObjectId(made1.id), direction: "outbound", live: false, test: true, startedAt: new Date(), durationSec: 30 * 60 });
    expect((await agent.get(`${ws}/billing`)).body.free.testSecondsUsed).toBe(30 * 60);
    const test = await agent.post(`${ws}/agents/${made1.id}/test-call`).send({});
    expect([test.status, test.body.error?.code]).toEqual([402, "upgrade"]);
    expect(test.body.error.message).toMatch(/30 minutes of test calls/);
    // A member can't pay: they ask the owners (once a day).
    expect((await agent.post(`${ws}/billing/ask-owners`).send({ what: "put Front desk live" }).expect(200)).body).toEqual({ asked: true });
    expect((await agent.post(`${ws}/billing/ask-owners`).send({}).expect(200)).body).toEqual({ asked: false });
  });

  it("Checkout comes back where they were: the agent they were putting live (owner 2026-12-03)", async () => {
    const { agent, ws } = await withWorkspace(app, "next@example.com");
    await agent.post(`${ws}/billing/checkout`).send({ next: "/agents/abc123?golive=1" }).expect(201);
    expect(made.sessions.at(-1)).toMatchObject({ success_url: expect.stringContaining("&next=%2Fagents%2Fabc123%3Fgolive%3D1"), cancel_url: expect.stringMatching(/\/agents\/abc123$/) });
    expect((await agent.post(`${ws}/billing/checkout`).send({ next: "//evil.com" })).status).toBe(422);
  });

  it("checkout is in the workspace's currency, makes one Stripe customer, and only owners/admins can start it", async () => {
    const { agent, ws, id } = await withWorkspace(app, "checkout@example.com");
    const res = (await agent.post(`${ws}/billing/checkout`).expect(201)).body;
    expect(res.url).toBe("https://checkout.stripe.test/cs_test_1");
    expect(made.sessions.at(-1)).toMatchObject({ mode: "subscription", currency: "aud", customer: `cus_${id}`, client_reference_id: id, line_items: [{ price: "price_plan", quantity: 1 }], subscription_data: { metadata: { workspaceId: id } } });
    const before = made.customers;
    await agent.post(`${ws}/billing/checkout`).expect(201);
    expect(made.customers).toBe(before); // the customer is kept, not made again
  });

  it("a signed webhook turns the subscription on; unsigned or wrongly signed events are refused", async () => {
    const { agent, ws, id } = await withWorkspace(app, "webhook@example.com");
    await workspaces.updateOne({ _id: new Types.ObjectId(id) }, { $set: { "billing.customerId": `cus_${id}` } });
    subs.set("sub_w", subscription("sub_w", id, "active", { extra: 2 }));
    const event = { id: "evt_1", object: "event", type: "customer.subscription.created", data: { object: { id: "sub_w", object: "subscription" } } };
    const server = app.getHttpServer();
    await request(server).post("/billing/stripe/webhook").set("content-type", "application/json").send(JSON.stringify(event)).expect(400);
    await request(server).post("/billing/stripe/webhook").set("content-type", "application/json").set("stripe-signature", "t=1,v1=bad").send(JSON.stringify(event)).expect(400);
    expect((await agent.get(`${ws}/billing`)).body.active).toBe(false);
    const { payload, header } = signed(event);
    await request(server).post("/billing/stripe/webhook").set("content-type", "application/json").set("stripe-signature", header).send(payload).expect(200);
    const info = (await agent.get(`${ws}/billing`).expect(200)).body;
    expect(info).toMatchObject({ active: true, status: "active", currency: "aud", cancelAtPeriodEnd: false, numbers: { included: 1, extra: 2 } });
    expect(new Date(info.periodEnd).getTime()).toBe((now + 29 * 86_400) * 1000);
    // Minti's own portal settings, never the account's default (Forktime's).
    expect((await agent.post(`${ws}/billing/portal`).expect(201)).body.url).toBe("https://billing.stripe.test/bpc_minti");
  });

  it("back from checkout copies the subscription at once, without waiting for the webhook", async () => {
    const { agent, ws, id } = await withWorkspace(app, "return@example.com");
    await agent.post(`${ws}/billing/checkout`).expect(201);
    subs.set("sub_1", subscription("sub_1", id, "active"));
    const info = (await agent.post(`${ws}/billing/after-checkout`).send({ sessionId: "cs_test_1" }).expect(201)).body;
    expect(info).toMatchObject({ active: true, status: "active" });
  });

  it("the month's 250 minutes count phone calls only; used up = phone calls refused, campaigns wait (not paused)", async () => {
    const { agent, ws, id } = await withWorkspace(app, "minutes@example.com");
    const wsId = new Types.ObjectId(id);
    subs.set("sub_m", subscription("sub_m", id, "active"));
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.customerId": `cus_${id}` } });
    await billing.syncSubscription("sub_m");
    const base = { workspaceId: wsId, agentId: new Types.ObjectId(), direction: "outbound", live: false, startedAt: new Date() };
    await calls.create([
      { ...base, toNumber: "+61400000001", fromNumber: "+14375633151", durationSec: 249 * 60 },
      { ...base, test: true, durationSec: 30 * 60 }, // a browser test call: no minutes
      { ...base, toNumber: "+61400000002", fromNumber: "+14375633151", durationSec: 90, startedAt: new Date(Date.now() - 40 * 86_400_000) }, // last period
    ]);
    expect((await agent.get(`${ws}/billing`)).body.usedSeconds).toBe(249 * 60);
    expect(await billing.dialBlock(wsId)).toBeNull();
    await calls.create({ ...base, toNumber: "+61400000003", fromNumber: "+14375633151", durationSec: 61 });
    const res = await agent.post(`${ws}/agents/${String(new Types.ObjectId())}/phone-call`).send({ to: "+61400000001" });
    expect(res.status).toBe(402);
    expect(res.body.error.message).toMatch(/This month's 250 minutes are used up\. Buy more minutes in Settings → Plan and usage, or calls start again on/);
    // A browser test call needs a subscription, not minutes: it gets past billing (and then finds no agent).
    expect((await agent.post(`${ws}/agents/${String(new Types.ObjectId())}/test-call`).send({})).status).toBe(404);
    (billing as unknown as { cache: Map<string, unknown> }).cache.clear();
    expect(await billing.dialBlock(wsId)).toMatchObject({ pause: false, reason: expect.stringMatching(/used up/) });
  });

  it("emails owners and admins once at 80% of the minutes and once when used up (owner 2026-12-02)", async () => {
    const { id } = await withWorkspace(app, "alerts@example.com");
    const wsId = new Types.ObjectId(id);
    subs.set("sub_a", subscription("sub_a", id, "active"));
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.customerId": `cus_${id}` } });
    await billing.syncSubscription("sub_a");
    const alerts = app.get(MinutesAlerts);
    const mailer = app.get(Mailer);
    const sent: { to: string[]; level: string; usedMin: number; renews: string }[] = [];
    const spy = jest.spyOn(mailer, "sendMinutes").mockImplementation(async (to, o) => (sent.push({ to, level: o.level, usedMin: o.usedMin, renews: o.renews }), to.length));
    const base = { workspaceId: wsId, agentId: new Types.ObjectId(), direction: "outbound", live: false, startedAt: new Date(), toNumber: "+61400000001", fromNumber: "+14375633151" };
    const call = async (min: number) => (await calls.create({ ...base, durationSec: min * 60 }))._id as Types.ObjectId;
    try {
      expect(await alerts.afterCall(await call(150))).toBeNull();
      const browser = (await calls.create({ ...base, toNumber: undefined, fromNumber: undefined, test: true, durationSec: 100 * 60 }))._id as Types.ObjectId;
      expect(await alerts.afterCall(browser)).toBeNull(); // browser test calls use no minutes
      // Two calls ending together past 80%: one email.
      const [a, b] = [await call(30), await call(25)];
      expect((await Promise.all([alerts.afterCall(a), alerts.afterCall(b)])).filter(Boolean)).toEqual(["low"]);
      expect(await alerts.afterCall(await call(10))).toBeNull();
      expect(await alerts.afterCall(await call(40))).toBe("out");
      expect(await alerts.afterCall(await call(5))).toBeNull();
      expect(sent.map((s) => [s.level, s.usedMin])).toEqual([["low", 205], ["out", 250]]);
      expect(sent[0].to).toEqual(["alerts@example.com"]);
      expect(sent[0].renews).toMatch(/^[A-Z][a-z]+day \d{1,2} [A-Z][a-z]+$/);
      // A new period starts afresh.
      await workspaces.updateOne({ _id: wsId }, { $set: { "billing.minutesAlert.periodStart": new Date("2026-01-01") } });
      expect(await alerts.afterCall(await call(1))).toBe("out");
    } finally {
      spy.mockRestore();
    }
  });

  it("an ended subscription is dated (numbers are kept a week); subscribing again bills the numbers still kept (review 2026-12-02)", async () => {
    const { agent, ws, id } = await withWorkspace(app, "resubscribe@example.com");
    const wsId = new Types.ObjectId(id);
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.customerId": `cus_${id}` } });
    subs.set("sub_r", subscription("sub_r", id, "canceled"));
    await billing.syncSubscription("sub_r");
    const ended = (await workspaces.findById(wsId).lean())!.billing as { endedAt: Date };
    expect(ended.endedAt).toBeInstanceOf(Date);
    const info = (await agent.get(`${ws}/billing`)).body;
    expect(info).toMatchObject({ active: false, hasBillingAccount: true, numbersKeptUntil: new Date(ended.endedAt.getTime() + 7 * 86_400_000).toISOString() });
    // Three numbers still kept: the new subscription starts with two extras on it.
    const numbers = app.get(getModelToken("PhoneNumber")) as Model<Record<string, unknown>>;
    for (const e164 of ["+12125550401", "+12125550402", "+12125550403"]) await numbers.create({ workspaceId: wsId, e164, display: e164, country: "US", kind: "local", provider: "telnyx", status: "active" });
    await agent.post(`${ws}/billing/checkout`).expect(201);
    expect(made.sessions.at(-1)!.line_items).toEqual([{ price: "price_plan", quantity: 1 }, { price: "price_extra", quantity: 2 }]);
    // Working again: no end date.
    subs.set("sub_r", subscription("sub_r", id, "active"));
    await billing.syncSubscription("sub_r");
    expect(((await workspaces.findById(wsId).lean())!.billing as { endedAt?: Date | null }).endedAt ?? null).toBeNull();
    expect((await agent.get(`${ws}/billing`)).body.numbersKeptUntil).toBeNull();
  });

  it("never makes a second subscription: paid but not heard of yet = synced and refused; older open Checkout pages are closed (review 2026-12-02)", async () => {
    const { agent, ws, id } = await withWorkspace(app, "twice@example.com");
    // Another tab opened Checkout earlier: closed when a new one opens.
    made.open = ["cs_old_tab"];
    await agent.post(`${ws}/billing/checkout`).expect(201);
    expect(made.expired).toContain("cs_old_tab");
    // That other tab was paid, but no webhook or after-checkout reached us: Subscribe again is refused, and the
    // paid subscription is taken.
    subs.set("sub_paid", subscription("sub_paid", id, "active"));
    const res = await agent.post(`${ws}/billing/checkout`);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/already subscribed/);
    expect((await agent.get(`${ws}/billing`)).body).toMatchObject({ active: true, status: "active" });
    subs.delete("sub_paid");
  });

  it("a cancelled or failed subscription pauses campaigns; an old ended subscription never overwrites the one in use", async () => {
    const { agent, ws, id } = await withWorkspace(app, "ended@example.com");
    const wsId = new Types.ObjectId(id);
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.customerId": `cus_${id}` } });
    subs.set("sub_old", subscription("sub_old", id, "canceled"));
    subs.set("sub_new", subscription("sub_new", id, "active"));
    await billing.syncSubscription("sub_new");
    await billing.syncSubscription("sub_old"); // a late event about the old one
    expect((await agent.get(`${ws}/billing`)).body).toMatchObject({ active: true, status: "active" });
    subs.set("sub_new", subscription("sub_new", id, "unpaid"));
    await billing.syncSubscription("sub_new");
    expect((await agent.get(`${ws}/billing`)).body).toMatchObject({ active: false, status: "unpaid" });
    expect(await billing.dialBlock(wsId)).toMatchObject({ pause: true, reason: expect.stringMatching(/payment didn't go through/) });
  });

  it("an exempt workspace isn't limited and can't be sent to checkout", async () => {
    const { agent, ws, id } = await withWorkspace(app, "exempt@example.com");
    await workspaces.updateOne({ _id: new Types.ObjectId(id) }, { $set: { "billing.exempt": true } });
    expect((await agent.get(`${ws}/billing`)).body).toMatchObject({ required: false, exempt: true, active: true });
    expect((await agent.post(`${ws}/billing/checkout`)).status).toBe(409);
  });

  it("the shared Minti line is only for workspaces that don't pay; a paying one loses an unused copy, never one an agent uses", async () => {
    const numbers = app.get(getModelToken("PhoneNumber")) as typeof workspaces;
    const agents = app.get(getModelToken("Agent")) as typeof workspaces;
    const lineOf = async (a: Awaited<ReturnType<typeof withWorkspace>>) => ((await a.agent.get(`${a.ws}/numbers`).expect(200)).body as { e164: string; shared?: boolean }[]).filter((n) => n.shared);

    const paying = await withWorkspace(app, "no-line@example.com");
    expect(await lineOf(paying)).toEqual([]);
    expect(((await paying.agent.get(`${paying.ws}/bootstrap`).expect(200)).body.numbers as unknown[]).length).toBe(0);

    const old = await withWorkspace(app, "old-line@example.com");
    await workspaces.updateOne({ _id: new Types.ObjectId(old.id) }, { $set: { "billing.exempt": true } });
    expect(await lineOf(old)).toEqual([expect.objectContaining({ e164: "+14375633151", shared: true })]);

    // Copies handed out before this change: an unused one goes, one an agent uses stays.
    const line = { e164: "+14375633151", display: "+1 437 563 3151", country: "US", kind: "local", provider: "telnyx", shared: true, status: "active" };
    const unused = await withWorkspace(app, "had-line@example.com");
    await numbers.create({ ...line, workspaceId: new Types.ObjectId(unused.id) });
    expect(await lineOf(unused)).toEqual([]);
    const used = await withWorkspace(app, "uses-line@example.com");
    const copy = await numbers.create({ ...line, workspaceId: new Types.ObjectId(used.id) });
    await agents.collection.insertOne({ workspaceId: new Types.ObjectId(used.id), numberId: copy._id, deletedAt: null, draft: { name: "Caller" } });
    expect(await lineOf(used)).toHaveLength(1);
  });
});


describe("minute packs and auto top-up (owner 2026-12-11)", () => {
  async function paying(email: string) {
    const w = await withWorkspace(app, email);
    const wsId = new Types.ObjectId(w.id);
    subs.set(`sub_${w.id}`, subscription(`sub_${w.id}`, w.id, "active"));
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.customerId": `cus_${w.id}` } });
    await billing.syncSubscription(`sub_${w.id}`);
    return { ...w, wsId };
  }
  const phoneCall = (wsId: Types.ObjectId, minutes: number) => calls.create({ workspaceId: wsId, agentId: new Types.ObjectId(), direction: "outbound", live: false, startedAt: new Date(), toNumber: "+61400000009", fromNumber: "+14375633151", durationSec: minutes * 60 });

  it("sells a pack through Checkout in US dollars (Stripe converts for the customer), keeps the card, and credits it once", async () => {
    const free = await withWorkspace(app, "packs-free@example.com");
    const refused = await free.agent.post(`${free.ws}/billing/minutes`).send({ pack: "p20" });
    expect([refused.status, refused.body.error?.code]).toEqual([402, "upgrade"]);

    const { agent, ws, id, wsId } = await paying("packs@example.com");
    const { url } = (await agent.post(`${ws}/billing/minutes`).send({ pack: "p50" }).expect(201)).body;
    const sessionId = url.split("/").pop();
    expect(made.sessions.at(-1)).toMatchObject({
      mode: "payment",
      currency: "usd",
      adaptive_pricing: { enabled: true },
      customer: `cus_${id}`,
      line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: 5000, product: "prod_minutes" } }],
      allow_promotion_codes: true,
      custom_text: { submit: { message: expect.stringContaining("You get 360 call minutes") } },
      payment_intent_data: { setup_future_usage: "off_session" },
      metadata: { workspaceId: id, kind: "minutes", pack: "p50" },
    });
    expect((await agent.post(`${ws}/billing/minutes`).send({ pack: "p999" })).status).toBe(404);
    expect((await agent.post(`${ws}/billing/minutes`).send({ pack: "c5" })).status).toBe(404);
    expect(made.products).toBe(1); // one product for every top-up, made once

    // Back from Checkout, then the webhook for the same payment: credited once.
    const back = (await agent.post(`${ws}/billing/after-checkout`).send({ sessionId }).expect(201)).body;
    expect(back.topupSeconds).toBe(360 * 60);
    const session = await fakeStripe.checkout.sessions.retrieve(sessionId);
    const { payload, header } = signed({ id: "evt_min", object: "event", type: "checkout.session.completed", data: { object: { ...session, object: "checkout.session" } } });
    await request(app.getHttpServer()).post("/billing/stripe/webhook").set("content-type", "application/json").set("stripe-signature", header).send(payload).expect(200);
    expect((await workspaces.findById(wsId).lean())?.billing).toMatchObject({ topupSeconds: 360 * 60 });
  });

  it("sells another amount (owner 2026-12-11) at the rate it reaches, and credits those minutes", async () => {
    const { agent, ws, id, wsId } = await paying("custom@example.com");
    const { url } = (await agent.post(`${ws}/billing/minutes`).send({ pack: "c35" }).expect(201)).body;
    expect(made.sessions.at(-1)).toMatchObject({ line_items: [{ price_data: { unit_amount: 3500 } }], metadata: { workspaceId: id, pack: "c35" }, allow_promotion_codes: true });
    const back = (await agent.post(`${ws}/billing/after-checkout`).send({ sessionId: url.split("/").pop() }).expect(201)).body;
    expect(back.topupSeconds).toBe(245 * 60);
    expect((await workspaces.findById(wsId).lean())?.billing).toMatchObject({ topupSeconds: 245 * 60 });
    // Auto top-up stays on the packs.
    expect((await agent.put(`${ws}/billing/auto-recharge`).send({ pack: "c35" })).status).not.toBe(200);
  });

  it("calls past the plan's minutes take bought minutes, each second once, and keep calls going", async () => {
    const { agent, ws, wsId } = await paying("overflow@example.com");
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.topupSeconds": 140 * 60 } });
    await phoneCall(wsId, 250);
    await billing.settleTopups(wsId);
    expect((await agent.get(`${ws}/billing`)).body.topupSeconds).toBe(140 * 60); // the plan's own minutes first
    await phoneCall(wsId, 10);
    await Promise.all([billing.settleTopups(wsId), billing.settleTopups(wsId), billing.settleTopups(wsId)]);
    const info = (await agent.get(`${ws}/billing`)).body;
    expect(info.topupSeconds).toBe(130 * 60);
    expect(info.usedSeconds).toBe(260 * 60);
    (billing as unknown as { cache: Map<string, unknown> }).cache.clear();
    expect(await billing.dialBlock(wsId)).toBeNull(); // 130 bought minutes left: calls go on
    // More than was bought: the balance ends at nothing, and a later pack isn't eaten by it.
    await phoneCall(wsId, 200);
    await billing.settleTopups(wsId);
    expect((await agent.get(`${ws}/billing`)).body.topupSeconds).toBe(0);
    await billing.creditPack(wsId, "p20", "pi_after");
    await billing.settleTopups(wsId);
    expect((await agent.get(`${ws}/billing`)).body.topupSeconds).toBe(140 * 60);
  });

  it("a call ending while the card is being charged doesn't charge it again (2026-12-25)", async () => {
    const { agent, ws, id, wsId } = await paying("twice@example.com");
    cards.add(`cus_${id}`);
    await agent.put(`${ws}/billing/auto-recharge`).send({ pack: "p20" }).expect(200);
    await phoneCall(wsId, 240);
    let second: unknown = "not run";
    whileCharging = async () => void (second = await billing.maybeRecharge(wsId));
    expect(await billing.maybeRecharge(wsId)).toBe("charged");
    expect(second).toBeNull();
    expect(charges.filter((c) => c.customer === `cus_${id}`)).toHaveLength(1);
    expect((await agent.get(`${ws}/billing`)).body.topupSeconds).toBe(140 * 60);

    // The next time minutes run low it tops up again: the first one let go.
    const again = () => workspaces.updateOne({ _id: wsId }, { $set: { "billing.topupSeconds": 0 } });
    await again();
    expect(await billing.maybeRecharge(wsId)).toBe("charged");
    // One left behind by a server that stopped mid-way holds it for ten minutes, not for good.
    await again();
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.recharging": new Date(Date.now() - 60_000) } });
    expect(await billing.maybeRecharge(wsId)).toBeNull();
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.recharging": new Date(Date.now() - 11 * 60_000) } });
    expect(await billing.maybeRecharge(wsId)).toBe("charged");
  });

  it("auto top-up needs a card, buys its pack once when under 25 minutes, and turns off when the card is refused", async () => {
    const { agent, ws, id, wsId } = await paying("auto@example.com");
    const noCard = await agent.put(`${ws}/billing/auto-recharge`).send({ pack: "p20" });
    expect([noCard.status, noCard.body.error.message]).toEqual([409, expect.stringMatching(/no card on file/)]);
    cards.add(`cus_${id}`);
    expect((await agent.put(`${ws}/billing/auto-recharge`).send({ pack: "p20" }).expect(200)).body.autoRecharge).toBe("p20");
    expect(charges.filter((c) => c.customer === `cus_${id}`)).toHaveLength(0); // 250 minutes left: nothing yet

    await phoneCall(wsId, 240);
    const results = await Promise.all([billing.maybeRecharge(wsId), billing.maybeRecharge(wsId)]);
    expect(results.filter((r) => r === "charged")).toHaveLength(1);
    const mine = charges.filter((c) => c.customer === `cus_${id}`);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ amount: 2000, currency: "usd", payment_method: `pm_cus_${id}`, off_session: true, confirm: true });
    expect((await agent.get(`${ws}/billing`)).body.topupSeconds).toBe(140 * 60);

    // Used up again with a refused card: turned off, and why is shown.
    await workspaces.updateOne({ _id: wsId }, { $set: { "billing.topupSeconds": 0 } });
    declined.add(`cus_${id}`);
    (billing as unknown as { cache: Map<string, unknown> }).cache.clear();
    expect(await billing.maybeRecharge(wsId)).toBe("failed");
    const info = (await agent.get(`${ws}/billing`)).body;
    expect(info.autoRecharge).toBeNull();
    expect(info.autoRechargeFailed.message).toMatch(/declined/);
    expect((await agent.put(`${ws}/billing/auto-recharge`).send({ pack: null }).expect(200)).body.autoRecharge).toBeNull();
  });
});
