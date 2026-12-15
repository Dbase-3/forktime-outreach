// Agents: a draft the owner edits, and published versions campaigns run
// (roadmap §2.1 "No versions"). Publishing runs the same go-live checks as the
// screen (@outreach/core flowIssues) and needs a number. One agent per number
// is a database rule; a live agent can't drop its number; an agent a running
// campaign uses can't be unpublished or deleted.

import { agentAdvice } from "@outreach/core/agent-advice";
import { BillingService } from "../billing/billing.service";
import { SaidAsService } from "../builder/said-as";
import { draftHash } from "../../common/draft-hash";
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { flowIssues } from "@outreach/core/flow-tree";
import { AgentDraftSchema, type AgentDraft } from "@outreach/core/schemas";
import { TEMPLATES, flowFromTemplate } from "@outreach/core/templates";
import { Types } from "mongoose";
import { conflict, notFound, stale, unprocessable } from "../../common/errors";
import { agentOut } from "../../common/serialize";
import { saveVersioned } from "../../common/versioned";
import { WorkspaceData } from "../../common/workspace-data";
import { parse } from "../../common/zod";
import type { M, Row } from "../../db/models";

@Injectable()
export class AgentsService implements OnModuleInit {
  constructor(
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("AgentVersion") private readonly versions: M<"AgentVersion">,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("Knowledge") private readonly knowledge: M<"Knowledge">,
    private readonly data: WorkspaceData,
    private readonly billing: BillingService,
    private readonly saidAs: SaidAsService,
  ) {}

  /** Agents published before fingerprints existed (2026-12-01): fingerprint their live version, so unpublished edits show. */
  async onModuleInit() {
    try {
      for (const a of await this.agents.find({ status: "live", publishedVersionId: { $type: "objectId" }, publishedHash: null }, { publishedVersionId: 1 }).lean()) {
        const v = await this.versions.findById(a.publishedVersionId, { config: 1 }).lean();
        if (v) await this.agents.updateOne({ _id: a._id, publishedHash: null }, { $set: { publishedHash: draftHash(v.config) } });
      }
    } catch (err) {
      console.warn(`agent fingerprints: ${err instanceof Error ? err.message : err}`);
    }
  }

  async list(ws: Types.ObjectId) {
    return (await this.agents.find({ workspaceId: ws, deletedAt: null }).sort({ updatedAt: -1 }).lean()).map(agentOut);
  }

