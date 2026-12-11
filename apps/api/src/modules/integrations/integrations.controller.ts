// Integrations. Only the available ones (Cal.com, GoHighLevel, Twenty) can be
// connected: the key is checked with the provider and stored sealed
// (ConnectionsService). The rest of the catalog is hidden until it really works.

import { Body, Controller, Delete, Get, HttpException, Param, Post, Put, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { InjectModel } from "@nestjs/mongoose";
import { integrationInfo, isAvailable } from "@outreach/core/integrations";
import { z } from "zod";
import { Ctx, Public, Roles } from "../../common/decorators";
import { notFound, unprocessable } from "../../common/errors";
import type { RequestContext } from "../../common/request";
import { integrationOut } from "../../common/serialize";
import { parse } from "../../common/zod";
import type { M } from "../../db/models";
import { ConnectionsService } from "./connections.service";
import { ENV, type Env } from "../../config/env";
import { Inject } from "@nestjs/common";

@Controller("w/:ws/integrations")
export class IntegrationsController {
  constructor(
    @InjectModel("Integration") private readonly integrations: M<"Integration">,
    private readonly connections: ConnectionsService,
  ) {}

  /** The calendars this server can connect by signing in (Google Calendar, Outlook): the others aren't offered. */
  @Get("sign-in")
  signInReady() {
    return { providers: this.connections.oauthReady() };
  }

  @Get()
  async list(@Ctx() ctx: RequestContext) {
    return (await this.integrations.find({ workspaceId: ctx.workspaceId }).lean()).map(integrationOut);
  }

  @Put(":provider")
  @Roles("owner", "admin")
  async connect(@Ctx() ctx: RequestContext, @Param("provider") provider: string, @Body() body: unknown) {
    const info = integrationInfo(provider);
    if (!info) throw notFound("That integration");
    // Only the tools that really connect can be connected (owner, 2026-11-28).
    if (!isAvailable(provider) || !info.apiKey) throw unprocessable(`${info.name} isn't available yet.`);
    const { apiKey, accountId } = parse(z.object({ apiKey: z.string().trim().min(8, "Paste the whole key.").max(2000), accountId: z.string().trim().max(100).optional() }), body ?? {});
    return this.connections.connectWithKey(ctx.workspaceId!, provider, apiKey, accountId);
  }

  /** A connected calendar's event types (to pick which one calls book into). */
  @Get(":provider/event-types")
  eventTypes(@Ctx() ctx: RequestContext, @Param("provider") provider: string) {
    return this.connections.eventTypes(ctx.workspaceId!, provider);
  }

  @Put(":provider/event-type")
  @Roles("owner", "admin")
  setEventType(@Ctx() ctx: RequestContext, @Param("provider") provider: string, @Body() body: unknown) {
    const { id } = parse(z.object({ id: z.union([z.number().int().positive(), z.string().min(1).max(100)]) }), body ?? {});
    return this.connections.setEventType(ctx.workspaceId!, provider, id);
  }

  /** Where the owner signs in to connect Google Calendar or Outlook. */
  @Post(":provider/sign-in")
  @Roles("owner", "admin")
  signIn(@Ctx() ctx: RequestContext, @Param("provider") provider: string) {
    return this.connections.oauthStart(ctx.workspaceId!, String(ctx.userId), provider);
  }

  /** When a Google or Outlook calendar takes bookings. */
  @Put(":provider/booking")
  @Roles("owner", "admin")
  setBooking(@Ctx() ctx: RequestContext, @Param("provider") provider: string, @Body() body: unknown) {
    const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00.");
    const input = parse(z.object({ minutes: z.number().int().min(10).max(240), days: z.array(z.number().int().min(0).max(6)).min(1, "Pick at least one day.").max(7), from: clock, to: clock, noticeMinutes: z.number().int().min(0).max(10_080) }), body ?? {});
    if (input.to <= input.from) throw unprocessable("Bookings end after they start: pick a later end time.");
    return this.connections.setBooking(ctx.workspaceId!, provider, input);
  }

  @Delete(":provider")
  @Roles("owner", "admin")
  async disconnect(@Ctx() ctx: RequestContext, @Param("provider") provider: string) {
    await this.integrations.deleteOne({ workspaceId: ctx.workspaceId, providerId: provider });
    return { disconnected: true };
  }
}

/**
 * Where Google and Microsoft send the owner back after signing in (public: the signed state says whose workspace it
 * is and who started it). Always ends on the app's Integrations page, saying how it went.
 */
@Controller("integrations/oauth")
export class OAuthCallbackController {
  constructor(
    private readonly connections: ConnectionsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Get("callback")
  async callback(@Query() q: Record<string, string>, @Res() res: Response) {
    const page = `${this.env.APP_URL.replace(/\/+$/, "")}/integrations`;
    if (q.error || !q.code) return res.redirect(302, `${page}?signin=cancelled`);
    try {
      const { provider } = await this.connections.oauthFinish(String(q.code), String(q.state ?? ""));
      return res.redirect(302, `${page}?connected=${provider}`);
    } catch (err) {
      // An ApiError carries its words in its response ({ error: { message } }).
      const said = err instanceof HttpException ? (err.getResponse() as { error?: { message?: string } })?.error?.message : null;
      const message = said || (err instanceof Error ? err.message : "") || "The sign-in didn't work.";
      return res.redirect(302, `${page}?signin_error=${encodeURIComponent(message.slice(0, 300))}`);
    }
  }
}
