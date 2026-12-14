// The lines that make or break a call (owner 2026-12-05): before an agent is built, its owner picks the opening (the
// welcome, the hook) and two closings (the call reached its goal; they said not now) from three suggestions each, one
// recommended. The chosen lines go into the build word for word. Writer and checker prompts live here so the API and
// the tests read the same words. Pure.

import { z } from "zod";
import { fill } from "./variables";
import { stripSpeechTags } from "./speech-tags";
import type { Step } from "./types";

/** One suggestion: a short style label ("Warm"), the line, and why it works (shown on the recommended one). */
export const LineOption = z.object({
  style: z.string().describe("Two words at most: what kind of line it is, like Warm, Direct or Curious"),
  text: z.string().describe("The line, as it will be said"),
  why: z.string().describe("One short sentence: why this line works on the phone for this business"),
});
export type LineOptionT = z.infer<typeof LineOption>;

/** What the writer returns: three of each, and which one it would pick. */
export const LineSet = z.object({
  direction: z.enum(["outbound", "inbound"]).describe("outbound if the agent makes the calls, inbound if it answers them (both → outbound)"),
  language: z.string().describe("The language the lines are written in, in English (English, Spanish, Hindi…)"),
  openings: z.array(LineOption).describe("Exactly three openings, each a different approach"),
  success: z.array(LineOption).describe("Exactly three closings for when the call reached its goal"),
  notNow: z.array(LineOption).describe("Exactly three closings for when they say no thanks"),
  recommended: z.object({ opening: z.number().int(), success: z.number().int(), notNow: z.number().int() }).describe("Index (0, 1 or 2) of the one you'd pick in each list"),
});
export type LineSetT = z.infer<typeof LineSet>;

/** The writer runs as two requests at once (owner 2026-12-05, speed): the openings, and the closings. */
export const OpeningSet = z.object({
  direction: LineSet.shape.direction,
  language: LineSet.shape.language,
  openings: LineSet.shape.openings,
  recommended: z.number().int().describe("Index (0, 1 or 2) of the opening you'd pick"),
});
export const ClosingSet = z.object({
  language: LineSet.shape.language,
  success: LineSet.shape.success,
  notNow: LineSet.shape.notNow,
  recommended: z.object({ success: z.number().int(), notNow: z.number().int() }).describe("Index (0, 1 or 2) of the one you'd pick in each list"),
});
export const ONLY_OPENINGS = "Write only the three openings now.";
export const ONLY_CLOSINGS = "Write only the closings now: three success and three notNow.";
/** Which half to write: the builder's Hook & welcome step writes the openings, the picker after Review the closings. */
export type LinesOnly = "openings" | "closings";
/** Said with ONLY_OPENINGS when the owner set a hook (the builder's Hook & welcome step, owner 2026-12-12). */
// Two layers (CEO's gatekeeper framework, owner 2026-12-15): staff hear a question about the result, the person who
// decides hears the hook.
export const OPENINGS_WITH_HOOK = "The owner's setup gives a hook: the reason for the call, for the person who decides. Where the setup says someone else usually picks up first (staff), every opening is who's calling plus ONE short question about the result the hook offers, in their world (\"Just wondering, are you guys looking to get more repeat customers?\"): no offer details and no asking for the person yet, 12 to 25 words. Otherwise every opening carries the hook in its own words, said once, without adding to it or promising more, and ends with a light permission question.";

/** The two halves as one set. */
export function joinLineSets(o: z.infer<typeof OpeningSet>, c: z.infer<typeof ClosingSet>): LineSetT {
  return { direction: o.direction, language: o.language || c.language, openings: o.openings, success: c.success, notNow: c.notNow, recommended: { opening: o.recommended, success: c.recommended.success, notNow: c.recommended.notNow } };
}
export type LineKind = "openings" | "success" | "notNow";
export const LINE_KINDS: LineKind[] = ["openings", "success", "notNow"];

/** What the owner picked (edited or not). `success` and `notNow` may be left empty: the build writes its own then. */
export const ChosenLines = z.object({
  greeting: z.string().trim().min(2).max(400),
  success: z.string().trim().max(400).default(""),
  notNow: z.string().trim().max(400).default(""),
});
export type ChosenLinesT = z.infer<typeof ChosenLines>;

/** The placeholders a suggestion may use. */
export const LINE_PLACEHOLDERS = ["agent", "business", "first_name", "booked_time"] as const;

