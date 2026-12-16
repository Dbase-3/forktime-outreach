// Modes: who an agent may be talking to (owner 2026-12-12, "one agent or three?" → one agent with modes, switched in
// code like Forktime's base + intent blocks). A prospecting call is picked up by staff (the gatekeeper), who may put
// the owner on; an answering agent may get a customer or a supplier.
//
// How it works, without a second workflow engine: who it's talking to is an answer like any other, MODE_FIELD
// ("talking_to"), whose value is a mode's name. It starts as the first mode's name; the model notes the new one the
// moment it learns who it's talking to ("I'm the owner"), and the workflow (which walks from the top with the answers
// every turn) branches on it like any Decide step. Every mode's goal sits in the cached part of the instructions; only
// the "You're talking to" line changes. Pure.

import type { AgentMode, DataField, Flow, ModeKind } from "./types";

export const MODE_FIELD = "talking_to";

/**
 * Added to note's result when MODE_FIELD changes (call.js and practice `note`). The other side's lines often open with
 * "Hi, it's {agent} from {business}." for someone just put on the line; the owner who picked up and said "speaking"
 * heard that twice (owner's test calls 2026-12-15). In the cached section this barely moved it (replays 1/12 → 9/18,
 * and "Uh, speaking" was then noted as staff fetching someone); next to the lines themselves, 36/36, the intro kept
 * after a hold 12/12.
 */
export const SWITCH_NOTE = `If this is the person who picked up, telling you it's them ("speaking", "that's me"), they heard your welcome: say those lines without a hello or who you are. Someone who has just come on the line gets them all.`;

export const MODE_KINDS: Record<ModeKind, { label: string; name: string; recognise: string; goal: string }> = {
  gatekeeper: {
    label: "Staff who answer",
    name: "Staff",
    recognise: "Whoever picks up, until they say they're the owner or the person who decides.",
    goal: "Find out if the owner (or whoever decides) is there. If they are, ask to speak with them. If not, ask when is a good time to reach them and their name. Don't pitch to staff, but if they ask what it's about, tell them plainly in a sentence.",
  },
  decision_maker: {
    label: "Owner or decision maker",
    name: "Owner",
    recognise: "They say they're the owner, the manager, or the person who decides.",
    goal: "Explain why you're calling in a sentence, then follow the workflow.",
  },
  customer: {
    label: "Customer",
    name: "Customer",
    recognise: "Someone calling about their own booking, order or question.",
    goal: "Help them with what they need, following the workflow.",
  },
  custom: {
    label: "Someone else",
    name: "",
    recognise: "Anyone who isn't one of the others: a supplier, a sales call, a wrong number.",
    goal: "Take their name and what it's about for the team, and end politely.",
  },
};

/** A new mode of a kind, with its suggested wording. */
export function newMode(kind: ModeKind, name?: string): AgentMode {
  const k = MODE_KINDS[kind];
  return { id: `mode_${Math.random().toString(36).slice(2, 10)}`, kind, name: name ?? k.name, recognise: k.recognise, goal: k.goal };
}

/** Everyone the agent may talk to, as the owner set them (one is fine: every call is with that person). */
export function peopleOf(flow: Partial<Pick<Flow, "modes">>): AgentMode[] {
  return (flow.modes ?? []).filter((m) => m.name.trim());
}

/** The agent's modes when it switches between two or more (one person is no switching at all). */
export function modesOf(flow: Partial<Pick<Flow, "modes">>): AgentMode[] {
  const list = peopleOf(flow);
  return list.length >= 2 ? list : [];
}

/** The listen-for field the model notes who it's talking to in. Null without modes. */
export function modeField(flow: Partial<Pick<Flow, "modes">>): DataField | null {
  const modes = modesOf(flow);
  if (!modes.length) return null;
  return {
    key: MODE_FIELD,
    label: "Talking to",
    type: "choice",
    description: "Who you're talking to (see Who you may be talking to).",
    required: false,
    choices: modes.map((m) => m.name.trim()),
  };
}

/** The values a call starts with: who it assumes it's talking to until it knows. Values already there win. */
export function startingValues(flow: Partial<Pick<Flow, "modes">>, values: Record<string, string>): Record<string, string> {
  const modes = modesOf(flow);
  if (!modes.length || (values[MODE_FIELD] ?? "").trim()) return values;
  return { ...values, [MODE_FIELD]: modes[0].name.trim() };
}

