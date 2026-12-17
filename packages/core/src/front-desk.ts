// The front desk: Minti's own agent for whoever picks up before the decider (owner 2026-12-17: "we don't want to give any
// detail to the staff, not a single detail… just the welcome message… its only focus is to get the owner or get the
// owner information"; the call that day, staff pressed "tell me the details or I hang up" and got the offer, a "no
// lock-in" line and the walkthrough, three times over).
//
// On a call we place to a business whose first person is staff (a gatekeeper mode, then the owner or whoever decides),
// the model talks to staff from a separate, small set of instructions (callInstructions → frontDeskInstructions): who's
// calling, the welcome as said, and one job set by Minti, whatever the agent is about: get the decider on the line, or
// their name and a good time to reach them. No offer, no knowledge, no owner-side workflow, no customer instructions:
// nothing to leak. The decider's name and best time are saved on every such call (built-in fields, below), so the
// customer never has to ask for them, and a campaign rings back at that time (end_call call_back_later).
//
// Agents without staff first (a clinic calling its own patients, any call to the business) never get it. Pure.

import type { AgentMode, DataField, Flow } from "./types";
import { currentMode, modesOf } from "./modes";

export const DECIDER_NAME = "decider_name";
export const DECIDER_TIME = "decider_best_time";
/** Staff have gone to get the decider or are putting the call through: the agent holds, quietly. */
export const DECIDER_COMING = "decider_coming";
export const FRONT_DESK_FIELDS = [DECIDER_NAME, DECIDER_TIME, DECIDER_COMING];

type ModesFlow = Partial<Pick<Flow, "modes">>;

/** Staff first, then the people it's after. Null when the agent's first person isn't staff (or there's only one). */
export function frontDeskOf(flow: ModesFlow): { staff: AgentMode; deciders: AgentMode[] } | null {
  const modes = modesOf(flow);
  if (modes.length < 2 || modes[0].kind !== "gatekeeper") return null;
  return { staff: modes[0], deciders: modes.slice(1) };
}

/** Whether this turn is at the front desk: a call we place, still with whoever picked up. */
export function atFrontDesk(flow: ModesFlow, values: Record<string, string>, direction: "inbound" | "outbound"): boolean {
  const desk = frontDeskOf(flow);
  return Boolean(desk && direction === "outbound" && currentMode(flow, values)?.id === desk.staff.id);
}

/** "the Owner or manager" / "the Owner or the Manager": who the front desk asks for, in words. */
export function deciderWords(flow: ModesFlow): string {
  const desk = frontDeskOf(flow);
  return desk ? desk.deciders.map((m) => `the ${m.name.trim().toLowerCase()}`).join(" or ") : "the person you're calling for";
}

/** The built-in fields every staff-first agent saves (listen-for, so the workflow never branches on them). */
export function frontDeskFields(flow: ModesFlow): DataField[] {
  if (!frontDeskOf(flow)) return [];
  const who = deciderWords(flow).replace(/^the /, "");
  const label = who.charAt(0).toUpperCase() + who.slice(1);
  return [
    { key: DECIDER_NAME, label: `${label}'s name`, type: "text", description: `The name of ${deciderWords(flow)}, as staff gave it.`, required: false },
    { key: DECIDER_TIME, label: `Best time to reach the ${who}`, type: "text", description: `A day or time staff gave for reaching ${deciderWords(flow)} later, in their words (not "in a few minutes": that's them coming to the phone).`, required: false },
    { key: DECIDER_COMING, label: `Staff went to get the ${who}`, type: "yesno", description: `Yes once staff go to get ${deciderWords(flow)} or put the call through.`, required: false },
  ];
}

/** note's result for DECIDER_COMING when the reply said nothing (Haiku 4.5 notes it silently): the hold line, nothing more. */
export const HOLD_RESULT = "Saved. Say in a few words that you'll hold, and nothing else.";

/** Where the front desk is, from what's been noted: the line under "Right now". */
export function frontDeskNow(flow: ModesFlow, values: Record<string, string>): string {
  const who = deciderWords(flow);
  const name = (values[DECIDER_NAME] ?? "").trim();
  const time = (values[DECIDER_TIME] ?? "").trim();
  if (values[DECIDER_COMING] === "Yes" && !name && !time) {
    return `They've gone to get ${who}, or are putting you through. You're holding: say nothing until someone speaks. If the person who picked up comes back to say ${who} can't come, ask for their name and a good time to reach them.`;
  }
  if (name && time) return `You have ${name} and a time (${time}). Thank them, say you'll call back then, and call end_call with outcome call_back_later and that time.`;
  if (name) return `You have their name (${name}). Ask when's a good time to reach them.`;
  if (time) return `You have a time (${time}). Ask the name of ${who}, unless they've said it.`;
  return `Get ${who} on the line. If they aren't there or can't come, ask their name, then a good time to reach them.`;
}
