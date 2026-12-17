// Who is on the line, read by Jev (owner 2026-12-16: "we're heavily using Jev in Forktime for decisions and
// classifications… use it here to smooth the transition from the gatekeeper to the main agent").
//
// On a call we place to a business with two or more people set (staff first, then the owner), the call model used to
// decide for itself when it was talking to someone else, by noting `talking_to`, while also talking. Every rewording of
// that rule traded one case for another (CLAUDE.md, "Modes"): "You've got her" was taken as a Yes to "Can I speak to the
// owner?" and got "I'll hold"; the owner who picked up heard "Hi, it's Sara from Fork Time" a second time. Jev (TypeSafe
// System One, Forktime's classifier) answers "who is saying this now?" as one calibrated choice: on 106 labelled moments
// (the CEO's and owner's calls, replays, new ones) it was right 105 times, the miss at 0.50; about 0.45 s a read.
//
// So the code switches, from Jev's answer, and tells the next reply whether this person has already heard who's calling.
// The model only talks: it never notes `talking_to` on these calls. Pure: the agent does the HTTP.

import type { AgentMode, Flow } from "./types";
import { currentMode, modesOf } from "./modes";

/**
 * Jev's answer below this probability changes nothing (the call stays as it is and Jev reads the next turn). Measured:
 * every wrong pick on the labelled moments was at 0.50 or under, and right picks sat as low as 0.51 ("Uh, sure. Go ahead.
 * I'm on.") and 0.55 (a plain "Hello?" after a hold): 0.7 lost those.
 */
export const WHO_MIN = 0.5;

export const WHO_FIRST = "first";
export const WHO_GO_AHEAD = "go_ahead";

type ModesFlow = Partial<Pick<Flow, "modes">>;

/** Whether Jev decides who's on the line on this call: calls we place, with two or more people set. */
export function whoByJev(flow: ModesFlow, direction: "inbound" | "outbound"): boolean {
  return direction === "outbound" && modesOf(flow).length >= 2;
}

const names = (modes: AgentMode[]) => modes.map((m) => `"${m.name.trim()}"`).join(" or ");

/**
 * The question for Jev while the call is still with the first person (whoever picked up). Null once the call has moved on
 * to someone else, or without two people: nothing to decide then. The wording for one other person is what was measured.
 */
export function whoQuestion(flow: ModesFlow, values: Record<string, string>): { instructions: string; criteria: Record<string, string> } | null {
  const modes = modesOf(flow);
  if (modes.length < 2 || currentMode(flow, values)?.id !== modes[0].id) return null;
  const others = modes.slice(1);
  const first = modes[0].name.trim();
  const them = names(others);
  const criteria: Record<string, string> = {
    [WHO_FIRST]: `Still the person who picked up, and they have not said they are ${them}: they answer, ask something, go to get someone, put the call through, say that person isn't available, pass on a message, offer to take it in that person's place or speak for them without being one themselves, or ask to be called back.`,
  };
  others.forEach((m, i) => {
    const name = m.name.trim();
    const tell = m.recognise.trim() ? ` (How to tell: ${m.recognise.trim()})` : "";
    criteria[`same_${i}`] = `Still the person who picked up (nobody was fetched), and they have now said they are ${name} themselves, in any words ("speaking", "that's me", "you've got her", "${name.toLowerCase()} here").${tell}`;
    criteria[`new_${i}`] =
      `Someone new has come to the phone after the assistant waited or was put through: the last line is the fetched person greeting or introducing themselves, not the ${first.toLowerCase()} member coming back with a message.` +
      (others.length > 1 ? ` And they are ${name}.${tell}` : "");
  });
  criteria[WHO_GO_AHEAD] = "Still the person who picked up, and they only tell the assistant to go ahead or that they're listening, without saying who they are.";
  return {
    instructions: `An AI assistant phoned a business and asked to speak to ${them}. Whoever picks up may be ${first.toLowerCase()}. Read the conversation. Who is saying the caller's LAST line, and what have they told the assistant?`,
    criteria,
  };
}

/** The conversation as Jev reads it: the last lines, oldest first, with the words just said at the end. */
export function whoConversation(lines: { who: string; text: string }[], justSaid: string): string {
  const all = [...lines.filter((l) => l.who === "agent" || l.who === "caller"), { who: "caller", text: justSaid }].filter((l) => l.text.trim());
  return all
    .slice(-14)
    .map((l) => `${l.who === "agent" ? "Assistant" : "Caller"}: ${l.text.replace(/\s+/g, " ").trim()}`)
    .join("\n");
}

export type WhoRead = { kind: "same" | "new"; mode: string } | { kind: "go_ahead" } | null;

/** Jev's answer → what to do. Null = nothing (still the first person, unsure, or an answer that doesn't read). */
export function whoOf(flow: ModesFlow, answer: { choice?: string; probabilities?: Record<string, number> } | null | undefined, min = WHO_MIN): WhoRead {
  if (!answer || typeof answer.choice !== "string") return null;
  const probs = answer.probabilities ?? {};
  const p = Number(probs[answer.choice]);
  if (!Number.isFinite(p)) return null;
  if (p < min) {
    // Torn between "they said it's them" and "they only said go ahead" ("Yeah, I'm on the line. Go ahead." 0.54 / 0.46):
    // either way it may be them, so ask.
    const maybeThem = Object.entries(probs).reduce((sum, [k, v]) => (k === WHO_GO_AHEAD || k.startsWith("same_") ? sum + (Number(v) || 0) : sum), 0);
    return maybeThem >= 0.7 ? { kind: "go_ahead" } : null;
  }
  if (answer.choice === WHO_GO_AHEAD) return { kind: "go_ahead" };
  const m = /^(same|new)_(\d+)$/.exec(answer.choice);
  const other = m ? modesOf(flow).slice(1)[Number(m[2])] : null;
  return m && other ? { kind: m[1] as "same" | "new", mode: other.name.trim() } : null;
}

/**
 * What the next reply is told, at the end of the instructions (it goes when the agent has spoken). Next to the line it
 * changes: the other side's first line often opens "Hi there, it's Sara from Fork Time" for someone just put on, and the
 * owner who picked up and said "I am the owner" heard it twice (owner's test call 2026-12-16).
 */
export function whoHandover(read: WhoRead, flow: ModesFlow): string {
  if (!read) return "";
  if (read.kind === "go_ahead") {
    return `They said to go ahead but not who they are, and they may be the person you asked for: ask in a few words whether they themselves are ${names(modesOf(flow).slice(1))}, and note nothing yet: wait for their answer.`;
  }
  if (read.kind === "same") {
    return `They've just told you they're ${read.mode}. They're the person who picked up and have already heard who you are: no hello and don't say who you are again. React to what they said, then ask the question under Right now, leaving out its greeting and who you are.`;
  }
  return `${read.mode} has just come to the phone and hasn't heard you yet: greet them, say your name and who you're calling from, then ask the question under Right now.`;
}
