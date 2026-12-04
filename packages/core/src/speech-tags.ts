// Delivery cues in what an agent says (owner 2026-12-04, the CEO's script): Fish Audio's S3 Pro reads
// `[warm]`-style directions and a few paired tags (`<emphasis>free for life</emphasis>`) as how to say the words,
// not as words (https://docs.fish.audio/developer-guide/models-pricing/models/s3-pro.md#control). Nothing else
// does: an ElevenLabs voice would read them out, and a transcript, a summary or a copied conversation should never
// show them. So the cues stay only on the way to a Fish voice; everywhere else they're taken out. Pure.

import type { Flow, Step } from "./types";

/** The paired tags S3 Pro accepts around words: the words stay, the tags go. */
export const SCOPED_TAGS = ["whisper", "emphasis", "soft", "fast", "slow", "stress", "forceful"] as const;

const SCOPED = new RegExp(`</?(?:${SCOPED_TAGS.join("|")})>`, "gi");
// A direction in square brackets: short, on one line ("[warm]", "[light, casual]", "[break]"). Spoken text never
// holds brackets otherwise (the call model is told never to read bracketed values out).
const CUE = /\[[^\[\]\n]{1,60}\]/g;

/** The words with every delivery cue and scoped tag taken out, spaces tidied. */
export function stripSpeechTags(text: string): string {
  if (!text || (!text.includes("[") && !text.includes("<"))) return text;
  return text
    .replace(CUE, " ")
    .replace(SCOPED, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,.!?;:])/g, "$1")
    .replace(/^ +| +$/gm, "")
    .trim();
}

/** Whether a voice reads cues as directions: Fish Audio voices only. */
export const readsSpeechTags = (provider: string | undefined | null): boolean => provider === "fish";

/**
 * Strips cues from text that arrives in pieces (a reply streamed to the voice): a cue split across pieces
 * ("[war" + "m] Hi") is held back until it's complete. `push` returns what can be sent now; `end` the rest.
 */
export function speechTagStripper(): { push: (piece: string) => string; end: () => string } {
  let held = "";
  const ready = (final: boolean) => {
    // Hold from an unclosed "[" or "<" (it may be a cue or tag still arriving), unless it's already too long to be one.
    const open = Math.max(held.lastIndexOf("["), held.lastIndexOf("<"));
    const closed = open >= 0 && held.indexOf(held[open] === "[" ? "]" : ">", open) >= 0;
    if (!final && open >= 0 && !closed && held.length - open <= 62) {
      const out = held.slice(0, open);
      held = held.slice(open);
      return strip(out);
    }
    const out = held;
    held = "";
    return strip(out);
  };
  // Pieces keep their own leading and trailing spaces (they join with the next piece); only cues go, and a space
  // left on both sides of a removed cue across two pieces isn't doubled.
  let endedWithSpace = false;
  const strip = (s: string) => {
    let out = s.replace(CUE, "").replace(SCOPED, "").replace(/ {2,}/g, " ");
    if (endedWithSpace && out.startsWith(" ")) out = out.slice(1);
    if (out) endedWithSpace = out.endsWith(" ");
    return out;
  };
  return {
    push: (piece) => {
      held += piece;
      return ready(false);
    },
    end: () => ready(true),
  };
}

/** An agent's spoken lines (welcome, Say / Ask / End, their translations) with the cues taken out: for a voice that doesn't read them. */
export function withoutSpeechTags<T extends Pick<Flow, "greeting" | "steps"> & Partial<Pick<Flow, "translations">>>(flow: T): T {
  const steps = (list: Step[]): Step[] =>
    list.map((s) =>
      s.kind === "say" || s.kind === "end"
        ? { ...s, text: stripSpeechTags(s.text) }
        : s.kind === "ask"
          ? { ...s, question: stripSpeechTags(s.question) }
          : s.kind === "branch"
            ? { ...s, yes: steps(s.yes), no: steps(s.no) }
            : s,
    );
  const translations: Flow["translations"] = flow.translations
    ? Object.fromEntries(Object.entries(flow.translations).map(([lang, t]) => [lang, { from: t.from, lines: t.lines.map((l) => ({ key: l.key, text: stripSpeechTags(l.text) })) }]))
    : undefined;
  return { ...flow, greeting: stripSpeechTags(flow.greeting), steps: steps(flow.steps), ...(translations ? { translations } : {}) };
}
