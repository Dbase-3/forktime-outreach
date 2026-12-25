// Creating an agent, and rehearsing it (owner 2026-12-03; one creation path and Rehearsal built 2026-12-05).
// Creation (kind "document"): what the owner typed, or a document's text, is read (understanding → AgentSpec) and the
// agent, its call guide and (for calls it makes) a draft campaign are built from it. Nothing else: about a minute.
// Rehearsal (kind "practice", on an agent that exists, optional): realistic AI callers ring the agent as it is
// (before), Minti improves what went wrong (with the document's own material as the authority) and plays every call
// again, keeping a round only if the calls got better, up to REHEARSAL_ROUNDS rounds or until it's good to go
// (after). Once per version of the agent; its improvements can be undone in one go. Nothing here goes live.

import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { Types } from "mongoose";
import { z } from "zod";
import { agentAdvice, factKeysUsed, unaskedDecisions } from "@outreach/core/agent-advice";
import { builderContext } from "@outreach/core/agent-builder";
import { BUILD_AI_USES, BUILD_MIN_CHARS, REHEARSALS_PER_AGENT_PER_DAY, REHEARSAL_AI_USES, REHEARSAL_ROUNDS, goodToGo, type AgentBuildOut, type BuildReport, type BuildStage, type FillIn, type PracticeResult } from "@outreach/core/agent-build";
import { AgentDraft as DraftShape, DRAFT_SYSTEM, applyDraft, draftUserMessage, fieldKey } from "@outreach/core/agent-draft";
import { applySetup, cantDoWith, setupBrief, setupRules, type BuildSetup } from "@outreach/core/agent-setup";
import { ownerFacts } from "@outreach/core/owner-answers";
import type { AgentMode, CallerMessage, TransferTarget } from "@outreach/core/types";
import { frontDeskOf } from "@outreach/core/front-desk";
import { DOCUMENT_BUILD_RULES, SpecData, SpecTalk, UNDERSTAND_PART, campaignRulesOf, campaignSummary, cleanSpec, UNDERSTAND_SYSTEM, guideText, insteadOf, notSupportedOf, specBrief, withFactKeys, type AgentSpecT } from "@outreach/core/agent-document";
import { defaultCampaign } from "@outreach/core/campaign";
import { withChosenLines, type ChosenLinesT } from "@outreach/core/call-lines";
import { flowIssues } from "@outreach/core/flow-tree";
import { missingIntegrations } from "@outreach/core/connections";
import { bookingWithoutCalendar } from "@outreach/core/calendar";
import { businessOf } from "@outreach/core/variables";
import { AgentDraftSchema, type AgentDraft } from "@outreach/core/schemas";
import { flowFromTemplate } from "@outreach/core/templates";
import { PICKABLE_VOICES, voiceById, voiceFor, speaks } from "@outreach/core/voices";
import { BuildLock } from "../../common/build-lock";
import { draftHash } from "../../common/draft-hash";
import { ApiError, conflict, notFound, tooMany, unprocessable } from "../../common/errors";
import { KnowledgeIndex } from "../../common/knowledge-index";
import { WorkspaceData } from "../../common/workspace-data";
import { ENV, type Env } from "../../config/env";
import type { M, Row } from "../../db/models";
import { BillingService } from "../billing/billing.service";
import { JobsService } from "../jobs/jobs.service";
import { BuilderService } from "./builder.service";
import { SaidAsService } from "./said-as";
import { PRACTICE_FAILED, practise, type PracticeModels, type PracticeScenario } from "./practice";
import { todayIn, validZone } from "../voice/voice.service";

/** A fact's {key}: snake_case, starting with a letter, at most 60 characters (the draft schema's rule). */
const factKey = (raw: string) => fieldKey(raw).slice(0, 60).replace(/_+$/, "") || "fact";

/** Rehearsals a workspace may start in any 24 hours (each is up to about $1.50 of AI): the default of the
 * BUILDS_PER_DAY setting. */
export const BUILDS_PER_DAY = 10;
/** Agents a workspace may create from text in any 24 hours (a few cents each; the free plan's AI builds count too). */
export const CREATIONS_PER_DAY = 40;
/** The fixer's message: the problems first (never cut by the material), then the business's own material. */
const FIX_PROBLEMS_MAX = 9000;
const FIX_MATERIAL_MAX = 12000;

// The review of the document against the built agent (checking): what the agent won't do, or says differently.
const Review = z.object({ gaps: z.array(z.object({ what: z.string().describe("what in the document the agent misses or gets wrong"), fix: z.string().describe("the change to make, in plain words") })) });

/** The draft's fingerprint for "was the agent changed after this build?": everything but its facts' values (filling
 * those in is expected after a build, and practice used sample values for them anyway). */
export function behaviourHash(draft: AgentDraft): string {
  return draftHash({ ...draft, facts: (draft.facts ?? []).map((f) => f.key) });
}

