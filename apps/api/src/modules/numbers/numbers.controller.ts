// Phone numbers. Every workspace has the shared Lisna line (SharedLine, owner 2026-11-28; outbound only).
// Real numbers (owner 2026-12-02) are bought from Telnyx when NUMBER_BUY=on (NumberBuying): any country,
// one included with the subscription, extra ones 10 a month. With buying off, production refuses and
// elsewhere (tests, local) sample numbers from fictional ranges (@outreach/core numbers.ts) are handed out.

import { Body, Controller, Delete, Get, Inject, Param, Post } from "@nestjs/common";
import { ENV, type Env } from "../../config/env";
import { SharedLine } from "./shared-line.service";
import { NumberBuying } from "./number-buying.service";
import { InjectModel } from "@nestjs/mongoose";
import { COUNTRIES, availableNumbers } from "@outreach/core/numbers";
import { z } from "zod";
import { Ctx, Roles } from "../../common/decorators";
import { conflict, notFound, unprocessable } from "../../common/errors";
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
    @Inject(ENV) private readonly env: Env,
    private readonly line: SharedLine,
    private readonly buying: NumberBuying,
  ) {}

  /** Buying is off here: production says so; elsewhere sample numbers stand in. */
  private noBuying() {
    if (this.env.NODE_ENV === "production") throw unprocessable("New numbers aren't available yet. Agents use the Lisna line for now.");
  }

  @Get()
  async list(@Ctx() ctx: RequestContext) {
    await this.line.ensure(ctx.workspaceId!);
    return (await this.numbers.find({ workspaceId: ctx.workspaceId }).sort({ createdAt: 1 }).lean()).map(numberOut);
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

  @Delete(":id")
  @Roles("owner", "admin")
  async release(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const _id = oid(id, "That number");
    if (this.buying.on) {
      await this.buying.release(ctx.workspaceId!, _id);
      return { released: true };
    }
    if (await this.numbers.exists({ _id, workspaceId: ctx.workspaceId, shared: true })) throw unprocessable("The Lisna line can't be removed.");
    const user = await this.agents.findOne({ workspaceId: ctx.workspaceId, numberId: _id, deletedAt: null }).lean();
    if (user) throw conflict(`${(user.draft as { name: string }).name} uses this number. Give it another number first.`);
    const res = await this.numbers.deleteOne({ _id, workspaceId: ctx.workspaceId });
    if (!res.deletedCount) throw notFound("That number");
    return { released: true };
  }
}
