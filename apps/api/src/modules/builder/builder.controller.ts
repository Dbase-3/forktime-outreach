// POST /w/:ws/agents/:id/builder {message, history}: "Change with AI". Returns
// the changed draft (not saved), the changes in plain words, the AI's reply and
// anything that needs an integration that isn't connected.

import { Body, Controller, HttpCode, Param, Post } from "@nestjs/common";
import { BuildLock } from "../../common/build-lock";
import { Ctx } from "../../common/decorators";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { parse } from "../../common/zod";
import { z } from "zod";
import { LANGUAGES } from "@outreach/core/languages";
import { BuilderBody, BuilderService } from "./builder.service";
import { BillingService } from "../billing/billing.service";

@Controller("w/:ws/agents/:id/builder")
export class BuilderController {
  constructor(private readonly builder: BuilderService, private readonly billing: BillingService, private readonly lock: BuildLock) {}

  @Post()
  @HttpCode(200)
  async change(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    await this.lock.assertFree(ctx.workspaceId!, oid(id, "That agent")); // not while a build is working on it
    await this.billing.useAi(ctx.workspaceId!); // counted on the free plan (owner 2026-12-03)
    return this.builder.change(ctx.workspaceId!, oid(id, "That agent"), parse(BuilderBody, body));
  }
}

/** POST /w/:ws/agents/:id/translate {language}: the agent's spoken lines in that language (fixed-language agents). Not saved. */
@Controller("w/:ws/agents/:id/translate")
export class TranslateController {
  constructor(private readonly builder: BuilderService, private readonly billing: BillingService, private readonly lock: BuildLock) {}

  @Post()
  @HttpCode(200)
  async translate(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    await this.lock.assertFree(ctx.workspaceId!, oid(id, "That agent")); // not while a build is working on it
    await this.billing.useAi(ctx.workspaceId!); // counted on the free plan (owner 2026-12-03)
    const { language } = parse(z.object({ language: z.enum(LANGUAGES as [string, ...string[]]) }), body);
    return this.builder.translate(ctx.workspaceId!, oid(id, "That agent"), language);
  }
}
