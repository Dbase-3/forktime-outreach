// Real numbers (owner 2026-12-02): bought from Telnyx, one included with the subscription, extra ones
// 10 a month on the Stripe subscription, calls to them answered by the agent that has the number.
// Telnyx, LiveKit's SIP API and Stripe are faked at their clients; everything else is real.

import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { Types, type Model } from "mongoose";
import request from "supertest";
import { ENV } from "../src/config/env";
import { signRuntime } from "../src/common/runtime-signature";
import { BillingService } from "../src/modules/billing/billing.service";
import { CampaignRunner } from "../src/modules/campaigns/campaign-runner";
import { InboundLine } from "../src/modules/numbers/inbound-line.service";
import { NumberBuying } from "../src/modules/numbers/number-buying.service";
import { TelnyxError } from "../src/modules/numbers/telnyx";
import { signIn, startApp, withWorkspace } from "./helpers";

const KEY = "k".repeat(40);
let app: INestApplication;
let stop: () => Promise<void>;
type AnyModel = Model<Record<string, unknown>>;
let workspaces: AnyModel, agents: AnyModel, numbers: AnyModel, calls: AnyModel, contacts: AnyModel;

// ---- Telnyx ----
const stock = new Map<string, number>(); // for sale: e164 → monthly USD
const telnyx = {
  orders: [] as { e164: string; connectionId: string; reference: string }[],
  released: [] as string[],
  failNextOrder: null as null | number,
  async search(o: { country: string; type: string }) {
    if (o.country === "ZZ") throw new TelnyxError("Country not supported", 422);
    return [...stock].filter(([e]) => e.startsWith(o.country === "AU" ? "+61" : "+1")).map(([e164, monthlyUsd]) => ({ e164, monthlyUsd, upfrontUsd: monthlyUsd, locality: "Somewhere", region: null }));
  },
  async order(o: { e164: string; connectionId: string; reference: string }) {
    if (telnyx.failNextOrder) {
      const status = telnyx.failNextOrder;
      telnyx.failNextOrder = null;
      throw new TelnyxError(status < 500 ? "Number not available" : "Upstream timeout", status);
    }
    telnyx.orders.push(o);
    stock.delete(o.e164);
    return { orderId: `ord_${telnyx.orders.length}`, status: "pending" };
  },
  orderStatus: async () => "success",
  // Numbers bought by hand in the Telnyx portal (countries that need documents); anything else bought in the app.
  account: new Map<string, { id: string; connectionId: string | null; status: string }>(),
  moved: [] as { id: string; connectionId: string }[],
  find: async (e164: string) => telnyx.account.get(e164) ?? (e164.startsWith("+61") ? null : { id: `pn_${e164.slice(1)}`, connectionId: "conn_1" }),
  async setConnection(id: string, connectionId: string) {
    telnyx.moved.push({ id, connectionId });
    for (const n of telnyx.account.values()) if (n.id === id) n.connectionId = connectionId;
  },
  release: async (id: string) => void telnyx.released.push(id),
  requirements: async (country: string) => (country === "AU" ? ["Address (National)", "Proof of Address (Local)"] : []),
};

// ---- LiveKit SIP ----
const sip = {
  trunks: new Map<string, { numbers: string[]; name: string }>(),
  rules: new Map<string, { trunkIds: string[]; agentName: string; metadata: string; prefix: string }>(),
  n: 0,
  async createSipInboundTrunk(name: string, nums: string[]) {
    const id = `ST_${++sip.n}`;
    sip.trunks.set(id, { name, numbers: [...nums] });
    return { sipTrunkId: id };
  },
  async createSipDispatchRule(rule: { roomPrefix: string }, o: { trunkIds: string[]; roomConfig: { agents: { agentName: string; metadata: string }[] } }) {
    const id = `SDR_${++sip.n}`;
    sip.rules.set(id, { trunkIds: o.trunkIds, agentName: o.roomConfig.agents[0].agentName, metadata: o.roomConfig.agents[0].metadata, prefix: rule.roomPrefix });
    return { sipDispatchRuleId: id };
  },
  async listSipInboundTrunk(o: { trunkIds: string[] }) {
    return o.trunkIds.map((id) => (sip.trunks.has(id) ? { sipTrunkId: id, numbers: sip.trunks.get(id)!.numbers } : undefined));
  },
  async updateSipInboundTrunkFields(id: string, f: { numbers: { set: string[] } }) {
    sip.trunks.get(id)!.numbers = [...f.numbers.set];
    return {};
  },
  deleteSipTrunk: async (id: string) => void sip.trunks.delete(id),
  deleteSipDispatchRule: async (id: string) => void sip.rules.delete(id),
};

