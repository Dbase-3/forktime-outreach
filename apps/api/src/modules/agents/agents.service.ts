// Agents: a draft the owner edits, and published versions campaigns run
// (roadmap §2.1 "No versions"). Publishing runs the same go-live checks as the
// screen (@outreach/core flowIssues) and needs a number. Agents can share a
// number (owner 2027-01-02): all of them call from it, one of them (or nobody)
// answers it. A live agent can't drop its number; an agent a running campaign
// uses can't be unpublished or deleted.

import { agentAdvice, unaskedDecisions } from "@outreach/core/agent-advice";
import { agentChanges } from "@outreach/core/agent-versions";
import { NOT_ANSWERED, WIN_OUTCOMES } from "@outreach/core/stats";
import { BillingService } from "../billing/billing.service";
import { SaidAsService } from "../builder/said-as";
import { draftHash } from "../../common/draft-hash";
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { bookingWithoutCalendar } from "@outreach/core/calendar";
import { missingIntegrations } from "@outreach/core/connections";
import { answererOf } from "@outreach/core/numbers";
import { flowIssues } from "@outreach/core/flow-tree";
import { AgentDraftSchema, type AgentDraft } from "@outreach/core/schemas";
import { TEMPLATES, flowFromTemplate } from "@outreach/core/templates";
import type { Flow } from "@outreach/core/types";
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
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("User") private readonly users: M<"User">,
    private readonly data: WorkspaceData,
    private readonly billing: BillingService,
    private readonly saidAs: SaidAsService,
  ) {}

  /** Agents published before fingerprints existed (2026-12-01): fingerprint their live version, so unpublished edits show. */
  async onModuleInit() {
    await this.allowSharing().catch((err) => console.warn(`number index: ${err instanceof Error ? err.message : err}`));
    try {
      for (const a of await this.agents.find({ status: "live", publishedVersionId: { $type: "objectId" }, publishedHash: null }, { publishedVersionId: 1 }).lean()) {
        const v = await this.versions.findById(a.publishedVersionId, { config: 1 }).lean();
        if (v) await this.agents.updateOne({ _id: a._id, publishedHash: null }, { $set: { publishedHash: draftHash(v.config) } });
      }
    } catch (err) {
      console.warn(`agent fingerprints: ${err instanceof Error ? err.message : err}`);
    }
    // Version numbers on agents and calls (History, 2026-12-18): once for what was published and called before.
    try {
      for (const a of await this.agents.find({ publishedVersionId: { $type: "objectId" }, publishedN: null }, { publishedVersionId: 1 }).lean()) {
        const v = await this.versions.findById(a.publishedVersionId, { n: 1 }).lean();
        if (v) await this.agents.updateOne({ _id: a._id, publishedN: null }, { $set: { publishedN: v.n } });
      }
      const unnumbered = await this.calls.find({ agentVersionId: { $type: "objectId" }, agentVersionN: { $exists: false } }, { agentVersionId: 1 }).lean();
      const byVersion = new Map<string, Types.ObjectId[]>();
      for (const c of unnumbered) byVersion.set(String(c.agentVersionId), [...(byVersion.get(String(c.agentVersionId)) ?? []), c._id]);
      for (const [vid, ids] of byVersion) {
        const v = await this.versions.findById(vid, { n: 1 }).lean();
        if (v) await this.calls.updateMany({ _id: { $in: ids } }, { $set: { agentVersionN: v.n } });
      }
    } catch (err) {
      console.warn(`version numbers: ${err instanceof Error ? err.message : err}`);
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
    const numberId = input.numberId ? await this.ownNumber(ws, input.numberId) : null;
    const doc = await this.sharing(() => this.agents.create({ workspaceId: ws, draft: { ...draft, name: input.name.trim() || draft.name }, numberId }));
    if (numberId) await this.joined(ws, numberId, doc._id);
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
    const next = numberId ? await this.ownNumber(ws, numberId) : null;
    const saved = await this.sharing(() => saveVersioned(this.agents, { _id: id, workspaceId: ws }, version, { $set: { numberId: next } }, agentOut, "That agent"));
    const had = current.numberId as Types.ObjectId | null;
    if (String(had) !== String(next)) {
      if (had) await this.left(ws, had, id);
      if (next) await this.joined(ws, next, id);
    }
    return agentOut(saved);
  }

  async publish(ws: Types.ObjectId, id: Types.ObjectId, version: number, userId: Types.ObjectId, note = "") {
    const current = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }).lean();
    if (!current) throw notFound("That agent");
    if (current.version !== version) throw stale(agentOut(current));
    // Going live needs the plan (owner 2026-12-03: build and test free, pay to go live).
    await this.billing.assertSubscribed(ws);
    const flow = agentOut(current);
    const issues = (await this.blockers(ws, flow)).map((i) => i.message);
    if (issues.length) throw unprocessable("Fix these before going live.", { issues });
    // "Said as": lines changed since they were last checked are checked now, so live calls say them as spoken sentences
    // (a check that fails leaves them as written; it never stops going live).
    const draft: AgentDraft = { ...(current.draft as AgentDraft), saidAs: await this.saidAs.check(ws, current.draft as AgentDraft) };
    const last = await this.versions.findOne({ agentId: id }).sort({ n: -1 }).lean();
    const changes = last ? agentChanges(last.config as AgentDraft, draft) : [];
    const v = await this.versions.create({ workspaceId: ws, agentId: id, n: (last?.n ?? 0) + 1, config: draft, publishedBy: userId, note: note.trim(), changes });
    return agentOut(await saveVersioned(this.agents, { _id: id, workspaceId: ws }, version, { $set: { status: "live", publishedVersionId: v._id, publishedN: v.n, publishedHash: draftHash(draft), "draft.saidAs": draft.saidAs } }, agentOut, "That agent"));
  }

  /** What keeps it from going live, whatever the plan: the workflow's mistakes, no number, blanks it would say. */
  private async blockers(ws: Types.ObjectId, flow: Flow): Promise<{ stepId?: string; message: string }[]> {
    return [
      ...(flow.numberId ? [] : [{ message: "Pick a phone number for it to call from and answer on." }]),
      ...flowIssues(flow, await this.data.knownFields(ws), await this.data.connected(ws)).map((i) => ({ ...(i.stepId ? { stepId: i.stepId } : {}), message: i.message })),
      // Business facts the agent says but nobody filled in (agentAdvice's one blocker; the rest is advice).
      ...agentAdvice(flow, { connected: [], contactFields: [] }).filter((a) => a.level === "block").map((a) => ({ message: a.message })),
    ];
  }

  /** How ready the draft is, as an assistant asks before it says an agent is done: what stops it going live, what would
   * make its calls better, and what publishing would change. The same checks as Publish. */
  async check(ws: Types.ObjectId, id: Types.ObjectId) {
    const [flow, defs, connected, { pending }] = await Promise.all([this.get(ws, id), this.data.defs(ws), this.data.connected(ws), this.versionsOf(ws, id)]);
    const fields = defs.map((d) => d.key);
    const better = [
      ...agentAdvice(flow, { connected, contactFields: fields }).filter((a) => a.level === "suggest").map((a) => ({ ...(a.stepId ? { stepId: a.stepId } : {}), message: a.message })),
      ...(await this.callsNotReaching(ws, flow)).map((message) => ({ message })),
      ...unaskedDecisions(flow, [...fields, "name", "phone", "first_name"]).map((f) => ({ message: `The workflow decides on "${f}", but no step asks for it, so that decision never happens. Ask it right before.` })),
    ];
    // Every blank, also the ones only its call guide says: nothing stops it going live, and a caller who asks gets no answer.
    const blank = (flow.facts ?? []).filter((f) => !f.value.trim()).map((f) => ({ key: f.key, label: f.label }));
    const needs = { connect: [...new Set(missingIntegrations(flow, connected).map((m) => m.integration))], calendar: bookingWithoutCalendar(flow, connected), number: !flow.numberId };
    return { version: flow.version, status: flow.status, fix: await this.blockers(ws, flow), better, blank, changes: pending, needs };
  }

  /** An agent that's meant to answer calls, on a number another agent (or nobody) answers. */
  private async callsNotReaching(ws: Types.ObjectId, flow: Flow): Promise<string[]> {
    if (flow.direction === "outbound" || !flow.numberId) return [];
    const n = await this.numbers.findOne({ _id: new Types.ObjectId(flow.numberId), workspaceId: ws, shared: { $ne: true } }).lean();
    if (!n) return [];
    const on = (await this.agents.find({ workspaceId: ws, numberId: n._id, deletedAt: null }, { numberId: 1, "draft.name": 1 }).sort({ createdAt: 1 }).lean()).map((a) => ({ id: String(a._id), numberId: String(a.numberId), name: (a.draft as AgentDraft).name }));
    const who = answererOf({ id: String(n._id), answeredBy: n.answeredBy === undefined ? undefined : n.answeredBy && String(n.answeredBy) }, on);
    return who?.id === flow.id ? [] : [`${who ? `${who.name} answers` : "Nobody answers"} calls to ${n.display}, so people ringing it don't reach this agent. Pick who answers under Overview → Phone number.`];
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

  /**
   * History (owner 2026-12-18): every published version, newest first, with who published it, their note, what changed
   * from the one before and how its calls went (real calls only); and what the draft changes from the live version.
   */
  async versionsOf(ws: Types.ObjectId, id: Types.ObjectId) {
    const agent = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }, { draft: 1, status: 1, publishedVersionId: 1 }).lean();
    if (!agent) throw notFound("That agent");
    const list = await this.versions.find({ workspaceId: ws, agentId: id }, { config: 0 }).sort({ n: -1 }).limit(100).lean();
    const people = new Map((await this.users.find({ _id: { $in: list.flatMap((v) => (v.publishedBy ? [v.publishedBy] : [])) } }, { name: 1, email: 1 }).lean()).map((u) => [String(u._id), u.name?.trim() || u.email]));
    const notAnswered = (f: string) => ({ $in: [{ $ifNull: [f, ""] }, NOT_ANSWERED] });
    const stats = await this.calls.aggregate<{ _id: Types.ObjectId; total: number; answered: number; wins: number }>([
      { $match: { workspaceId: ws, agentId: id, test: { $ne: true }, live: { $ne: true }, agentVersionId: { $in: list.map((v) => v._id) } } },
      {
        $group: {
          _id: "$agentVersionId",
          total: { $sum: 1 },
          answered: { $sum: { $cond: [{ $or: [{ $eq: ["$direction", "inbound"] }, { $not: [{ $or: [notAnswered("$endReason"), notAnswered("$outcome")] }] }] }, 1, 0] } },
          wins: { $sum: { $cond: [{ $regexMatch: { input: { $ifNull: ["$outcome", ""] }, regex: WIN_OUTCOMES.source } }, 1, 0] } },
        },
      },
    ]);
    const callsOf = new Map(stats.map((x) => [String(x._id), { total: x.total, answered: x.answered, wins: x.wins }]));
    const live = await (agent.publishedVersionId ? this.versions.findById(agent.publishedVersionId, { config: 1 }).lean() : null);
    return {
      versions: list.map((v) => ({
        id: String(v._id),
        n: v.n,
        publishedAt: v.createdAt.toISOString(),
        by: v.publishedBy ? people.get(String(v.publishedBy)) ?? null : null,
        note: v.note ?? "",
        changes: v.changes ?? null,
        live: agent.status === "live" && String(v._id) === String(agent.publishedVersionId),
        calls: callsOf.get(String(v._id)) ?? { total: 0, answered: 0, wins: 0 },
      })),
      // What Publish would change; null when it has never been published.
      pending: live ? agentChanges(live.config as AgentDraft, agent.draft as AgentDraft) : null,
    };
  }

  /** Discard changes: the draft goes back to the version calls use now (the agent stays as live as it was). */
  async discard(ws: Types.ObjectId, id: Types.ObjectId, version: number) {
    const current = await this.agents.findOne({ _id: id, workspaceId: ws, deletedAt: null }, { publishedVersionId: 1 }).lean();
    if (!current) throw notFound("That agent");
    if (!current.publishedVersionId) throw conflict("It has never been published, so there's nothing to go back to.");
    return this.putBack(ws, id, version, current.publishedVersionId);
  }

  /** Restore: an earlier version becomes the draft. Calls keep using the published one until it's published. */
  async restore(ws: Types.ObjectId, id: Types.ObjectId, version: number, versionId: Types.ObjectId) {
    return this.putBack(ws, id, version, versionId);
  }

  private async putBack(ws: Types.ObjectId, id: Types.ObjectId, version: number, versionId: Types.ObjectId) {
    const v = await this.versions.findOne({ _id: versionId, workspaceId: ws, agentId: id }, { config: 1 }).lean();
    if (!v) throw notFound("That version");
    const config = v.config as AgentDraft;
    // Knowledge deleted since then is left off (a draft can't point at a document that's gone).
    const kept = config.knowledgeIds?.length
      ? new Set((await this.knowledge.find({ _id: { $in: config.knowledgeIds.filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x)) }, workspaceId: ws, deletedAt: null }, { _id: 1 }).lean()).map((k) => String(k._id)))
      : new Set<string>();
    const draft = parse(AgentDraftSchema, { ...config, knowledgeIds: (config.knowledgeIds ?? []).filter((k) => kept.has(k)) });
    return agentOut(await saveVersioned(this.agents, { _id: id, workspaceId: ws }, version, { $set: { draft } }, agentOut, "That agent"));
  }

  /** A copy starts as a draft with no number: which one it calls from is picked when it goes live. */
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
    const was = await this.agents.findOneAndUpdate({ _id: id, workspaceId: ws, deletedAt: null }, { $set: { deletedAt: new Date(), numberId: null, status: "draft" } }, { projection: { numberId: 1 } }).lean();
    if (!was) throw notFound("That agent");
    if (was.numberId) await this.left(ws, was.numberId as Types.ObjectId, id);
    return { deleted: true };
  }

  // ---- helpers ----

  private async ownNumber(ws: Types.ObjectId, numberId: string): Promise<Types.ObjectId> {
    const n = Types.ObjectId.isValid(numberId) ? await this.numbers.findOne({ _id: new Types.ObjectId(numberId), workspaceId: ws }, { _id: 1 }).lean() : null;
    if (!n) throw notFound("That number");
    return n._id;
  }

  /** An agent took this number: the first one on it answers it; joining others changes nobody's calls. */
  private async joined(ws: Types.ObjectId, number: Types.ObjectId, agent: Types.ObjectId) {
    const other = await this.agents.findOne({ workspaceId: ws, numberId: number, deletedAt: null, _id: { $ne: agent } }, { _id: 1 }).sort({ createdAt: 1 }).lean();
    if (!other) await this.numbers.updateOne({ _id: number, workspaceId: ws }, { $set: { answeredBy: agent } });
    // Never picked: the agent that had it to itself goes on answering, and from now on that's written down.
    else await this.numbers.updateOne({ _id: number, workspaceId: ws, answeredBy: { $exists: false } }, { $set: { answeredBy: other._id } });
  }

  /** An agent left this number. If it answered it, nobody does until someone is picked: another agent never starts taking calls unasked. */
  private async left(ws: Types.ObjectId, number: Types.ObjectId, agent: Types.ObjectId) {
    const rest = await this.agents.exists({ workspaceId: ws, numberId: number, deletedAt: null });
    await this.numbers.updateOne({ _id: number, workspaceId: ws, ...(rest ? { answeredBy: agent } : {}) }, rest ? { $set: { answeredBy: null } } : { $unset: { answeredBy: "" } });
  }

  /** The old one-agent-per-number index goes. An API from before sharing makes it again when it starts on this database, so a save it stops drops it and tries once more. */
  private async allowSharing() {
    const indexes = await this.agents.collection.indexes().catch(() => []); // a new database has no agents yet
    if (indexes.some((i) => i.name === "numberId_1")) await this.agents.collection.dropIndex("numberId_1");
  }
  private async sharing<T>(save: () => Promise<T>): Promise<T> {
    try {
      return await save();
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      await this.allowSharing();
      return save();
    }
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
