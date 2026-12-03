// Checks on an agent beyond "will it run" (flowIssues): the mistakes that make a first call go badly
// (owner 2026-12-03, from the Eftpos review: "Hi, is that? I'm Sam", a 35-second pitch, "you're booked" with no
// booking). `block` keeps it from going live; `suggest` is advice the owner may ignore (the welcome's AI and
// recording wording is advice, never a rule: owner 2026-12-03). Checks of what the OWNER WROTE, not of calls.

import type { Flow, Step } from "./types";

export interface AdviceItem {
  level: "block" | "suggest";
  message: string;
  stepId?: string;
}

type Lines = Pick<Flow, "greeting" | "steps" | "prompt"> & Partial<Pick<Flow, "facts" | "agent">>;

/** Every line the agent says word for word, with its step (the welcome has none). */
function spokenLines(flow: Pick<Flow, "greeting" | "steps">): { text: string; stepId?: string; kind: string }[] {
  const out: { text: string; stepId?: string; kind: string }[] = [{ text: flow.greeting, kind: "welcome" }];
  const walk = (steps: Step[]) =>
    steps.forEach((s) => {
      if (s.kind === "say" || s.kind === "end") out.push({ text: s.text, stepId: s.id, kind: s.kind });
      if (s.kind === "ask") out.push({ text: s.question, stepId: s.id, kind: s.kind });
      if (s.kind === "branch") {
        walk(s.yes);
        walk(s.no);
      }
    });
  walk(flow.steps);
  return out;
}

/** The {variables} in a text, without fallbacks: "{first_name|there}" counts as having one. */
function variables(text: string): { key: string; fallback: boolean }[] {
  return [...text.matchAll(/\{\s*([a-z][a-z0-9_]*)\s*(\|[^}]*)?\}/gi)].map((m) => ({ key: m[1].toLowerCase(), fallback: m[2] !== undefined }));
}

/** Fact keys the agent's lines or instructions use. */
export function factKeysUsed(flow: Lines, alsoIn: string[] = []): Set<string> {
  const keys = new Set((flow.facts ?? []).map((f) => f.key));
  const used = new Set<string>();
  for (const t of [flow.prompt, ...spokenLines(flow).map((l) => l.text), ...alsoIn]) for (const v of variables(t)) if (keys.has(v.key)) used.add(v.key);
  return used;
}

