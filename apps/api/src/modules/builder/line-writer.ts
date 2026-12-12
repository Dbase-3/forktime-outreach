// The opening and closings an owner picks before a build (owner 2026-12-05): three suggestions of each, one
// recommended. Written by the builder model, checked line by line by a cheap model against the rules in
// @outreach/core/call-lines, and the ones that fail rewritten once. Nothing is saved here.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Types } from "mongoose";
import type { z } from "zod";
import { ClosingSet, LINE_KINDS, LineTweakOut, tweakMessage, type LineKind, type LinesOnly, type LineTweak, LINES_CHECK_SYSTEM, LINES_SYSTEM, LinesRewrite, ONLY_CLOSINGS, ONLY_OPENINGS, OPENINGS_WITH_HOOK, OpeningSet, joinLineSets, LinesVerdict, lineId, linesCheckMessage, linesUserMessage, tidyLineSet, type LineSetT } from "@outreach/core/call-lines";
import { HOOKS_SYSTEM, HookIdeasShape, hookIdeasOut, hooksMessage, type Suggestion } from "@outreach/core/agent-setup";
import { tooMany, unprocessable } from "../../common/errors";
import { WorkspaceData } from "../../common/workspace-data";
import { ENV, type Env } from "../../config/env";
import { BuilderService } from "./builder.service";

const PER_HOUR = 30; // suggestion rounds per workspace per hour
/** A long document is cut here for the suggestions (the build still reads all of it): the opening and the goal are
 *  near the start of a script, and the rest would only cost more. */
export const LINES_DOC_CHARS = 20_000;

export interface LineSuggestions extends LineSetT {
  /** What the check found and fixed (for the log and tests; not shown). */
  rewritten: string[];
}

