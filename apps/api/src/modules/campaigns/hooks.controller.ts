// The public side of campaign links: another app (a GHL workflow step) POSTs a
// lead here. No sign-in: the secret in the path is the key (renewable from the
// campaign's page). 202 = queued; the body says what happened.

import { Body, Controller, HttpCode, Param, Post, Query } from "@nestjs/common";
import { Public } from "../../common/decorators";
import { CampaignTriggers } from "./campaign-triggers";

@Public()
@Controller("hooks")
export class HooksController {
  constructor(private readonly triggers: CampaignTriggers) {}

  @Post("campaigns/:token")
  @HttpCode(202)
  receive(@Param("token") token: string, @Query() query: Record<string, unknown>, @Body() body: unknown) {
    return this.triggers.receive(token, query ?? {}, body ?? {});
  }
}
