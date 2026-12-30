// A scripted line they've already heard isn't said again (owner 2026-12-30, his call to a gift card agent: "What is the
// offer?" was answered in full, he said "okay, sure", and the workflow's Say line told him all of it again 19 seconds
// later; "fix the base agent"). Read by Jev, like who's on the line and permission-yes.
//
// The workflow can't know what an answer covered, and the wording beside the line (`UNLESS_HEARD`) wasn't enough: told what
// to leave out, the model either said the whole line anyway or dropped parts they had never heard, a price among them. So
// after each thing the agent says, Jev reads the Say lines that may come next: has everything in this one been told
// already? A clear yes marks that Say step as said, exactly as if the workflow had said it. Part of it, unsure, slow or no
// read: nothing changes, the line is still said. A line already said word for word needs no read (`saidInFull`). Only what
// THIS person heard counts: the caller of these passes the lines since someone new came on. Pure: the agent (call.js) and
// practice do the HTTP.

import { sayAhead } from "./workflow-run";
import type { Position } from "./workflow-run";
import { MODE_FIELD } from "./modes";
import { stripSpeechTags } from "./speech-tags";
import type { Step } from "./types";

/** Jev's "all of it" must reach this. 84 labelled reads, 13 businesses (2026-12-30): all right; the highest on a line they
 *  had NOT heard in full was 0.45, and that one's pick was "part". */
export const HEARD_MIN = 0.55;
export const HEARD_ALL = "all";
/** Lines read at once, at most. */
const MOST = 4;

export type SayLine = { id: string; text: string };

/** The Say lines that may come next and what the agent has said doesn't settle yet. Empty = don't read. */
export function linesToCheck(steps: Step[], values: Record<string, string>, done: ReadonlySet<string>, position: Position | null | undefined): SayLine[] {
  if (!position || (position.next.kind === "ask" && position.next.step.field === MODE_FIELD)) return []; // the other person's lines
  return sayAhead(steps, values, done, position).slice(0, MOST);
}

const plain = (t: string) => stripSpeechTags(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The lines the agent has already said word for word: no need to ask (and where Jev is least sure: 2 of 58 reads, both of these). */
export function saidInFull(lines: SayLine[], said: { who: string; text: string }[]): string[] {
  const all = said.filter((l) => l.who === "agent").map((l) => ` ${plain(l.text)} `);
  return lines.filter((l) => plain(l.text) && all.some((t) => t.includes(` ${plain(l.text)} `))).map((l) => l.id);
}

/** One question a line, by its place in the list. */
export function heardQuestions(lines: SayLine[]) {
  return Object.fromEntries(
    lines.map((l, i) => [
      `line_${i}`,
      {
        type: "choice" as const,
        instructions: `The assistant's script has this line next: "${l.text}". Read only what the Assistant has already said in the conversation. Has it already told the caller everything this line says?`,
        criteria: {
          [HEARD_ALL]: "Every fact, price, condition and date in the line has already been said by the Assistant, in these words or others.",
          part: "Some of it has been said, but at least one fact, price, condition or date in the line has not.",
          none: "None of it has been said, or the line holds no information (a greeting, a thank you, a reaction).",
        },
      },
    ]),
  );
}

type Choice = { choice?: string; probabilities?: Record<string, number> } | null | undefined;

/** Jev's answers → the ids of the Say steps they've already heard in full. */
export function heardLines(lines: SayLine[], answers: Record<string, Choice> | null | undefined, min = HEARD_MIN): string[] {
  if (!answers) return [];
  return lines.filter((_, i) => {
    const a = answers[`line_${i}`];
    return Boolean(a && a.choice === HEARD_ALL && Number((a.probabilities ?? {})[HEARD_ALL]) >= min);
  }).map((l) => l.id);
}

/** The conversation as Jev reads it. */
export function heardConversation(lines: { who: string; text: string }[]): string {
  return lines
    .filter((l) => (l.who === "agent" || l.who === "caller") && l.text.trim())
    .slice(-14)
    .map((l) => `${l.who === "agent" ? "Assistant" : "Caller"}: ${l.text.replace(/\s+/g, " ").trim()}`)
    .join("\n");
}
