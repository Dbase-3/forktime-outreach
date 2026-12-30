// "Said as": a spoken version of each workflow line that doesn't work heard once (owner 2026-12-16; why and the rules
// in @outreach/core/said-as). One model call for the lines not checked since they changed, with the agent's other
// lines and its call guide for what the business means. Not an AI use on the plan: it's part of making the agent.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { Inject, Injectable, Logger, Module, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Types } from "mongoose";
import { z } from "zod";
import { textsLanguage } from "@outreach/core/languages";
import { lineFingerprint, mergeSaidAs, saidAsLines, staleSaidAs, type SaidAs } from "@outreach/core/said-as";
import type { AgentDraft } from "@outreach/core/schemas";
import type { Line } from "@outreach/core/translate";
import { ApiError, tooMany } from "../../common/errors";
import { ENV, type Env } from "../../config/env";
import type { M } from "../../db/models";
import { JobsService } from "../jobs/jobs.service";

/** Checked against 14 agents' lines (spoken-lines eval, 2026-12-16): 11 working lines kept, the 3 that didn't rewritten with every fact kept.
 *  Rules 2 (same day): no stock opener ("Oh, great. It's about…", "Sure, thanks, I'll hold."): the call reacts live before
 *  each line, and with both the owner heard "Good to hear. Oh, great. …" and "Thanks for going ahead. Sure, thanks, I'll
 *  hold.". Changing these rules: raise SAID_AS_RULES in core, and SaidAsSweep checks every agent again. */
export const SAID_AS_SYSTEM = `You prepare a phone agent's lines. Each line is the business's own note for what the agent says at one point of a call, to someone who has never heard of the business. It will be spoken by a voice, so it is heard once and never seen.
Before each of these lines the agent first reacts, in its own words, to what the person just said. So a line never opens with a stock reaction of its own (words that only acknowledge or thank, said before the point of the line): when one does, return the line without those words and everything else exactly as it is. A greeting or the person's name is not a reaction.
If a line already works said out loud, return it exactly as it is (most do; never polish a line that works).
Rewrite it only when a listener would stumble: a headline or tagline instead of a sentence, a feature list with no point, fragments, a phrase repeated, a date or name filled in awkwardly, or wording that says something the business plainly doesn't mean (the call guide shows what they mean).
When you rewrite: the same language, whole sentences a person would say, about as short; every fact, number (as digits), name, offer and claim in it kept; nothing added that isn't in the line (the call guide is only for what the line means, never for new facts); keep every {variable} and any [bracketed] or <tagged> delivery cue exactly as it is.
Return every line you were asked to check, with its key.`;

const Checked = z.object({ lines: z.array(z.object({ key: z.string(), text: z.string() })) });
const GUIDE_CHARS = 12_000;
const PER_HOUR = 120;

@Injectable()
export class SaidAsService {
  private readonly log = new Logger("SaidAs");
  private readonly used = new Map<string, number[]>();

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("Knowledge") private readonly knowledge: M<"Knowledge">,
  ) {}

  /** Seam for tests and the bench: the model client, null without a key. */
  client(): Anthropic | null {
    const apiKey = this.env.ANTHROPIC_API_KEY || this.env.ANTHROPIC_API_KEY_EVAL;
    return apiKey ? new Anthropic({ apiKey }) : null;
  }

  /** Seam for tests: one model call, the checked lines back. */
  async ask(system: string, user: string): Promise<Line[]> {
    const client = this.client();
    if (!client) return [];
    const res = await client.beta.messages.parse({
      model: this.env.BUILDER_MODEL,
      max_tokens: 8000,
      system,
      messages: [{ role: "user", content: user }],
      output_config: { effort: "high", format: betaZodOutputFormat(Checked) },
    });
    if (res.stop_reason === "refusal") return [];
    return (res.parsed_output?.lines ?? []).filter((l) => l && typeof l.key === "string" && typeof l.text === "string");
  }

  /**
   * The draft's `saidAs` with every line checked: the ones already current kept, the rest checked now. A failure
   * leaves those lines unchecked (calls say them as written) and is only logged, unless `strict`.
   */
  async check(ws: Types.ObjectId, draft: AgentDraft, o: { strict?: boolean } = {}): Promise<Record<string, SaidAs>> {
    const stale = staleSaidAs(draft);
    if (!stale.length) return mergeSaidAs(draft, []);
    this.limit(String(ws));
    try {
      const got = await this.ask(SAID_AS_SYSTEM, await this.message(ws, draft, stale));
      const keys = new Set(stale.map((l) => l.key));
      return mergeSaidAs(draft, got.filter((l) => keys.has(l.key)));
    } catch (err) {
      this.log.warn(`said-as check failed: ${(err as Error).message}`);
      if (o.strict) throw err instanceof ApiError ? err : new ApiError(502, "ai_failed", "Couldn't check how the lines sound just now. Try again.");
      return mergeSaidAs(draft, []);
    }
  }

  private async message(ws: Types.ObjectId, draft: AgentDraft, stale: Line[]): Promise<string> {
    const ids = draft.knowledgeIds.filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x));
    const docs = ids.length ? await this.knowledge.find({ workspaceId: ws, deletedAt: null, status: "ready", _id: { $in: ids } }, { name: 1, content: 1 }).lean() : [];
    const guide = docs.map((d) => `## ${d.name}\n${d.content ?? ""}`).join("\n\n").slice(0, GUIDE_CHARS);
    return [
      `The agent: ${draft.agent.name}, calling for ${draft.business || "the business"}. Written in ${textsLanguage(draft)}.`,
      draft.description ? `What it does: ${draft.description}` : "",
      `All its lines, in call order (for context):\n${saidAsLines(draft).map((l) => `- ${l.text}`).join("\n")}`,
      guide ? `Call guide:\n${guide}` : "",
      `Check these lines:\n${JSON.stringify(stale)}`,
    ].filter(Boolean).join("\n\n");
  }

  private limit(key: string) {
    const now = Date.now();
    const recent = (this.used.get(key) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= PER_HOUR) throw tooMany("That's a lot of line checks for one hour. Try again a bit later.");
    recent.push(now);
    this.used.set(key, recent);
  }
}

