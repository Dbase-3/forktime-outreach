// Phone numbers. Every workspace has the shared Minti line (SharedLine, owner 2026-11-28; outbound only).
// Real numbers (owner 2026-12-02) are bought from Telnyx when NUMBER_BUY=on (NumberBuying): any country,
// one included with the subscription, extra ones 10 a month. With buying off, production refuses and
// elsewhere (tests, local) sample numbers from fictional ranges (@outreach/core numbers.ts) are handed out.

import { Body, Controller, Delete, Get, Inject, Param, Post, Put } from "@nestjs/common";
import { ENV, type Env } from "../../config/env";
import { SharedLine } from "./shared-line.service";
import { NumberBuying, inUse } from "./number-buying.service";
import { BillingService } from "../billing/billing.service";
import { Mailer } from "../auth/mailer";
import { tooMany } from "../../common/errors";
import { InjectModel } from "@nestjs/mongoose";
import { COUNTRIES, availableNumbers, namesOf } from "@outreach/core/numbers";
import { z } from "zod";
import { Ctx, Roles } from "../../common/decorators";
import { notFound, unprocessable } from "../../common/errors";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { numberOut } from "../../common/serialize";
import { parse } from "../../common/zod";
import type { M } from "../../db/models";

const Search = z.object({ country: z.string().regex(/^[A-Z]{2}$/), kind: z.enum(["local", "mobile", "tollfree"]), area: z.string().regex(/^\d{0,6}$/, "An area code is digits only.").default("") });
const SAMPLE_COUNTRIES = new Set(COUNTRIES.map((c) => c.code));

@Controller("w/:ws/numbers")
export class NumbersController {
  constructor(
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("NumberRequest") private readonly requests: M<"NumberRequest">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    private readonly mailer: Mailer,
    @Inject(ENV) private readonly env: Env,
    private readonly line: SharedLine,
    private readonly buying: NumberBuying,
    private readonly billing: BillingService,
  ) {}

  /** Buying is off here: production says so; elsewhere sample numbers stand in. */
  private noBuying() {
    if (this.env.NODE_ENV === "production" || this.env.LIVE_DATA === "on") throw unprocessable("New numbers aren't available yet. Agents use the Minti line for now.");
  }

  @Get()
  async list(@Ctx() ctx: RequestContext) {
    await this.line.ensure(ctx.workspaceId!);
    return (await this.numbers.find({ workspaceId: ctx.workspaceId }).sort({ createdAt: 1 }).lean()).map((n) => numberOut(n, this.env.MINTI_LINE_ANSWERED_BY));
  }

  /** Candidates first, then only those are checked against the database (no full scan). */
  private async offers(country: string, kind: "local" | "mobile" | "tollfree", area: string, count: number) {
    const candidates = availableNumbers(country, kind, area, [], 40);
    const taken = new Set((await this.numbers.find({ e164: { $in: candidates.map((c) => c.e164) } }, { e164: 1 }).lean()).map((n) => n.e164));
    return candidates.filter((c) => !taken.has(c.e164)).slice(0, count);
  }

  @Post("search")
  async search(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const q = parse(Search, body);
    if (this.buying.on) return this.buying.search(ctx.workspaceId!, q);
    this.noBuying();
    return SAMPLE_COUNTRIES.has(q.country) ? this.offers(q.country, q.kind, q.area, 5) : [];
  }

  @Post()
  @Roles("owner", "admin")
  async add(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    if (this.buying.on) {
      const { e164 } = parse(z.object({ e164: z.string().regex(/^\+[1-9]\d{6,14}$/) }), body);
      return numberOut(await this.buying.buy(ctx.workspaceId!, e164));
    }
    this.noBuying();
    const q = parse(Search.extend({ e164: z.string().max(20) }), body);
    const offer = (await this.offers(q.country, q.kind, q.area, 40)).find((o) => o.e164 === q.e164);
    if (!offer) throw unprocessable("That number isn't available any more. Search again.");
    const doc = await this.numbers.create({ workspaceId: ctx.workspaceId, e164: offer.e164, display: offer.display, country: offer.country, kind: offer.kind, area: offer.area, provider: "fake" });
    return numberOut(doc.toObject());
  }

  /** This workspace's requests the team hasn't closed yet (shown on Numbers as "waiting"). */
  @Get("requests")
  async waiting(@Ctx() ctx: RequestContext) {
    const open = await this.requests.find({ workspaceId: ctx.workspaceId, status: "open" }).sort({ createdAt: 1 }).lean();
    return open.map((r) => ({ id: String(r._id), country: r.country, kind: r.kind, area: r.area ?? null, askedAt: r.createdAt }));
  }

