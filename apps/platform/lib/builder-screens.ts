// The agent builder's screens (owner 2026-12-19, after the CEO's "Minti steps" mock-up: "it should go in a flow"):
// one question per screen, grouped under the step bar's five steps. Which screens show depends on the answers so far:
// the "who picks up" question only when calls go out to businesses that have staff in front of the owner, the result
// question only with staff first, the questions about the business only when it answers calls, the offer only where a hook fits, and the script box only once its link is used.
// Pure: create-agent-modal.tsx holds the state.

import { simplestPeople, startingPeople, type Industry } from "@outreach/core/agent-setup";
import type { AgentMode, Flow } from "@outreach/core/types";

export type GroupId = "calls" | "approach" | "tools" | "ending" | "review";
export type ScreenId = "direction" | "business" | "pickup" | "goal" | "script" | "answers" | "result" | "offer" | "welcome" | "booking" | "ending" | "review";

export interface Screen {
  id: ScreenId;
  group: GroupId;
}

/** The step bar: the groups in order. Calls in have no offer, so that step is just the welcome. */
export function builderGroups(direction: Flow["direction"]): { id: GroupId; label: string }[] {
  return [
    { id: "calls", label: "Calls" },
    { id: "approach", label: direction === "inbound" ? "Welcome" : "Offer" },
    { id: "tools", label: "Tools" },
    { id: "ending", label: "Ending" },
    { id: "review", label: "Review" },
  ];
}

/**
 * "Who picks up when it calls?" (the mock-up's "Is there a gatekeeper?"): asked on calls out when the kind of business
 * has someone in front of the person who decides (staff, reception). Null when it isn't asked (calls in, calls to
 * customers, nothing picked yet). `first` picks up, `target` is who the call is for.
 */
export function pickUpChoice(industry: Industry | null, direction: Flow["direction"]): { first: AgentMode; target: AgentMode } | null {
  if (!industry || direction === "inbound") return null;
  const all = startingPeople(industry, direction);
  const first = all.find((m) => m.kind === "gatekeeper");
  const target = all.find((m) => m.kind === "decision_maker");
  return first && target ? { first, target } : null;
}

/** Who the agent may be talking to, from the answers: staff first then the owner, or the one person (the simplest). */
export function peopleFor(industry: Industry | null, direction: Flow["direction"], staffFirst: boolean | null): AgentMode[] {
  if (!industry) return [];
  return staffFirst && pickUpChoice(industry, direction) ? startingPeople(industry, direction) : simplestPeople(industry, direction);
}

/** The screens, in order, for the answers so far. */
export function builderScreens(s: { direction: Flow["direction"]; industry: Industry | null; staffFirst: boolean | null; hooked: boolean; script: boolean }): Screen[] {
  const asksPickUp = pickUpChoice(s.industry, s.direction) !== null;
  const out: Screen[] = [
    { id: "direction", group: "calls" },
    { id: "business", group: "calls" },
    ...(asksPickUp ? [{ id: "pickup", group: "calls" } as const] : []),
    { id: "goal", group: "calls" },
    ...(s.script ? [{ id: "script", group: "calls" } as const] : []),
    // What callers ask about the business (owner 2026-12-25): only for an agent that answers calls.
    ...(s.direction !== "outbound" ? [{ id: "answers", group: "calls" } as const] : []),
    ...(s.hooked && asksPickUp && s.staffFirst ? [{ id: "result", group: "approach" } as const] : []),
    ...(s.hooked ? [{ id: "offer", group: "approach" } as const] : []),
    { id: "welcome", group: "approach" },
    { id: "booking", group: "tools" },
    { id: "ending", group: "ending" },
    { id: "review", group: "review" },
  ];
  return out;
}

/** The first screen of a group (the step bar and Review's Change go there). */
export function firstOf(screens: Screen[], group: GroupId): number {
  return screens.findIndex((x) => x.group === group);
}
