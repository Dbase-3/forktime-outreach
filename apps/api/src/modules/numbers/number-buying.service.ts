// Buying and giving back real numbers (owner 2026-12-02): any country Telnyx sells in, on Forktime's
// Telnyx account. One number comes with the subscription; each extra one is added to the workspace's
// Stripe subscription at 10 a month (BillingService.setExtraNumbers). Spends money, so: NUMBER_BUY=on,
// a subscription (or an exempt workspace), a cap on what a number may cost us, a daily cap across Lisna,
// one purchase at a time in this process, and only numbers this workspace was just shown in a search.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Types } from "mongoose";
import { localNumber, phoneParts } from "@outreach/core/phone";
import { CARRIER_KIND, KIND_LABEL, extraNumbers, nextNumberIs, type NumberKind } from "@outreach/core/numbers";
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
    private readonly billing: BillingService,
    private readonly inbound: InboundLine,
  ) {}

  /** Real numbers can be bought on this server. */
  get on(): boolean {
    return this.env.NUMBER_BUY === "on" && Boolean(this.env.TELNYX_API_KEY && this.env.TELNYX_CONNECTION_ID) && this.inbound.ready;
  }

  private owned(ws: Types.ObjectId) {
    // The shared Lisna line is a Telnyx number too: never counted as bought.
    return this.numbers.countDocuments({ workspaceId: ws, provider: "telnyx", status: "active", shared: { $ne: true } });
  }

  /** What the carrier needs before selling here, cached a day per country and type. */
  private readonly paperwork = new Map<string, { names: string[]; until: number }>();
  async documentsFor(country: string, kind: NumberKind): Promise<string[]> {
    const k = `${country}:${kind}`;
    const hit = this.paperwork.get(k);
    if (hit && hit.until > Date.now()) return hit.names;
    const names = await this.telnyxFactory().requirements(country, CARRIER_KIND[kind]).catch(() => [] as string[]);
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
    const cheap = found.filter((n) => Number.isFinite(n.monthlyUsd) && n.monthlyUsd <= this.env.NUMBER_MAX_MONTHLY_USD);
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
    const today = await this.numbers.countDocuments({ provider: "telnyx", shared: { $ne: true }, boughtAt: { $gte: new Date(Date.now() - DAY_MS) } });
    if (today >= this.env.NUMBER_BUY_DAILY_CAP) throw new ApiError(429, "slow_down", "Lisna has bought a lot of numbers today. Try again tomorrow, or contact us.");

    const telnyx = this.telnyxFactory();
    let order: { orderId: string; status: string };
    try {
      order = await telnyx.order({ e164, connectionId: this.env.TELNYX_CONNECTION_ID!, reference: `lisna:${String(ws)}` });
    } catch (err) {
      if (err instanceof TelnyxError && err.status < 500) throw conflict(`That number can't be bought: ${err.message}. Pick another.`);
      // We can't tell whether it went through: never guess (a second order could mean paying twice).
      this.log.error(`order for ${e164} (workspace ${String(ws)}) has no answer: ${err instanceof Error ? err.message : err}`);
      throw new ApiError(502, "carrier", "The phone company didn't confirm the order. Check Numbers in a few minutes before trying again.");
    }
    let status = order.status;
    for (const deadline = Date.now() + ORDER_WAIT_MS; status === "pending" && Date.now() < deadline; ) {
      await new Promise((r) => setTimeout(r, this.pollMs));
      status = await telnyx.orderStatus(order.orderId).catch(() => "pending");
    }
    if (status !== "success") {
      if (status === "pending") this.log.error(`order ${order.orderId} for ${e164} still pending after 30 s (workspace ${String(ws)})`);
      throw status === "pending" ? new ApiError(502, "carrier", "The phone company is still working on it. Check Numbers in a few minutes.") : conflict("The phone company couldn't give us that number. Pick another.");
    }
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
      throw cardRefused("Your card didn't go through for the extra number, so it wasn't added. Update your card in Settings → Billing and try again.");
    }
    return doc.toObject();
  }

  /**
   * After a number arrives or goes: Lisna's inbound trunk lists exactly the bought numbers, and the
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
   * 2026-12-02). It must be on Forktime's Telnyx account and working; it's moved onto Lisna's connection if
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
    const country = phoneParts(e164)?.country;
    if (country !== o.country) throw unprocessable(`That's ${country ? `a ${countryName(country)} number` : "not a number we can read"}; the request is for ${countryName(o.country)}.`);
    const mine = await this.numbers.findOne({ e164 }, { workspaceId: 1, shared: 1 }).lean();
    if (mine) throw conflict(mine.shared ? "That's the Lisna line." : String(mine.workspaceId) === String(ws) ? "This workspace has that number already." : "Another workspace has that number.");
    await this.billing.assertSubscribed(ws);
    const telnyx = this.telnyxFactory();
    const found = await telnyx.find(e164).catch(() => {
      throw new ApiError(502, "carrier", "Telnyx didn't answer. Try again in a moment.");
    });
    if (!found) throw unprocessable("That number isn't on the Telnyx account. Buy it there first (with its requirement group), then attach it.");
    if (found.status && found.status !== "active") throw unprocessable(`Telnyx has it as "${found.status}". Attach it once Telnyx shows it active.`);
    if (found.connectionId !== this.env.TELNYX_CONNECTION_ID) {
      // Forktime's own numbers live on this account too: only a number nobody else is using is moved.
      if (found.connectionId) throw conflict("That number is on another Telnyx connection, so it may be one of Forktime's. Check it in Telnyx; move it to getfork-connection yourself if it's meant for Lisna.");
      await telnyx.setConnection(found.id, this.env.TELNYX_CONNECTION_ID!).catch((err) => {
        throw new ApiError(502, "carrier", `Telnyx didn't move it onto the connection: ${err instanceof Error ? err.message : err}`);
      });
    }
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

  /** Give a bought number back: Telnyx stops charging, calls to it stop, and the subscription drops an extra number. */
  async release(ws: Types.ObjectId, id: Types.ObjectId): Promise<void> {
    const n = await this.numbers.findOne({ _id: id, workspaceId: ws }).lean();
    if (!n) throw notFound("That number");
    if (n.shared) throw unprocessable("The Lisna line can't be removed.");
    const user = await this.agents.findOne({ workspaceId: ws, numberId: id, deletedAt: null }).lean();
    if (user) throw conflict(`${(user.draft as { name: string }).name} uses this number. Give it another number first.`);
    if (n.provider === "telnyx") {
      await this.numbers.updateOne({ _id: id }, { $set: { status: "releasing" } });
      const telnyx = this.telnyxFactory();
      const providerId = n.providerId ?? (await telnyx.find(n.e164).catch(() => null))?.id;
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