  /**
   * Ask the Minti team for a number the carrier needs documents for (owner 2026-12-02). Saved, and the
   * team is emailed (MINTI_TEAM_EMAILS); they set it up with the person and give the number to the workspace.
   */
  @Post("requests")
  @Roles("owner", "admin")
  async request(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const q = parse(Search.extend({ note: z.string().trim().max(1000).default(""), agentId: z.string().regex(/^[a-f0-9]{24}$/).nullable().optional() }), body);
    await this.billing.assertSubscribed(ctx.workspaceId!); // the team can only give a number to a paying workspace
    if ((await this.requests.countDocuments({ workspaceId: ctx.workspaceId, status: "open" })) >= 5) throw tooMany("You have five requests waiting already. We'll be in touch about those first.");
    const documents = this.buying.on ? await this.buying.documentsFor(q.country, q.kind) : [];
    // The agent it's for (asked from its "Go live"): the number goes straight onto it when the team gives it.
    const forAgent = q.agentId && (await this.agents.exists({ _id: q.agentId, workspaceId: ctx.workspaceId, deletedAt: null })) ? q.agentId : undefined;
    const doc = await this.requests.create({ workspaceId: ctx.workspaceId, country: q.country, kind: q.kind, area: q.area || undefined, note: q.note || undefined, email: ctx.email, documents, agentId: forAgent });
    const ws = await this.workspaces.findById(ctx.workspaceId, { name: 1 }).lean();
    const lines = [
      `${ctx.email} asked for a ${q.kind} number in ${q.country}${q.area ? ` (area ${q.area})` : ""} for the workspace "${ws?.name ?? ""}" (${String(ctx.workspaceId)}).`,
      q.note ? `Their note: ${q.note}` : "",
      documents.length ? `The phone company needs: ${documents.join("; ")}.` : "",
      `Request ${String(doc._id)}.`,
    ].filter(Boolean);
    void this.mailer.sendTeamNote(`Minti: number request (${q.country} ${q.kind})`, lines.join("\n\n"));
    return { requested: true, id: String(doc._id) };
  }

  /** Who answers calls to this number: one of the agents that use it, or nobody (owner 2027-01-02, agents share numbers). */
  @Put(":id/answer")
  async answer(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { agentId } = parse(z.object({ agentId: z.string().max(64).nullable() }), body);
    const _id = oid(id, "That number");
    const n = await this.numbers.findOne({ _id, workspaceId: ctx.workspaceId }).lean();
    if (!n) throw notFound("That number");
    if (numberOut(n, this.env.MINTI_LINE_ANSWERED_BY).outboundOnly) throw unprocessable("This number only makes calls, so there's nobody to pick.");
    const agent = agentId ? await this.agents.findOne({ _id: oid(agentId, "That agent"), workspaceId: ctx.workspaceId, deletedAt: null }, { numberId: 1, "draft.name": 1 }).lean() : null;
    if (agentId && !agent) throw notFound("That agent");
    if (agent && String(agent.numberId) !== id) throw unprocessable(`${namesOf([agent.draft as { name: string }])} doesn't use this number. Give it the number first.`);
    const saved = await this.numbers.findOneAndUpdate({ _id, workspaceId: ctx.workspaceId }, { $set: { answeredBy: agent?._id ?? null } }, { new: true }).lean();
    return numberOut(saved!, this.env.MINTI_LINE_ANSWERED_BY);
  }

  @Delete(":id")
  @Roles("owner", "admin")
  async release(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const _id = oid(id, "That number");
    if (this.buying.on) {
      await this.buying.release(ctx.workspaceId!, _id);
      return { released: true };
    }
    if (await this.numbers.exists({ _id, workspaceId: ctx.workspaceId, shared: true })) throw unprocessable("The Minti line can't be removed.");
    // A real number can only go back through the phone company and Stripe (review 2026-12-02: deleting it here left it
    // on Telnyx, still paid for, and the extra-number charge unchanged).
    if (await this.numbers.exists({ _id, workspaceId: ctx.workspaceId, provider: "telnyx" })) throw unprocessable("Phone numbers can't be released right now. Try again later, or ask us to release it.");
    const users = await this.agents.find({ workspaceId: ctx.workspaceId, numberId: _id, deletedAt: null }, { "draft.name": 1 }).lean();
    if (users.length) throw inUse(users);
    const res = await this.numbers.deleteOne({ _id, workspaceId: ctx.workspaceId });
    if (!res.deletedCount) throw notFound("That number");
    return { released: true };
  }
}