const SWEEP_MS = 10 * 60_000;

/**
 * Every agent's lines get their spoken version without anyone opening the editor (2026-12-16: Restaurant Gift Card Demos
 * was called for a day with none, so "Free gift cards for your restaurant, plus…" was read as typed; 15 of 20 agents
 * had none, because versions were only made by a build, a publish or the open editor). At start and every 10 minutes,
 * in the process that runs campaigns: each agent's draft and its live version, where lines haven't been checked since
 * they (or SAID_AS_RULES) changed. Lines that couldn't be checked are tried again only once they change, or after a restart.
 */
@Injectable()
export class SaidAsSweep implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("SaidAsSweep");
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly tried = new Set<string>();

  constructor(
    private readonly saidAs: SaidAsService,
    private readonly jobs: JobsService,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("AgentVersion") private readonly versions: M<"AgentVersion">,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit() {
    // The same process as the campaign runner (never locally on the live database: CAMPAIGNS=off there).
    setImmediate(() => {
      const on = this.env.CAMPAIGNS === "on" || (this.env.CAMPAIGNS === "auto" && this.jobs.isWorker);
      if (!on || this.env.NODE_ENV === "test") return;
      void this.sweep();
      this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    });
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Checks what's out of date; returns how many drafts and live versions were updated. Live versions go first. */
  async sweep(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let n = 0;
    try {
      const agents = await this.agents.find({ deletedAt: null }, { workspaceId: 1, draft: 1, publishedVersionId: 1, version: 1 }).lean();
      for (const a of agents) {
        if (!a.publishedVersionId) continue;
        const v = await this.versions.findById(a.publishedVersionId, { config: 1 }).lean();
        const config = v?.config as AgentDraft | undefined;
        if (!config?.steps || !this.due(`v:${v!._id}`, config)) continue;
        const saidAs = await this.saidAs.check(a.workspaceId, config);
        await this.versions.updateOne({ _id: v!._id }, { $set: { "config.saidAs": saidAs } });
        n++;
      }
      for (const a of agents) {
        const draft = a.draft as AgentDraft | undefined;
        if (!draft?.steps || !this.due(`d:${a._id}`, draft)) continue;
        const saidAs = await this.saidAs.check(a.workspaceId, draft);
        // Only onto the draft that was checked: an edit since then gets its own check (the editor's, or the next sweep).
        const r = await this.agents.updateOne({ _id: a._id, version: a.version }, { $set: { "draft.saidAs": saidAs } });
        if (r.modifiedCount) n++;
      }
      if (n) this.log.log(`spoken versions updated on ${n} draft(s) and live version(s)`);
    } catch (err) {
      this.log.warn(`sweep: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
    return n;
  }

  /** Out of date, and not already tried with these exact lines. */
  private due(key: string, flow: AgentDraft): boolean {
    const stale = staleSaidAs(flow);
    if (!stale.length) return false;
    const sig = `${key}:${stale.map((l) => `${l.key}=${lineFingerprint(l.text)}`).join("|")}`;
    if (this.tried.has(sig)) return false;
    this.tried.add(sig);
    return true;
  }
}

@Module({ providers: [SaidAsService, SaidAsSweep], exports: [SaidAsService] })
export class SaidAsModule {}
