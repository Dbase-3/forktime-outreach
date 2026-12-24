// The Minti subscription (owner 2026-12-02): Stripe Checkout to subscribe, Stripe's portal to change
// the card, see invoices or cancel, webhooks to keep the workspace's copy right. Stripe is the truth:
// every sync reads the subscription fresh, so events arriving twice or out of order do no harm.
// Minutes are phone-call talk time this period, counted from our calls. Past the plan's minutes, calls take
// bought minutes (packs, owner 2026-12-11): paid through Checkout or, with auto top-up, charged to the saved card.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Types } from "mongoose";
import Stripe from "stripe";
import { AUTO_RECHARGES_PER_DAY, CURRENCIES, PACK_CURRENCY, FREE_PLAN, autoRechargeDue, overflowSeconds, packOf, topupOf, type PackId, NUMBERS_GRACE_DAYS, PLAN, PRICE_KEYS, WORKING_STATUSES, calendarMonth, currentPeriod, callBlock, currencyOf, freeLimitBlock, freeTestSecondsLeft, goLiveBlock, onFreePlan, subscribeBlock, type BillingInfo, type BillingStage, type Currency, type FreeUsage, type SubscriptionStatus } from "@outreach/core/billing";
import { Mailer } from "../auth/mailer";
import { countryOfZone } from "@outreach/core/phone";
import { ENV, type Env } from "../../config/env";
import { ApiError, conflict, notFound } from "../../common/errors";
import type { M, Row } from "../../db/models";

/** A call on a real phone line (either side has a number): browser test calls don't use minutes. */
/** The longest a call runs (the agent's limit): a live call counts at most this much while it's going. */
const MAX_CALL_SECONDS = 15 * 60;
export const BILLABLE_CALL = { $or: [{ toNumber: { $type: "string" } }, { fromNumber: { $type: "string" } }] };

type WorkspaceRow = Row<"Workspace">;
type Prices = { plan: Stripe.Price; extraNumber: Stripe.Price };

// "upgrade": the web app opens the upgrade sheet with this message (owner 2026-12-03).
const payment = (message: string) => new ApiError(402, "upgrade", message);

/** An auto top-up still "being charged" after this was left behind by a server that stopped. */
const RECHARGE_STUCK_MS = 10 * 60_000;

