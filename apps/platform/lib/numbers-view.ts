// What the Numbers page offers for a number nobody uses (review 2026-12-16: after getting a number the job
// wasn't finished, the row said "Not in use" and the only way on was the agent's Config). Pure.

import type { Flow, PhoneNumber } from "@outreach/core/types";

type AgentRef = Pick<Flow, "id" | "name" | "numberId">;

/**
 * The agents a number can be given to from the Numbers page: only those with no number. Moving a number an
 * agent already has is done in that agent's Config, where it says what the agent loses. A `numberId` left
 * pointing at a number that's gone counts as no number.
 */
export function agentsWithoutNumber<T extends AgentRef>(flows: T[], numbers: Pick<PhoneNumber, "id">[]): T[] {
  const ids = new Set(numbers.map((n) => n.id));
  return flows.filter((f) => !f.numberId || !ids.has(f.numberId));
}

/** A number worth giving to an agent: no agent uses it and it can call (a sample number can't). */
export function canGive(n: Pick<PhoneNumber, "id" | "sample">, flows: AgentRef[]): boolean {
  return !n.sample && !flows.some((f) => f.numberId === n.id);
}