export const LINES_SYSTEM = `You write the three lines that decide how a phone call made by an AI voice agent goes: the opening, the first thing said when they pick up, and two closings. A small business has described what the agent should do. Write lines a skilled human caller would be proud of: natural, warm, specific to this business, and easy to say in one breath.

OPENINGS, when the agent makes the call (outbound):
- The first five seconds decide whether they stay on the line. Say who is calling and from where ({agent} from {business}), give one clear reason this call is worth their time, and end with a light permission question ("Have you got thirty seconds?", "Is now an OK time?").
- 18 to 35 words. Plain spoken words: no hype (amazing, exciting, exclusive, incredible), no exclamation marks, no "How are you today?", no "I hope you're well".
- Greet them by name where it fits: "Hi {first_name|there}, ...".
- Three genuinely different approaches, not three rewrites of one line. Label each with its approach in a word or two, for example: Warm (a thank-you or a personal touch first), Direct (the reason straight away), Curious (a short question about their world that leads to the reason). Pick the approaches that suit this business.
OPENINGS, when the agent answers calls (inbound): answer like the best front desk: the business, the agent's name and an open offer to help. 10 to 22 words. Approaches such as Friendly, Brief, Helpful.

CLOSINGS:
- success: said when the call reached its goal (a time booked, a booking confirmed, feedback given, a sale agreed...). Thank them and say what happens next, but only what the owner's description supports. {booked_time} is the time the agent itself booked or moved on a calendar during this call: use it only when the goal is booking a time, and never for an appointment they already had (it is empty then). 12 to 30 words.
- notNow: said when they say no thanks. Gracious and brief: no pressure, no guilt, no last pitch, the door left open. Never promise anything after the call ("we'll send you...", "someone will call you", "I'll email you") unless the description says it happens. 10 to 25 words.
- Three of each, different in feel.

FOR EVERY LINE:
- Only facts from the description: never invent a price, a discount, a date, a deadline, a name or a claim.
- Placeholders: {agent} (the agent's name), {business} (the business), {first_name} (outbound only, always with a fallback: {first_name|there}), {booked_time} (a success line after a calendar booking). Nothing else in braces, and never write the business name itself: {business} says it.
- Openings never say it is an AI or that the call is recorded: the agent says that when asked.
- When the agent makes the call, every closing (success and notNow) ends with one short, plain sentence saying it's an AI assistant, for example "Before I go, I'm {agent}, an AI assistant for {business}." or "Just so you know, I'm an AI assistant for {business}." (it's the moment the call tells them; up to 12 more words). Closings on calls it answers don't.
- Write every line in the language the owner asks for, otherwise the language they wrote in.
- If what they gave you already has its own opening or closing line (a call script often does), make it one of the three for that kind, word for word or only lightly smoothed, styled "Your script".
- recommended: the index (0, 1 or 2) of the line you would use for this business and goal, and in its why say what makes it work on the phone. Every line gets a why.`;

/** The quick changes to one picked line (owner 2026-12-05: Shorter, Warmer, More direct). */
export const LINE_TWEAKS = { shorter: "Shorter", warmer: "Warmer", direct: "More direct" } as const;
export type LineTweak = keyof typeof LINE_TWEAKS;
const TWEAK_ASK: Record<LineTweak, string> = {
  shorter: "noticeably shorter, keeping what matters most",
  warmer: "warmer and more personal, without getting longer",
  direct: "more direct: get to the point sooner",
};
export const LineTweakOut = z.object({ text: z.string() });
/** The writer's request for one changed line. */
export function tweakMessage(brief: string, business: string, kind: LineKind, text: string, how: LineTweak): string {
  const what = kind === "openings" ? "opening" : kind === "success" ? "success closing" : "notNow closing";
  return `${linesUserMessage(brief, business)}\n\nRewrite this ${what} to be ${TWEAK_ASK[how]}. Keep its facts and placeholders, and every rule above.\n\nThe line:\n${text}\n\nIn text, give only the new line exactly as it will be spoken: no style label, no heading, no quotes and no explanation.`;
}

/** The user message for the writer. */
export function linesUserMessage(brief: string, business: string): string {
  return `Business: ${business || "(not named)"}\n\nWhat the owner wants the agent to do:\n${brief}`;
}

export const LINES_CHECK_SYSTEM = `You check lines written for a phone agent, before a business owner sees them. For each line, say whether it passes every rule below. Be strict: the owner's first impression of the product depends on these.

Rules for every line:
1. Sounds like a real, friendly person on the phone: no hype words (amazing, exciting, exclusive, incredible), no exclamation marks, no "How are you today?", nothing stiff or salesy.
2. States no fact that isn't in the owner's description: no invented price, discount, date, deadline, person's name or claim.
3. Promises nothing after the call (an email, a text, a call back, someone getting in touch) unless the description says it happens.
4. Uses no braces other than {agent}, {business}, {first_name|…} (with a fallback) and {booked_time}, and never writes the business name itself.
5. An opening never says it is an AI and never mentions recording. A success or notNow line marked outbound (the agent made the call) that doesn't end with a short sentence saying it's an AI assistant breaks this rule (that sentence may run up to 12 words past the range); one marked inbound says neither.
Rules by kind:
- opening, outbound: says who is calling and from where ({agent} and {business}), gives a reason to listen and ends with a permission question, 18 to 35 words; or, where the description says staff usually pick up first, ends with one short question about the result it offers (12 to 25 words).
- opening, inbound: names the business and the agent and offers help, 10 to 22 words.
- success: thanks them and says only what happens next that the description supports, 12 to 30 words.
- notNow: gracious and brief, no pressure or last pitch, 10 to 25 words.
A line a few words outside its range passes if it still sounds natural in one breath. Fail a line only for a rule it clearly breaks, never for taste.`;

