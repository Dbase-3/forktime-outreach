// Buying and giving back real numbers (owner 2026-12-02): any country Telnyx sells in, on Forktime's
// Telnyx account. One number comes with the subscription; each extra one is added to the workspace's
// Stripe subscription at 10 a month (BillingService.setExtraNumbers). Spends money, so: NUMBER_BUY=on,
// a subscription (or an exempt workspace), a cap on what a number may cost us, a daily cap across Minti,
// one purchase at a time in this process, and only numbers this workspace was just shown in a search.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Types } from "mongoose";
import { localNumber, phoneParts } from "@outreach/core/phone";
import { CARRIER_KIND, KIND_LABEL, extraNumbers, namesOf, nextNumberIs, type NumberKind } from "@outreach/core/numbers";
import { NUMBERS_GRACE_DAYS, PLAN, WORKING_STATUSES } from "@outreach/core/billing";
import { ENV, type Env } from "../../config/env";
import { ApiError, conflict, notFound, unprocessable } from "../../common/errors";
import type { M } from "../../db/models";
import { BillingService, isCardRefusal } from "../billing/billing.service";
import { InboundLine } from "./inbound-line.service";
import { TelnyxClient, TelnyxError } from "./telnyx";

const ORDER_WAIT_MS = 30_000;
const ORDER_POLL_MS = 2_000;
const OFFER_TTL_MS = 20 * 60_000;
const DAY_MS = 86_400_000;
const cardRefused = (message: string) => new ApiError(402, "card_refused", message);
/** A number can't go while agents use it: names them all (they can share one). */
export const inUse = (agents: { draft?: unknown }[]) => conflict(`${namesOf(agents.map((a) => a.draft as { name: string }))} ${agents.length > 1 ? "use this number. Give them" : "uses this number. Give it"} another number first.`);

export interface NumberOffer {
  e164: string;
  display: string;
  country: string;
  kind: NumberKind;
  area?: string;
  locality: string | null;
  /** The plan's included number, or an extra one at 10 a month. */
  price: "included" | "extra";
}

type Shown = { country: string; kind: NumberKind; area?: string; monthlyUsd: number; until: number; price: "included" | "extra" };

const countryName = (code: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

export const displayOf = (e164: string) => localNumber(e164);
/** Telnyx lists towns in capitals: "CANBERRA" → "Canberra". */
const townCase = (s: string | null) => (s ? s.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase()) : null);


