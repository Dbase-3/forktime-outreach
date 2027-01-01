// Never ask what they've already said, and never the same thing a third time (owner 2026-12-25: "her asking the same
// question again… seems like a known problem in every agent"). In 101 real calls since 10 November, 24 had a question
// asked again after its answer, on 13 of 17 agents. The model has the whole conversation; what drove it was ours: "Right
// now: Ask X" stands until the answer is saved, the model was never shown the questions still to come (so an answer given
// early wasn't saved), and nothing told it a question had been asked already. Pure.

import { answerFormat, askedInReply, putInReply, type AskStep, type Position } from "./workflow-run";
import { MODE_FIELD } from "./modes";
import { allSteps } from "./flow-tree";
import type { Flow, Step } from "./types";

/** How many times each question has been put to them, by step id. */
export type Asked = Readonly<Record<string, number>>;

/** After this many, it isn't asked again: the closest thing they said is saved, or the call goes on without it. */
export const ASK_LIMIT = 2;
/** What `note` takes for a question they were asked ASK_LIMIT times and never clearly answered. */
export const NOT_CLEAR = "not clear";

const QUESTION = /[?？؟]/;

type AskQuestion = AskStep & { question: string };
const asksOf = (steps: Step[]): AskQuestion[] => allSteps(steps).filter((s): s is AskQuestion => s.kind === "ask" && Boolean(s.field) && s.field !== MODE_FIELD && QUESTION.test(s.question));

/** The counts after a reply: the workflow questions it put (the model often asks the next one before the last is saved), else, when it asked something in words of its own, the one the workflow is on. */
export function countAsked(prev: Asked, position: Position, steps: Step[], reply: string): Asked {
  if (!QUESTION.test(reply)) return prev;
  const next = position.next;
  const put = asksOf(steps).filter((s) => askedInReply(reply, next.kind === "ask" && next.step.id === s.id ? next.question : s.question)).map((s) => s.id);
  if (!put.length && next.kind === "ask" && QUESTION.test(next.question)) put.push(next.step.id);
  return put.length ? { ...prev, ...Object.fromEntries(put.map((id) => [id, (prev[id] ?? 0) + 1])) } : prev;
}

/**
 * A yes or no noted in the very reply that first asks for it: nobody has answered yet. On the owner's supplier call
 * (2027-01-02) "So that ships on Saturday 2 January, is that right?" came with date_agreed = Yes, which ended the
 * workflow: the goodbye played over his answer (the same moment replayed: 9 of 16, whatever `note`'s description says).
 */
export function notAnsweredYet(asked: Asked, position: Position, steps: Step[], field: string, reply: string): boolean {
  const { next } = position;
  return asksOf(steps).some((s) => s.field === field && s.answerType === "yesno" && !asked[s.id] && putInReply(reply, next.kind === "ask" && next.step.id === s.id ? next.question : s.question));
}

export const askedOut = (asked: Asked | undefined, step: Pick<AskStep, "id">): boolean => (asked?.[step.id] ?? 0) >= ASK_LIMIT;

/** Does a decision read this answer? Going on without it would decide "no" for someone who's still asking things. */
const decides = (steps: Step[], field: string): boolean => allSteps(steps).some((s) => s.kind === "branch" && s.condition.field === field);

/** Questions that have had their tries and that the call goes on without from now (their step ids, to mark done). Not one a decision reads, nor one with an ending or an action right behind it (`shown`): there `note` moves the call on. */
export function toLeave(asked: Asked, steps: Step[], position: Position, values: Record<string, string>, done: ReadonlySet<string>, after: (id: string) => Position, shown: (p: Position) => boolean): string[] {
  const on = position.next.kind === "ask" ? position.next.step.id : "";
  return asksOf(steps)
    .filter((s) => askedOut(asked, s) && !done.has(s.id) && !values[s.field]?.trim() && !decides(steps, s.field) && (s.id !== on || shown(after(s.id))))
    .map((s) => s.id);
}

