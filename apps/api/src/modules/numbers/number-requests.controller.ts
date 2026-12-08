// Number requests for the Minti team (owner 2026-12-02). Countries whose numbers need documents (Australia,
// the UK, NZ…) can't be bought in the app: the customer asks (POST /w/:ws/numbers/requests), the team collects
// the documents and buys the number in Telnyx by hand, then gives it to the workspace here. Attaching does
// everything a purchase in the app does (Minti's inbound trunk, the extra-number charge) and emails whoever asked.

import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { z } from "zod";
import type { NumberKind } from "@outreach/core/numbers";
import { Ctx } from "../../common/decorators";
import { conflict, notFound } from "../../common/errors";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { numberOut } from "../../common/serialize";
import { TeamGuard } from "../../common/team";
import { parse } from "../../common/zod";
import type { M } from "../../db/models";
import { Mailer } from "../auth/mailer";
import { BillingService } from "../billing/billing.service";
import { NumberBuying } from "./number-buying.service";

const CLOSED_SHOWN = 30;
const countryName = (code: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

@Controller("team/number-requests")
@UseGuards(TeamGuard)
export class NumberRequestsController {
  constructor(
    @InjectModel("NumberRequest") private readonly requests: M<"NumberRequest">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    private readonly buying: NumberBuying,
    private readonly billing: BillingService,
    private readonly mailer: Mailer,
  ) {}

  /** Every open request (oldest first) and the latest closed ones, with what the team needs to act. */
  @Get()
  async list() {
    const [open, closed] = await Promise.all([
      this.requests.find({ status: "open" }).sort({ createdAt: 1 }).limit(200).lean(),
      this.requests.find({ status: { $ne: "open" } }).sort({ closedAt: -1 }).limit(CLOSED_SHOWN).lean(),
    ]);
    const rows = [...open, ...closed];
    const wsIds = [...new Set(rows.map((r) => String(r.workspaceId)))];
    const [spaces, owned, infos] = await Promise.all([
      this.workspaces.find({ _id: { $in: wsIds.map((id) => oid(id, "Workspace")) } }, { name: 1 }).lean(),
      this.numbers.aggregate<{ _id: unknown; n: number }>([{ $match: { workspaceId: { $in: wsIds.map((id) => oid(id, "Workspace")) }, provider: "telnyx", shared: { $ne: true } } }, { $group: { _id: "$workspaceId", n: { $sum: 1 } } }]),
      // Only the open ones' workspaces: whether they can be given a number now.
      Promise.all([...new Set(open.map((r) => String(r.workspaceId)))].map(async (id) => [id, await this.billing.info(oid(id, "Workspace")).catch(() => null)] as const)),
    ]);
    const nameOf = new Map(spaces.map((w) => [String(w._id), w.name as string]));
    const ownedOf = new Map(owned.map((o) => [String(o._id), o.n]));
    const infoOf = new Map(infos);
    return rows.map((r) => {
      const ws = String(r.workspaceId);
      const info = infoOf.get(ws);
      return {
        id: String(r._id),
        status: r.status,
        workspace: { id: ws, name: nameOf.get(ws) ?? "(deleted workspace)", numbers: ownedOf.get(ws) ?? 0, ...(info ? { subscribed: !info.required || info.active, exempt: info.exempt } : {}) },
        country: r.country,
        countryName: countryName(r.country),
        kind: r.kind,
        area: r.area ?? null,
        note: r.note ?? null,
        email: r.email ?? null,
        documents: r.documents ?? [],
        askedAt: r.createdAt,
        ...(r.status !== "open" ? { closedAt: r.closedAt ?? null, closedBy: r.closedBy ?? null, closedReason: r.closedReason ?? null, e164: r.e164 ?? null } : {}),
      };
    });
  }

  /** Give the workspace the number bought by hand in Telnyx, close the request and tell whoever asked. */
  @Post(":id/attach")
  async attach(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { e164 } = parse(z.object({ e164: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, "Write the number with + and the country code, e.g. +61291234567.") }), body);
    const req = await this.requests.findById(oid(id, "That request")).lean();
    if (!req) throw notFound("That request");
    if (req.status !== "open") throw conflict(`That request is ${req.status === "done" ? "done" : "cancelled"} already.`);
    const doc = await this.buying.attach(req.workspaceId, e164, { country: req.country, kind: req.kind as NumberKind, area: req.area ?? undefined });
    await this.requests.updateOne({ _id: req._id }, { $set: { status: "done", numberId: doc._id, e164, closedAt: new Date(), closedBy: ctx.email } });
    // Asked from an agent's "Go live": the number goes onto that agent if it still has none.
    if (req.agentId) await this.agents.updateOne({ _id: req.agentId, workspaceId: req.workspaceId, deletedAt: null, numberId: null }, { $set: { numberId: doc._id } }).catch(() => undefined);
    const ws = await this.workspaces.findById(req.workspaceId, { name: 1 }).lean();
    const emailed = req.email ? await this.mailer.sendNumberReady({ to: req.email, workspace: ws?.name ?? "", display: doc.display, country: countryName(req.country) }) : false;
    return { number: numberOut(doc), emailed };
  }

  /** Close a request without a number (they changed their mind, the documents never came…). */
  @Post(":id/cancel")
  async cancel(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { reason } = parse(z.object({ reason: z.string().trim().max(500).default("") }), body);
    const res = await this.requests.updateOne({ _id: oid(id, "That request"), status: "open" }, { $set: { status: "cancelled", closedAt: new Date(), closedBy: ctx.email, closedReason: reason || undefined } });
    if (!res.matchedCount) throw conflict("That request isn't open.");
    return { cancelled: true };
  }
}