// The broken rule comes first and the verdict after it (2026-12-05: with the verdict first and no thinking, the checker
// failed lines and then wrote "passes on balance").
export const LinesVerdict = z.object({
  lines: z.array(
    z.object({
      id: z.string(),
      broken: z.string().describe("The rule this line clearly breaks and how, in a few words; empty if it breaks none. A matter of taste is not a broken rule."),
      pass: z.boolean().describe("False only when `broken` names a rule"),
    }),
  ),
});

export const LinesRewrite = z.object({ lines: z.array(z.object({ id: z.string(), text: z.string() })) });

/** The checker's user message: the description and every line, with an id each (o0, s1, n2…). */
export function linesCheckMessage(brief: string, set: LineSetT): string {
  const rows = LINE_KINDS.flatMap((k) => set[k].map((l, i) => `${lineId(k, i)} [${k === "openings" ? "opening" : k}, ${set.direction}]: ${l.text}`));
  return `What the owner wants the agent to do:\n${brief}\n\nThe lines:\n${rows.join("\n")}`;
}

/** A line's id in the check: o0…o2, s0…s2, n0…n2. */
export const lineId = (kind: LineKind, i: number) => `${kind === "openings" ? "o" : kind === "success" ? "s" : "n"}${i}`;

/** Three of each, a recommended index in range, styles and whys tidied; a list the model got short is left short. */
export function tidyLineSet(set: LineSetT): LineSetT {
  const list = (l: LineOptionT[]) => l.filter((o) => o.text.trim()).slice(0, 3).map((o) => ({ style: o.style.trim().slice(0, 24), text: o.text.trim(), why: o.why.trim().slice(0, 200) }));
  const out = { ...set, openings: list(set.openings), success: list(set.success), notNow: list(set.notNow) };
  const pick = (n: number, l: LineOptionT[]) => (Number.isInteger(n) && n >= 0 && n < l.length ? n : 0);
  return { ...out, recommended: { opening: pick(set.recommended.opening, out.openings), success: pick(set.recommended.success, out.success), notNow: pick(set.recommended.notNow, out.notNow) } };
}

/** About how long a line takes to say on the phone, in whole seconds (cues aside; ~2.6 words a second). */
export function speakingSeconds(text: string): number {
  const words = stripSpeechTags(text).split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 2.6));
}

/** A line as the person would hear it, with sample values (so the owner reads "Hi Sarah", not "{first_name}"). */
export function sampleLine(text: string, values: { agent: string; business: string }): string {
  return fill(text, { first_name: "Sarah", booked_time: "Thursday at 2 pm", ...values });
}

/** What the build is told about the lines the owner picked (appended to its request). */
export function chosenLinesBrief(lines: ChosenLinesT): string {
  const parts = [`The owner chose these lines. Use them word for word:`, `- greeting: ${lines.greeting}`];
  if (lines.success) parts.push(`- The closing when the call reaches its goal (the end step's text on the path where it succeeds): ${lines.success}`);
  if (lines.notNow) parts.push(`- The closing when they say no thanks (the not_interested end step's text, and the goodbye the prompt tells the agent to give when they aren't interested): ${lines.notNow}`);
  parts.push("Write the rest of the agent so it follows on from the greeting: the first step after it handles their answer to it.");
  return parts.join("\n");
}

/**
 * The built agent with the owner's lines in place, whatever the model did: the greeting exactly, and the text of every
 * not_interested ending. (The success ending is left to the build, which is told it: which endings count as success
 * depends on the agent.)
 */
export function withChosenLines<T extends { greeting: string; steps: Step[] }>(parts: T, lines: ChosenLinesT): T {
  const steps = (list: Step[]): Step[] =>
    list.map((s) =>
      s.kind === "end" && lines.notNow && s.outcome === "not_interested"
        ? { ...s, text: lines.notNow }
        : s.kind === "branch"
          ? { ...s, yes: steps(s.yes), no: steps(s.no) }
          : s,
    );
  return { ...parts, greeting: lines.greeting, steps: steps(parts.steps) };
}