// ---- Stripe ----
const items = new Map<string, { id: string; quantity: number; price: { lookup_key: string } }[]>();
const now = Math.floor(Date.now() / 1000);
const stripe = {
  webhooks: {},
  prices: { list: async () => ({ data: [{ id: "price_plan", lookup_key: "lisna_monthly" }, { id: "price_extra", lookup_key: "lisna_extra_number" }] }) },
  subscriptions: {
    retrieve: async (id: string) => ({
      id,
      status: "active",
      customer: `cus_${id}`,
      currency: "aud",
      metadata: { workspaceId: id.slice(4) },
      cancel_at_period_end: false,
      cancel_at: null,
      items: { data: [{ id: "si_plan", quantity: 1, price: { lookup_key: "lisna_monthly" }, current_period_start: now - 86_400, current_period_end: now + 29 * 86_400 }, ...(items.get(id) ?? []).map((i) => ({ ...i, current_period_start: now - 86_400, current_period_end: now + 29 * 86_400 }))] },
    }),
  },
  // How each change was charged; `declineNext` refuses the card the way Stripe does for error_if_incomplete.
  changes: [] as { quantity: number; proration_behavior?: string; payment_behavior?: string }[],
  declineNext: false,
  refuse() {
    if (!stripe.declineNext) return;
    stripe.declineNext = false;
    throw Object.assign(new Error("Your card was declined."), { type: "StripeCardError", statusCode: 402 });
  },
  subscriptionItems: {
    create: async (o: { subscription: string; price: string; quantity: number; proration_behavior?: string; payment_behavior?: string }) => {
      stripe.refuse();
      stripe.changes.push({ quantity: o.quantity, proration_behavior: o.proration_behavior, payment_behavior: o.payment_behavior });
      items.set(o.subscription, [{ id: `si_x_${o.subscription}`, quantity: o.quantity, price: { lookup_key: "lisna_extra_number" } }]);
    },
    update: async (id: string, o: { quantity: number; proration_behavior?: string; payment_behavior?: string }) => {
      if (o.payment_behavior) stripe.refuse();
      stripe.changes.push({ quantity: o.quantity, proration_behavior: o.proration_behavior, payment_behavior: o.payment_behavior });
      [...items.values()].flat().filter((i) => i.id === id).forEach((i) => (i.quantity = o.quantity));
    },
    del: async (id: string) => void [...items].forEach(([k, v]) => items.set(k, v.filter((i) => i.id !== id))),
  },
};

beforeAll(async () => {
  Object.assign(process.env, {
    STRIPE_SECRET_KEY: "sk_test_fake",
    NUMBER_BUY: "on",
    TELNYX_API_KEY: "KEY_fake",
    TELNYX_CONNECTION_ID: "conn_1",
    NUMBER_MAX_MONTHLY_USD: "8",
    AGENT_RUNTIME_KEY: KEY,
    LIVEKIT_URL: "ws://127.0.0.1:9",
    LIVEKIT_API_KEY: "test-key",
    LIVEKIT_API_SECRET: "test-secret-test-secret-test-secret",
    MINTI_LINE: "+14375633151",
    MINTI_OUTBOUND_TRUNK: "ST_out",
    PLATFORM_AGENT_NAME: "platform-agent-test",
    MINTI_TEAM_EMAILS: "someone@else.com, Team@Example.com",
  });
  ({ app, stop } = await startApp());
  const buying = app.get(NumberBuying);
  buying.telnyxFactory = () => telnyx;
  buying.pollMs = 5;
  app.get(InboundLine).sipFactory = () => sip as never;
  (app.get(BillingService) as unknown as { client: unknown }).client = stripe;
  const m = (n: string) => app.get(getModelToken(n)) as AnyModel;
  [workspaces, agents, numbers, calls, contacts] = ["Workspace", "Agent", "PhoneNumber", "Call", "Contact"].map(m);
});
afterAll(async () => {
  await stop();
  for (const k of ["STRIPE_SECRET_KEY", "NUMBER_BUY", "TELNYX_API_KEY", "TELNYX_CONNECTION_ID", "NUMBER_MAX_MONTHLY_USD", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "MINTI_LINE", "MINTI_OUTBOUND_TRUNK", "PLATFORM_AGENT_NAME", "MINTI_TEAM_EMAILS"]) delete process.env[k];
});

/** A sample workspace with a working subscription (as the webhook would leave it). */
async function subscribed(email: string) {
  const w = await withWorkspace(app, email, { sample: true });
  const sub = `sub_${w.id}`;
  await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { billing: { status: "active", subscriptionId: sub, customerId: `cus_${sub}`, currency: "aud", periodStart: new Date((now - 86_400) * 1000), periodEnd: new Date((now + 29 * 86_400) * 1000), extraNumbers: 0 } } });
  return { ...w, sub };
}

const signedPost = (path: string, body: object) => {
  const raw = JSON.stringify(body);
  return request(app.getHttpServer()).post(path).set("content-type", "application/json").set("x-runtime-signature", signRuntime(KEY, "POST", path, raw)).send(raw);
};