  async get(ws: Types.ObjectId, id: Types.ObjectId) {
    const a = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }).lean();
    if (!a) throw notFound("That agent");
    return agentOut(a);
  }

  async create(ws: Types.ObjectId, input: { templateId?: string | null; name: string; numberId?: string | null }) {
    const template = input.templateId ? TEMPLATES.find((t) => t.id === input.templateId) ?? null : null;
    if (input.templateId && !template) throw unprocessable("That template doesn't exist.");
    await this.billing.assertFree(ws, "agent"); // the free plan has one agent (owner 2026-12-03)
    const settings = await this.data.settings(ws);
    const { id: _id, status: _s, numberId: _n, updatedAt: _u, ...draft } = flowFromTemplate(template, new Date(), settings.timezone);
    const numberId = input.numberId ? await this.freeNumber(ws, input.numberId, null) : null;
    const doc = await this.agents.create({ workspaceId: ws, draft: { ...draft, name: input.name.trim() || draft.name }, numberId });
    return agentOut(doc.toObject());
  }

  async saveDraft(ws: Types.ObjectId, id: Types.ObjectId, version: number, patch: Partial<AgentDraft>) {
    const current = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }).lean();
    if (!current) throw notFound("That agent");
    const draft = parse(AgentDraftSchema, { ...(current.draft as object), ...patch });
    await this.checkKnowledge(ws, draft.knowledgeIds);
    return agentOut(await saveVersioned(this.agents, { _id: id, workspaceId: ws }, version, { $set: { draft } }, agentOut, "That agent"));
  }

  /** Values for business facts the agent already has (other keys are ignored). No version needed: it touches only
   * `draft.facts`, so it can't overwrite another edit, and it works while a build has the agent locked. */
  async setFacts(ws: Types.ObjectId, id: Types.ObjectId, values: Record<string, string>) {
    const current = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }).lean();
    if (!current) throw notFound("That agent");
    const facts = ((current.draft as AgentDraft).facts ?? []).map((f) => (typeof values[f.key] === "string" ? { ...f, value: values[f.key].trim() } : f));
    const row = await this.agents.findOneAndUpdate({ _id: id, workspaceId: ws, deletedAt: null }, { $set: { "draft.facts": facts }, $inc: { version: 1 } }, { new: true }).lean();
    if (!row) throw notFound("That agent");
    return { facts: (row.draft as AgentDraft).facts ?? [], version: row.version };
  }

  async setNumber(ws: Types.ObjectId, id: Types.ObjectId, version: number, numberId: string | null) {
    const current = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }).lean();
    if (!current) throw notFound("That agent");
    if (!numberId && current.status === "live") throw conflict("A live agent needs a number. Switch it to draft first, or pick another number.");
    const next = numberId ? await this.freeNumber(ws, numberId, id) : null;
    try {
      return agentOut(await saveVersioned(this.agents, { _id: id, workspaceId: ws }, version, { $set: { numberId: next } }, agentOut, "That agent"));
    } catch (err) {
      if ((err as { code?: number }).code === 11000) throw await this.numberTaken(ws, numberId as string);
      throw err;
    }
  }

  async publish(ws: Types.ObjectId, id: Types.ObjectId, version: number, userId: Types.ObjectId) {
    const current = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }).lean();
    if (!current) throw notFound("That agent");
    if (current.version !== version) throw stale(agentOut(current));
    // Going live needs the plan (owner 2026-12-03: build and test free, pay to go live).
    await this.billing.assertSubscribed(ws);
    const flow = agentOut(current);
    const issues = flowIssues(flow, await this.data.knownFields(ws), await this.data.connected(ws)).map((i) => i.message);
    if (!current.numberId) issues.unshift("Pick a phone number for it to call from and answer on.");
    // Business facts the agent says but nobody filled in (agentAdvice's one blocker; the rest is advice).
    issues.push(...agentAdvice(flow, { connected: [], contactFields: [] }).filter((a) => a.level === "block").map((a) => a.message));
    if (issues.length) throw unprocessable("Fix these before going live.", { issues });
    // "Said as": lines changed since they were last checked are checked now, so live calls say them as spoken sentences
    // (a check that fails leaves them as written; it never stops going live).
    const draft: AgentDraft = { ...(current.draft as AgentDraft), saidAs: await this.saidAs.check(ws, current.draft as AgentDraft) };
    const last = await this.versions.findOne({ agentId: id }).sort({ n: -1 }).lean();
    const v = await this.versions.create({ workspaceId: ws, agentId: id, n: (last?.n ?? 0) + 1, config: draft, publishedBy: userId });
    return agentOut(await saveVersioned(this.agents, { _id: id, workspaceId: ws }, version, { $set: { status: "live", publishedVersionId: v._id, publishedHash: draftHash(draft), "draft.saidAs": draft.saidAs } }, agentOut, "That agent"));
  }

  /** "Said as" for the saved draft's lines not checked since they changed (the editor asks once typing stops). Not saved: the editor merges it. */
  async checkSaidAs(ws: Types.ObjectId, id: Types.ObjectId) {
    const row = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }).lean();
    if (!row) throw notFound("That agent");
    return { saidAs: await this.saidAs.check(ws, row.draft as AgentDraft, { strict: true }) };
  }

  async unpublish(ws: Types.ObjectId, id: Types.ObjectId, version: number) {
    await this.refuseIfCalling(ws, id, "switch it to draft");
    return agentOut(await saveVersioned(this.agents, { _id: id, workspaceId: ws }, version, { $set: { status: "draft" } }, agentOut, "That agent"));
  }

  async versionsOf(ws: Types.ObjectId, id: Types.ObjectId) {
    const list = await this.versions.find({ workspaceId: ws, agentId: id }, { config: 0 }).sort({ n: -1 }).lean();
    return list.map((v) => ({ id: String(v._id), n: v.n, publishedAt: v.createdAt.toISOString() }));
  }

  /** A copy starts as a draft with no number (numbers belong to one agent). */
  async duplicate(ws: Types.ObjectId, id: Types.ObjectId) {
    const source = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }).lean();
    if (!source) throw notFound("That agent");
    await this.billing.assertFree(ws, "agent");
    const names = new Set((await this.agents.find({ workspaceId: ws, deletedAt: null }, { "draft.name": 1 }).lean()).map((a) => (a.draft as AgentDraft).name));
    const base = (source.draft as AgentDraft).name;
    let name = `${base} copy`;
    for (let n = 2; names.has(name); n++) name = `${base} copy ${n}`;
    const doc = await this.agents.create({ workspaceId: ws, draft: { ...(source.draft as AgentDraft), name }, numberId: null });
    return agentOut(doc.toObject());
  }

  /** Soft delete; the number is freed; past calls keep their history. */
  async remove(ws: Types.ObjectId, id: Types.ObjectId) {
    await this.refuseIfCalling(ws, id, "delete it");
    const res = await this.agents.updateOne({ _id: id, workspaceId: ws, deletedAt: null }, { $set: { deletedAt: new Date(), numberId: null, status: "draft" } });
    if (!res.matchedCount) throw notFound("That agent");
    return { deleted: true };
  }

  // ---- helpers ----

  private async freeNumber(ws: Types.ObjectId, numberId: string, forAgent: Types.ObjectId | null): Promise<Types.ObjectId> {
    if (!Types.ObjectId.isValid(numberId)) throw notFound("That number");
    const n = await this.numbers.findOne({ _id: new Types.ObjectId(numberId), workspaceId: ws }).lean();
    if (!n) throw notFound("That number");
    const owner = await this.agents.findOne({ numberId: n._id, deletedAt: null, ...(forAgent ? { _id: { $ne: forAgent } } : {}) }).lean();
    if (owner) throw await this.numberTaken(ws, numberId);
    return n._id;
  }

  private async numberTaken(ws: Types.ObjectId, numberId: string) {
    const owner = await this.agents.findOne({ workspaceId: ws, numberId: new Types.ObjectId(numberId), deletedAt: null }).lean();
    const name = owner ? (owner.draft as AgentDraft).name : "another agent";
    return conflict(`This number belongs to ${name}. A number can answer for one agent only. Get another number, or pick a free one.`, { ownerId: owner ? String(owner._id) : null });
  }

  private async refuseIfCalling(ws: Types.ObjectId, id: Types.ObjectId, what: string) {
    const running = await this.campaigns.find({ workspaceId: ws, deletedAt: null, status: "running", "config.agentId": String(id) }).lean();
    if (running.length) throw conflict(`It's calling in ${running.map((c) => `“${(c.config as { name: string }).name}”`).join(", ")}. Pause that first, then ${what}.`);
  }

  private async checkKnowledge(ws: Types.ObjectId, ids: string[]) {
    if (!ids.length) return;
    const valid = ids.filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x));
    const found = await this.knowledge.countDocuments({ _id: { $in: valid }, workspaceId: ws, deletedAt: null });
    if (found !== new Set(ids).size) throw unprocessable("Some attached knowledge isn't in this workspace any more.");
  }
}

export type AgentRow = Row<"Agent">;
