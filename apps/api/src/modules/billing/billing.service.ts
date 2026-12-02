// The Lisna subscription (owner 2026-12-02): Stripe Checkout to subscribe, Stripe's portal to change
// the card, see invoices or cancel, webhooks to keep the workspace's copy right. Stripe is the truth:
// every sync reads the subscription fresh, so events arriving twice or out of order do no harm.
// Minutes are phone-call talk time this period, counted from our calls (no metering at Stripe: no top-ups).

import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Types } from "mongoose";
import Stripe from "stripe";
import { CURRENCIES, NUMBERS_GRACE_DAYS, PLAN, PRICE_KEYS, WORKING_STATUSES, calendarMonth, currentPeriod, callBlock, currencyOf, subscribeBlock, type BillingInfo, type Currency, type SubscriptionStatus } from "@outreach/core/billing";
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

const payment = (message: string) => new ApiError(402, "subscribe", message);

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
  ) {}

  /** This server charges (Stripe is set up). */
  get on(): boolean {
    return Boolean(this.env.STRIPE_SECRET_KEY);
  }

  private stripe(): Stripe {
    if (!this.env.STRIPE_SECRET_KEY) throw new ApiError(503, "billing_off", "Billing isn't set up on this server.");
    this.client ??= new Stripe(this.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, appInfo: { name: "Lisna" } });
    return this.client;
  }

  private loadPrices(): Promise<Prices> {
    this.prices ??= this.stripe()
      .prices.list({ lookup_keys: [PRICE_KEYS.plan, PRICE_KEYS.extraNumber], active: true, expand: ["data.currency_options"] })
      .then((r) => {
        const plan = r.data.find((p) => p.lookup_key === PRICE_KEYS.plan);
        const extraNumber = r.data.find((p) => p.lookup_key === PRICE_KEYS.extraNumber);
        if (!plan || !extraNumber) throw new ApiError(503, "billing_off", "Lisna's prices aren't set up in Stripe yet (run scripts/stripe-setup.mjs).");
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
    return {
      required,
      exempt,
      status,
      active: !required || (WORKING_STATUSES as readonly string[]).includes(status),
      currency,
      periodStart: start.toISOString(),
      periodEnd: end.toISOString(),
      cancelAtPeriodEnd: Boolean(b.cancelAtPeriodEnd),
      usedSeconds: Math.round((used?.s ?? 0) + liveSeconds),
      includedSeconds: PLAN.minutes * 60,
      numbers: { included: PLAN.includedNumbers, extra: b.extraNumbers ?? 0 },
      canManage: role === "owner" || role === "admin",
      hasBillingAccount: Boolean(b.customerId),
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
  async assertCanCall(ws: Types.ObjectId): Promise<void> {
    if (!this.on) return;
    const why = callBlock(await this.info(ws));
    if (why) throw payment(why);
  }

  /** Refuse (402) paid work (test calls, AI writing) without a subscription. */
  async assertSubscribed(ws: Types.ObjectId): Promise<void> {
    if (!this.on) return;
    const why = subscribeBlock(await this.cached(ws));
    if (why) throw payment(why);
  }

  // ---- subscribing and managing ----

  /** A Stripe Checkout page for the plan, in the workspace's currency. */
  async checkout(ws: Types.ObjectId, user: { email: string }): Promise<{ url: string }> {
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
      success_url: `${app}/settings/billing?checkout={CHECKOUT_SESSION_ID}`,
      cancel_url: `${app}/settings/billing`,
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

  /** Lisna's own portal settings (tagged app=lisna by scripts/stripe-setup.mjs): the account's default ones are Forktime's. */
  private portalId: string | null = null;
  private async portalSettings(): Promise<string> {
    if (this.portalId) return this.portalId;
    const all = await this.stripe().billingPortal.configurations.list({ active: true, limit: 100 });
    const mine = all.data.find((c) => c.metadata?.app === "lisna");
    if (!mine) throw new ApiError(503, "billing_off", "Lisna's billing portal isn't set up in Stripe yet (run scripts/stripe-setup.mjs).");
    return (this.portalId = mine.id);
  }

  /** Back from Checkout: read the session and copy its subscription now, without waiting for the webhook. */
  async afterCheckout(ws: Types.ObjectId, sessionId: string): Promise<void> {
    const session = await this.stripe().checkout.sessions.retrieve(sessionId);
    if (session.client_reference_id !== String(ws)) throw notFound("That checkout");
    const sub = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
    if (sub) await this.syncSubscription(sub);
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
