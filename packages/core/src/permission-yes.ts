// "What do you do?" to "Have you got 30 seconds?" is a yes (owner 2026-12-18, "pitch said twice"; an approved code
// decision, read by Jev like who's on the line).
//
// The CEO's script asks the owner "Have you got 30 seconds?" and only then says the reason for the call. Owners often
// answer that question with one of their own ("what exactly do you do?", "what's this about?"). The model answered it
// with the offer, asked for the 30 seconds again, and after the yes the workflow's own pitch said the offer a second
// time: in replays 6 of 6 calls, and no wording fixed it (a guide header, an instruction line, 7 rewordings on 12-17).
//
// So on a call we place, while a yes/no question waits for the person who decides, Jev reads two things in one round
// trip: is that question asking for their time or leave to explain, and did they just ask what the call is about or
// what we do (without a no)? Both: the code saves Yes and the workflow moves on, so the reply IS the reason for the call,
// said once. Anything else, a slow or missing read included, changes nothing. Pure: the agent does the HTTP.

import type { Flow, Step } from "./types";
import { currentMode, modesOf } from "./modes";

/** Each of Jev's two picks must reach this to count (both are needed). */
export const PERMISSION_MIN = 0.6;

export const ASKS_LEAVE = "asks_leave";
export const ASKS_WHAT = "asks_what";

type AskStep = Extract<Step, { kind: "ask" }>;

/**
 * The yes/no question this rule may answer: calls we place, the workflow waiting on a yes/no Ask, and the person on
 * the line isn't whoever picked up first when the agent has a front desk (staff asking "what's it about?" to "Can I
 * speak to the owner?" is not a yes). Null = don't read.
 */
export function permissionAsk(
  flow: Partial<Pick<Flow, "modes">>,
  values: Record<string, string>,
  next: { kind: string; step?: Step; question?: string } | null | undefined,
  direction: "inbound" | "outbound",
): { field: string; question: string } | null {
  if (direction !== "outbound" || !next || next.kind !== "ask" || !next.step || next.step.kind !== "ask") return null;
  const step = next.step as AskStep;
  if (step.answerType !== "yesno" || !step.field || (values[step.field] ?? "").trim()) return null;
  const modes = modesOf(flow);
  if (modes.length >= 2 && currentMode(flow, values)?.id === modes[0].id) return null;
  return { field: step.field, question: (next.question ?? step.question ?? "").trim() };
}

/** The two questions for Jev, about the assistant's pending question and the caller's last line. */
export function permissionQuestions(question: string) {
  return {
    leave: {
      type: "choice" as const,
      instructions: `An AI assistant phoned a business. Its question still waiting for an answer is: "${question}". What is that question asking for?`,
      criteria: {
        [ASKS_LEAVE]: "Their time or their leave to explain why it's calling: whether they have a moment or some seconds, whether now is a good time, whether it can tell them about it or ask a couple of questions.",
        other: "Something else: a fact, a decision, a detail, interest in an offer, a meeting, a call back, or speaking to someone.",
      },
    },
    reply: {
      type: "choice" as const,
      instructions: "Read the conversation. What does the caller's LAST line do?",
      criteria: {
        [ASKS_WHAT]: "Asks what the call is about, what the assistant's company does or offers, or how it works, and does not say no, that they're busy, to call back, or that they're not interested.",
        other: "Anything else: yes, no, busy, not interested, call back later, asks who is calling or where they got the number, or says something else.",
      },
    },
  };
}

type Choice = { choice?: string; probabilities?: Record<string, number> } | null | undefined;

const picked = (a: Choice, want: string, min: number) => Boolean(a && a.choice === want && Number((a.probabilities ?? {})[want]) >= min);

/** Jev's answers → whether their question counts as a yes to the pending one. */
export function permissionYes(answers: { leave?: Choice; reply?: Choice } | null | undefined, min = PERMISSION_MIN): boolean {
  return Boolean(answers && picked(answers.leave, ASKS_LEAVE, min) && picked(answers.reply, ASKS_WHAT, min));
}

/** What the next reply is told when their question was taken as a yes (it goes once the agent has spoken). */
export function permissionHandover(question: string): string {
  return `They asked what this is about, which answers "${question}" with a yes: don't ask it again. Their question is answered by what's under Right now: say it as the answer, in a sentence or two, once.`;
}