/** A noted "not clear" that ends a question: only for the one the workflow is on, once it has had its tries. */
export function givesUp(asked: Asked, position: Position, field: string, value: string): boolean {
  const next = position.next;
  return next.kind === "ask" && next.step.field === field && value.trim().toLowerCase().replace(/[."']/g, "") === NOT_CLEAR && askedOut(asked, next.step);
}

/** Right now, once a question has had its tries. Its own words aren't shown: shown, the model reads them out. */
export function askedOutNow(step: AskStep): string {
  return `"${step.field}" has been asked ${ASK_LIMIT} times: never ask it again, in any words. If anything they've said answers it, even loosely ("yeah, go on" is a yes), call note with field "${step.field}" and that (${answerFormat(step)}): its result gives your next line. If they're still asking you things, just answer, and end your reply there, with no question: they'll say when they're ready. If they've nothing more to ask and it's still open, note "${NOT_CLEAR}".`;
}

/** The model has gone on to a later question and never saved this one (it stays "Right now" until it's saved, and everything after it goes unsaved too). */
export function goneOn(asked: Asked | undefined, steps: Step[], step: AskStep): boolean {
  const asks = asksOf(steps);
  const at = asks.findIndex((s) => s.id === step.id);
  return at >= 0 && asks.slice(at + 1).some((s) => (asked?.[s.id] ?? 0) > 0);
}

export function goneOnNow(step: AskStep): string {
  return `You've gone on to later questions without saving "${step.field}". Don't ask them for it: call note now with field "${step.field}" and what they've said that comes closest (${answerFormat(step)}), and note everything else they've told you in the same go. The result gives your next line.`;
}

/** Under Right now: they may have said it already, and a question asked once isn't asked the same way again. */
export function beforeAsking(asked: Asked | undefined, step: AskStep): string {
  return asked?.[step.id]
    ? "You've asked this already, so never say it that way again. Whatever they said that answers it, in any form, is their answer: go on to the line after it. If they asked you something instead, just answer it and stop there, without your question. Only if they've said nothing that answers it, ask one last time, shorter and in other words, with your best guess for them to agree with."
    : "First look back over the call: if they've already said this, even in passing or as part of another answer (a \"yeah, go on\" is a yes to having a moment), don't ask it. Note what they said, and the result gives your next line.";
}

/** The questions the call went on without: the conversation still shows them unanswered, and the model goes back to them turn after turn unless told. */
export function leftOut(steps: Step[], done: ReadonlySet<string>, values: Record<string, string>): string[] {
  return [...new Set(asksOf(steps).flatMap((s) => (done.has(s.id) && !values[s.field]?.trim() ? [s.field] : [])))];
}

/** Before the next line while there are any. */
export function leftOutLine(fields: string[] | undefined): string {
  return fields?.length
    ? `Asked ${ASK_LIMIT} times and finished with: ${fields.join(", ")}. If their last words answer ${fields.length > 1 ? "one of them" : "it"}, note that as you go on. Otherwise leave it open: never ask it again, in any words, even if they say they've told you already (then a short sorry, and straight to the line below). `
    : "";
}

/**
 * A `note` result from before their last words, as the model sees it again. As given it still says "Then ask: X" (or
 * "Right now" of that moment), and Haiku 4.5 goes on obeying it over the instructions: on 24 captured turns where a
 * question had had its tries, it was asked again 47 times in 48; with old results cut, 31; with `besideTheirWords` too, 0.
 */
export const pastNote = (output: string): string => (/^"?(Saved|Fine)\b/.test(output) ? "Saved." : output ? "Not saved." : "");

/**
 * What goes beside their last words once a question has had its tries. In the instructions alone no wording held (eight
 * tried, 45 to 48 of 48 asked it again): the conversation shows the question unanswered, and the model reads that last.
 */
export function besideTheirWords(setup: { asked?: Asked; leftOut?: string[] }, position: Position, quiet: boolean): string {
  const { next } = position;
  const out = next.kind === "ask" && askedOut(setup.asked, next.step);
  const left = setup.leftOut ?? [];
  if (!out && !left.length) return "";
  const over = [...left, ...(out ? [next.step.field] : [])].join(", ");
  const line = out
    ? "If those last words are a question, answer it and end there, with no question of your own."
    : next.kind === "ask" && !quiet
      ? `If they asked something, answer it first. Your next line: "${next.question}"`
      : "Go on with what Right now says.";
  return `(Note from the system, not said by them: ${over}: asked ${ASK_LIMIT} times, that's closed, don't ask again. If those last words answer it, note it. ${line})`;
}

/** Added to a "Then ask" in note's result. */
export const UNLESS_SAID = "But if they've already said that on this call, even in passing, don't ask it: note what they said instead.";

/**
 * What the workflow saves, so an answer given early is known for one: people who ring in say everything at once ("a price
 * for a smart lock at home", then "home or business?"). Fields and choices only, never the questions: with their words
 * here, Haiku 4.5 read out "mornings or afternoons?" (which the calendar replaces). Calls in only: on calls out it made a
 * "yes" to the welcome a silent note, so the pitch came a round later (8 → 19 of 20). The same all call (cached).
 */
export function questionsSection(flow: Pick<Flow, "steps">, inbound: boolean): string {
  if (!inbound) return "";
  const fields = [...new Map(asksOf(flow.steps).map((s) => [s.field, s.answerType === "choice" && s.choices?.length ? `${s.field} (${s.choices.join(" / ")})` : s.field])).values()];
  return fields.length < 2 ? "" : `\n- People often say several things at once. What the workflow saves: ${fields.join(", ")}. Whatever they've said that fits one of these, even in passing, note it in that same turn, all of them together ("at my cafe" is a business, "my place" a home).`;
}