@Injectable()
export class LineWriter {
  private readonly log = new Logger("Lines");
  private readonly used = new Map<string, number[]>();

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly builder: BuilderService,
    private readonly data: WorkspaceData,
  ) {}

  /** Three of each, or only one half (`only`): the builder writes the welcome on its own step, the endings after Review. */
  async suggest(ws: Types.ObjectId, brief: string, only?: LinesOnly): Promise<LineSuggestions> {
    this.limit(String(ws));
    const text = brief.trim().slice(0, LINES_DOC_CHARS);
    if (text.length < 8) throw unprocessable("Say what the agent should do first.");
    const settings = await this.data.settings(ws);
    const client = this.builder.client();

    // Openings and closings written at once, as two requests (one took 7 s; each half about 4).
    const write = <T extends z.ZodTypeAny>(schema: T, only: string) =>
      client.beta.messages.parse({
        model: this.env.BUILDER_MODEL,
        max_tokens: 3000,
        system: [{ type: "text", text: LINES_SYSTEM, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: `${linesUserMessage(text, settings.businessName)}\n\n${only}` }],
        output_config: { effort: "low", format: betaZodOutputFormat(schema) },
      });
    const wantOpenings = only !== "closings";
    const wantClosings = only !== "openings";
    const openingAsk = /^The hook \(/m.test(text) ? `${ONLY_OPENINGS} ${OPENINGS_WITH_HOOK}` : ONLY_OPENINGS;
    const [opening, closing] = await Promise.all([wantOpenings ? write(OpeningSet, openingAsk) : null, wantClosings ? write(ClosingSet, ONLY_CLOSINGS) : null]);
    const cantWrite = () => unprocessable("Couldn't write lines for that. Try describing the agent differently.");
    if ((opening && !opening.parsed_output) || (closing && !closing.parsed_output)) throw cantWrite();
    const o = opening?.parsed_output ?? { direction: "outbound" as const, language: "", openings: [], recommended: 0 };
    const c = closing?.parsed_output ?? { language: "", success: [], notNow: [], recommended: { success: 0, notNow: 0 } };
    let set = tidyLineSet(joinLineSets(o, c));
    if ((wantOpenings && !set.openings.length) || (wantClosings && !set.success.length)) throw cantWrite();

    // The check: every line against the rules; the ones that fail are rewritten once, with what was wrong.
    const rewritten: string[] = [];
    try {
      const verdict = await client.beta.messages.parse({
        model: this.env.PRACTICE_JUDGE_MODEL,
        max_tokens: 3000,
        // A strict yes/no per line: no thinking (it took 8 s of the 15 with it, 2026-12-05).
        thinking: { type: "disabled" },
        system: [{ type: "text", text: LINES_CHECK_SYSTEM }],
        messages: [{ role: "user", content: linesCheckMessage(text, set) }],
        output_config: { format: betaZodOutputFormat(LinesVerdict) },
      });
      const failed = (verdict.parsed_output?.lines ?? []).filter((l) => !l.pass && l.broken.trim());
      if (failed.length) {
        const known = new Map(LINE_KINDS.flatMap((k) => set[k].map((l, i) => [lineId(k, i), l.text] as const)));
        const ask = failed.filter((f) => known.has(f.id)).map((f) => `${f.id}: ${known.get(f.id)}\n   Problem: ${f.broken}`);
        if (ask.length) {
          const fix = await client.beta.messages.parse({
            model: this.env.BUILDER_MODEL,
            max_tokens: 2000,
            system: [{ type: "text", text: LINES_SYSTEM, cache_control: { type: "ephemeral" } }],
            messages: [{ role: "user", content: `${linesUserMessage(text, settings.businessName)}\n\nThese lines broke a rule. Rewrite each so it keeps its approach and fixes the problem; same id.\n${ask.join("\n")}` }],
            output_config: { effort: "low", format: betaZodOutputFormat(LinesRewrite) },
          });
          const kindOf = { o: "openings", s: "success", n: "notNow" } as const;
          for (const r of fix.parsed_output?.lines ?? []) {
            const kind = kindOf[r.id[0] as keyof typeof kindOf];
            const i = Number(r.id.slice(1));
            if (!kind || !set[kind][i] || !r.text.trim()) continue;
            set = { ...set, [kind]: set[kind].map((l, j) => (j === i ? { ...l, text: r.text.trim() } : l)) };
            rewritten.push(`${r.id}: ${failed.find((f) => f.id === r.id)?.broken ?? ""}`);
          }
        }
      }
    } catch (err) {
      // The suggestions are still good to show without the check; say so in the log.
      this.log.warn(`line check skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { ...set, rewritten };
  }

  /** One picked line, changed one way (Shorter, Warmer, More direct). */
  async tweak(ws: Types.ObjectId, brief: string, kind: LineKind, text: string, how: LineTweak): Promise<{ text: string }> {
    this.limit(String(ws));
    const settings = await this.data.settings(ws);
    const res = await this.builder.client().beta.messages.parse({
      model: this.env.BUILDER_MODEL,
      max_tokens: 1000,
      system: [{ type: "text", text: LINES_SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: tweakMessage(brief.trim().slice(0, LINES_DOC_CHARS), settings.businessName, kind, text, how) }],
      output_config: { effort: "low", format: betaZodOutputFormat(LineTweakOut) },
    });
    const next = res.parsed_output?.text.trim();
    if (!next) throw unprocessable("Couldn't change that line. Try again.");
    return { text: next };
  }

  /** More hook ideas for the builder's Hook & welcome step, from everything set up so far (owner 2026-12-12). */
  async hookIdeas(ws: Types.ObjectId, o: Omit<Parameters<typeof hooksMessage>[0], "business"> & { round: number }): Promise<{ hooks: Suggestion[] }> {
    this.limit(String(ws));
    const settings = await this.data.settings(ws);
    const res = await this.builder.client().beta.messages.parse({
      model: this.env.BUILDER_MODEL,
      max_tokens: 1500,
      system: [{ type: "text", text: HOOKS_SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: hooksMessage({ ...o, business: settings.businessName }) }],
      output_config: { effort: "low", format: betaZodOutputFormat(HookIdeasShape) },
    });
    if (res.stop_reason === "refusal" || !res.parsed_output) throw unprocessable("Couldn't think of ideas for that. Write your own instead.");
    return { hooks: hookIdeasOut(res.parsed_output, o.round) };
  }

  private limit(ws: string) {
    const now = Date.now();
    const recent = (this.used.get(ws) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= PER_HOUR) throw tooMany("That's a lot of suggestions for one hour. Try again a bit later.");
    recent.push(now);
    this.used.set(ws, recent);
  }
}
