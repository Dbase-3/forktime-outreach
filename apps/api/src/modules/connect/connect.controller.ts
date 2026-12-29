// OAuth for AI assistants (public, called by the apps themselves), the Allow page's two requests, and
// Settings → AI assistants.

import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { Ctx, Public } from "../../common/decorators";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { parse } from "../../common/zod";
import { AskSchema, CanSchema, ConnectService } from "./connect.service";

@Public()
@Controller()
export class OAuthController {
  constructor(private readonly connect: ConnectService) {}

  /** Asked for at both addresses: with the resource's path on the end (the standard) and without. */
  @Get(".well-known/oauth-protected-resource/mcp")
  resource() {
    return this.connect.resourceMetadata();
  }

  @Get(".well-known/oauth-protected-resource")
  resourceRoot() {
    return this.connect.resourceMetadata();
  }

  @Get(".well-known/oauth-authorization-server")
  server() {
    return this.connect.serverMetadata();
  }

  @Post("oauth/register")
  register(@Body() body: unknown) {
    return this.connect.register(body);
  }

  @Post("oauth/token")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  token(@Body() body: Record<string, unknown> | undefined) {
    return this.connect.token(body ?? {});
  }

  @Post("oauth/revoke")
  @HttpCode(200)
  async revoke(@Body() body: Record<string, unknown> | undefined) {
    await this.connect.revoke(body?.token);
    return {};
  }
}

@Controller()
export class ConnectController {
  constructor(private readonly connect: ConnectService) {}

  /** The Allow page: which app is asking, before any workspace is picked. */
  @Post("connect/check")
  @HttpCode(200)
  check(@Body() body: unknown) {
    return this.connect.check(parse(AskSchema, body ?? {}));
  }

  @Post("w/:ws/connections")
  @HttpCode(200)
  allow(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    return this.connect.allow(ctx.workspaceId!, ctx.userId, parse(AskSchema, body ?? {}), parse(CanSchema, body ?? {}).can);
  }

  @Get("w/:ws/connections")
  list(@Ctx() ctx: RequestContext, @Query("page") page: string | undefined) {
    return this.connect.list(ctx, parse(z.coerce.number().int().min(1).max(100_000).default(1), page));
  }

  /** What their own assistant may do. */
  @Patch("w/:ws/connections/:id")
  setCan(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    return this.connect.setCan(ctx, oid(id, "That connection"), parse(CanSchema.required(), body).can);
  }

  @Delete("w/:ws/connections/:id")
  disconnect(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.connect.disconnect(ctx, oid(id, "That connection"));
  }
}
