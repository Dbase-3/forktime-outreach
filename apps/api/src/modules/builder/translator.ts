// Putting an agent's spoken lines into its language (fixed-language agents,
// owner 2026-12-01). The welcome and the workflow's Say, Ask and End lines are
// spoken as written, so a Hindi agent needs them in Hindi, in Devanagari.
// One model call with a fixed output shape; all or nothing: if a line loses or
// changes a {variable}, or the welcome stops saying "AI assistant" and
// "recorded", it tries once more, then refuses rather than leave the agent
// half translated.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { greetingIsHonest } from "@outreach/core/disclosure";
import { LANGUAGE_INFO, textsLanguage } from "@outreach/core/languages";
import type { AgentDraft } from "@outreach/core/schemas";
import { applyTranslations, linesOf, type Line } from "@outreach/core/translate";
import { voiceById } from "@outreach/core/voices";
import { ApiError, tooMany, unprocessable } from "../../common/errors";
import { ENV, type Env } from "../../config/env";

const SYSTEM = `You translate the lines an AI phone agent says out loud. Each line is spoken by a voice exactly as you write it.
- Write natural, polite spoken language, the way a friendly receptionist would say it on the phone, not a word-for-word translation. Keep each line about as short as the original and keep its meaning.
- Write it in the target language's own script.
- Keep every {variable} exactly as it is, braces and name included (like {first_name} or {agent|there}). Never translate, drop or add one.
- The welcome (key "greeting") must still say the agent is an AI assistant and that the call is recorded.
- Return every line, with its key.`;

const Translated = z.object({ lines: z.array(z.object({ key: z.string(), text: z.string() })) });

@Injectable()
export class Translator {
  private readonly log = new Logger("Translator");

  constructor(@Inject(ENV) private readonly env: Env) {}

  /** Seam for tests: one model call, the lines back. */
  async ask(lines: Line[], from: string, to: string, gender: "female" | "male" = "female"): Promise<Line[]> {
    const apiKey = this.env.ANTHROPIC_API_KEY || this.env.ANTHROPIC_API_KEY_EVAL;
    if (!apiKey) throw new ApiError(503, "ai_off", "Translating isn't set up on this server yet.");
    const script = LANGUAGE_INFO[to]?.script;
    try {
      // Structured output, as Write with AI does (Sonnet 5.5 refuses a forced tool choice).
      const res = await new Anthropic({ apiKey }).beta.messages.parse({
        model: this.env.BUILDER_MODEL,
        max_tokens: 8000,
        system: SYSTEM,
        messages: [{ role: "user", content: `Translate these lines from ${from} into ${to}${script ? `, written in ${script}` : ""}. The agent speaks with a ${gender} voice: where ${to} marks the speaker's gender (verbs, adjectives), use the ${gender} forms.\n${JSON.stringify(lines)}` }],
        output_config: { format: betaZodOutputFormat(Translated) },
      });
      const out = res.stop_reason === "refusal" ? [] : (res.parsed_output?.lines ?? []);
      return out.filter((l) => l && typeof l.key === "string" && typeof l.text === "string");
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) throw tooMany("The AI is busy just now. Try again in a minute.");
      if (err instanceof Anthropic.APIError) {
        this.log.warn(`model error ${err.status}: ${err.message}`);
        throw new ApiError(502, "ai_failed", "The AI had a problem translating. Try again.");
      }
      throw err;
    }
  }

  /** The draft with every spoken line in `language` (and textsIn set), or an error saying why not. */
  async translate(draft: AgentDraft, language: string): Promise<AgentDraft> {
    if (!LANGUAGE_INFO[language]) throw unprocessable(`${language} isn't a language agents can speak.`);
    const from = textsLanguage(draft);
    const lines = linesOf(draft);
    if (from === language || lines.length === 0) return { ...draft, textsIn: language };
    for (let attempt = 1; attempt <= 2; attempt++) {
      const { flow, kept } = applyTranslations(draft, await this.ask(lines, from, language, voiceById(draft.agent.voiceId).gender), language);
      if (!kept.length && greetingIsHonest(flow.greeting)) return flow;
      this.log.warn(`translation to ${language}, try ${attempt}: ${kept.length} lines unusable${greetingIsHonest(flow.greeting) ? "" : ", welcome lost the disclosure"}`);
    }
    throw new ApiError(502, "ai_failed", `Some lines couldn't be translated into ${language} without losing their {variables}. Try again, or edit those lines by hand.`);
  }
}
