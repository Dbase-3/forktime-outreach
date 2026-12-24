// The message left on a voicemail when the campaign has no words of its own. It's written by a request of its own, not
// by the call: asked mid-call, the "leave a message" instruction sat under the whole call script, whose "say the next
// line now" won. Of the messages left on the Walletly campaigns (2026-12-21 and 23) nearly all asked the machine "Have
// you got 30 seconds?", one opened "I'm ready to start the call with Bill", one read a tool call aloud. Pure.

import { speakLine } from "./call-instructions";
import { frontDeskOf } from "./front-desk";
import { stripSpeechTags } from "./speech-tags";
import type { Flow, Step } from "./types";
import { fill } from "./variables";

export interface VoicemailSetup {
  flow: Pick<Flow, "steps" | "greeting" | "agent"> & Partial<Pick<Flow, "description" | "modes">>;
  business: string;
  values: Record<string, string>;
  /** The welcome, filled in. */
  greeting: string;
}

/** Longer than this isn't a voicemail message (about 35 seconds). */
const MAX_WORDS = 90;

/** The lines that say why we're calling: the first Say lines, in the order they come. */
function reasonLines(steps: Step[], max = 3): string[] {
  const out: string[] = [];
  const walk = (list: Step[]) => {
    for (const s of list) {
      if (out.length >= max) return;
      if (s.kind === "say") out.push(s.text);
      if (s.kind === "branch") {
        walk(s.yes); // the way a call goes when it goes well: a "no" line isn't why we rang
      }
    }
  };
  walk(steps);
  return out;
}

export function voicemailPrompt(cfg: VoicemailSetup): string {
  // A list with no names holds the number there ("Hi +61404…", 2026-12-21): greeted without one.
  const name = cfg.values.first_name?.trim() ?? "";
  const who = /\p{L}/u.test(name) && !/\d/.test(name) ? name : "";
  const clean = (t: string) => stripSpeechTags(fill(t, cfg.values)).trim();
  // Staff hear the welcome and nothing else (owner 2026-12-17), and on a business's voicemail it's staff who listen.
  const lines = frontDeskOf(cfg.flow) ? [] : reasonLines(cfg.flow.steps).map(clean).filter(Boolean);
  return `Write the message ${cfg.flow.agent.name} leaves on someone's voicemail. ${cfg.flow.agent.name} is the AI assistant for ${cfg.business} and rang ${who || "them"}, but a recording answered. It will be read aloud exactly as you write it.

What ${cfg.flow.agent.name} would have said if they had picked up:
- ${clean(cfg.greeting)}${lines.map((l) => `\n- ${l}`).join("")}

The message, in two or three short sentences:
- ${who ? `Greets ${who} by name` : "Greets them without a name"}, says it's ${cfg.flow.agent.name}, an AI assistant from ${cfg.business}.
- Says why ${cfg.flow.agent.name} rang, plainly, so it makes sense on its own. Only what's above: add no fact, price or promise. When nothing above says why, leave the reason out.
- Says ${cfg.flow.agent.name} will try them again another time.

Nobody is there to answer: ask nothing, not even whether they have a minute. No phone number, and don't ask them to call back. No brackets, symbols or notes.
${speakLine(cfg.flow.agent.language)}

Reply with the message only.`;
}

/** The message as it can be said, or null when it isn't one (the call then hangs up without a message). */
export function voicemailWords(reply: string): string | null {
  const text = reply.trim().replace(/^["“]([\s\S]*)["”]$/, "$1").trim();
  if (!text || /[<>{}[\]]/.test(text) || text.split(/\s+/).length > MAX_WORDS) return null;
  return text;
}