/** The mode the call is in now (the first until the model notes another). */
export function currentMode(flow: Partial<Pick<Flow, "modes">>, values: Record<string, string>): AgentMode | null {
  const modes = modesOf(flow);
  if (!modes.length) return null;
  const said = (values[MODE_FIELD] ?? "").trim().toLowerCase();
  return modes.find((m) => m.name.trim().toLowerCase() === said) ?? modes[0];
}

/** How a switch happens when the model decides (calls to us, or without Jev). */
const SWITCH_BY_MODEL = `- The moment you learn you're talking to someone else (they say who they are, or someone new comes on the line), note ${MODE_FIELD} with their name from this list. The workflow changes with it, so that reply is the note alone, with no words: its result gives you what to say to them. Asked for someone, "that's me" or "speaking" means they ARE that person: note ${MODE_FIELD}, not an answer to the question. Once they've gone to get someone ("hang on, I'll grab her"), the next new voice is that person, even a plain "hi": your whole reply is the note of ${MODE_FIELD} as them, with no words (not even a hello), whatever "Right now" says; its result gives your words to them. Don't ask who they are. If they're put through to someone, the new person hasn't heard you yet: once the note's result is back, introduce yourself again in a sentence, unless its lines already do.`;

/** When Jev decides who's on the line (`who-on-line.ts`): the model never notes it; the instructions say when it changed. */
const SWITCH_BY_JEV = `- Who you're talking to is worked out for you from what they say, and "This call" shows it: never note ${MODE_FIELD}. Once they've gone to get someone, wait for that person; when they come on, your instructions say so.`;

/** The part of the call instructions about modes (the same all call: cached). "" without anyone set. */
export function modesSection(flow: Partial<Pick<Flow, "modes">>, whoByJev = false): string {
  const people = peopleOf(flow);
  if (people.length === 1) {
    // Owner 2026-12-12: "we call the owners directly, there's no staff". One person, no switching.
    const p = people[0];
    return `# Who you're talking to
Your calls are with: ${p.name.trim()}${p.recognise.trim() ? ` (${p.recognise.trim()})` : ""}.
What to do: ${p.goal.trim() || "follow the workflow"}`;
  }
  const modes = modesOf(flow);
  if (!modes.length) return "";
  return `# Who you may be talking to
Each kind of person has their own goal. "This call" says who you're talking to now; until you know, it's ${modes[0].name.trim()}.
${modes.map((m) => `## ${m.name.trim()}\nHow to tell: ${m.recognise.trim() || "they say so"}\nWhat to do: ${m.goal.trim() || "follow the workflow"}`).join("\n")}
${whoByJev ? SWITCH_BY_JEV : SWITCH_BY_MODEL}
- Asked what it's about, or pressed to just tell them ("what are you selling?", "tell me the offer"), anyone gets a plain answer in a sentence or two of what you're offering, from what you know: never refuse, never "I'd rather explain it to the owner". Then go back to what you were doing (asking for the person, or when they're free).
- Never guess: a voice that sounds senior is still ${modes[0].name.trim()} until they say otherwise.`;
}

/** "You're talking to: Owner" for This call. "" without modes. */
export function modeNow(flow: Partial<Pick<Flow, "modes">>, values: Record<string, string>): string {
  const m = currentMode(flow, values);
  return m ? `You're talking to: ${m.name.trim()}` : "";
}

/** What keeps the modes from working, as things the owner fixes (they keep the agent from going live). */
export function modeIssues(flow: Partial<Pick<Flow, "modes">>): string[] {
  const list = flow.modes ?? [];
  if (!list.length) return [];
  const out: string[] = [];
  const names = new Set<string>();
  for (const m of list) {
    const name = m.name.trim();
    if (!name) out.push("Name every kind of person the agent may talk to: Config → Who it talks to.");
    else if (names.has(name.toLowerCase())) out.push(`Two kinds of person are called "${name}": give each its own name.`);
    names.add(name.toLowerCase());
    if (name && !m.recognise.trim() && list.length > 1) out.push(`Say how the agent tells it's talking to ${name}.`);
    if (name && !m.goal.trim()) out.push(`Say what the agent does with ${name}.`);
  }
  return out;
}