describe("real numbers (owner 2026-12-02)", () => {
  it("searches Telnyx, leaves out numbers that cost us too much, and says the first one is included", async () => {
    const w = await subscribed("search@example.com");
    stock.set("+12125550101", 1).set("+12125550102", 1).set("+12125550199", 25);
    const offers = (await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local", area: "212" }).expect(201)).body;
    expect(offers.map((o: { e164: string }) => o.e164)).toEqual(["+12125550101", "+12125550102"]);
    expect(offers[0]).toMatchObject({ country: "US", kind: "local", price: "included", display: expect.any(String) });
    // A country Telnyx doesn't sell in: no numbers, not an error.
    expect((await w.agent.post(`${w.ws}/numbers/search`).send({ country: "ZZ", kind: "local" }).expect(201)).body).toEqual([]);
  });

  it("says when a country needs documents, and takes a request for the team instead", async () => {
    const w = await subscribed("documents@example.com");
    const res = await w.agent.post(`${w.ws}/numbers/search`).send({ country: "AU", kind: "local", area: "2" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "needs_documents", details: { documents: ["Address (National)", "Proof of Address (Local)"] } });
    expect(res.body.error.message).toMatch(/^Australia local numbers need documents/);
    expect((await w.agent.post(`${w.ws}/numbers/requests`).send({ country: "AU", kind: "local", area: "2", note: "Sydney please" }).expect(201)).body).toMatchObject({ requested: true });
    const saved = await (app.get(getModelToken("NumberRequest")) as AnyModel).findOne({ workspaceId: new Types.ObjectId(w.id) }).lean();
    expect(saved).toMatchObject({ country: "AU", kind: "local", area: "2", note: "Sydney please", email: "documents@example.com", status: "open", documents: ["Address (National)", "Proof of Address (Local)"] });
  });

  it("can't buy without a subscription, or a number it wasn't shown", async () => {
    const w = await withWorkspace(app, "nosub@example.com", { sample: true });
    stock.set("+12125550111", 1);
    await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201);
    expect((await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550111" })).status).toBe(402);
    const s = await subscribed("notshown@example.com");
    expect((await s.agent.post(`${s.ws}/numbers`).send({ e164: "+12125550111" })).status).toBe(422);
  });

  it("buys onto the Telnyx connection, puts it on Minti's own LiveKit trunk, and charges from the second number", async () => {
    const w = await subscribed("buy@example.com");
    stock.set("+12125550121", 1).set("+12125550122", 1);
    await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201);
    const first = (await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550121" }).expect(201)).body;
    expect(first).toMatchObject({ e164: "+12125550121", real: true, country: "US", kind: "local" });
    expect(telnyx.orders.at(-1)).toEqual({ e164: "+12125550121", connectionId: "conn_1", reference: `minti:${w.id}` });
    // The trunk is made with the number and a rule that names it, sending calls to the platform agent as inbound.
    const [[trunkId, trunk]] = [...sip.trunks];
    expect(trunk).toEqual({ name: "lisna", numbers: ["+12125550121"] });
    const [rule] = [...sip.rules.values()];
    expect(rule).toEqual({ trunkIds: [trunkId], agentName: "platform-agent-test", metadata: JSON.stringify({ kind: "platform", inbound: true }), prefix: "lisna-in-" });
    expect(items.get(w.sub)).toBeUndefined(); // the first number is included

    const offers = (await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201)).body;
    expect(offers[0].price).toBe("extra");
    await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550122" }).expect(201);
    expect(sip.trunks.get(trunkId)!.numbers).toEqual(["+12125550121", "+12125550122"]);
    expect(items.get(w.sub)).toEqual([expect.objectContaining({ quantity: 1, price: { lookup_key: "lisna_extra_number" } })]);
    expect((await w.agent.get(`${w.ws}/billing`)).body.numbers).toEqual({ included: 1, extra: 1 });

    // Release: Telnyx stops charging, the extra line goes, the trunk drops it.
    const list = (await w.agent.get(`${w.ws}/numbers`)).body as { id: string; e164: string }[];
    const second = list.find((n) => n.e164 === "+12125550122")!;
    await w.agent.delete(`${w.ws}/numbers/${second.id}`).expect(200);
    expect(telnyx.released).toContain("pn_12125550122");
    expect(items.get(w.sub)).toEqual([]);
    expect(sip.trunks.get(trunkId)!.numbers).toEqual(["+12125550121"]);
    // The last bought number gone: the trunk and its rule go too (an empty trunk would take any number).
    await w.agent.delete(`${w.ws}/numbers/${first.id}`).expect(200);
    expect(sip.trunks.size).toBe(0);
    expect(sip.rules.size).toBe(0);
  });

  it("a subscription that ended over a week ago gives its numbers back to Telnyx; a week's grace, and exempt ones keep theirs (review 2026-12-02)", async () => {
    const buying = app.get(NumberBuying);
    const lapsed = await subscribed("lapsed@example.com");
    const recent = await subscribed("lapsed-recent@example.com");
    const day = 86_400_000;
    const own = async (w: { id: string }, e164: string) =>
      (await numbers.create({ workspaceId: new Types.ObjectId(w.id), e164, display: e164, country: "US", kind: "local", provider: "telnyx", providerId: `pn_${e164.slice(1)}`, status: "active", boughtAt: new Date() }))._id as Types.ObjectId;
    const a = await own(lapsed, "+12125550301");
    const b = await own(recent, "+12125550302");
    const user = (await agents.findOne({ workspaceId: new Types.ObjectId(lapsed.id) }).lean())!;
    await agents.updateOne({ _id: user._id }, { $set: { numberId: a } });
    await workspaces.updateOne({ _id: new Types.ObjectId(lapsed.id) }, { $set: { "billing.status": "canceled", "billing.endedAt": new Date(Date.now() - 8 * day) } });
    await workspaces.updateOne({ _id: new Types.ObjectId(recent.id) }, { $set: { "billing.status": "canceled", "billing.endedAt": new Date(Date.now() - 3 * day) } });

    expect(await buying.releaseLapsed()).toBe(1);
    expect(telnyx.released).toContain("pn_12125550301");
    expect(await numbers.exists({ _id: a })).toBeNull();
    expect((await agents.findById(user._id).lean())!.numberId).toBeNull(); // the agent lost it first
    expect(await numbers.exists({ _id: b })).not.toBeNull(); // still inside the week
    expect((await recent.agent.get(`${recent.ws}/billing`)).body.numbersKeptUntil).toBe(new Date(((await workspaces.findById(recent.id).lean())!.billing as { endedAt: Date }).endedAt.getTime() + 7 * day).toISOString());
    await workspaces.updateOne({ _id: new Types.ObjectId(recent.id) }, { $set: { "billing.endedAt": new Date(Date.now() - 9 * day), "billing.exempt": true } });
    expect(await buying.releaseLapsed()).toBe(0); // exempt: never released
  });

  it("a bought number can't be deleted while buying is off: it would stay on Telnyx, still billed (review 2026-12-02)", async () => {
    const w = await subscribed("release-off@example.com");
    const id = (await numbers.create({ workspaceId: new Types.ObjectId(w.id), e164: "+12125550311", display: "+1 212 555 0311", country: "US", kind: "local", provider: "telnyx", providerId: "pn_12125550311", status: "active", boughtAt: new Date() }))._id;
    const buying = app.get(NumberBuying);
    Object.defineProperty(buying, "on", { get: () => false, configurable: true });
    try {
      const res = await w.agent.delete(`${w.ws}/numbers/${String(id)}`);
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(/can't be released right now/);
      expect(await numbers.exists({ _id: id })).not.toBeNull();
      expect(telnyx.released).not.toContain("pn_12125550311");
    } finally {
      delete (buying as unknown as Record<string, unknown>).on;
    }
  });

  it("an extra number is charged at once; a refused card gives it straight back to Telnyx", async () => {
    const w = await subscribed("charge-now@example.com");
    stock.set("+12125550171", 1).set("+12125550172", 1).set("+12125550173", 1);
    await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201);
    await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550171" }).expect(201); // included
    await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201); // now priced as extra
    const before = stripe.changes.length;
    await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550172" }).expect(201);
    expect(stripe.changes.slice(before)).toEqual([{ quantity: 1, proration_behavior: "always_invoice", payment_behavior: "error_if_incomplete" }]);

    stripe.declineNext = true;
    const res = await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550173" });
    expect(res.status).toBe(402);
    expect(res.body.error).toMatchObject({ code: "card_refused" });
    expect(await numbers.exists({ e164: "+12125550173" })).toBeNull();
    expect(telnyx.released).toContain("pn_12125550173");
    expect([...sip.trunks.values()].flatMap((t) => t.numbers)).not.toContain("+12125550173");
    expect(items.get(w.sub)).toEqual([expect.objectContaining({ quantity: 1 })]); // still just the one extra

    // Giving one back is credited on the next invoice, not charged.
    const list = (await w.agent.get(`${w.ws}/numbers`)).body as { id: string; e164: string }[];
    await w.agent.delete(`${w.ws}/numbers/${list.find((n) => n.e164 === "+12125550172")!.id}`).expect(200);
    await w.agent.delete(`${w.ws}/numbers/${list.find((n) => n.e164 === "+12125550171")!.id}`).expect(200);
  });

  it("a number shown as included isn't bought as included once the included one is taken", async () => {
    const w = await subscribed("stale-price@example.com");
    stock.set("+12125550161", 1).set("+12125550162", 1);
    const shown = (await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201)).body as { e164: string; price: string }[];
    expect(shown.filter((o) => o.e164.startsWith("+1212555016")).map((o) => o.price)).toEqual(["included", "included"]);
    await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550161" }).expect(201);
    const res = await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550162" });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/^Search again: your included number is in use now/);
    expect(await numbers.exists({ e164: "+12125550162" })).toBeNull();
    // Searching again shows the real price, and that one can be bought.
    expect((await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201)).body.find((o: { e164: string }) => o.e164 === "+12125550162").price).toBe("extra");
    await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550162" }).expect(201);
  });

  it("a number Telnyx refuses isn't saved; an order with no answer says to check before trying again", async () => {
    const w = await subscribed("refused@example.com");
    stock.set("+12125550131", 1);
    await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201);
    telnyx.failNextOrder = 422;
    expect((await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550131" })).status).toBe(409);
    telnyx.failNextOrder = 504;
    const res = await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550131" });
    expect(res.status).toBe(502);
    expect(res.body.error.message).toMatch(/shows on Numbers within a few minutes/);
    expect(await numbers.countDocuments({ e164: "+12125550131" })).toBe(0);
    // It went through after all (review 2026-12-02: it was never filed): the worker finds it on the account and
    // files it for the workspace; nothing is ordered twice.
    const orders = app.get(getModelToken("NumberOrder")) as AnyModel;
    expect(await orders.findOne({ e164: "+12125550131" }).sort({ createdAt: -1 }).lean()).toMatchObject({ status: "pending" });
    const ordered = telnyx.orders.length;
    expect(await app.get(NumberBuying).checkPendingOrders()).toBe(1);
    expect(await numbers.findOne({ e164: "+12125550131" }).lean()).toMatchObject({ workspaceId: new Types.ObjectId(w.id), provider: "telnyx", status: "active" });
    expect(telnyx.orders.length).toBe(ordered);
  });

  it("a call to a bought number is filed for the live agent that has it; anything else is hung up", async () => {
    const w = await subscribed("inbound@example.com");
    stock.set("+12125550141", 1);
    await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201);
    const num = (await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550141" }).expect(201)).body;
    const room = "lisna-in-_+15125550000_abc";
    // Nobody has the number yet.
    expect((await signedPost("/runtime/inbound", { to: "+12125550141", from: "+15125550000", room }).expect(200)).body).toEqual({ refuse: "no_agent" });
    expect((await signedPost("/runtime/inbound", { to: "+19999999999", from: "", room }).expect(200)).body).toEqual({ refuse: "unknown_number" });
    // Give it to a live agent; a known caller is matched to their contact.
    const flow = ((await w.agent.get(`${w.ws}/agents`)).body as { id: string; version: number }[])[0];
    await agents.updateOne({ _id: new Types.ObjectId(flow.id) }, { $set: { numberId: new Types.ObjectId(num.id) } });
    const fresh = (await w.agent.get(`${w.ws}/agents`)).body.find((f: { id: string }) => f.id === flow.id);
    await w.agent.post(`${w.ws}/agents/${flow.id}/publish`).send({ version: fresh.version }).expect(201);
    const contact = await contacts.create({ workspaceId: new Types.ObjectId(w.id), name: "Dana Caller", phone: "+15125550000", phoneE164: "+15125550000", groups: [], fields: {} });
    // LiveKit sends the caller's number without its "+".
    const res = (await signedPost("/runtime/inbound", { to: "+12125550141", from: "15125550000", room }).expect(200)).body;
    expect(res.callId).toMatch(/^[a-f0-9]{24}$/);
    const call = await calls.findById(res.callId).lean();
    expect(call).toMatchObject({ direction: "inbound", fromNumber: "+15125550000", toNumber: "+12125550141", room, test: false, live: true, contactId: contact._id });
    // Its setup is the published agent's, as on any real call; the caller's number fills {phone}.
    const path = `/runtime/calls/${res.callId}`;
    const cfg = (await request(app.getHttpServer()).get(path).set("x-runtime-signature", signRuntime(KEY, "GET", path, "")).expect(200)).body;
    expect(cfg.values.phone).toBe("+15125550000");
    // Unsigned: refused.
    await request(app.getHttpServer()).post("/runtime/inbound").send({ to: "+12125550141", from: "", room }).expect(401);
    // No subscription: hung up.
    await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "billing.status": "canceled" } });
    (app.get(BillingService) as unknown as { cache: Map<string, unknown> }).cache.clear();
    expect((await signedPost("/runtime/inbound", { to: "+12125550141", from: "", room }).expect(200)).body).toEqual({ refuse: "billing" });
  });

  it("agents share a number: a call goes to the one picked to answer it, a call back to the one that rang, and with nobody picked to no one (owner 2027-01-02)", async () => {
    const w = await subscribed("shared-number@example.com");
    const to = "+12125550861";
    const num = { id: String((await numbers.create({ workspaceId: new Types.ObjectId(w.id), e164: to, display: "(212) 555-0861", country: "US", kind: "local", provider: "telnyx" }))._id) };
    const ids = ((await w.agent.get(`${w.ws}/agents`)).body as { id: string }[]).map((f) => f.id);
    const version = async (id: string) => (await w.agent.get(`${w.ws}/agents/${id}`).expect(200)).body.version;
    for (const id of ids) await w.agent.put(`${w.ws}/agents/${id}/number`).send({ version: await version(id), numberId: num.id }).expect(200);
    for (const id of ids) await w.agent.post(`${w.ws}/agents/${id}/publish`).send({ version: await version(id) }).expect(201);
    const [desk, chaser, sales] = ids;
    const answer = (agentId: string | null) => w.agent.put(`${w.ws}/numbers/${num.id}/answer`).send({ agentId }).expect(200);
    const reached = async (from: string) => {
      const res = (await signedPost("/runtime/inbound", { to, from, room: `lisna-in-_${from}_s` }).expect(200)).body;
      if (!res.callId) return res.refuse;
      const c = (await calls.findById(res.callId).lean())!;
      await calls.updateOne({ _id: c._id }, { $set: { live: false } });
      return String(c.agentId);
    };
    const rang = (agentId: string, toNumber: string, daysAgo: number, more = {}) =>
      calls.create({ workspaceId: new Types.ObjectId(w.id), agentId: new Types.ObjectId(agentId), direction: "outbound", fromNumber: to, toNumber, startedAt: new Date(Date.now() - daysAgo * 86_400_000), live: false, test: false, ...more });

    await answer(desk);
    expect(await reached("15125550001")).toBe(desk); // a stranger
    await rang(sales, "+15125550001", 3);
    await rang(chaser, "+15125550001", 1);
    expect(await reached("15125550001")).toBe(chaser); // the last one that rang them
    expect(await reached("")).toBe(desk); // a hidden number

    await rang(chaser, "+15125550002", 8); // too long ago
    await rang(chaser, "+15125550003", 1, { test: true }); // the owner's own test call
    await rang(chaser, "+15125550004", 1, { fromNumber: "+12125550199" }); // from another number
    expect([await reached("15125550002"), await reached("15125550003"), await reached("15125550004")]).toEqual([desk, desk, desk]);

    // The agent that rang is off calls: whoever answers the number takes it.
    await w.agent.post(`${w.ws}/agents/${chaser}/unpublish`).send({ version: await version(chaser) }).expect(201);
    expect(await reached("15125550001")).toBe(desk);

    await answer(null);
    expect([await reached("15125550001"), await reached("15125550009")]).toEqual(["no_agent", "no_agent"]);
  });

  it("the Minti line is answered only by the workspace named to answer it (owner 2026-12-25)", async () => {
    const LINE = "+14375633151";
    const env = app.get(ENV) as { MINTI_LINE_ANSWERED_BY?: string };
    const room = "lisna-in-_+15125550000_line";
    const holds = async (email: string) => {
      const w = await withWorkspace(app, email, { sample: true });
      await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "billing.exempt": true } });
      (app.get(BillingService) as unknown as { cache: Map<string, unknown> }).cache.clear();
      await w.agent.get(`${w.ws}/bootstrap`).expect(200);
      const n = (await numbers.findOne({ workspaceId: new Types.ObjectId(w.id), e164: LINE }).lean()) as { _id: Types.ObjectId };
      const flow = ((await w.agent.get(`${w.ws}/agents`)).body as { id: string }[])[0];
      await agents.updateOne({ _id: new Types.ObjectId(flow.id) }, { $set: { numberId: n._id, status: "draft" } });
      const publish = async () => w.agent.post(`${w.ws}/agents/${flow.id}/publish`).send({ version: (await w.agent.get(`${w.ws}/agents`)).body.find((f: { id: string }) => f.id === flow.id).version }).expect(201);
      const shown = async () => (await w.agent.get(`${w.ws}/numbers`)).body.find((x: { e164: string }) => x.e164 === LINE);
      return { ...w, flow, publish, shown };
    };
    const cube = await holds("line-cube@example.com");
    const other = await holds("line-other@example.com");
    await other.publish();
    const ring = async () => (await signedPost("/runtime/inbound", { to: LINE, from: "15125550000", room }).expect(200)).body;
    const onTrunk = async () => {
      await app.get(InboundLine).sync();
      return [...sip.trunks.values()].some((x) => x.numbers.includes(LINE));
    };
    // Nobody named: as before, outbound only.
    expect([await ring(), await onTrunk(), (await cube.shown()).outboundOnly]).toEqual([{ refuse: "unknown_number" }, false, true]);
    env.MINTI_LINE_ANSWERED_BY = cube.id;
    try {
      // Named, but its agent is a draft: the other workspace's live agent still doesn't get the call.
      expect(await ring()).toEqual({ refuse: "no_agent" });
      await cube.publish();
      const call = await calls.findById((await ring()).callId).lean();
      expect(call).toMatchObject({ workspaceId: new Types.ObjectId(cube.id), agentId: new Types.ObjectId(cube.flow.id), toNumber: LINE, fromNumber: "+15125550000", direction: "inbound", test: false });
      expect([await onTrunk(), (await cube.shown()).outboundOnly, (await other.shown()).outboundOnly]).toEqual([true, undefined, true]);
      // The workspace is Australian, the line Canadian: a caller's number is read by the line, with or without its country code.
      await workspaces.updateOne({ _id: new Types.ObjectId(cube.id) }, { $set: { "settings.timezone": "Australia/Brisbane" } });
      const reads = async (from: string) => (await calls.findById((await signedPost("/runtime/inbound", { to: LINE, from, room }).expect(200)).body.callId).lean())!.fromNumber;
      expect([await reads("2042592432"), await reads("6465551234"), await reads("61412555019"), await reads("anonymous")]).toEqual(["+12042592432", "+16465551234", "+61412555019", undefined]);
      // Digits nobody can read are kept apart, for the team to see and search; a hidden number keeps none.
      const odd = (await signedPost("/runtime/inbound", { to: LINE, from: "30425924", room }).expect(200)).body.callId as string;
      const setup = `/runtime/calls/${odd}`;
      expect((await request(app.getHttpServer()).get(setup).set("x-runtime-signature", signRuntime(KEY, "GET", setup, "")).expect(200)).body.values.phone).toBe("");
      const found = (await cube.agent.post(`${cube.ws}/calls/query`).send({ search: "30425924" }).expect(201)).body.rows as { id: string; theirNumber?: string; theirNumberRaw?: string }[];
      expect(found.map((c) => [c.id, c.theirNumber, c.theirNumberRaw])).toEqual([[odd, undefined, "30425924"]]);
      for (const from of ["anonymous", "+266696687", ""]) expect((await calls.findById((await signedPost("/runtime/inbound", { to: LINE, from, room }).expect(200)).body.callId).lean())!.fromRaw).toBeUndefined();
      // It's still the shared line: not counted or billed as bought.
      expect((await cube.shown()).real).toBeUndefined();
    } finally {
      await calls.updateMany({ toNumber: LINE, live: true }, { $set: { live: false } }); // they'd fill the platform's call limit for the next tests
      delete env.MINTI_LINE_ANSWERED_BY;
    }
    expect(await onTrunk()).toBe(false);
  });

  it("campaigns call from the agent's own number once it has one", async () => {
    const w = await subscribed("campaign-own@example.com");
    stock.set("+12125550151", 1);
    await w.agent.post(`${w.ws}/numbers/search`).send({ country: "US", kind: "local" }).expect(201);
    const num = (await w.agent.post(`${w.ws}/numbers`).send({ e164: "+12125550151" }).expect(201)).body;
    const flows = (await w.agent.get(`${w.ws}/agents`)).body as { id: string; name: string }[];
    const flow = flows.find((f) => f.name === "Service check-in")!;
    await agents.updateOne({ _id: new Types.ObjectId(flow.id) }, { $set: { numberId: new Types.ObjectId(num.id) } });
    const fresh = (await w.agent.get(`${w.ws}/agents`)).body.find((f: { id: string }) => f.id === flow.id);
    await w.agent.post(`${w.ws}/agents/${flow.id}/publish`).send({ version: fresh.version }).expect(201);
    await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "settings.callingDays": [0, 1, 2, 3, 4, 5, 6] } });
    await contacts.create({ workspaceId: new Types.ObjectId(w.id), name: "Own Line", phone: "+15125550161", phoneE164: "+15125550161", groups: ["OWN"], fields: {} });
    const created = (await w.agent.post(`${w.ws}/campaigns`).send({ agentId: flow.id, name: "Own line" }).expect(201)).body;
    const saved = (await w.agent.patch(`${w.ws}/campaigns/${created.id}`).send({ version: created.version, audience: { list: "OWN", filter: { match: "all", rules: [] } }, anyTime: true }).expect(200)).body;
    await w.agent.post(`${w.ws}/campaigns/${saved.id}/start`).send({ version: saved.version }).expect(201);
    const placed: { to: string; from: string }[] = [];
    const runner = app.get(CampaignRunner);
    runner.dialer = { place: async (o) => void (o.to === "+15125550161" && placed.push({ to: o.to, from: o.from })) };
    await runner.tick(new Date());
    expect(placed).toEqual([{ to: "+15125550161", from: "+12125550151" }]);
  });
});

