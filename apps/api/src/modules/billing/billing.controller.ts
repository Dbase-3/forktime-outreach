import { Body, Controller, Get, Headers, HttpCode, Post, Put, Req } from "@nestjs/common";
import type { RawBodyRequest } from "@nestjs/common";
import type { Request } from "express";
import { z } from "zod";
import { Ctx, Public, Roles } from "../../common/decorators";
import type { RequestContext } from "../../common/request";
import { parse } from "../../common/zod";
import { BillingService } from "./billing.service";

@Controller()
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get("w/:ws/billing")
  info(@Ctx() ctx: RequestContext) {
    return this.billing.info(ctx.workspaceId!, ctx.role!);
  }

  @Post("w/:ws/billing/checkout")
  @Roles("owner", "admin")
  checkout(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    // Where to come back to after paying: a path in this app only.
    const { next } = parse(z.object({ next: z.string().max(300).regex(/^\/(?!\/)[A-Za-z0-9/_\-?=&.%]*$/).nullable().optional() }), body ?? {});
    return this.billing.checkout(ctx.workspaceId!, { email: ctx.email }, next ?? null);
  }

  /** A member asks the owners and admins to upgrade (any role; once a day per workspace). */
  @Post("w/:ws/billing/ask-owners")
  @HttpCode(200)
  askOwners(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { what } = parse(z.object({ what: z.string().trim().max(200).default("go live") }), body ?? {});
    return this.billing.askOwners(ctx.workspaceId!, { email: ctx.email }, what);
  }

  /** One AI build for the web app's own AI route (Write with AI): counted on the free plan, 402 past it. */
  @Post("w/:ws/billing/ai-use")
  @HttpCode(200)
  async aiUse(@Ctx() ctx: RequestContext) {
    await this.billing.useAi(ctx.workspaceId!);
    return { ok: true };
  }

  @Post("w/:ws/billing/portal")
  @Roles("owner", "admin")
  portal(@Ctx() ctx: RequestContext) {
    return this.billing.portal(ctx.workspaceId!);
  }

  /** A pack of minutes (owner 2026-12-11): a Stripe Checkout page. */
  @Post("w/:ws/billing/minutes")
  @Roles("owner", "admin")
  buyMinutes(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { pack } = parse(z.object({ pack: z.string().max(20) }), body);
    return this.billing.buyMinutes(ctx.workspaceId!, { email: ctx.email }, pack);
  }

  /** Auto top-up on (a pack) or off (null). */
  @Put("w/:ws/billing/auto-recharge")
  @Roles("owner", "admin")
  async autoRecharge(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { pack } = parse(z.object({ pack: z.string().max(20).nullable() }), body);
    await this.billing.setAutoRecharge(ctx.workspaceId!, pack);
    return this.billing.info(ctx.workspaceId!, ctx.role!);
  }

  /** Back from Stripe Checkout: copy the new subscription at once (the webhook may come later). */
  @Post("w/:ws/billing/after-checkout")
  async afterCheckout(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    // A subscription or a pack of minutes.
    const { sessionId } = parse(z.object({ sessionId: z.string().regex(/^cs_[A-Za-z0-9_]+$/) }), body);
    await this.billing.afterCheckout(ctx.workspaceId!, sessionId);
    return this.billing.info(ctx.workspaceId!, ctx.role!);
  }

  /** Stripe's events: public to the session guard, every request checked against STRIPE_WEBHOOK_SECRET. */
  @Public()
  @Post("billing/stripe/webhook")
  @HttpCode(200)
  async webhook(@Req() req: RawBodyRequest<Request>, @Headers("stripe-signature") signature: string | undefined) {
    await this.billing.webhook(req.rawBody, signature);
    return { received: true };
  }
}
