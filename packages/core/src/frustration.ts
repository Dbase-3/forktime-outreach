// A caller getting frustrated with the agent (owner 2026-12-12: "port Forktime's frustration detection"). Same rules
// as Forktime's phone agent: every caller turn is read on the side (a 0–1 "unhappy with the assistant" score over the
// last 8 lines, the agent's included); it arms when 3 of the last 6 reads are 0.5 or more and there are at least 6
// reads; once armed, the next caller turn gets a quick second look (upset, or wants a person; 700 ms, any failure lets
// it go ahead) and a "no" holds it off for 60 s. Unlike Forktime it doesn't take the turn over (owner rule: prompt and
// context, never code that replaces a turn): the instructions tell the model to apologise once and put them through
// to someone taking calls now, or offer a call back, in the agent's own language, with the tools it already has.
// Acts once a call. Pure.

import { transferOpen } from "./transfer";
import type { TransferTarget } from "./types";

export const FRUSTRATION = {
  window: 6,
  armAt: 0.5,
  armCount: 3,
  minReads: 6,
  cooldownMs: 60_000,
  vetoAt: 0.5,
  vetoTimeoutMs: 700,
  /** Lines the side read looks at. */
  lines: 8,
} as const;

export interface FrustrationState {
  reads: number[];
  /** When the last veto said no: not armed again until the cooldown has passed. */
  heldUntil: number;
  vetoes: number;
  /** What it did, once: put them through to someone, or offered a call back. */
  acted: null | "transfer" | "call_back";
  /** Caller turns seen. */
  turns: number;
}

export const newFrustration = (): FrustrationState => ({ reads: [], heldUntil: 0, vetoes: 0, acted: null, turns: 0 });

/** A read's score; null (an unreadable or failed read) is ignored. */
export function addRead(s: FrustrationState, score: number | null): FrustrationState {
  if (score == null || !Number.isFinite(score)) return s;
  return { ...s, reads: [...s.reads, Math.min(1, Math.max(0, score))] };
}

export function isArmed(s: FrustrationState, now: number): boolean {
  if (s.acted || now < s.heldUntil || s.reads.length < FRUSTRATION.minReads) return false;
  return s.reads.slice(-FRUSTRATION.window).filter((r) => r >= FRUSTRATION.armAt).length >= FRUSTRATION.armCount;
}

/** After the second look: a "no" holds it off for the cooldown. */
export const vetoed = (s: FrustrationState, now: number): FrustrationState => ({ ...s, vetoes: s.vetoes + 1, heldUntil: now + FRUSTRATION.cooldownMs });

/** What's stored on the call (team only). */
export function frustrationSummary(s: FrustrationState): { reads: number; peak: number; mean: number; turns: number; armed: boolean; vetoes: number; acted: FrustrationState["acted"] } {
  const peak = s.reads.length ? Math.max(...s.reads) : 0;
  const mean = s.reads.length ? s.reads.reduce((a, b) => a + b, 0) / s.reads.length : 0;
  return { reads: s.reads.length, peak: round(peak), mean: round(mean), turns: s.turns, armed: Boolean(s.acted) || s.vetoes > 0, vetoes: s.vetoes, acted: s.acted };
}
const round = (n: number) => Math.round(n * 100) / 100;

type Line = { who: string; text: string };
const transcript = (lines: Line[]) =>
  lines
    .slice(-FRUSTRATION.lines)
    .map((l) => `${l.who === "agent" ? "Assistant" : "Caller"}: ${l.text.slice(0, 400)}`)
    .join("\n");

/** The side read: how unhappy the caller is with the assistant (not with their own problem). */
/**
 * On a call we place, the other side is a business answering a cold call (owner's local test 2026-12-17: staff pushing
 * back on the front desk, "why do you want their name?", read 0.6–0.7 and armed it; the second look then went ahead on
 * the owner coming to the phone, reading the assistant's own "I'd like to chat with them directly" as a request for a
 * person). Said to both reads.
 */
const PLACED = (direction: string) =>
  direction === "outbound"
    ? "\nThe assistant phoned them, so \"Caller\" here is the person who picked up. Questioning or turning down what the assistant asks (who's calling, what it's about, why it wants a name or a time), going to get someone or putting it through is how people answer a call like this, not frustration with the assistant. The assistant asking for the owner or anyone else is the assistant's request, never theirs."
    : "";

export function frustrationPrompt(lines: Line[], direction = "inbound"): string {
  return `Here is the end of a phone call between a caller and an AI phone assistant:

${transcript(lines)}
${PLACED(direction)}
How frustrated or unhappy is the caller with the ASSISTANT itself: it not understanding them, repeating itself, not answering, going in circles, or them wanting a real person? Not how upset they are about their own situation (a burst pipe, a late order), and not a polite "no thanks".
Answer with one number from 0 to 1 (0 = fine, 0.5 = clearly annoyed with the assistant, 1 = fed up). Only the number.`;
}

/** The number out of the read's reply; null when there isn't one. */
export function parseScore(reply: string): number | null {
  const m = String(reply || "").match(/\b(0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\b/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
}

/** The second look, on the turn after it armed. */
export function vetoPrompt(lines: Line[], latest: string, direction = "inbound"): string {
  return `The end of a phone call between a caller and an AI phone assistant:

${transcript(lines)}
Caller (just now): ${latest.slice(0, 400)}
${PLACED(direction)}

Two questions about the caller right now, each a number from 0 to 1:
upset: how fed up are they with the ASSISTANT (it not understanding, repeating itself, going in circles)? Not upset about their own situation (a leak, a late order): that's 0 here.
human: have they asked to speak to a real person (staff, a manager, "a human") on the phone instead of the assistant? 1 = clearly asked, 0 = not. "I need someone out here now" (a tradesperson, a booking, help fast) is a request for the service: 0.
Answer exactly like this: upset=0.2 human=0.1`;
}

/** Goes ahead unless both are under the line. Anything unreadable goes ahead (like Forktime: any failure allows). */
export function vetoAllows(reply: string): boolean {
  const get = (k: string) => {
    const m = String(reply || "").match(new RegExp(`${k}\\s*[=:]\\s*(\\d*\\.?\\d+)`, "i"));
    return m ? Number(m[1]) : null;
  };
  const upset = get("upset");
  const human = get("human");
  if (upset == null || human == null) return true;
  return upset >= FRUSTRATION.vetoAt || human >= FRUSTRATION.vetoAt;
}

/** Who to put them through to now, if anyone: the first on the agent's list who's taking calls. */
export function frustrationTarget(transfers: TransferTarget[] | undefined, zone: string, now = new Date()): TransferTarget | null {
  return (transfers ?? []).find((t) => transferOpen(t, zone, now)) ?? null;
}

/** What the model is told when it acts: the last part of the instructions, until it has done it. */
export function frustrationAlert(target: TransferTarget | null): string {
  return target
    ? `# Right now, first\nThe caller is frustrated with this call. In your reply, apologise once in a few words (no excuses, no repeating what went wrong), say you'll put them through to ${target.name}, and call transfer_call with to "${target.id}". Nothing else.`
    : `# Right now, first\nThe caller is frustrated with this call. In your reply, apologise once in a few words (no excuses), and offer to have someone from the team call them back at a time that suits them. If they say yes, confirm the time and call end_call with outcome call_back_later and the time. If they'd rather carry on, carry on and keep it short.`;
}

/** The transcript line, for the owner. */
export const frustrationLine = (target: TransferTarget | null) => (target ? `Caller sounded frustrated: offering to put them through to ${target.name}` : "Caller sounded frustrated: offering a call back from the team");
