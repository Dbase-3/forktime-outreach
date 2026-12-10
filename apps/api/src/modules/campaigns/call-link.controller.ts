// An agent's call link (owner 2026-12-11, AppSumo build step 4; Dialora's "webhook URL per agent that
// starts a call"): another app (Zapier, GoHighLevel, a website form) POSTs a phone number and the agent
// calls them. It is a campaign of the agent's own ("<agent>: call link", taking people from a link), so
// every campaign rule holds: calling hours in their time zone, tries, do-not-call, minutes, the line's
// limit; the owner adjusts those on the campaign's page. Made on first ask, started with the usual Start.

import { Controller, Get, Param, Post } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { defaultCampaign } from "@outreach/core/campaign";
import { CampaignInputSchema } from "@outreach/core/schemas";
import { Ctx, Roles } from "../../common/decorators";
import { notFound } from "../../common/errors";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { campaignOut } from "../../common/serialize";
import { parse } from "../../common/zod";
import type { M, Row } from "../../db/models";
import type { Types } from "mongoose";
import { CampaignTriggers } from "./campaign-triggers";

@Controller("w/:ws/agents/:id/call-link")
@Roles("owner", "admin") // anyone with the link can queue calls
export class CallLinkController {
  constructor(
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    private readonly triggers: CampaignTriggers,
  ) {}

  private async agentOf(ws: Types.ObjectId, id: string) {
    const a = await this.agents.findOne({ _id: oid(id, "That agent"), workspaceId: ws, deletedAt: null }, { "draft.name": 1 }).lean();
    if (!a) throw notFound("That agent");
    return a;
  }

  private async out(ws: Types.ObjectId, c: Row<"Campaign"> | null) {
    if (!c) return { campaign: null, url: null };
    const cfg = campaignOut(c);
    return {
      campaign: { id: cfg.id, name: cfg.name, status: cfg.status, version: c.version, pausedReason: c.status === "paused" ? (c.pausedReason ?? null) : null, days: cfg.days, startHour: cfg.startHour, endHour: cfg.endHour, anyTime: Boolean(cfg.anyTime), attempts: cfg.attempts },
      url: await this.triggers.linkOf(ws, c._id),
    };
  }

  private find(ws: Types.ObjectId, agentId: Types.ObjectId) {
    return this.campaigns.findOne({ workspaceId: ws, callLinkOf: agentId, deletedAt: null }).sort({ createdAt: -1 }).lean();
  }

  @Get()
  async get(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const a = await this.agentOf(ctx.workspaceId!, id);
    return this.out(ctx.workspaceId!, await this.find(ctx.workspaceId!, a._id));
  }

  /** Make the agent's call link (its campaign, not started) if it has none. */
  @Post()
  async make(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const a = await this.agentOf(ctx.workspaceId!, id);
    const existing = await this.find(ctx.workspaceId!, a._id);
    if (existing) return this.out(ctx.workspaceId!, existing);
    const { id: _i, status: _s, called: _c, answered: _a, createdAt: _t, ...base } = defaultCampaign(String(a._id));
    const name = ((a.draft ?? {}) as { name?: string }).name?.trim() || "Agent";
    const config = parse(CampaignInputSchema, { ...base, name: `${name}: call link`.slice(0, 120), mode: "always", trigger: { kind: "webhook" } });
    const doc = await this.campaigns.create({ workspaceId: ctx.workspaceId, config, callLinkOf: a._id });
    return this.out(ctx.workspaceId!, doc.toObject() as Row<"Campaign">);
  }
}
