// Agents the person's own assistant writes (Claude over MCP): the guide it writes by, a new agent in one piece, and
// changes to one as checked edits, all or none. No AI of ours runs here, so nothing counts as an AI build.

import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { EditError } from "@outreach/core/agent-edits";
import { linkSteps } from "@outreach/core/agent-setup";
import { updateStep } from "@outreach/core/flow-tree";
import { AgentDraftSchema, type AgentDraft } from "@outreach/core/schemas";
import { WrittenAgent, writingGuide, writtenAgent } from "@outreach/core/written-agent";
import { z } from "zod";
import { BuildLock } from "../../common/build-lock";
import { Ctx } from "../../common/decorators";
import { stale, unprocessable } from "../../common/errors";
import { oid } from "../../common/ids";
import { KnowledgeIndex } from "../../common/knowledge-index";
import type { RequestContext } from "../../common/request";
import { agentOut } from "../../common/serialize";
import { WorkspaceData } from "../../common/workspace-data";
import { parse } from "../../common/zod";
import type { M } from "../../db/models";
import { AgentsService } from "../agents/agents.service";
import { BillingService } from "../billing/billing.service";
import { BuilderService } from "./builder.service";
import { ASSISTANT_EDITS, AssistantEdit, type Editable } from "./edits";

export const EDITS_MAX = 60;

@Controller("w/:ws")
export class WrittenController {
  constructor(
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("Knowledge") private readonly knowledge: M<"Knowledge">,
    private readonly service: AgentsService,
    private readonly builder: BuilderService,
    private readonly data: WorkspaceData,
    private readonly billing: BillingService,
    private readonly index: KnowledgeIndex,
    private readonly lock: BuildLock,
  ) {}

  @Get("agent-guide")
  async guide(@Ctx() ctx: RequestContext) {
    const [w, { timezone }] = await Promise.all([this.builder.workspace(ctx.workspaceId!), this.data.settings(ctx.workspaceId!)]);
    return { guide: writingGuide({ business: w.business, timezone, fields: w.contactFields, connected: w.connected, signIn: w.signIn }) };
  }

  @Post("agents/written")
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const ws = ctx.workspaceId!;
    const input = parse(WrittenAgent, body);
    const { timezone } = await this.data.settings(ws);
    const made = this.tried(() => writtenAgent(input, { now: new Date(), timezone }));
    const draft = parse(AgentDraftSchema, made.draft);
    await this.billing.assertFree(ws, "agent");
    await this.data.addFields(ws, made.contactFields, "assistant");
    if (made.guide) {
      const doc = await this.knowledge.create({ workspaceId: ws, name: `${draft.name}: call guide`.slice(0, 120), kind: "text", content: made.guide, sizeBytes: Buffer.byteLength(made.guide), status: "ready", availableToAll: false });
      await this.index.reindex(doc._id);
      draft.knowledgeIds = [String(doc._id)];
    }
    return agentOut((await this.agents.create({ workspaceId: ws, draft, numberId: null })).toObject());
  }

  /** All or none: one that can't be done is named, and the agent is left as it was. */
  @Post("agents/:id/edits")
  @HttpCode(200)
  async edit(@Ctx() ctx: RequestContext, @Param("id") raw: string, @Body() body: unknown) {
    const ws = ctx.workspaceId!;
    const id = oid(raw, "That agent");
    const { version, edits } = parse(z.object({ version: z.number().int(), edits: z.array(AssistantEdit).min(1).max(EDITS_MAX) }), body);
    await this.lock.assertFree(ws, id);
    const [current, workspace] = await Promise.all([this.service.get(ws, id), this.builder.workspace(ws)]);
    // Step ids were read from the version it names: on another one they may be gone.
    if (current.version !== version) throw stale(current);
    let agent = current as Editable;
    const changes: string[] = [];
    edits.forEach(({ do: name, ...input }, i) => {
      const done = this.tried(() => ASSISTANT_EDITS.find((e) => e.name === name)!.run(input as never, agent, workspace), `Change ${i + 1} (${name}) can't be done, so nothing was changed: `);
      agent = done.agent;
      changes.push(done.said);
      // A put-through or send step reworded names its person or message again.
      const step = input as { id?: string; detail?: string; action?: string };
      if (name === "change_step" && step.id && (step.detail || step.action)) agent = { ...agent, steps: updateStep(agent.steps, step.id, { transferId: undefined, messageId: undefined } as never) };
    });
    const linked = { ...agent, steps: linkSteps(agent.steps, agent.transfers ?? [], (agent.messages ?? []).filter((m) => !m.afterBooking)) };
    return { agent: await this.service.saveDraft(ws, id, version, linked as Partial<AgentDraft>), changes };
  }

  private tried<T>(fn: () => T, before = ""): T {
    try {
      return fn();
    } catch (err) {
      if (err instanceof EditError) throw unprocessable(before + err.message);
      throw err;
    }
  }
}