/** Numbers one workspace may order in a day. */
const BUYS_PER_WORKSPACE_DAY = 5;
@Injectable()
export class NumberBuying {
  private readonly log = new Logger(NumberBuying.name);
  private chain: Promise<unknown> = Promise.resolve();
  /** What each workspace was shown, so a buy can only be one of those, at the price we checked. */
  private readonly shown = new Map<string, Map<string, Shown>>();
  /** Tests swap in a fake. */
  telnyxFactory = (): Pick<TelnyxClient, "search" | "order" | "orderStatus" | "find" | "release" | "requirements" | "setConnection"> => new TelnyxClient(this.env.TELNYX_API_KEY!);
  /** Tests make the wait for an order short. */
  pollMs = ORDER_POLL_MS;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("NumberOrder") private readonly orders: M<"NumberOrder">,
    private readonly billing: BillingService,
    private readonly inbound: InboundLine,
  ) {}

  /** Real numbers can be bought on this server. */
  get on(): boolean {
    return this.env.NUMBER_BUY === "on" && Boolean(this.env.TELNYX_API_KEY && this.env.TELNYX_CONNECTION_ID) && this.inbound.ready;
  }

  private owned(ws: Types.ObjectId) {
    // The shared Minti line is a Telnyx number too: never counted as bought.
    return this.numbers.countDocuments({ workspaceId: ws, provider: "telnyx", status: "active", shared: { $ne: true } });
  }

  /** What the carrier needs before selling here, cached a day per country and type. */
  private readonly paperwork = new Map<string, { names: string[]; until: number }>();
  async documentsFor(country: string, kind: NumberKind): Promise<string[]> {
    const k = `${country}:${kind}`;
    const hit = this.paperwork.get(k);
    if (hit && hit.until > Date.now()) return hit.names;
    // Couldn't ask: say so, never "no documents needed" (review 2026-12-02: a number that needs them could be ordered).
    const names = await this.telnyxFactory().requirements(country, CARRIER_KIND[kind]).catch(() => {
      throw new ApiError(502, "carrier", "The phone company didn't answer. Try again in a moment.");
    });
    this.paperwork.set(k, { names, until: Date.now() + DAY_MS });
    return names;
  }

  async search(ws: Types.ObjectId, q: { country: string; kind: NumberKind; area: string }): Promise<NumberOffer[]> {
    const documents = await this.documentsFor(q.country, q.kind);
    if (documents.length) {
      throw new ApiError(409, "needs_documents", `${countryName(q.country)} ${KIND_LABEL[q.kind].toLowerCase()} numbers need documents before the phone company will sell one. We can set one up with you.`, { documents });
    }
    const found = await this.telnyxFactory()
      .search({ country: q.country, type: CARRIER_KIND[q.kind], area: q.area || undefined, limit: 30 })
      .catch((err) => {
        // Telnyx refuses a country or type it doesn't sell as a 4xx: that's "none here", not a failure.
        if (err instanceof TelnyxError && err.status < 500) return [];
        throw new ApiError(502, "carrier", "The phone company didn't answer. Try again in a moment.");
      });
    // Both what it costs us a month and what it costs us to buy (review 2026-12-02: the upfront fee wasn't checked).
    const cheap = found.filter((n) => Number.isFinite(n.monthlyUsd) && n.monthlyUsd <= this.env.NUMBER_MAX_MONTHLY_USD && (!Number.isFinite(n.upfrontUsd) || n.upfrontUsd <= this.env.NUMBER_MAX_MONTHLY_USD));
    const taken = new Set((await this.numbers.find({ e164: { $in: cheap.map((n) => n.e164) } }, { e164: 1 }).lean()).map((n) => n.e164));
    const offers = cheap.filter((n) => !taken.has(n.e164)).slice(0, 8);
    const price = nextNumberIs(await this.owned(ws));
    const mine = this.shown.get(String(ws)) ?? new Map<string, Shown>();
    const until = Date.now() + OFFER_TTL_MS;
    for (const [k, v] of mine) if (v.until < Date.now()) mine.delete(k);
    for (const o of offers) mine.set(o.e164, { country: q.country, kind: q.kind, ...(q.area ? { area: q.area } : {}), monthlyUsd: o.monthlyUsd, until, price });
    this.shown.set(String(ws), mine);
    if (this.shown.size > 2_000) this.shown.clear();
    return offers.map((o) => ({ e164: o.e164, display: displayOf(o.e164), country: q.country, kind: q.kind, ...(q.area ? { area: q.area } : {}), locality: townCase(o.locality), price }));
  }

  /** Buy one of the numbers this workspace was just shown. */
  buy(ws: Types.ObjectId, e164: string) {
    const turn = this.chain.then(() => this.doBuy(ws, e164));
    this.chain = turn.catch(() => undefined);
    return turn;
  }

  private async doBuy(ws: Types.ObjectId, e164: string) {
    await this.billing.assertSubscribed(ws);
    const offer = this.shown.get(String(ws))?.get(e164);
    if (!offer || offer.until < Date.now()) throw unprocessable("Search again: that list is out of date.");
    if (await this.numbers.exists({ e164 })) throw conflict("That number has just been taken. Pick another.");
    // Shown as included, but the included number has been taken since: never charge for what was called free.
    if (offer.price === "included" && nextNumberIs(await this.owned(ws)) === "extra") throw conflict(`Search again: your included number is in use now, so another one is ${PLAN.extraNumberMonthly} a month.`);
    this.refuseTestMode();
    // Orders placed, not numbers still held: buying and releasing over and over still counts (review 2026-12-02).
    const since = new Date(Date.now() - DAY_MS);
    const [today, mineToday] = await Promise.all([this.orders.countDocuments({ createdAt: { $gte: since } }), this.orders.countDocuments({ workspaceId: ws, createdAt: { $gte: since } })]);
    if (today >= this.env.NUMBER_BUY_DAILY_CAP) throw new ApiError(429, "slow_down", "Minti has bought a lot of numbers today. Try again tomorrow, or contact us.");
    if (mineToday >= BUYS_PER_WORKSPACE_DAY) throw new ApiError(429, "slow_down", `That's ${BUYS_PER_WORKSPACE_DAY} numbers today for this workspace. Try again tomorrow, or contact us.`);

    const telnyx = this.telnyxFactory();
    const log = await this.orders.create({ workspaceId: ws, e164, status: "placed", offer: { country: offer.country, kind: offer.kind, area: offer.area ?? null, monthlyUsd: offer.monthlyUsd } });
    let order: { orderId: string; status: string };
    try {
      order = await telnyx.order({ e164, connectionId: this.env.TELNYX_CONNECTION_ID!, reference: `minti:${String(ws)}` });
    } catch (err) {
      if (err instanceof TelnyxError && err.status < 500) {
        await this.orders.updateOne({ _id: log._id }, { $set: { status: "failed" } });
        throw conflict(`That number can't be bought: ${err.message}. Pick another.`);
      }
      // We can't tell whether it went through: never order again (it could mean paying twice). The worker checks
      // the account and files the number if it did (checkPendingOrders).
      await this.orders.updateOne({ _id: log._id }, { $set: { status: "pending" } });
      this.log.error(`order for ${e164} (workspace ${String(ws)}) has no answer: ${err instanceof Error ? err.message : err}`);
      throw new ApiError(502, "carrier", "The phone company didn't confirm the order. If it went through, it shows on Numbers within a few minutes: don't buy another meanwhile.");
    }
    await this.orders.updateOne({ _id: log._id }, { $set: { orderId: order.orderId } });
    let status = order.status;
    for (const deadline = Date.now() + ORDER_WAIT_MS; status === "pending" && Date.now() < deadline; ) {
      await new Promise((r) => setTimeout(r, this.pollMs));
      status = await telnyx.orderStatus(order.orderId).catch(() => "pending");
    }
    if (status !== "success") {
      await this.orders.updateOne({ _id: log._id }, { $set: { status: status === "pending" ? "pending" : "failed" } });
      if (status === "pending") this.log.error(`order ${order.orderId} for ${e164} still pending after 30 s (workspace ${String(ws)})`);
      throw status === "pending" ? new ApiError(502, "carrier", "The phone company is still working on it. It shows on Numbers within a few minutes once it's done.") : conflict("The phone company couldn't give us that number. Pick another.");
    }
    await this.orders.updateOne({ _id: log._id }, { $set: { status: "done" } });
    // Paid for: on our books before anything else can fail.
    const found = await telnyx.find(e164).catch(() => null);
    const doc = await this.numbers.create({ workspaceId: ws, e164, display: displayOf(e164), country: offer.country, kind: offer.kind, area: offer.area, provider: "telnyx", providerId: found?.id, status: "active", monthlyUsd: offer.monthlyUsd, boughtAt: new Date() });
    this.shown.get(String(ws))?.delete(e164);
    this.log.log(`bought ${e164} for workspace ${String(ws)} ($${offer.monthlyUsd}/month to us)`);
    if (!(await this.settle(ws, e164))) {
      // Their card was refused for the extra number: it goes straight back to Telnyx.
      await this.numbers.deleteOne({ _id: doc._id });
      const id = found?.id ?? (await telnyx.find(e164).catch(() => null))?.id;
      const handBack = id ? telnyx.release(id) : Promise.reject(new Error("not found on the account"));
      await handBack.catch((err) => this.log.error(`${e164}: card refused, but Telnyx didn't take it back; release it by hand: ${err instanceof Error ? err.message : err}`));
      await this.inbound.sync().catch(() => undefined);
      throw cardRefused("Your card didn't go through for the extra number, so it wasn't added. Update your card in Settings → Plan and usage and try again.");
    }
    return doc.toObject();
  }

  /**
   * After a number arrives or goes: Minti's inbound trunk lists exactly the bought numbers, and the
   * subscription charges the extras. False only when the card was refused for an added number (the caller
   * takes it back); any other failure is logged and the number stays (the charge is fixed by hand).
   */
  private async settle(ws: Types.ObjectId, e164: string): Promise<boolean> {
    await this.inbound.sync().catch((err) => this.log.error(`${e164}: inbound trunk not updated (fixed at the next start): ${err instanceof Error ? err.message : err}`));
    try {
      await this.billing.setExtraNumbers(ws, extraNumbers(await this.owned(ws)));
      return true;
    } catch (err) {
      if (isCardRefusal(err)) return false;
      this.log.error(`${e164}: extra-number charge not updated for workspace ${String(ws)}: ${err instanceof Error ? err.message : err}`);
      return true;
    }
  }

  /**
   * Give a workspace a number the team bought by hand in Telnyx (countries that need documents, owner
   * 2026-12-02). It must be on Forktime's Telnyx account and working; it's moved onto Minti's connection if
   * it isn't, then treated exactly like a bought one: calls to it reach the agent, and it's charged as extra
   * when it isn't the workspace's first.
   */
  attach(ws: Types.ObjectId, e164: string, o: { country: string; kind: NumberKind; area?: string }) {
    const turn = this.chain.then(() => this.doAttach(ws, e164, o));
    this.chain = turn.catch(() => undefined);
    return turn;
  }

  private async doAttach(ws: Types.ObjectId, e164: string, o: { country: string; kind: NumberKind; area?: string }) {
    if (!this.on) throw unprocessable("Numbers can't be given out on this server (NUMBER_BUY is off, or Telnyx or LiveKit isn't set up).");
    this.refuseTestMode();
    if (e164 === this.env.MINTI_LINE) throw conflict("That's the Minti line.");
    const country = phoneParts(e164)?.country;
    if (country !== o.country) throw unprocessable(`That's ${country ? `a ${countryName(country)} number` : "not a number we can read"}; the request is for ${countryName(o.country)}.`);
    const mine = await this.numbers.findOne({ e164 }, { workspaceId: 1, shared: 1 }).lean();
    if (mine) throw conflict(mine.shared ? "That's the Minti line." : String(mine.workspaceId) === String(ws) ? "This workspace has that number already." : "Another workspace has that number.");
    await this.billing.assertSubscribed(ws);
    const telnyx = this.telnyxFactory();
    const found = await telnyx.find(e164).catch(() => {
      throw new ApiError(502, "carrier", "Telnyx didn't answer. Try again in a moment.");
    });
    if (!found) throw unprocessable("That number isn't on the Telnyx account. Buy it there first (with its requirement group), then attach it.");
    if (found.status && found.status !== "active") throw unprocessable(`Telnyx has it as "${found.status}". Attach it once Telnyx shows it active.`);
    // Forktime's own numbers live on this account, several on this very connection: only a number with NO
    // connection is taken (bought for this request), then moved onto Minti's (review 2026-12-02: one already on
    // getfork-connection could be Forktime's).
    if (found.connectionId) throw conflict("That number is already on a Telnyx connection, so it may be one of Forktime's. Buy the number for this request with no connection, then attach it.");
    await telnyx.setConnection(found.id, this.env.TELNYX_CONNECTION_ID!).catch((err) => {
      throw new ApiError(502, "carrier", `Telnyx didn't move it onto the connection: ${err instanceof Error ? err.message : err}`);
    });
    const doc = await this.numbers.create({ workspaceId: ws, e164, display: displayOf(e164), country: o.country, kind: o.kind, area: o.area, provider: "telnyx", providerId: found.id, status: "active", boughtAt: new Date() });
    this.log.log(`attached ${e164} to workspace ${String(ws)} (bought by hand)`);
    if (!(await this.settle(ws, e164))) {
      // Their card was refused: it stays on the Telnyx account (the documents were done), not in the workspace.
      await this.numbers.deleteOne({ _id: doc._id });
      await this.inbound.sync().catch(() => undefined);
      throw cardRefused("Their card was refused for the extra number, so it wasn't given. It's still on the Telnyx account; try again once they've updated their card.");
    }
    return doc.toObject();
  }

  /** A server on Stripe's test mode never buys real numbers: a test card would pay for them (review 2026-12-02). */
  private refuseTestMode() {
    if (this.env.NODE_ENV !== "test" && this.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") && this.env.NUMBER_BUY_TEST_MODE !== "on") {
      throw unprocessable("This server uses Stripe's test mode, so it doesn't buy real numbers. Search works; buy on the live app.");
    }
  }

  /**
   * Orders Telnyx didn't confirm in time (review 2026-12-02: the number could be bought and never filed). The
   * account is asked: there and active = filed for the workspace and charged like any purchase; still not there
   * after a day = given up. Run by the worker's clock every few minutes.
   */
  async checkPendingOrders(now = new Date()): Promise<number> {
    if (!this.on) return 0;
    let filed = 0;
    for (const o of await this.orders.find({ status: "pending" }).limit(50).lean()) {
      const turn = this.chain.then(async () => {
        if (await this.numbers.exists({ e164: o.e164 })) return void (await this.orders.updateOne({ _id: o._id }, { $set: { status: "done" } }));
        const found = await this.telnyxFactory().find(o.e164).catch(() => undefined);
        if (found === undefined) return; // Telnyx didn't answer: next time
        if (found && (!found.status || found.status === "active")) {
          const offer = (o.offer ?? {}) as { country?: string; kind?: NumberKind; area?: string | null; monthlyUsd?: number };
          await this.numbers.create({ workspaceId: o.workspaceId, e164: o.e164, display: displayOf(o.e164), country: offer.country, kind: offer.kind, area: offer.area ?? undefined, provider: "telnyx", providerId: found.id, status: "active", monthlyUsd: offer.monthlyUsd, boughtAt: new Date() });
          await this.orders.updateOne({ _id: o._id }, { $set: { status: "done" } });
          this.log.log(`order for ${o.e164} came through late: filed for workspace ${String(o.workspaceId)}`);
          filed++;
          await this.settle(o.workspaceId, o.e164); // a refused card here is fixed by hand: the number is theirs
        } else if (now.getTime() - new Date(o.createdAt).getTime() > DAY_MS) {
          await this.orders.updateOne({ _id: o._id }, { $set: { status: "failed" } });
          this.log.warn(`order for ${o.e164} never came through: given up`);
        }
      });
      this.chain = turn.catch(() => undefined);
      await turn.catch((err) => this.log.warn(`pending order ${o.e164}: ${err instanceof Error ? err.message : err}`));
    }
    return filed;
  }

  /**
   * The extra-number charge matches the numbers each paying workspace has (review 2026-12-02: a Stripe error
   * left it wrong for good, logged and forgotten). Run hourly by the worker.
   */
  async reconcileExtras(): Promise<number> {
    if (!this.on || !this.billing.on) return 0;
    const holders = await this.numbers.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { provider: "telnyx", status: "active", shared: { $ne: true } } }, { $group: { _id: "$workspaceId", n: { $sum: 1 } } }]);
    const holding = new Map(holders.map((h) => [String(h._id), h.n]));
    const paying = await this.workspaces.find({ "billing.status": { $in: [...WORKING_STATUSES] }, "billing.subscriptionId": { $type: "string" } }, { billing: 1, createdAt: 1 }).lean();
    let fixed = 0;
    for (const w of paying) {
      if (this.billing.exempt(w)) continue;
      const want = extraNumbers(holding.get(String(w._id)) ?? 0);
      if ((w.billing?.extraNumbers ?? 0) === want) continue;
      const turn = this.chain.then(() => this.billing.setExtraNumbers(w._id, want));
      this.chain = turn.catch(() => undefined);
      await turn.then(
        () => (fixed++, this.log.warn(`workspace ${String(w._id)}: extra numbers charged ${w.billing?.extraNumbers ?? 0}, has ${want}: corrected`)),
        (err) => this.log.warn(`workspace ${String(w._id)}: extra numbers still off (${err instanceof Error ? err.message : err})`),
      );
    }
    return fixed;
  }

  /**
   * Numbers of workspaces whose subscription stopped working NUMBERS_GRACE_DAYS ago go back to the phone company
   * (review 2026-12-02: they were never released, and Forktime kept paying Telnyx for them). Their agents lose the
   * number first (release refuses a number in use). Exempt workspaces never lose theirs. Run by the worker's clock.
   */
  async releaseLapsed(now = new Date()): Promise<number> {
    if (!this.on) return 0;
    const before = new Date(now.getTime() - NUMBERS_GRACE_DAYS * 86_400_000);
    const lapsed = await this.workspaces.find({ "billing.endedAt": { $lte: before }, "billing.status": { $nin: [...WORKING_STATUSES] }, "billing.exempt": { $ne: true } }, { billing: 1, createdAt: 1 }).lean();
    let released = 0;
    for (const w of lapsed) {
      if (this.billing.exempt(w)) continue;
      const mine = await this.numbers.find({ workspaceId: w._id, provider: "telnyx", shared: { $ne: true } }, { _id: 1, e164: 1 }).lean();
      for (const n of mine) {
        try {
          await this.agents.updateMany({ workspaceId: w._id, numberId: n._id }, { $set: { numberId: null } });
          await this.release(w._id, n._id);
          released++;
        } catch (err) {
          this.log.warn(`releasing ${n.e164} of lapsed workspace ${String(w._id)}: ${err instanceof Error ? err.message : err}`);
        }
      }
    }
    if (released) this.log.log(`released ${released} number(s) of workspaces whose subscription ended over ${NUMBERS_GRACE_DAYS} days ago`);
    return released;
  }

  /**
   * Give a bought number back: Telnyx stops charging, calls to it stop, and the subscription drops an extra number.
   * Queued behind any purchase (one change to the extra-number charge at a time, review 2026-12-02).
   */
  release(ws: Types.ObjectId, id: Types.ObjectId): Promise<void> {
    const turn = this.chain.then(() => this.doRelease(ws, id));
    this.chain = turn.catch(() => undefined);
    return turn;
  }

  private async doRelease(ws: Types.ObjectId, id: Types.ObjectId): Promise<void> {
    const n = await this.numbers.findOne({ _id: id, workspaceId: ws }).lean();
    if (!n) throw notFound("That number");
    if (n.shared) throw unprocessable("The Minti line can't be removed.");
    const users = await this.agents.find({ workspaceId: ws, numberId: id, deletedAt: null }, { "draft.name": 1 }).lean();
    if (users.length) throw inUse(users);
    if (n.provider === "telnyx") {
      await this.numbers.updateOne({ _id: id }, { $set: { status: "releasing" } });
      const telnyx = this.telnyxFactory();
      // Telnyx not answering is not "it isn't there": never delete ours while it may still be billed (review 2026-12-02).
      const providerId = n.providerId ?? (await telnyx.find(n.e164).catch(async () => {
        await this.numbers.updateOne({ _id: id }, { $set: { status: "active" } });
        throw new ApiError(502, "carrier", "The phone company didn't answer. Try again in a moment.");
      }))?.id;
      if (providerId) {
        await telnyx.release(providerId).catch(async (err) => {
          if (err instanceof TelnyxError && err.status === 404) return; // already gone
          await this.numbers.updateOne({ _id: id }, { $set: { status: "active" } }); // still ours, still answering
          throw new ApiError(502, "carrier", "The phone company didn't release it. Try again in a moment.");
        });
      }
    }
    await this.numbers.deleteOne({ _id: id, workspaceId: ws });
    if (n.provider === "telnyx") {
      this.log.log(`released ${n.e164} (workspace ${String(ws)})`);
      await this.settle(ws, n.e164);
    }
  }
}
