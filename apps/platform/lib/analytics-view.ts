// Small wording and "is it empty" rules for the Analytics page (review 2026-12-16). Pure, so they're tested.

import type { RangeId } from "@outreach/core/analytics";

/** A rate's change, in whole words: "4 points", "1 point" ("pts" read as jargon). */
export function pointsLabel(points: number): string {
  const n = Math.abs(points);
  return `${n} ${n === 1 ? "point" : "points"}`;
}

/** How many calls a lead / engagement / mood card counts. */
export function ratedLabel(calls: number): string {
  return `${calls} ${calls === 1 ? "call" : "calls"} rated`;
}

/** Nothing narrows the calls but the dates: every agent, both directions, every language. */
export function unfiltered(f: { agentId: string; direction: string; language: string }): boolean {
  return !f.agentId && f.direction === "all" && !f.language;
}

/**
 * The longest look back the page can ask for in one go: the last 90 days, and the 90 before them that come
 * with it for the arrows. "No real calls yet" is only said when both are empty, so someone looking at Today
 * or the last 7 days after a quiet week is never told they have had no calls.
 */
export const WIDEST_RANGE: RangeId = "90d";

type Counted = { now: { summary: { calls: number } }; was: { summary: { calls: number } } };

/** No real call in the widest look back (this period or the one before). Unknown while it loads: false. */
export function noRealCalls(widest: Counted | undefined): boolean {
  return Boolean(widest) && widest!.now.summary.calls === 0 && widest!.was.summary.calls === 0;
}