describe("numbers bought by hand for a request (countries that need documents)", () => {
  const asked = async (w: { agent: Awaited<ReturnType<typeof signIn>>; ws: string }, body: object) => (await w.agent.post(`${w.ws}/numbers/requests`).send(body).expect(201)).body.id as string;

  it("only the Minti team sees every workspace's requests", async () => {
    const someone = await withWorkspace(app, "not-team@example.com");
    expect((await someone.agent.get("/me")).body.team).toBe(false);
    expect((await someone.agent.get("/team/number-requests")).status).toBe(403);
    expect((await someone.agent.post("/team/number-requests/000000000000000000000000/attach").send({ e164: "+61291230000" })).status).toBe(403);
    expect((await request(app.getHttpServer()).get("/team/number-requests")).status).toBe(401);
    const team = await signIn(app, "team@example.com");
    expect((await team.get("/me")).body.team).toBe(true);
    expect((await team.get("/team/number-requests")).status).toBe(200);
  });

  it("attaches a number bought in Telnyx: checked, moved onto Minti's connection, answered, charged as extra after the first, and the request closed", async () => {
    const w = await subscribed("au-request@example.com");
    const first = await asked(w, { country: "AU", kind: "local", area: "2", note: "Sydney please" });
    const second = await asked(w, { country: "AU", kind: "local", area: "3" });
    expect((await w.agent.get(`${w.ws}/numbers/requests`)).body).toEqual([expect.objectContaining({ id: first, country: "AU", kind: "local", area: "2" }), expect.objectContaining({ id: second, area: "3" })]);

    const team = await signIn(app, "team@example.com");
    const list = (await team.get("/team/number-requests").expect(200)).body as { id: string }[];
    expect(list.find((r) => r.id === first)).toMatchObject({ status: "open", workspace: { id: w.id, name: "Northside Motors", numbers: 0, subscribed: true }, countryName: "Australia", note: "Sydney please", email: "au-request@example.com", documents: ["Address (National)", "Proof of Address (Local)"] });

    const attach = (id: string, e164: string) => team.post(`/team/number-requests/${id}/attach`).send({ e164 });
    // Refused: another country, not on the account, not working yet, on someone else's connection.
    expect((await attach(first, "+12125550199")).body.error.message).toMatch(/United States number.*Australia/);
    expect((await attach(first, "+61291230001")).body.error.message).toMatch(/isn't on the Telnyx account/);
    telnyx.account.set("+61291230002", { id: "pn_pending", connectionId: null, status: "requirement-info-under-review" });
    expect((await attach(first, "+61291230002")).body.error.message).toMatch(/requirement-info-under-review/);
    telnyx.account.set("+61291230003", { id: "pn_forktime", connectionId: "conn_forktime_other", status: "active" });
    expect((await attach(first, "+61291230003")).status).toBe(409);
    expect(telnyx.moved).toEqual([]);

    telnyx.account.set("+61291230004", { id: "pn_au_1", connectionId: null, status: "active" });
    const done = (await attach(first, "+61291230004").expect(201)).body;
    expect(done.number).toMatchObject({ e164: "+61291230004", country: "AU", kind: "local", area: "2", real: true });
    expect(done.emailed).toBe(false); // no email provider in tests
    expect(telnyx.moved).toEqual([{ id: "pn_au_1", connectionId: "conn_1" }]);
    expect([...sip.trunks.values()].find((t) => t.name === "lisna")!.numbers).toContain("+61291230004");
    expect(items.get(w.sub) ?? []).toEqual([]); // their first number: included
    expect((await w.agent.get(`${w.ws}/numbers`)).body.map((n: { e164: string }) => n.e164)).toContain("+61291230004");
    expect((await attach(first, "+61291230005")).status).toBe(409); // closed already
    expect((await w.agent.get(`${w.ws}/numbers/requests`)).body.map((r: { id: string }) => r.id)).toEqual([second]);

    // One already on a connection (even Minti's: Forktime's numbers ride it too) is refused (review 2026-12-02).
    telnyx.account.set("+61391230007", { id: "pn_au_3", connectionId: "conn_1", status: "active" });
    expect((await attach(second, "+61391230007")).status).toBe(409);
    // The second number is an extra one, bought for the request with no connection and moved onto Minti's.
    telnyx.account.set("+61391230006", { id: "pn_au_2", connectionId: null, status: "active" });
    await attach(second, "+61391230006").expect(201);
    expect(telnyx.moved).toHaveLength(2);
    expect(items.get(w.sub)).toEqual([expect.objectContaining({ quantity: 1, price: { lookup_key: "lisna_extra_number" } })]);
    expect((await team.get("/team/number-requests")).body.find((r: { id: string }) => r.id === first)).toMatchObject({ status: "done", e164: "+61291230004", closedBy: "team@example.com" });
    // A number another workspace has can't be attached again.
    const other = await subscribed("au-other@example.com");
    expect((await team.post(`/team/number-requests/${await asked(other, { country: "AU", kind: "local" })}/attach`).send({ e164: "+61291230004" })).body.error.message).toMatch(/Another workspace/);
  });

  it("a workspace without a subscription can't be given one; a request can be closed without a number", async () => {
    // Asked while subscribed (asking needs the plan), and the plan ended before the team got to it.
    const w = await subscribed("au-nosub@example.com");
    const id = await asked(w, { country: "AU", kind: "mobile" });
    await workspaces.updateOne({ _id: new Types.ObjectId(w.id) }, { $set: { "billing.status": "canceled" } });
    const team = await signIn(app, "team@example.com");
    expect((await team.get("/team/number-requests")).body.find((r: { id: string }) => r.id === id).workspace.subscribed).toBe(false);
    telnyx.account.set("+61400111222", { id: "pn_mob", connectionId: null, status: "active" });
    expect((await team.post(`/team/number-requests/${id}/attach`).send({ e164: "+61400111222" })).status).toBe(402);
    expect(await numbers.exists({ e164: "+61400111222" })).toBeNull();
    await team.post(`/team/number-requests/${id}/cancel`).send({ reason: "Documents never came" }).expect(201);
    expect((await team.get("/team/number-requests")).body.find((r: { id: string }) => r.id === id)).toMatchObject({ status: "cancelled", closedReason: "Documents never came" });
    expect((await w.agent.get(`${w.ws}/numbers/requests`)).body).toEqual([]);
    expect((await team.post(`/team/number-requests/${id}/cancel`).send({})).status).toBe(409);
  });
});