// A line that promises what a call can't do yet (2026-12-03: a built agent asked "Is it OK if we text you a
// confirmation?"). Emails are only caught as a promise to send one: asking for an email for a booking is fine.
const CANT_DO: { what: string; test: RegExp }[] = [
  { what: "send a text", test: /\b(?:text|sms)\s+(?:you|it|that|them|me|us)\b|\b(?:send|sent|get|receive)\b[^.?!]{0,40}\b(?:text|sms)\b|\b(?:text|sms)\s+(?:message|confirmation|reminder|link)s?\b/i },
  { what: "put the caller through to a person", test: /\bput (?:you|them) through\b|\btransfer(?:ring)? (?:you|the call|them)\b|\bconnect(?:ing)? you (?:to|with|now)\b|\bget you (?:straight )?through\b/i },
  { what: "send an email", test: /\b(?:i|we)(?:'ll| will| can)\s+(?:\w+\s+){0,2}email\b|\bemail(?:ed)? (?:it|that|this) to you\b|\bhave (?:it|that) emailed\b/i },
];

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
// About 2.6 spoken words a second: 60 words is a little over 20 seconds without a pause.
const LONG_LINE_WORDS = 60;
const CLAIMS_BOOKED = /\b(you'?re|you are|you'?ve been|we'?ve|i'?ve|it'?s|that'?s|all)\s+(now\s+)?(booked|scheduled|confirmed)\b|\bbooking (is )?confirmed\b/i;

function hasBookStep(steps: Step[], connected: Set<string>): { any: boolean; live: boolean } {
  let any = false;
  let live = false;
  const walk = (list: Step[]) =>
    list.forEach((s) => {
      if (s.kind === "action" && s.action === "book") {
        any = true;
        if (s.integration && connected.has(s.integration)) live = true;
      }
      if (s.kind === "branch") {
        walk(s.yes);
        walk(s.no);
      }
    });
  walk(steps);
  return { any, live };
}

/**
 * What to fix or consider before (and after) going live. `contactFields`: the contact's own variables
 * (first_name, name… and the workspace's fields), which are empty when a contact doesn't have them.
 */
export function agentAdvice(flow: Lines, ctx: { connected: string[]; contactFields: string[] }): AdviceItem[] {
  const out: AdviceItem[] = [];
  const lines = spokenLines(flow);

  // A fact the agent says, left blank: it would say nothing there. The one blocker.
  const used = factKeysUsed(flow);
  for (const f of flow.facts ?? []) if (used.has(f.key) && !f.value.trim()) out.push({ level: "block", message: `Fill in ${f.label}: the agent says it on calls (Config → Business facts).` });

  // A contact's detail with no fallback: "Hi, is that {first_name}?" reads "Hi, is that ?" for a contact without one.
  const contact = new Set(["first_name", "last_name", "name", "email", ...ctx.contactFields.map((k) => k.toLowerCase())]);
  for (const l of lines) {
    const bare = variables(l.text).filter((v) => contact.has(v.key) && !v.fallback);
    if (bare.length) {
      const key = bare[0].key;
      out.push({ level: "suggest", stepId: l.stepId, message: `${l.kind === "welcome" ? "The welcome" : "A line"} uses {${key}} with nothing to say when a contact has no ${key.replace(/_/g, " ")}. Give it a fallback, like {${key}|there}, or word it so it still makes sense.` });
    }
  }

  // Long lines: callers drift off or talk over them.
  for (const l of lines) if (words(l.text) > LONG_LINE_WORDS) out.push({ level: "suggest", stepId: l.stepId, message: `${l.kind === "welcome" ? "The welcome" : "A line"} runs about ${Math.round(words(l.text) / 2.6)} seconds. Split it, or leave a question for them halfway.` });

  // "You're booked" with no booking that can really happen.
  const book = hasBookStep(flow.steps, new Set(ctx.connected));
  for (const l of lines)
    if ((l.kind === "end" || l.kind === "say") && CLAIMS_BOOKED.test(l.text) && !book.live)
      out.push({ level: "suggest", stepId: l.stepId, message: book.any ? "This line says they're booked, but the calendar its booking step uses isn't connected: nothing would really be booked. Connect it, or change the line." : "This line says they're booked, but there's no booking step: nothing would really be booked. Add a Book step on a connected calendar, or say the team will confirm." });

  // A promise of something a call can't do yet.
  for (const l of lines) {
    const hit = CANT_DO.find((c) => c.test.test(l.text));
    if (hit) out.push({ level: "suggest", stepId: l.stepId, message: `${l.kind === "welcome" ? "The welcome" : "A line"} offers to ${hit.what} ("${l.text.trim().slice(0, 70)}${l.text.trim().length > 70 ? "…" : ""}"), which a call can't do yet. Take the offer out, or say the team will follow up.` });
  }

  // The welcome's AI and recording wording: advice only (owner 2026-12-03).
  const welcome = flow.greeting;
  if (welcome.trim()) {
    const ai = /\b(ai|a\.i\.|artificial|virtual assistant|automated)\b/i.test(welcome);
    const rec = /\brecord/i.test(welcome);
    if (!ai || !rec) out.push({ level: "suggest", message: `The welcome doesn't say ${!ai && !rec ? "it's an AI or that the call is recorded" : !ai ? "it's an AI" : "the call is recorded"}. Many places expect both; add them if you want.` });
  }
  return out;
}