@Injectable()
export class BillingService {
  private readonly log = new Logger(BillingService.name);
  private client: Stripe | null = null;
  private prices: Promise<Prices> | null = null;
  /** Short-lived answers for the campaign runner, which asks every few seconds. */
  private readonly cache = new Map<string, { info: BillingInfo; until: number }>();

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("Membership") private readonly members: M<"Membership">,
    @InjectModel("User") private readonly users: M<"User">,
    private readonly mailer: Mailer,
  ) {}

  /** This server charges (Stripe is set up). */
  get on(): boolean {
    return Boolean(this.env.STRIPE_SECRET_KEY);
  }

  private stripe(): Stripe {
    if (!this.env.STRIPE_SECRET_KEY) throw new ApiError(503, "billing_off", "Billing isn't set up on this server.");
    this.client ??= new Stripe(this.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, appInfo: { name: "Minti" } });
    return this.client;
  }

  private loadPrices(): Promise<Prices> {
    this.prices ??= this.stripe()
      .prices.list({ lookup_keys: [PRICE_KEYS.plan, PRICE_KEYS.extraNumber], active: true, expand: ["data.currency_options"] })
      .then((r) => {
        const plan = r.data.find((p) => p.lookup_key === PRICE_KEYS.plan);
        const extraNumber = r.data.find((p) => p.lookup_key === PRICE_KEYS.extraNumber);
        if (!plan || !extraNumber) throw new ApiError(503, "billing_off", "Minti's prices aren't set up in Stripe yet (run scripts/stripe-setup.mjs).");
        return { plan, extraNumber };
      })
      .catch((e) => {
        this.prices = null; // try again next time
        throw e;
      });
    return this.prices;
  }

  /** Doesn't pay: marked exempt, or made before subscriptions started (BILLING_EXEMPT_BEFORE). */
  exempt(w: Pick<WorkspaceRow, "billing" | "createdAt">): boolean {
    if (w.billing?.exempt) return true;
    const before = this.env.BILLING_EXEMPT_BEFORE;
    return Boolean(before && w.createdAt && w.createdAt < new Date(before));
  }

  // ---- what the screens and the gates read ----

  async info(ws: Types.ObjectId, role: string | null = null, now = new Date()): Promise<BillingInfo> {
    const w = await this.workspaces.findById(ws, { billing: 1, createdAt: 1, "settings.timezone": 1 }).lean();
    if (!w) throw notFound("That workspace");
    const b = w.billing ?? ({} as NonNullable<WorkspaceRow["billing"]>);
    const exempt = this.exempt(w);
    const required = this.on && !exempt;
    const status = (b.status || "none") as SubscriptionStatus;
    const working = (WORKING_STATUSES as readonly string[]).includes(status);
    // A working subscription whose renewal we haven't heard of yet keeps its own monthly rhythm (currentPeriod).
    const period = b.periodStart && b.periodEnd && (b.periodEnd > now || working) ? currentPeriod(b.periodStart, b.periodEnd, now) : calendarMonth(now);
    const { start, end } = period;
    const [[used], live] = await Promise.all([
      this.calls.aggregate<{ s: number }>([{ $match: { workspaceId: ws, startedAt: { $gte: start, $lt: end }, ...BILLABLE_CALL } }, { $group: { _id: null, s: { $sum: { $ifNull: ["$durationSec", 0] } } } }]),
      // Calls going on right now count too (talk time so far), so a workspace near its limit can't start several
      // more on minutes it doesn't have (review 2026-12-02).
      this.calls.find({ workspaceId: ws, live: true, answeredAt: { $type: "date" }, ...BILLABLE_CALL }, { answeredAt: 1 }).lean(),
    ]);
    const liveSeconds = live.reduce((n, c) => n + Math.min(MAX_CALL_SECONDS, Math.max(0, (now.getTime() - new Date(c.answeredAt as Date).getTime()) / 1000)), 0);
    const currency = (CURRENCIES as readonly string[]).includes(b.currency ?? "") ? (b.currency as Currency) : currencyOf(countryOfZone(w.settings?.timezone ?? "UTC"));
    const isActive = !required || (WORKING_STATUSES as readonly string[]).includes(status);
    const stage: BillingStage = !required ? "unlimited" : isActive ? "active" : b.subscriptionId || b.endedAt ? "ended" : "free";
    const free = stage === "free" || stage === "ended" ? await this.freeUsage(ws, b.freeAi ?? 0) : null;
    return {
      required,
      exempt,
      status,
      stage,
      free,
      active: isActive,
      currency,
      periodStart: start.toISOString(),
      periodEnd: end.toISOString(),
      cancelAtPeriodEnd: Boolean(b.cancelAtPeriodEnd),
      usedSeconds: Math.round((used?.s ?? 0) + liveSeconds),
      includedSeconds: PLAN.minutes * 60,
      numbers: { included: PLAN.includedNumbers, extra: b.extraNumbers ?? 0 },
      canManage: role === "owner" || role === "admin",
      hasBillingAccount: Boolean(b.customerId),
      topupSeconds: Math.max(0, Math.round(b.topupSeconds ?? 0)),
      autoRecharge: (packOf(b.autoRecharge)?.id ?? null) as PackId | null,
      autoRechargeFailed: b.autoRechargeFailed?.at ? { at: b.autoRechargeFailed.at.toISOString(), message: b.autoRechargeFailed.message ?? "" } : null,
      numbersKeptUntil: required && b.endedAt && !(WORKING_STATUSES as readonly string[]).includes(status) ? new Date(b.endedAt.getTime() + NUMBERS_GRACE_DAYS * 86_400_000).toISOString() : null,
    };
  }

  private async cached(ws: Types.ObjectId): Promise<BillingInfo> {
    const k = String(ws);
    const hit = this.cache.get(k);
    if (hit && hit.until > Date.now()) return hit.info;
    const info = await this.info(ws);
    this.cache.set(k, { info, until: Date.now() + 20_000 });
    if (this.cache.size > 5_000) this.cache.clear();
    return info;
  }

  /** Why this workspace can't place a phone call now, or null. Cached for 20 s (the campaign runner asks every tick). */
  async callBlock(ws: Types.ObjectId): Promise<string | null> {
    if (!this.on) return null;
    return callBlock(await this.cached(ws));
  }

  /**
   * For the campaign runner: no subscription = pause the campaign with the reason (someone has to act);
   * minutes used up = just don't dial (it carries on by itself when the subscription renews). Cached 20 s.
   */
  async dialBlock(ws: Types.ObjectId): Promise<{ reason: string; pause: boolean } | null> {
    if (!this.on) return null;
    const info = await this.cached(ws);
    const sub = subscribeBlock(info);
    if (sub) return { reason: sub, pause: true };
    const why = callBlock(info);
    return why ? { reason: why, pause: false } : null;
  }

  /** Refuse (402) a phone call the workspace can't make now. */
  /**
   * Can a call put someone through (live transfer rings a real phone, on our account)? "plan" on the free plan
   * (a browser test call there is free), "minutes" when a paying plan's minutes are gone; null = yes. Cached 20 s.
   */
  async transferBlock(ws: Types.ObjectId): Promise<"plan" | "minutes" | null> {
    if (!this.on) return null;
    const info = await this.cached(ws);
    if (goLiveBlock(info)) return "plan";
    return callBlock(info) ? "minutes" : null;
  }

  async assertCanCall(ws: Types.ObjectId): Promise<void> {
    if (!this.on) return;
    const info = await this.info(ws);
    const plan = goLiveBlock(info);
    if (plan) throw payment(plan);
    // Paying, minutes used up: not an upgrade (there's one plan), so its own code: the screen shows the reason.
    const why = callBlock(info);
    if (why) throw new ApiError(402, "minutes", why);
  }

  /** Refuse (402) what needs a paying workspace: going live, campaigns, numbers. */
  async assertSubscribed(ws: Types.ObjectId): Promise<void> {
    if (!this.on) return;
    const why = goLiveBlock(await this.info(ws));
    if (why) throw payment(why);
  }

  /** What a free workspace has used: agents, browser test-call time, AI builds. */
  private async freeUsage(ws: Types.ObjectId, aiUsed: number): Promise<FreeUsage> {
    const [agents, [tests], live] = await Promise.all([
      this.agents.countDocuments({ workspaceId: ws, deletedAt: null }),
      this.calls.aggregate<{ s: number }>([{ $match: { workspaceId: ws, test: true, toNumber: { $exists: false }, fromNumber: { $exists: false } } }, { $group: { _id: null, s: { $sum: { $ifNull: ["$durationSec", 0] } } } }]),
      this.calls.find({ workspaceId: ws, test: true, live: true, toNumber: { $exists: false }, answeredAt: { $type: "date" } }, { answeredAt: 1 }).lean(),
    ]);
    const now = Date.now();
    const liveSeconds = live.reduce((n, c) => n + Math.min(MAX_CALL_SECONDS, Math.max(0, (now - new Date(c.answeredAt as Date).getTime()) / 1000)), 0);
    return { agents, testSecondsUsed: Math.round((tests?.s ?? 0) + liveSeconds), aiUsed };
  }

  /** Refuse (402) one more of something the free plan limits (an agent, a test call). */
  async assertFree(ws: Types.ObjectId, what: "agent" | "test_call"): Promise<void> {
    if (!this.on) return;
    const why = freeLimitBlock(await this.info(ws), what);
    if (why) throw payment(why);
  }

  /** Browser test-call seconds a free workspace has left (null = no limit). */
  async testSecondsLeft(ws: Types.ObjectId): Promise<number | null> {
    if (!this.on) return null;
    return freeTestSecondsLeft(await this.info(ws));
  }

  /** One AI build (Write with AI, Change with AI, translating): counted on the free plan, refused past its allowance. */
  async useAi(ws: Types.ObjectId, uses = 1): Promise<void> {
    if (!this.on) return;
    const info = await this.info(ws);
    if (!onFreePlan(info)) return;
    // `uses` at once (a document build counts as several): only if they all fit.
    const res = await this.workspaces.updateOne({ _id: ws, $or: [{ "billing.freeAi": { $lte: FREE_PLAN.aiUses - uses } }, ...(uses <= FREE_PLAN.aiUses ? [{ "billing.freeAi": { $exists: false } }] : [])] }, { $inc: { "billing.freeAi": uses } });
    if (!res.modifiedCount) throw payment(freeLimitBlock({ ...info, free: { ...info.free!, aiUsed: FREE_PLAN.aiUses } }, "ai")!);
  }

  /** A member can't pay: email the owners and admins that they'd like to go live (once a day per workspace). */
  async askOwners(ws: Types.ObjectId, by: { email: string }, what: string): Promise<{ asked: boolean }> {
    const claim = await this.workspaces.findOneAndUpdate({ _id: ws, $or: [{ "billing.askedOwnersAt": { $lt: new Date(Date.now() - 86_400_000) } }, { "billing.askedOwnersAt": { $exists: false } }, { "billing.askedOwnersAt": null }] }, { $set: { "billing.askedOwnersAt": new Date() } }, { new: true, projection: { name: 1 } }).lean();
    if (!claim) return { asked: false };
    const people = await this.members.find({ workspaceId: ws, role: { $in: ["owner", "admin"] } }, { userId: 1 }).lean();
    const emails = (await this.users.find({ _id: { $in: people.map((m) => m.userId) } }, { email: 1 }).lean()).map((u) => u.email);
    await this.mailer.sendUpgradeAsk(emails, { workspace: claim.name as string, by: by.email, what });
    return { asked: true };
  }

  // ---- subscribing and managing ----

  /** A Stripe Checkout page for the plan, in the workspace's currency. */
  async checkout(ws: Types.ObjectId, user: { email: string }, next: string | null = null): Promise<{ url: string }> {
    const info = await this.info(ws);
    if (!info.required) throw conflict(info.exempt ? "This workspace doesn't need a subscription." : "Billing isn't set up on this server.");
    if (info.active) throw conflict("This workspace is already subscribed.");
    const stripe = this.stripe();
    const { plan, extraNumber } = await this.loadPrices();
    const customer = await this.customerOf(ws, user.email);
    // Paid already, and we haven't heard yet (a slow webhook, a failed after-checkout): take that one, never a
    // second $200 subscription (review 2026-12-02). And only the newest Checkout page can be paid: older open
    // ones (another tab) are closed.
    const existing = (await stripe.subscriptions.list({ customer, status: "all", limit: 20 })).data.find((sub) => (WORKING_STATUSES as readonly string[]).includes(sub.status) && sub.items.data.some((i) => i.price.lookup_key === PRICE_KEYS.plan));
    if (existing) {
      await this.syncSubscription(existing.id);
      throw conflict("This workspace is already subscribed. Reload the page.");
    }
    for (const open of (await stripe.checkout.sessions.list({ customer, status: "open", limit: 20 })).data) await stripe.checkout.sessions.expire(open.id).catch(() => undefined);
    // Subscribing again with numbers still kept (review 2026-12-02: extras went unbilled): each one past the
    // included one is on the new subscription from the start.
    const own = await this.numbers.countDocuments({ workspaceId: ws, provider: "telnyx", status: "active", shared: { $ne: true } });
    const extras = Math.max(0, own - PLAN.includedNumbers);
    const app = this.env.APP_URL.replace(/\/$/, "");
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: String(ws),
      currency: info.currency,
      // The price is $200 in US, Australian or Canadian dollars (owner): no conversion to the visitor's
      // own currency (the account has Adaptive Pricing on: a test checkout from Pakistan showed PKR).
      adaptive_pricing: { enabled: false },
      line_items: [{ price: plan.id, quantity: 1 }, ...(extras ? [{ price: extraNumber.id, quantity: extras }] : [])],
      subscription_data: { metadata: { workspaceId: String(ws) } },
      metadata: { workspaceId: String(ws) },
      allow_promotion_codes: true,
      // Back where they were (owner 2026-12-03: "Go live" → pay → that agent, carrying on), else Billing.
      success_url: `${app}/settings/billing?checkout={CHECKOUT_SESSION_ID}${next ? `&next=${encodeURIComponent(next)}` : ""}`,
      cancel_url: `${app}${next ? next.split("?")[0] : "/settings/billing"}`,
    });
    if (!session.url) throw new ApiError(502, "stripe", "Stripe didn't return a checkout page. Try again.");
    return { url: session.url };
  }

  /** Stripe's billing portal: card, invoices, cancel. */
  async portal(ws: Types.ObjectId): Promise<{ url: string }> {
    const w = await this.workspaces.findById(ws, { billing: 1 }).lean();
    if (!w?.billing?.customerId) throw conflict("There's no billing account for this workspace yet: subscribe first.");
    const session = await this.stripe().billingPortal.sessions.create({ customer: w.billing.customerId, configuration: await this.portalSettings(), return_url: `${this.env.APP_URL.replace(/\/$/, "")}/settings/billing` });
    return { url: session.url };
  }

  /** Minti's own portal settings (tagged app=lisna by scripts/stripe-setup.mjs): the account's default ones are Forktime's. */
  private portalId: string | null = null;
  private async portalSettings(): Promise<string> {
    if (this.portalId) return this.portalId;
    const all = await this.stripe().billingPortal.configurations.list({ active: true, limit: 100 });
    const mine = all.data.find((c) => c.metadata?.app === "lisna");
    if (!mine) throw new ApiError(503, "billing_off", "Minti's billing portal isn't set up in Stripe yet (run scripts/stripe-setup.mjs).");
    return (this.portalId = mine.id);
  }

  /** Back from Checkout: read the session and copy its subscription now, without waiting for the webhook. */
  async afterCheckout(ws: Types.ObjectId, sessionId: string): Promise<void> {
    const session = await this.stripe().checkout.sessions.retrieve(sessionId);
    if (session.client_reference_id !== String(ws)) throw notFound("That checkout");
    if (session.mode === "payment") return void (await this.creditSession(session));
    const sub = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
    if (sub) await this.syncSubscription(sub);
  }

  // ---- minute packs (owner 2026-12-11) ----

  /**
   * A Stripe Checkout page for a pack of minutes. Priced in US dollars (owner 2026-12-11); Adaptive Pricing shows and
   * charges it in the customer's own currency, converted by Stripe, and we receive the dollars. The card is kept for
   * auto top-up.
   */
  async buyMinutes(ws: Types.ObjectId, user: { email: string }, packId: string): Promise<{ url: string }> {
    const pack = topupOf(packId);
    if (!pack) throw notFound("That pack");
    const info = await this.info(ws);
    if (!info.required) throw conflict(info.exempt ? "This workspace doesn't pay for minutes." : "Billing isn't set up on this server.");
    if (!info.active) throw payment("Minutes come with the Minti plan: subscribe first, then buy more when you need them.");
    const customer = await this.customerOf(ws, user.email);
    const app = this.env.APP_URL.replace(/\/$/, "");
    const meta = { workspaceId: String(ws), kind: "minutes", pack: pack.id };
    const session = await this.stripe().checkout.sessions.create({
      mode: "payment",
      customer,
      client_reference_id: String(ws),
      currency: PACK_CURRENCY,
      adaptive_pricing: { enabled: true },
      // One product for every top-up, so a coupon can be limited to it in Stripe; the minutes are said above the button.
      line_items: [{ quantity: 1, price_data: { currency: PACK_CURRENCY, unit_amount: pack.price * 100, product: await this.minutesProduct() } }],
      // Promotion codes (owner 2026-12-11): a code lowers the price; they still get the pack's minutes.
      allow_promotion_codes: true,
      custom_text: { submit: { message: `You get ${pack.minutes.toLocaleString("en-US")} call minutes. They don't expire and are used once your plan's monthly minutes are gone.` } },
      // Saved on the customer, so auto top-up can charge it later without them there.
      payment_intent_data: { setup_future_usage: "off_session", metadata: meta, description: `${pack.minutes} Minti call minutes` },
      metadata: meta,
      success_url: `${app}/settings/billing?minutes={CHECKOUT_SESSION_ID}`,
      cancel_url: `${app}/settings/billing`,
    });
    if (!session.url) throw new ApiError(502, "stripe", "Stripe didn't return a checkout page. Try again.");
    return { url: session.url };
  }

  private minutesProductId: Promise<string> | null = null;
  /** The Stripe product every top-up is sold as ("Minti call minutes", tagged app=lisna), made the first time. */
  private minutesProduct(): Promise<string> {
    this.minutesProductId ??= (async () => {
      const stripe = this.stripe();
      const found = await stripe.products.search({ query: "metadata['minti_kind']:'minutes' AND active:'true'", limit: 1 });
      if (found.data[0]) return found.data[0].id;
      const made = await stripe.products.create({ name: "Minti call minutes", description: "Call minutes for Minti. They don't expire.", metadata: { app: "lisna", minti_kind: "minutes" } });
      return made.id;
    })().catch((err) => {
      this.minutesProductId = null;
      throw err;
    });
    return this.minutesProductId;
  }

  /** A paid minutes Checkout: credit its pack (once). */
  private async creditSession(session: Stripe.Checkout.Session): Promise<boolean> {
    if (session.metadata?.kind !== "minutes" || session.payment_status !== "paid") return false;
    const ws = session.metadata.workspaceId;
    const payment = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? session.id;
    if (!ws || !Types.ObjectId.isValid(ws)) return false;
    return this.creditPack(new Types.ObjectId(ws), session.metadata.pack ?? "", payment);
  }

  /** Add a pack's minutes for a payment, once per payment (one atomic update: the webhook and the return can't both credit it). */
  async creditPack(ws: Types.ObjectId, packId: string, paymentId: string): Promise<boolean> {
    const pack = topupOf(packId);
    if (!pack) {
      this.log.warn(`payment ${paymentId}: unknown pack ${packId}`);
      return false;
    }
    const res = await this.workspaces.updateOne(
      { _id: ws, "billing.topupPayments": { $ne: paymentId } },
      // A fresh minutes email can go once these run low too.
      { $inc: { "billing.topupSeconds": pack.minutes * 60 }, $push: { "billing.topupPayments": { $each: [paymentId], $slice: -50 } }, $unset: { "billing.minutesAlert": "" } },
    );
    this.cache.delete(String(ws));
    if (res.modifiedCount) this.log.log(`workspace ${String(ws)}: +${pack.minutes} minutes (${paymentId})`);
    return res.modifiedCount > 0;
  }

  /** Talk time of this period's finished phone calls (live ones aren't settled yet). */
  private async endedSeconds(ws: Types.ObjectId, start: Date, end: Date): Promise<number> {
    const [used] = await this.calls.aggregate<{ s: number }>([{ $match: { workspaceId: ws, live: { $ne: true }, startedAt: { $gte: start, $lt: end }, ...BILLABLE_CALL } }, { $group: { _id: null, s: { $sum: { $ifNull: ["$durationSec", 0] } } } }]);
    return used?.s ?? 0;
  }

  /**
   * After a phone call: take what this period's calls used past the plan's minutes off the bought minutes. The
   * period's total taken is kept (`billing.overflow`), so each second is taken once whatever order calls end in;
   * the update only applies if nobody else changed the balance meanwhile (else it reads again).
   */
  async settleTopups(ws: Types.ObjectId, now = new Date()): Promise<void> {
    if (!this.on) return;
    for (let i = 0; i < 4; i++) {
      const w = await this.workspaces.findById(ws, { billing: 1, createdAt: 1 }).lean();
      if (!w || this.exempt(w)) return;
      const b = w.billing ?? ({} as NonNullable<WorkspaceRow["billing"]>);
      const status = (b.status || "none") as SubscriptionStatus;
      const working = (WORKING_STATUSES as readonly string[]).includes(status);
      const { start, end } = b.periodStart && b.periodEnd && (b.periodEnd > now || working) ? currentPeriod(b.periodStart, b.periodEnd, now) : calendarMonth(now);
      const total = overflowSeconds(await this.endedSeconds(ws, start, end), PLAN.minutes * 60);
      const samePeriod = b.overflow?.periodStart && new Date(b.overflow.periodStart).getTime() === start.getTime();
      const taken = samePeriod ? (b.overflow?.seconds ?? 0) : 0;
      if (total <= taken) return;
      const balance = Math.max(0, b.topupSeconds ?? 0);
      // Past what was bought (calls already going when it ran out): not taken from the next pack.
      const take = Math.min(total - taken, balance);
      const res = await this.workspaces.updateOne(
        { _id: ws, "billing.topupSeconds": b.topupSeconds == null ? { $in: [null, 0] } : b.topupSeconds, ...(b.overflow?.periodStart ? { "billing.overflow.periodStart": b.overflow.periodStart, "billing.overflow.seconds": b.overflow.seconds } : { "billing.overflow.periodStart": { $exists: false } }) },
        { $set: { "billing.overflow": { periodStart: start, seconds: total }, "billing.topupSeconds": balance - take } },
      );
      if (res.modifiedCount) {
        this.cache.delete(String(ws));
        return;
      }
    }
    this.log.warn(`workspace ${String(ws)}: bought minutes not settled (kept changing)`);
  }

  /** Turn auto top-up on (a pack) or off (null). It needs a card on file: one used to subscribe or buy minutes. */
  async setAutoRecharge(ws: Types.ObjectId, packId: string | null): Promise<void> {
    if (packId === null) {
      await this.workspaces.updateOne({ _id: ws }, { $unset: { "billing.autoRecharge": "" } });
      return void this.cache.delete(String(ws));
    }
    const pack = packOf(packId);
    if (!pack) throw notFound("That pack");
    const info = await this.info(ws);
    if (!info.required) throw conflict("This workspace doesn't pay for minutes.");
    if (!info.active) throw payment("Auto top-up comes with the Minti plan: subscribe first.");
    const w = await this.workspaces.findById(ws, { billing: 1 }).lean();
    if (!w?.billing?.customerId || !(await this.cardOf(w.billing.customerId, w.billing.subscriptionId))) throw conflict("There's no card on file yet. Buy a pack of minutes once, and auto top-up uses that card.");
    await this.workspaces.updateOne({ _id: ws }, { $set: { "billing.autoRecharge": pack.id }, $unset: { "billing.autoRechargeFailed": "" } });
    this.cache.delete(String(ws));
    await this.maybeRecharge(ws); // already low: top up now
  }

  /** The card to charge without them there: the subscription's, else the customer's default, else their newest card. */
  private async cardOf(customer: string, subscriptionId?: string | null): Promise<string | null> {
    const stripe = this.stripe();
    const id = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : x?.id ?? null);
    if (subscriptionId) {
      const sub = await stripe.subscriptions.retrieve(subscriptionId).catch(() => null);
      const pm = id(sub?.default_payment_method as string | { id: string } | null | undefined);
      if (pm) return pm;
    }
    const c = await stripe.customers.retrieve(customer).catch(() => null);
    const pm = c && !("deleted" in c && c.deleted) ? id((c as Stripe.Customer).invoice_settings?.default_payment_method as string | { id: string } | null | undefined) : null;
    if (pm) return pm;
    const cards = await stripe.paymentMethods.list({ customer, type: "card", limit: 1 }).catch(() => null);
    return cards?.data[0]?.id ?? null;
  }

  /**
   * Auto top-up: when it's on and fewer than 25 minutes are left, charge the saved card for its pack and add the
   * minutes. One at a time (`billing.recharging`): a call that ended while the card was being charged saw the minutes
   * still low and charged again (2026-12-25), so what's left is read again once it's this one's turn. At most
   * AUTO_RECHARGES_PER_DAY a day.
   * A refused card turns it off and says why on Plan and usage.
   */
  async maybeRecharge(ws: Types.ObjectId): Promise<"charged" | "failed" | null> {
    if (!this.on || !autoRechargeDue(await this.info(ws))) return null;
    const since = new Date();
    const turn = await this.workspaces.updateOne(
      { _id: ws, $or: [{ "billing.recharging": null }, { "billing.recharging": { $lt: new Date(since.getTime() - RECHARGE_STUCK_MS) } }] },
      { $set: { "billing.recharging": since } },
    );
    if (!turn.modifiedCount) return null;
    try {
      return await this.recharge(ws);
    } finally {
      await this.workspaces.updateOne({ _id: ws, "billing.recharging": since }, { $unset: { "billing.recharging": "" } });
    }
  }

  private async recharge(ws: Types.ObjectId): Promise<"charged" | "failed" | null> {
    const info = await this.info(ws);
    if (!autoRechargeDue(info)) return null;
    const pack = packOf(info.autoRecharge)!;
    const w = await this.workspaces.findById(ws, { billing: 1 }).lean();
    const b = w?.billing;
    if (!b?.customerId) return null;
    const day = new Date().toISOString().slice(0, 10);
    const count = b.recharges?.day === day ? (b.recharges.count ?? 0) : 0;
    if (count >= AUTO_RECHARGES_PER_DAY) return null;
    const claim = await this.workspaces.updateOne(
      { _id: ws, "billing.autoRecharge": pack.id, ...(count ? { "billing.recharges.day": day, "billing.recharges.count": count } : { "billing.recharges.day": { $ne: day } }) },
      { $set: { "billing.recharges": { day, count: count + 1 } } },
    );
    if (!claim.modifiedCount) return null;
    const fail = async (message: string) => {
      await this.workspaces.updateOne({ _id: ws }, { $unset: { "billing.autoRecharge": "" }, $set: { "billing.autoRechargeFailed": { at: new Date(), message } } });
      this.cache.delete(String(ws));
      this.log.warn(`workspace ${String(ws)}: auto top-up failed: ${message}`);
      return "failed" as const;
    };
    const card = await this.cardOf(b.customerId, b.subscriptionId);
    if (!card) return fail("There's no card on file.");
    try {
      const pi = await this.stripe().paymentIntents.create(
        {
          amount: pack.price * 100,
          currency: PACK_CURRENCY,
          customer: b.customerId,
          payment_method: card,
          off_session: true,
          confirm: true,
          description: `${pack.minutes} Minti call minutes (auto top-up)`,
          metadata: { workspaceId: String(ws), kind: "minutes", pack: pack.id, auto: "yes" },
        },
        { idempotencyKey: `minti-recharge-${String(ws)}-${day}-${count + 1}` },
      );
      if (pi.status !== "succeeded") return fail("The bank asked to confirm the payment, so it didn't go through.");
      await this.creditPack(ws, pack.id, pi.id);
      return "charged";
    } catch (err) {
      return fail(isCardRefusal(err) ? "The card was declined." : err instanceof Error ? err.message.slice(0, 200) : "The payment didn't go through.");
    }
  }

  private async customerOf(ws: Types.ObjectId, email: string): Promise<string> {
    const w = await this.workspaces.findById(ws, { name: 1, billing: 1 }).lean();
    if (!w) throw notFound("That workspace");
    if (w.billing?.customerId) return w.billing.customerId;
    const c = await this.stripe().customers.create({ email, name: w.name, metadata: { workspaceId: String(ws) } }, { idempotencyKey: `lisna-customer-${String(ws)}` });
    // Two clicks at once: the first saved customer wins (the idempotency key makes it the same one anyway).
    await this.workspaces.updateOne({ _id: ws, "billing.customerId": { $exists: false } }, { $set: { "billing.customerId": c.id } });
    const again = await this.workspaces.findById(ws, { billing: 1 }).lean();
    return again?.billing?.customerId ?? c.id;
  }

  /**
   * Charge for `count` extra numbers on the workspace's subscription (owner 2026-12-02: 10 a month each,
   * in the subscription's currency). 0 removes the line. Stripe prorates the change. An exempt workspace,
   * or one without a subscription, isn't charged.
   */
  async setExtraNumbers(ws: Types.ObjectId, count: number): Promise<void> {
    if (!this.on) return;
    const w = await this.workspaces.findById(ws, { billing: 1, createdAt: 1 }).lean();
    if (!w || this.exempt(w) || !w.billing?.subscriptionId) return;
    const stripe = this.stripe();
    const sub = await stripe.subscriptions.retrieve(w.billing.subscriptionId);
    if (!(WORKING_STATUSES as readonly string[]).includes(sub.status)) return;
    const item = sub.items.data.find((i) => i.price.lookup_key === PRICE_KEYS.extraNumber);
    // A new number is paid for at once (owner 2026-12-02: we pay Telnyx the day we buy): the rest of this
    // month is invoiced and charged now, and a refused card refuses the change (Stripe answers 402, see
    // isCardRefusal). One given back is credited to the next invoice.
    const more = { proration_behavior: "always_invoice", payment_behavior: "error_if_incomplete" } as const;
    if (count <= 0) {
      if (item) await stripe.subscriptionItems.del(item.id, { proration_behavior: "create_prorations" });
    } else if (item) {
      if (item.quantity !== count) await stripe.subscriptionItems.update(item.id, { quantity: count, ...(count > (item.quantity ?? 0) ? more : { proration_behavior: "create_prorations" }) });
    } else {
      const { extraNumber } = await this.loadPrices();
      await stripe.subscriptionItems.create({ subscription: sub.id, price: extraNumber.id, quantity: count, ...more });
    }
    await this.syncSubscription(sub.id);
  }

  // ---- keeping our copy right ----

  /** Read a subscription from Stripe and copy it onto its workspace. */
  async syncSubscription(subscriptionId: string): Promise<void> {
    const sub = await this.stripe().subscriptions.retrieve(subscriptionId);
    const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
    const byMeta = sub.metadata?.workspaceId && Types.ObjectId.isValid(sub.metadata.workspaceId) ? await this.workspaces.findById(sub.metadata.workspaceId, { billing: 1 }).lean() : null;
    const w = byMeta ?? (await this.workspaces.findOne({ "billing.customerId": customer }, { billing: 1 }).lean());
    if (!w) return void this.log.warn(`subscription ${sub.id}: no workspace for customer ${customer}`);
    const current = w.billing?.subscriptionId;
    const working = (WORKING_STATUSES as readonly string[]).includes(sub.status);
    // An older, ended subscription never overwrites the one in use.
    if (current && current !== sub.id && !working) return;
    const planItem = sub.items.data.find((i) => i.price.lookup_key === PRICE_KEYS.plan) ?? sub.items.data[0];
    const extra = sub.items.data.find((i) => i.price.lookup_key === PRICE_KEYS.extraNumber);
    await this.workspaces.updateOne(
      { _id: w._id },
      {
        $set: {
          "billing.customerId": customer,
          "billing.subscriptionId": sub.id,
          "billing.status": sub.status,
          "billing.currency": sub.currency,
          "billing.periodStart": planItem ? new Date(planItem.current_period_start * 1000) : null,
          "billing.periodEnd": planItem ? new Date(planItem.current_period_end * 1000) : null,
          "billing.cancelAtPeriodEnd": Boolean(sub.cancel_at_period_end || sub.cancel_at),
          "billing.extraNumbers": extra?.quantity ?? 0,
          // When it stopped working (kept from the first event that said so), or cleared: numbers are released later.
          "billing.endedAt": working ? null : (w.billing?.endedAt ?? new Date()),
        },
      },
    );
    this.cache.delete(String(w._id));
    this.log.log(`workspace ${String(w._id)} subscription ${sub.id}: ${sub.status}`);
  }

  /** A signed event from Stripe. Unsigned or wrongly signed: 400. */
  async webhook(rawBody: Buffer | undefined, signature: string | undefined): Promise<void> {
    if (!this.env.STRIPE_WEBHOOK_SECRET) throw new ApiError(503, "billing_off", "Stripe webhooks aren't set up on this server.");
    let event: Stripe.Event;
    try {
      event = this.stripe().webhooks.constructEvent(rawBody ?? Buffer.alloc(0), signature ?? "", this.env.STRIPE_WEBHOOK_SECRET);
    } catch {
      throw new ApiError(400, "bad_signature", "That isn't a signed Stripe event.");
    }
    if ((event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") && event.data.object.mode === "payment") {
      await this.creditSession(event.data.object);
      return;
    }
    const sub = subscriptionOfEvent(event);
    if (sub) await this.syncSubscription(sub);
  }
}

/** The subscription an event is about, for the events that change what a workspace has. */
export function subscriptionOfEvent(event: Stripe.Event): string | null {
  const id = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : x?.id ?? null);
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return event.data.object.mode === "subscription" ? id(event.data.object.subscription) : null;
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
      return event.data.object.id;
    case "invoice.paid":
    case "invoice.payment_failed":
      return id(event.data.object.parent?.subscription_details?.subscription);
    default:
      return null;
  }
}

/** Stripe refused to charge the card for a change (402: declined, or the bank wants the customer to confirm). */
export function isCardRefusal(err: unknown): boolean {
  const e = err as { statusCode?: number; type?: string } | null;
  return Boolean(e && (e.statusCode === 402 || e.type === "StripeCardError"));
}
