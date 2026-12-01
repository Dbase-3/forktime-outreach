import { Body, Controller, Get, Headers, HttpCode, Post, Req } from "@nestjs/common";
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
  checkout(@Ctx() ctx: RequestContext) {
    return this.billing.checkout(ctx.workspaceId!, { email: ctx.email });
  }

  @Post("w/:ws/billing/portal")
  @Roles("owner", "admin")
  portal(@Ctx() ctx: RequestContext) {
    return this.billing.portal(ctx.workspaceId!);
  }

  /** Back from Stripe Checkout: copy the new subscription at once (the webhook may come later). */
  @Post("w/:ws/billing/after-checkout")
  async afterCheckout(@Ctx() ctx: RequestContext, @Body() body: unknown) {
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
