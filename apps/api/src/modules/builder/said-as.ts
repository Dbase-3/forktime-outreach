// "Said as": a spoken version of each workflow line that doesn't work heard once (owner 2026-12-16; why and the rules
// in @outreach/core/said-as). One model call for the lines not checked since they changed, with the agent's other
// lines and its call guide for what the business means. Not an AI use on the plan: it's part of making the agent.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { Inject, Injectable, Logger, Module } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Types } from "mongoose";
import { z } from "zod";
import { textsLanguage } from "@outreach/core/languages";
import { mergeSaidAs, saidAsLines, staleSaidAs, type SaidAs } from "@outreach/core/said-as";
import type { AgentDraft } from "@outreach/core/schemas";
import type { Line } from "@outreach/core/translate";
import { ApiError, tooMany } from "../../common/errors";
import { ENV, type Env } from "../../config/env";
import type { M } from "../../db/models";

/** Checked against 14 agents' lines (spoken-lines eval, 2026-12-16): 11 working lines kept, the 3 that didn't rewritten with every fact kept. */
export const SAID_AS_SYSTEM = `You prepare a phone agent's lines. Each line is the business's own note for what the agent says at one point of a call, to someone who has never heard of the business. It will be spoken by a voice, so it is heard once and never seen.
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

  /** Seam for tests: one model call, the checked lines back. */
  async ask(system: string, user: string): Promise<Line[]> {
    const apiKey = this.env.ANTHROPIC_API_KEY || this.env.ANTHROPIC_API_KEY_EVAL;
    if (!apiKey) return [];
    const res = await new Anthropic({ apiKey }).beta.messages.parse({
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

@Module({ providers: [SaidAsService], exports: [SaidAsService] })
export class SaidAsModule {}