export function buildOut(b: Row<"AgentBuild">, agent?: { draft: unknown; updatedAt: Date } | null): AgentBuildOut {
  // Builds from before the fingerprint was kept: changed = the agent was saved after the build ended.
  const changed = b.status !== "done" || !agent ? undefined : b.draftHash ? behaviourHash(agent.draft as AgentDraft) !== b.draftHash : agent.updatedAt.getTime() > b.updatedAt.getTime() + 5000;
  const report = (b.report as BuildReport | null) ?? null;
  const callers = b.kind === "practice" ? ((b.scenarios as PracticeScenario[] | null) ?? []).map((x) => x.title) : [];
  return {
    ...(changed !== undefined ? { agentChanged: changed } : {}),
    id: String(b._id),
    kind: b.kind === "practice" ? "practice" : "document",
    ...(b.mode === "check" ? { check: true } : {}),
    ...(callers.length ? { callers } : {}),
    ...(changed === false && b.startDraft && report?.rehearsal && report.fixed.length > 0 && !report.rehearsal.undone ? { undoable: true } : {}),
    agentId: b.agentId ? String(b.agentId) : null,
    status: b.status as BuildStage,
    progress: b.progress ?? null,
    fileName: b.fileName ?? null,
    report,
    error: b.error ?? null,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}

@Injectable()
export class DocumentBuilder implements OnModuleInit {
  private readonly log = new Logger("DocumentBuilder");

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("AgentBuild") private readonly builds: M<"AgentBuild">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("Knowledge") private readonly knowledge: M<"Knowledge">,
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("FieldDef") private readonly fields: M<"FieldDef">,
    private readonly index: KnowledgeIndex,
    private readonly data: WorkspaceData,
    private readonly billing: BillingService,
    private readonly jobs: JobsService,
    private readonly builder: BuilderService,
    private readonly lock: BuildLock,
    private readonly saidAs: SaidAsService,
  ) {}

  onModuleInit() {
    this.jobs.register("build-agent", (d) => this.run(new Types.ObjectId(d.buildId)));
  }

  /** Seam for tests: the model client (the builder's). */
  client(): Anthropic {
    return this.builder.client();
  }

  private get models(): PracticeModels {
    return { agent: this.env.PRACTICE_AGENT_MODEL, agentThinking: this.env.PRACTICE_AGENT_THINKING, caller: this.env.PRACTICE_CALLER_MODEL, judge: this.env.PRACTICE_JUDGE_MODEL, appeal: this.env.BUILDER_MODEL, writer: this.env.BUILDER_MODEL };
  }

  /** What the owner typed, or a document's text → a new agent (the job does the rest). One AI build on the free plan. */
  async fromDocument(ws: Types.ObjectId, userId: Types.ObjectId, o: { text: string; fileName: string | null; lines?: ChosenLinesT | null; setup?: BuildSetup | null }): Promise<{ buildId: string }> {
    const text = o.text.replace(/\r\n/g, "\n").trim();
    if (text.length < BUILD_MIN_CHARS) throw unprocessable("Say what the agent should do first.");
    this.client(); // AI not set up here: say so now, not after the upload
    await this.capCreations(ws);
    await this.billing.assertFree(ws, "agent");
    await this.billing.useAi(ws, BUILD_AI_USES);
    const b = await this.builds.create({ workspaceId: ws, createdBy: userId, kind: "document", fileName: o.fileName, text, lines: o.lines ?? null, setup: o.setup ?? null, status: "reading" });
    await this.start(b._id);
    return { buildId: String(b._id) };
  }

  /** Rehearsals are a few minutes of AI work that we pay for: at most BUILDS_PER_DAY per workspace in any 24 hours. */
  private async capBuilds(ws: Types.ObjectId): Promise<void> {
    const recent = await this.builds.countDocuments({ workspaceId: ws, kind: "practice", mode: { $ne: "check" }, createdAt: { $gte: new Date(Date.now() - 24 * 3600_000) } });
    const most = this.env.BUILDS_PER_DAY;
    if (recent >= most) throw tooMany(`That's ${most} rehearsals in a day, the most a workspace can run. Try again tomorrow.`);
  }

  private async capCreations(ws: Types.ObjectId): Promise<void> {
    const recent = await this.builds.countDocuments({ workspaceId: ws, kind: "document", createdAt: { $gte: new Date(Date.now() - 24 * 3600_000) } });
    if (recent >= CREATIONS_PER_DAY) throw tooMany(`That's ${CREATIONS_PER_DAY} agents built in a day, the most a workspace can build. Try again tomorrow.`);
  }

  /**
   * Rehearse an agent that exists (owner 2026-12-03: "it should be one time… we don't wanna make them stuck in a
   * loop"). Refused when this version was rehearsed already (409 `rehearsed`), and when the agent uses a tool that
   * isn't connected (422 `needs_connect`: its calls would fail for a reason we already know). The callers of the
   * agent's last rehearsal are played again (a fair before and after across versions); a first one writes them.
   */
  async practiceAgain(ws: Types.ObjectId, userId: Types.ObjectId, agentId: Types.ObjectId): Promise<{ buildId: string }> {
    const row = await this.agents.findOne({ _id: agentId, workspaceId: ws, deletedAt: null }).lean();
    if (!row) throw notFound("That agent");
    const draft = row.draft as AgentDraft;
    this.client();
    await this.lock.assertFree(ws, agentId); // one build or rehearsal on an agent at a time
    const last = await this.builds.findOne({ workspaceId: ws, agentId, kind: "practice", status: "done", mode: { $ne: "check" } }).sort({ createdAt: -1 }).lean();
    if (last?.draftHash && last.draftHash === behaviourHash(draft) && !(last.report as BuildReport | null)?.rehearsal?.undone) {
      throw new ApiError(409, "rehearsed", "This version has been rehearsed. Change the agent and you can rehearse it again.");
    }
    const connected = await this.data.connected(ws);
    const missing = [...new Set(missingIntegrations(draft as never, connected).map((m) => m.name))];
    if (missing.length) throw new ApiError(422, "needs_connect", `Connect ${missing.join(" and ")} first: the agent uses it on calls, so without it the rehearsal calls can't do that part.`, { missing });
    if (bookingWithoutCalendar(draft as never, connected)) throw new ApiError(422, "needs_connect", "Connect a calendar first (Cal.com or GoHighLevel): the agent books times on calls, and with nothing to book into every booking falls through.", { missing: ["a calendar"] });
    await this.capBuilds(ws);
    const recent = await this.builds.countDocuments({ workspaceId: ws, agentId, kind: "practice", createdAt: { $gte: new Date(Date.now() - 24 * 3600_000) } });
    if (recent >= REHEARSALS_PER_AGENT_PER_DAY) throw tooMany(`That's ${REHEARSALS_PER_AGENT_PER_DAY} rehearsals of this agent today. They're back tomorrow.`);
    await this.billing.useAi(ws, REHEARSAL_AI_USES);
    const callers = ((last?.scenarios as PracticeScenario[] | null) ?? null) || (last ? scenariosFromResults((((last.report as BuildReport | null)?.practice?.results ?? []) as PracticeResult[])) : null);
    const spec = await this.builds.findOne({ workspaceId: ws, agentId, spec: { $ne: null } }, { spec: 1 }).sort({ createdAt: -1 }).lean();
    const b = await this.builds.create({ workspaceId: ws, createdBy: userId, kind: "practice", agentId, spec: spec?.spec ?? null, status: "practising", progress: "Writing the callers", scenarios: callers?.length ? callers : null, startDraft: draft });
    await this.start(b._id);
    return { buildId: String(b._id) };
  }

  /**
   * Undo a rehearsal's improvements in one go (owner 2026-12-03: so nobody feels their agent was rewritten behind
   * their back). Only while the agent is as the rehearsal left it; facts filled in since are kept.
   */
  async undoRehearsal(ws: Types.ObjectId, buildId: Types.ObjectId): Promise<AgentBuildOut> {
    const b = await this.builds.findOne({ _id: buildId, workspaceId: ws }).lean();
    if (!b || b.kind !== "practice" || !b.agentId) throw notFound("That rehearsal");
    const report = b.report as BuildReport | null;
    if (b.status !== "done" || !b.startDraft || !report?.rehearsal || report.rehearsal.undone || !report.fixed.length) throw conflict("There's nothing to undo in that rehearsal.");
    await this.lock.assertFree(ws, b.agentId);
    const now = await this.draftOf(ws, b.agentId);
    if (behaviourHash(now) !== b.draftHash) throw conflict("You've changed the agent since the rehearsal, so its improvements can't be undone in one go.");
    const start = b.startDraft as AgentDraft;
    await this.agents.updateOne({ _id: b.agentId, workspaceId: ws }, { $set: { draft: { ...start, facts: keepFacts(start.facts, now.facts) } }, $inc: { version: 1 } });
    await this.builds.updateOne({ _id: b._id }, { $set: { "report.rehearsal.undone": true } });
    return this.get(ws, b._id);
  }

  /**
   * Hand the build to the jobs queue. Where jobs run inline (local, tests) it runs in the background instead of
   * inside this request: a build takes minutes and the screen follows it by polling either way.
   */
  private async start(id: Types.ObjectId): Promise<void> {
    const queued = this.jobs.enqueue("build-agent", { buildId: String(id) });
    if (process.env.JOBS_INLINE === "true") void queued.catch((err) => this.log.warn(`build ${String(id)}: ${err instanceof Error ? err.message : err}`));
    else await queued;
  }

  async get(ws: Types.ObjectId, id: Types.ObjectId): Promise<AgentBuildOut> {
    await this.lock.expire(ws);
    const b = await this.builds.findOne({ _id: id, workspaceId: ws }).lean();
    if (!b) throw notFound("That build");
    return buildOut(b, b.agentId ? await this.agents.findOne({ _id: b.agentId, workspaceId: ws, deletedAt: null }, { draft: 1, updatedAt: 1 }).lean() : null);
  }

  async forAgent(ws: Types.ObjectId, agentId: Types.ObjectId): Promise<AgentBuildOut[]> {
    await this.lock.expire(ws);
    const agent = await this.agents.findOne({ _id: agentId, workspaceId: ws, deletedAt: null }, { draft: 1, updatedAt: 1 }).lean();
    return (await this.builds.find({ workspaceId: ws, agentId }).sort({ createdAt: -1 }).limit(5).lean()).map((b) => buildOut(b, agent));
  }

  // ---- the job ----

  private async stage(id: Types.ObjectId, status: BuildStage, progress: string | null = null, extra: Record<string, unknown> = {}) {
    // Not a build already closed (one marked dead after BUILD_STALE_MS stays failed if its job turns out to be alive).
    await this.builds.updateOne({ _id: id, status: { $nin: ["done", "failed"] } }, { $set: { status, progress, ...extra } });
  }

  /** One build, start to end. A build that was already started (the job ran again after a restart) is closed, never run twice. */
  async run(id: Types.ObjectId): Promise<void> {
    const claimed = await this.builds.findOneAndUpdate({ _id: id, startedAt: null }, { $set: { startedAt: new Date() } }, { new: true }).select("+text").lean();
    if (!claimed) {
      await this.builds.updateOne({ _id: id, status: { $nin: ["done", "failed"] } }, { $set: { status: "failed", error: "The build was interrupted (the server restarted). Start it again." } });
      return;
    }
    try {
      await this.walk(claimed);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : err instanceof Anthropic.APIError ? "The AI had a problem. Try again in a minute." : "Something went wrong building the agent. Try again.";
      this.log.warn(`build ${String(id)} failed: ${err instanceof Error ? err.message : err}`);
      await this.builds.updateOne({ _id: id }, { $set: { status: "failed", error: message } });
    }
  }

  private async walk(b: Row<"AgentBuild">) {
    if (b.kind === "document") return this.create(b);
    return this.rehearse(b);
  }

  /** Creation: the text → the agent, its call guide and (for calls it makes) a draft campaign, and what's left for the
   * owner (blanks to fill in, columns the list needs, questions the text leaves open). No calls, no fixes. */
  private async create(b: Row<"AgentBuild">) {
    const ws = b.workspaceId;
    await this.stage(b._id, "understanding");
    // Fact keys in their final form, and every mention of a fact in a line written as {key}.
    // The step-by-step builder's answers (owner 2026-12-12) are read with the text, and win where they differ.
    const setup = (b.setup as BuildSetup | null) ?? null;
    const read = await this.understand(`${(b as { text?: string | null }).text ?? ""}${setup ? `\n${setupBrief(setup)}` : ""}`);
    // The owner's answers about the business are facts as they gave them, ahead of anything read from the text.
    const answered = ownerFacts(setup?.answers).map((f) => ({ ...f, why: "when they ask" }));
    const spec = withFactKeys({ ...read, facts: [...answered, ...read.facts] }, factKey);
    await this.builds.updateOne({ _id: b._id }, { $set: { spec }, $unset: { text: 1 } });

    await this.stage(b._id, "building");
    const made = await this.build(ws, spec, (b.lines as ChosenLinesT | null) ?? null, setup);
    const report: BuildReport = { agentId: String(made.agentId), campaignId: made.campaignId, knowledgeId: made.knowledgeId, summary: made.summary, fixed: [], fillIn: [], toConfirm: spec.toConfirm, notSupported: notSupportedOf(spec), practice: null };
    // A workflow that couldn't go live (a decision that can't fire, a check that doesn't fit its answer, a line offering
    // a text) is fixed once before the agent is shown: only when there is something, and no calls are made for it.
    const mistakes = await this.structural(ws, made.agentId);
    if (mistakes.length) {
      // What the build got wrong, so a builder prompt can be fixed at the source (each fix is an Opus tool run).
      this.log.log(`build ${String(b._id)} fixing: ${mistakes.map((g) => g.what).join(" | ")}`);
      await this.stage(b._id, "building", "Checking the workflow");
      report.fixed = await this.fix(ws, made.agentId, mistakes.map((g) => `${g.what} → ${g.fix}`), "checking", await this.material(ws, made.agentId, spec));
    }
    // "Said as": its lines checked once, so a line written to be read (a headline hook) is said as a sentence.
    const built = await this.draftOf(ws, made.agentId);
    await this.agents.updateOne({ _id: made.agentId }, { $set: { "draft.saidAs": await this.saidAs.check(ws, built) }, $inc: { version: 1 } });
    report.fillIn = this.fillIns(spec, built);
    report.contactColumns = spec.contactFields.map((f) => ({ key: fieldKey(f.key).slice(0, 60), label: f.label, example: f.example }));
    report.instead = insteadOf(spec);
    if (spec.direction !== "inbound") report.campaign = { summary: campaignSummary(spec.calling), rules: campaignRulesOf(spec) };
    await this.stage(b._id, "done", null, { agentId: made.agentId, report, draftHash: behaviourHash(await this.draftOf(ws, made.agentId)) });
    this.log.log(`build ${String(b._id)} done: agent ${String(made.agentId)}`);
  }

  /**
   * A rehearsal: the calls on the agent as it is (before), then rounds of improvements, each kept only if the calls
   * played again went better (a fix for one call can break another), until good to go, REHEARSAL_ROUNDS, or a round
   * that didn't help (after). The first round also takes what a review of the agent against its document found.
   */
  private async rehearse(b: Row<"AgentBuild">) {
    const ws = b.workspaceId;
    const agentId = b.agentId as Types.ObjectId | null;
    if (!agentId) throw notFound("That agent");
    const spec = (b.spec as AgentSpecT | null) ?? null;
    const name = (await this.draftOf(ws, agentId)).name;
    const report: BuildReport = { agentId: String(agentId), campaignId: null, knowledgeId: null, summary: `Rehearsed ${name} with realistic callers.`, fixed: [], fillIn: [], toConfirm: [], notSupported: [], practice: null };
    const replay = (b.scenarios as PracticeScenario[] | null)?.length ? (b.scenarios as PracticeScenario[]) : undefined;

    // Before: the agent exactly as the owner left it. Its calls go onto the report as each is judged.
    const first = await this.practice(b._id, ws, agentId, spec, 1, replay);
    if (!replay) await this.builds.updateOne({ _id: b._id }, { $set: { scenarios: first.scenarios } });
    let results = first.results;
    const before = results.filter((r) => r.passed).length;
    report.practice = { passed: before, total: results.length, results };
    let rounds = 0;
    // Changes tried that made the calls go worse: the next round is told, so it tries another way (the same agent
    // moves by a call or two between identical runs, so one unhelpful round shouldn't end the rehearsal).
    const tried: string[] = [];
    for (let round = 1; round <= REHEARSAL_ROUNDS; round++) {
      // A call the AI service couldn't run isn't the agent's fault: nothing to improve from it.
      const failed = results.filter((r) => !r.passed && !r.problems.some((p) => p.startsWith(PRACTICE_FAILED)));
      const passedNow = results.filter((r) => r.passed).length;
      // Good to go ends it after the first round (which still tries to improve what went wrong for the last caller or two).
      if (!failed.length || (round > 1 && goodToGo(passedNow, results.length))) break;
      const calls = `${failed.length} ${failed.length === 1 ? "call" : "calls"}`;
      await this.stage(b._id, "fixing", `Round ${round}: improving what ${calls} found`, { report });
      const problems = failed.flatMap((r) => r.problems.map((p) => `In "${r.title}": ${p}`));
      const gaps = round === 1 ? (await this.review(ws, agentId, spec)).map((g) => `${g.what} → ${g.fix}`) : [];
      const asWas = await this.draftOf(ws, agentId);
      const fixes = await this.fix(ws, agentId, [...problems, ...gaps], "practice", await this.material(ws, agentId, spec), tried);
      if (!fixes.length) break;
      // Every call again, not just the ones that went wrong.
      const again = await this.practice(b._id, ws, agentId, spec, 2, first.scenarios, `Round ${round}`);
      if (betterThan(again.results, results)) {
        results = again.results;
        rounds = round;
        report.fixed.push(...fixes.filter((f) => !report.fixed.includes(f)));
        report.practice = { passed: results.filter((r) => r.passed).length, total: results.length, results, before };
      } else {
        // Back as it was, except business facts someone filled in meanwhile (the one edit allowed during a rehearsal).
        const now = await this.draftOf(ws, agentId);
        await this.agents.updateOne({ _id: agentId, workspaceId: ws }, { $set: { draft: { ...asWas, facts: keepFacts(asWas.facts, now.facts) } }, $inc: { version: 1 } });
        tried.push(...fixes);
        this.log.log(`rehearsal ${String(b._id)}: round ${round} didn't help (${again.results.filter((r) => r.passed).length} vs ${passedNow} handled well), undone`);
      }
    }
    const after = results.filter((r) => r.passed).length;
    const pct = (n: number) => (results.length ? Math.round((n / results.length) * 100) : 0);
    report.practice = { passed: after, total: results.length, results, ...(rounds ? { before } : {}), ...(replay ? { sameCallers: true } : {}) };
    report.rehearsal = { before: pct(before), after: pct(after), good: goodToGo(after, results.length), rounds };
    await this.stage(b._id, "done", null, { report, draftHash: behaviourHash(await this.draftOf(ws, agentId)) });
    this.log.log(`rehearsal ${String(b._id)} done: ${before} → ${after} of ${results.length}, ${rounds} rounds, ${report.fixed.length} improvements`);
  }

  // ---- stages ----

  /** The document → AgentSpec. */
  async understand(text: string): Promise<AgentSpecT> {
    // Two calls at once on the same document: one schema with everything is over the structured-output grammar limit.
    const read = async <T extends z.ZodTypeAny>(schema: T, part: string): Promise<z.infer<T>> => {
      const res = await this.client().beta.messages.parse({
        model: this.env.DOCUMENT_MODEL,
        max_tokens: 16000,
        thinking: { type: "adaptive" },
        system: [{ type: "text", text: UNDERSTAND_SYSTEM, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: `The document:\n\n${text}\n\n${part}` }],
        output_config: { effort: "medium", format: betaZodOutputFormat(schema) },
      });
      if (res.stop_reason === "refusal" || !res.parsed_output) throw unprocessable("That document couldn't be read as a call script. Check it describes the calls, then try again.");
      return res.parsed_output as z.infer<T>;
    };
    const [talk, data] = await Promise.all([read(SpecTalk, UNDERSTAND_PART.talk), read(SpecData, UNDERSTAND_PART.data)]);
    return cleanSpec({ ...talk, ...data });
  }

  /** The agent, its call guide (knowledge) and, for calls it makes, a draft campaign. */
  async build(ws: Types.ObjectId, spec: AgentSpecT, lines: ChosenLinesT | null = null, setup: BuildSetup | null = null): Promise<{ agentId: Types.ObjectId; campaignId: string | null; knowledgeId: string | null; summary: string }> {
    const [settings, existing, connected] = await Promise.all([this.data.settings(ws), this.data.defs(ws), this.data.connected(ws)]);
    // The person's details the agent uses (their city, their utility…) are contact fields: made in the workspace so the
    // agent can say them ({city|your area}) and the list import can fill them.
    const have = new Set(existing.map((d) => d.key));
    for (const f of spec.contactFields) {
      const key = fieldKey(f.key).slice(0, 60);
      if (have.has(key) || ["first_name", "last_name", "name", "phone", "email"].includes(key)) continue;
      have.add(key);
      await this.fields.updateOne({ workspaceId: ws, key }, { $setOnInsert: { workspaceId: ws, key, label: f.label.trim().slice(0, 80) || key, type: "text", source: "document" } }, { upsert: true });
    }
    const defs = await this.data.defs(ws);
    const listed = spec.facts.map((f) => ({ key: factKey(f.key), label: f.label.trim() || f.key, value: f.value.trim() })).filter((f, i, all) => all.findIndex((x) => x.key === f.key) === i).slice(0, 40);
    const brief = specBrief(spec);
    const res = await this.client().beta.messages.parse({
      model: this.env.DOCUMENT_MODEL,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      system: [
        { type: "text", text: DRAFT_SYSTEM, cache_control: { type: "ephemeral" } },
        { type: "text", text: `${DOCUMENT_BUILD_RULES}${setup ? setupRules(setup) : ""}` },
      ],
      messages: [{ role: "user", content: draftUserMessage({ mode: "agent", brief: setup ? `${brief}\n${setupBrief(setup)}` : brief, business: settings.businessName, fields: defs.map((d) => ({ key: d.key, label: d.label, type: d.type })), connected, language: spec.language, lines }) }],
      output_config: { effort: "medium", format: betaZodOutputFormat(DraftShape) },
    });
    if (res.stop_reason === "refusal" || !res.parsed_output) throw unprocessable("The agent couldn't be built from that document. Try again.");
    // The owner's opening and closings, word for word (owner 2026-12-05).
    const drafted = lines ? withChosenLines(applyDraft(res.parsed_output), lines) : applyDraft(res.parsed_output);
    // The owner's own people, messages and who it talks to, word for word, with the steps linked to them.
    const parts = applySetup(drafted as typeof drafted & { modes?: AgentMode[]; transfers?: TransferTarget[]; messages?: CallerMessage[] }, setup);
    const zone = validZone(spec.timezone) || validZone(settings.timezone) || "UTC";
    const base = flowFromTemplate(null, new Date(), zone);
    // The call guide: objection answers, rules and details the agent reads mid-call.
    // Staff first behind Minti's front desk: staff never read the guide, so their replies are left out (owner 2026-12-18).
    const guide = guideText(spec, cantDoWith(setup), { frontDesk: Boolean(frontDeskOf(parts)) && spec.direction !== "inbound" });
    // Only facts the agent can use: one with a value, or a blank that a line, the instructions or the guide says.
    // (The first production build asked the owner for 15 blanks; 10 were said nowhere, 4 of them only for texts.)
    const usedKeys = factKeysUsed({ greeting: parts.greeting, prompt: parts.prompt, steps: parts.steps as never, facts: listed }, [guide]);
    const facts = listed.filter((f) => f.value || usedKeys.has(f.key));
    const { id: _id, status: _s, numberId: _n, updatedAt: _u, ...blank } = base;
    const language = parts.language || spec.language || "English";
    const voice = this.pickVoice(spec, language, blank.agent.voiceId);
    const draft = AgentDraftSchema.parse({
      ...blank,
      name: parts.name || spec.name,
      description: parts.description,
      direction: setup?.direction ?? parts.direction,
      greeting: parts.greeting,
      prompt: parts.prompt,
      steps: parts.steps,
      dataFields: parts.dataFields,
      checks: parts.checks.length ? parts.checks : spec.qaChecks.map((c, i) => ({ id: `c_doc${i}`, label: c.label, description: c.description })),
      afterCall: parts.afterCall,
      ...(parts.modes ? { modes: parts.modes } : {}),
      ...(parts.transfers ? { transfers: parts.transfers } : {}),
      ...(parts.messages ? { messages: parts.messages } : {}),
      business: (parts.business || spec.company || "").slice(0, 120),
      timezone: zone,
      textsIn: language,
      facts,
      brief: brief.slice(0, 8000),
      agent: { ...blank.agent, name: (parts.agentName || spec.agentName || blank.agent.name).slice(0, 60), language, voiceId: voice },
    });
    const agent = await this.agents.create({ workspaceId: ws, draft });

    const doc = await this.knowledge.create({ workspaceId: ws, name: `${draft.name}: call guide`.slice(0, 120), kind: "text", content: guide, sizeBytes: Buffer.byteLength(guide), status: "ready", availableToAll: false });
    await this.index.reindex(doc._id);
    await this.agents.updateOne({ _id: agent._id }, { $set: { "draft.knowledgeIds": [String(doc._id)] }, $inc: { version: 1 } });

    // Calls it makes: a draft campaign with the document's calling settings (never started here). Its hours are each
    // person's own (owner 2026-12-18), and a time zone the document names is who it calls when the number can't tell.
    let campaignId: string | null = null;
    if (draft.direction !== "inbound") {
      const { id: _i, status: _st, called: _c, answered: _a, createdAt: _t, ...config } = defaultCampaign(String(agent._id));
      const c = spec.calling;
      const days = [...new Set(c.days)].sort();
      const camp = await this.campaigns.create({
        workspaceId: ws,
        config: { ...config, name: `${draft.name} calls`.slice(0, 120), days: days.length ? days : config.days, startHour: c.startHour, endHour: Math.max(c.endHour, c.startHour + 1), contactTimezone: true, ...(validZone(spec.timezone) && validZone(spec.timezone) !== validZone(settings.timezone) ? { unknownZone: validZone(spec.timezone)! } : {}), attempts: c.attempts, retryHours: c.retryHours, voicemail: c.voicemail, voicemailText: c.voicemail === "leave_message" ? spec.voicemail.slice(0, 1000) : "" },
      });
      campaignId = String(camp._id);
    }
    const businessName = businessOf(draft as never, settings.businessName) || "the business";
    return { agentId: agent._id, campaignId, knowledgeId: String(doc._id), summary: `${draft.name}: ${draft.description || spec.summary} Speaks for ${businessName}, as ${draft.agent.name}; a workflow, a call guide with ${spec.objections.length} objection answers${campaignId ? ", and a draft campaign with the document's calling settings" : ""}.` };
  }

  /** A voice that speaks the language, matching the document's accent and gender when it names them; the default
   * voice (Fish Sarah, owner 2026-12-15) whenever it fits. */
  private pickVoice(spec: AgentSpecT, language: string, fallback: string): string {
    const accent = spec.voice.accent.trim().toLowerCase();
    const fits = PICKABLE_VOICES.filter((v) => speaks(v, language) && (spec.voice.gender === "any" || v.gender === spec.voice.gender));
    const asked = (v: (typeof fits)[number]) => !accent || v.accent.toLowerCase().includes(accent);
    const usual = fits.find((v) => v.id === fallback);
    return ((usual && asked(usual) ? usual : undefined) ?? fits.find(asked) ?? usual ?? fits[0] ?? voiceFor(language, voiceById(fallback))).id;
  }

  /** The blanks the client fills in: the agent's facts with no value. Those in a line it says on calls first (going
   * live needs them), then the ones only an answer in its call guide uses. */
  private fillIns(spec: AgentSpecT, draft: AgentDraft): FillIn[] {
    const said = factKeysUsed(draft);
    const why = new Map(spec.facts.map((f) => [factKey(f.key), f.why]));
    return (draft.facts ?? [])
      .filter((f) => !f.value.trim())
      .map((f): FillIn => ({ key: f.key, label: f.label, why: why.get(f.key) ?? "", when: said.has(f.key) ? "calls" : "asked" }))
      .sort((a, b) => Number(b.when === "calls") - Number(a.when === "calls"));
  }

  /** The agent's attached knowledge as one text (what a call can read). */
  private async knowledgeText(ws: Types.ObjectId, draft: AgentDraft): Promise<string> {
    const docs = draft.knowledgeIds.length ? await this.knowledge.find({ _id: { $in: draft.knowledgeIds.filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x)) }, workspaceId: ws, deletedAt: null }, { name: 1, content: 1 }).lean() : [];
    return docs.map((d) => `# ${d.name}\n${d.content ?? ""}`).join("\n\n").slice(0, 24000);
  }

  /** What the business itself says, for the fixer: the document's call guide, or (no document) the agent's knowledge. */
  private async material(ws: Types.ObjectId, agentId: Types.ObjectId, spec: AgentSpecT | null): Promise<string> {
    if (!spec) return this.knowledgeText(ws, await this.draftOf(ws, agentId));
    // What the agent can do now (people to put through, messages to send) isn't "can't do yet" for the fixer.
    const d = await this.draftOf(ws, agentId);
    return guideText(spec, cantDoWith({ transfers: d.transfers ?? [], messages: d.messages ?? [] }), { frontDesk: Boolean(frontDeskOf(d)) && d.direction !== "inbound" });
  }

  private async draftOf(ws: Types.ObjectId, agentId: Types.ObjectId): Promise<AgentDraft> {
    const row = await this.agents.findOne({ _id: agentId, workspaceId: ws, deletedAt: null }).lean();
    if (!row) throw notFound("That agent");
    return row.draft as AgentDraft;
  }

  /** What's wrong with the agent's own workflow and lines, found without AI: the advice the AI can act on, flowIssues,
   * decisions nothing asks for. */
  private async structural(ws: Types.ObjectId, agentId: Types.ObjectId): Promise<{ what: string; fix: string }[]> {
    const draft = await this.draftOf(ws, agentId);
    const [defs, connected] = await Promise.all([this.data.defs(ws), this.data.connected(ws)]);
    const gaps: { what: string; fix: string }[] = [];
    // Advice the AI can act on (not filling in facts: that's the owner's).
    for (const a of agentAdvice(draft, { connected, contactFields: defs.map((d) => d.key) })) if (!/^Fill in /.test(a.message) && !/welcome doesn't say/.test(a.message)) gaps.push({ what: a.message, fix: "Change it as the message says." });
    for (const i of flowIssues(draft, [...defs.map((d) => ({ key: d.key, type: d.type })), "name", "phone"], connected)) if (!/^Connect /.test(i.message)) gaps.push({ what: i.message, fix: "Fix the workflow." });
    // A decision on something only listened for never fires (the answer comes as the reply to the welcome's own
    // question, which nothing ties to that field).
    for (const field of unaskedDecisions(draft, defs.map((d) => d.key))) gaps.push({ what: `The workflow decides on "${field}", but no step asks for it, so that decision can't work.`, fix: `Add an Ask step for it right before the decision, with its own field "${field}" (a choice with the values the decisions check). If the welcome already ends with that question, keep the welcome and word the Ask the same way, so the reply to the welcome is saved as its answer.` });
    return gaps.slice(0, 12);
  }

  /** What to fix in a rehearsal's first round, beside what the calls found: the agent's own mistakes, and (with a
   * document) what of the document the agent misses. */
  private async review(ws: Types.ObjectId, agentId: Types.ObjectId, spec: AgentSpecT | null): Promise<{ what: string; fix: string }[]> {
    const gaps = await this.structural(ws, agentId);
    if (spec) {
      const draft = await this.draftOf(ws, agentId);
      const [defs, connected] = await Promise.all([this.data.defs(ws), this.data.connected(ws)]);
      const res = await this.client().beta.messages.parse({
        model: this.env.BUILDER_MODEL,
        max_tokens: 6000,
        system: "You compare a business's specification for a phone agent with the agent that was built from it. List only real gaps in the conversation itself: something the specification requires the agent to say or do on the call that it will not do, does in the wrong order, or says differently in a way that matters (a missed branch, a wrong claim, a rule missing, an objection answer contradicted). Not style. Not anything outside the conversation (sending texts or emails later, checking lists or registers, calling hours, retries, CRMs): the platform handles or reports those separately, so never ask for tools, integrations or webhooks. Objection answers live in the agent's call guide (knowledge), so their absence from the instructions isn't a gap. At most 8, most important first. None is a fine answer.",
        messages: [{ role: "user", content: `# Specification\n${JSON.stringify(spec)}\n\n# The agent\n${builderContext({ ...draft, afterCall: draft.afterCall ?? [] }, { business: "", contactFields: defs.map((d) => ({ key: d.key, label: d.label, type: d.type })), connected, knowledge: [] })}` }],
        output_config: { format: betaZodOutputFormat(Review) },
      });
      gaps.push(...(res.parsed_output?.gaps ?? []).slice(0, 8));
    }
    return gaps.slice(0, 12);
  }

  /** Change with AI on a list of problems; the new draft is saved. Returns what changed, in plain words. */
  /** Change with AI on what the checks or the practice calls found. `material` is what the business itself says
   * (the call guide: its replies, rules and details): the fixer may not contradict it. */
  private async fix(ws: Types.ObjectId, agentId: Types.ObjectId, problems: string[], from: "checking" | "practice", material: string, tried: string[] = []): Promise<string[]> {
    if (!problems.length) return [];
    const message = [
      `${from === "practice" ? "Practice calls with this agent went wrong in these ways." : "A check of this agent against its specification found these gaps."} Fix each one, keeping everything that works.`,
      "How to fix:",
      "- The business's own material (at the end) is the authority. Never write a rule that forbids something the material tells the agent to say or do, and never drop it from a line. When the agent went beyond the material (a promise, a claim, an extra question of its own), the fix is to say what the material says and no more: e.g. if the material answers a price worry with tax credits and the agent added \"you'll pay less\", keep the tax credits and stop the added claim.",
      "- Fix the thing itself where you can: a workflow line, a step, the order, a missing branch, a variable. Change the instructions only for how the agent behaves in general, and then reword or replace a rule that's already there; add at most three short new rules in all, and keep the instructions under 350 words.",
      "- A problem that conflicts with the material isn't fixed: leave that part as the material has it.",
      "- Don't add tools, integrations, webhooks or after-call actions, and don't remove the business facts or contact details ({variables}). Calls can't be put through to a person or send texts yet: where a problem is about a transfer, take the details, say it's flagged as urgent and they'll call back, and never say \"I'll put you through\".",
      "- The welcome message is the owner's own: never change it. Keep the closing lines' wording too, unless a problem is about that line itself.",
      "",
      "Problems:",
      ...problems.map((p) => `- ${p}`),
      ...(tried.length ? ["", "Already tried, and the calls went worse with it, so fix these another way:", ...tried.map((t) => `- ${t}`)] : []),
    ].join("\n").slice(0, FIX_PROBLEMS_MAX) + (material.trim() ? `\n\nThe business's own material:\n${material.trim().slice(0, FIX_MATERIAL_MAX)}` : "");
    try {
      const out = await this.builder.change(ws, agentId, { message, history: [] });
      if (!out.changes.length) return [];
      const row = await this.agents.findOne({ _id: agentId, workspaceId: ws }).lean();
      // The change was worked out on the draft as it was half a minute ago: facts filled in since then are kept. The
      // welcome is the owner's (picked word for word, or written by them): never changed by a fix (owner 2026-12-05).
      const next = { ...(row!.draft as AgentDraft), ...out.draft, greeting: (row!.draft as AgentDraft).greeting };
      await this.agents.updateOne({ _id: agentId, workspaceId: ws }, { $set: { draft: { ...next, facts: keepFacts(next.facts, (row!.draft as AgentDraft).facts) } }, $inc: { version: 1 } });
      return tidyChanges(out.changes.filter((c) => !/^welcome message\b/i.test(c))); // kept as it was, so not a change
    } catch (err) {
      this.log.warn(`fixing agent ${String(agentId)} after ${from}: ${err instanceof Error ? err.message : err}`);
      return [];
    }
  }

  /** Rehearsal calls on the agent as it is now (its draft), with its call guide inline. */
  private async practice(buildId: Types.ObjectId, ws: Types.ObjectId, agentId: Types.ObjectId, spec: AgentSpecT | null, round: 1 | 2, scenarios?: PracticeScenario[], label?: string) {
    const settings = await this.data.settings(ws);
    // Calls run in the workspace's time zone, not the agent's (owner 2026-12-18: agents have none of their own), and so
    // do rehearsal calls: callers' "today", the judge's "when it happened".
    const draft = { ...(await this.draftOf(ws, agentId)), timezone: validZone(settings.timezone) || "UTC" };
    const business = businessOf(draft as never, settings.businessName) || "the business";
    const knowledge = await this.knowledgeText(ws, draft);
    const values: Record<string, string> = { agent: draft.agent.name, business, today: todayIn(draft.timezone), ...Object.fromEntries((draft.facts ?? []).map((f) => [f.key, f.value || `[${f.label}]`])) };
    // Callers played again carry the made-up samples of their first run: a fact filled in since then says its real value.
    const filled = new Set((draft.facts ?? []).filter((f) => f.value.trim()).map((f) => f.key));
    scenarios = scenarios?.map((s) => (s.values ? { ...s, values: Object.fromEntries(Object.entries(s.values).filter(([k]) => !filled.has(k))) } : s));
    const soFar: PracticeResult[] = [];
    let writing: Promise<void> = Promise.resolve();
    const out = await practise(this.client(), this.models, {
      spec,
      draft,
      business,
      values,
      knowledge,
      round,
      scenarios,
      onProgress: (text) => void this.builds.updateOne({ _id: buildId }, { $set: { progress: label ? `${label}: ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text } }).catch(() => undefined),
      // Who the callers are, as soon as they're written: the screen shows them while the calls run.
      onScenarios: (list) => void this.builds.updateOne({ _id: buildId, scenarios: null }, { $set: { scenarios: list } }).catch(() => undefined),
      // The first run's calls go onto the report as each one is judged, so the screen can show them while the rest run.
      ...(round === 1 ? { onResult: (result: PracticeResult, total: number) => { soFar.push(result); const snapshot = [...soFar]; writing = writing.then(() => this.builds.updateOne({ _id: buildId, status: "practising" }, { $set: { "report.practice": { passed: snapshot.filter((r) => r.passed).length, total: snapshot.length, results: snapshot, expected: total } } })).then(() => undefined, () => undefined); } } : {}),
    });
    await writing; // the last partial write lands before the stage that follows replaces the report
    return out;
  }
}

/** Change with AI lists every step it touched; a rebuilt branch is dozens of "Removed a step / Added a step" lines.
 * The report keeps the other changes and says how much of the workflow was reworked. Pure. */
export function tidyChanges(changes: string[]): string[] {
  const steps = changes.filter((c) => /^(Removed|Added|Changed|Moved) a step\b/.test(c));
  const rest = [...new Set(changes.filter((c) => !steps.includes(c)))];
  if (steps.length <= 4) return [...new Set(changes)];
  return [`Reworked the workflow (${steps.length} step changes)`, ...rest];
}


/** Whether practice results after a fix beat the ones before: more calls pass, or as many with fewer problems. Pure. */
export function betterThan(after: PracticeResult[], before: PracticeResult[]): boolean {
  const passed = (r: PracticeResult[]) => r.filter((x) => x.passed).length;
  const problems = (r: PracticeResult[]) => r.reduce((n, x) => n + x.problems.length, 0);
  return passed(after) > passed(before) || (passed(after) === passed(before) && problems(after) < problems(before));
}

/** The facts to save after the build rewrote (or restored) a draft: its own list, with any value someone filled in
 * meanwhile kept (filling in facts is the one edit allowed while a build has the agent locked). Pure. */
export function keepFacts(next: AgentDraft["facts"], current: AgentDraft["facts"]): AgentDraft["facts"] {
  if (!next) return next;
  const typed = new Map((current ?? []).filter((f) => f.value.trim()).map((f) => [f.key, f.value]));
  return next.map((f) => (typed.has(f.key) ? { ...f, value: typed.get(f.key)! } : f));
}

/** Callers to play again from a report made before callers were kept with it: who they were is in each result; what
 * a good agent does falls back to the agent's own instructions. Pure. */
export function scenariosFromResults(results: PracticeResult[]): PracticeScenario[] {
  const seen = new Set<string>();
  return results
    .filter((r) => r.caller.trim() && !seen.has(r.id) && Boolean(seen.add(r.id)))
    .map((r) => ({ id: r.id, title: r.title, caller: r.caller, expect: "Handles this caller the way its instructions and call guide say, and ends the call the right way." }));
}

