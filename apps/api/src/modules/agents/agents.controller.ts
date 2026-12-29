import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from "@nestjs/common";
import { AgentDraftSchema } from "@outreach/core/schemas";
import { z } from "zod";
import { BuildLock } from "../../common/build-lock";
import { Ctx } from "../../common/decorators";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { parse } from "../../common/zod";
import { AgentsService } from "./agents.service";

const V = z.object({ version: z.number().int() });

@Controller("w/:ws/agents")
export class AgentsController {
  constructor(private readonly service: AgentsService, private readonly lock: BuildLock) {}

  @Get()
  list(@Ctx() ctx: RequestContext) {
    return this.service.list(ctx.workspaceId!);
  }

  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    return this.service.create(ctx.workspaceId!, parse(z.object({ templateId: z.string().max(64).nullable().optional(), name: z.string().max(80).default(""), numberId: z.string().max(64).nullable().optional() }), body));
  }

  @Get(":id")
  get(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.service.get(ctx.workspaceId!, oid(id, "That agent"));
  }

  @Patch(":id")
  async save(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { version, draft } = parse(V.extend({ draft: AgentDraftSchema.partial() }), body);
    await this.lock.assertFree(ctx.workspaceId!, oid(id, "That agent"));
    return this.service.saveDraft(ctx.workspaceId!, oid(id, "That agent"), version, draft);
  }

  @Put(":id/number")
  async number(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { version, numberId } = parse(V.extend({ numberId: z.string().max(64).nullable() }), body);
    await this.lock.assertFree(ctx.workspaceId!, oid(id, "That agent"));
    return this.service.setNumber(ctx.workspaceId!, oid(id, "That agent"), version, numberId);
  }

  /** Fill in business facts (the blanks a document left): the one edit allowed while the agent is being built. */
  @Put(":id/facts")
  facts(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { values } = parse(z.object({ values: z.record(z.string().max(60), z.string().max(2000)).refine((v) => Object.keys(v).length <= 40, "Too many values.") }), body);
    return this.service.setFacts(ctx.workspaceId!, oid(id, "That agent"), values);
  }

  /** What's left before it can go live, what would make it better, and what publishing changes. */
  @Get(":id/check")
  check(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.service.check(ctx.workspaceId!, oid(id, "That agent"));
  }

  @Post(":id/publish")
  async publish(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    await this.lock.assertFree(ctx.workspaceId!, oid(id, "That agent"));
    const { version, note } = parse(V.extend({ note: z.string().max(300).optional() }), body);
    return this.service.publish(ctx.workspaceId!, oid(id, "That agent"), version, ctx.userId, note);
  }

  /** Discard changes: the draft goes back to the published version. */
  @Post(":id/discard")
  async discard(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    await this.lock.assertFree(ctx.workspaceId!, oid(id, "That agent"));
    return this.service.discard(ctx.workspaceId!, oid(id, "That agent"), parse(V, body).version);
  }

  /** Restore an earlier version into the draft (History). Nothing goes live until it's published. */
  @Post(":id/versions/:versionId/restore")
  async restore(@Ctx() ctx: RequestContext, @Param("id") id: string, @Param("versionId") versionId: string, @Body() body: unknown) {
    await this.lock.assertFree(ctx.workspaceId!, oid(id, "That agent"));
    return this.service.restore(ctx.workspaceId!, oid(id, "That agent"), parse(V, body).version, oid(versionId, "That version"));
  }

  /** POST /w/:ws/agents/:id/said-as: the spoken version of lines changed since they were checked ({ saidAs }, not saved). */
  @Post(":id/said-as")
  @HttpCode(200)
  async saidAs(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.service.checkSaidAs(ctx.workspaceId!, oid(id, "That agent"));
  }

  @Post(":id/unpublish")
  async unpublish(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    await this.lock.assertFree(ctx.workspaceId!, oid(id, "That agent"));
    return this.service.unpublish(ctx.workspaceId!, oid(id, "That agent"), parse(V, body).version);
  }

  @Get(":id/versions")
  versions(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.service.versionsOf(ctx.workspaceId!, oid(id, "That agent"));
  }

  @Post(":id/duplicate")
  duplicate(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.service.duplicate(ctx.workspaceId!, oid(id, "That agent"));
  }

  @Delete(":id")
  async remove(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    await this.lock.assertFree(ctx.workspaceId!, oid(id, "That agent"));
    return this.service.remove(ctx.workspaceId!, oid(id, "That agent"));
  }
}
