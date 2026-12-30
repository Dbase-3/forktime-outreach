// Checks on an agent beyond "will it run" (flowIssues): the mistakes that make a first call go badly
// (owner 2026-12-03, from the Eftpos review: "Hi, is that? I'm Sam", a 35-second pitch, "you're booked" with no
// booking). `block` keeps it from going live; `suggest` is advice the owner may ignore (the welcome's AI and
// recording wording is advice, never a rule: owner 2026-12-03). Checks of what the OWNER WROTE, not of calls.

import { MODE_FIELD, modesOf } from "./modes";
import { emailAsks } from "./agent-data";
import { MESSAGE_SENT, booksOnCalendar, confirmsBookingsByText } from "./caller-messages";
import type { Flow, Step } from "./types";

export interface AdviceItem {
  level: "block" | "suggest";
  message: string;
  stepId?: string;
  /** A one-click fix the editor offers: "booking_text" adds the written confirmation text (`bookingText`). */
  fix?: "booking_text";
}

type Lines = Pick<Flow, "greeting" | "steps" | "prompt"> & Partial<Pick<Flow, "facts" | "agent" | "transfers" | "messages" | "direction" | "dataFields">>;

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

/**
 * Decisions that check a field no Ask step saves (it is only "listened for"): the answer usually comes as the reply
 * to the welcome's own question, which nothing ties to that field, so the decision never fires (owner's test call
 * 2026-12-03: the flow branched on person_reached, the model saved "role", and the gatekeeper branch was dead).
 */
export function unaskedDecisions(flow: Pick<Flow, "steps"> & Partial<Pick<Flow, "modes">>, known: string[] = []): string[] {
  // Who it's talking to (modes) is noted by the model the moment it knows, and starts as the first mode: never unasked.
  const asked = new Set<string>(["booked", "booked_time", MESSAGE_SENT, ...(modesOf(flow).length ? [MODE_FIELD] : []), ...known]);
  const decided = new Set<string>();
  const walk = (steps: Step[]) =>
    steps.forEach((s) => {
      if (s.kind === "ask" && s.field) asked.add(s.field);
      if (s.kind === "branch") {
        if (s.condition?.field) decided.add(s.condition.field);
        walk(s.yes);
        walk(s.no);
      }
    });
  walk(flow.steps);
  return [...decided].filter((f) => !asked.has(f));
}

// A line that promises what a call can't do yet (2026-12-03: a built agent asked "Is it OK if we text you a
// confirmation?"). Emails are only caught as a promise to send one: asking for an email for a booking is fine.
const CANT_DO: { what: string; test: RegExp; can?: (f: Lines) => boolean }[] = [
  { what: "send a text", can: (f) => (f.messages ?? []).some((m) => m.channel === "text"), test: /\b(?:text|sms)\s+(?:you|it|that|them|me|us)\b|\b(?:send|sent|get|receive)\b[^.?!]{0,40}\b(?:text|sms)\b|\b(?:text|sms)\s+(?:message|confirmation|reminder|link)s?\b/i },
  { what: "put the caller through to a person", can: (f) => Boolean(f.transfers?.length), test: /\bput (?:you|them) through\b|\btransfer(?:ring)? (?:you|the call|them)\b|\bconnect(?:ing)? you (?:to|with|now)\b|\bget you (?:straight )?through\b/i },
  { what: "send an email", can: (f) => (f.messages ?? []).some((m) => m.channel === "email"), test: /\b(?:i|we)(?:'ll| will| can)\s+(?:\w+\s+){0,2}email\b|\bemail(?:ed)? (?:it|that|this) to you\b|\bhave (?:it|that) emailed\b/i },
];

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
// About 2.6 spoken words a second: 60 words is a little over 20 seconds without a pause.
const LONG_LINE_WORDS = 60;
// Say, Say, Ask in a row is heard as one turn: over about 30 seconds the person has stopped listening.
const LONG_RUN_WORDS = 75;

/** Runs of lines said in one go: consecutive Say steps and the Ask (or End) that follows them. */
function spokenRuns(steps: Step[]): { text: string; stepId: string }[][] {
  const runs: { text: string; stepId: string }[][] = [];
  const walk = (list: Step[]) => {
    let run: { text: string; stepId: string }[] = [];
    const close = () => {
      if (run.length) runs.push(run);
      run = [];
    };
    for (const s of list) {
      if (s.kind === "say") run.push({ text: s.text, stepId: s.id });
      else if (s.kind === "ask" || s.kind === "end") {
        run.push({ text: s.kind === "ask" ? s.question : s.text, stepId: s.id });
        close();
      } else {
        close();
        if (s.kind === "branch") {
          walk(s.yes);
          walk(s.no);
        }
      }
    }
    close();
  };
  walk(steps);
  return runs;
}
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
export function agentAdvice(flow: Lines, ctx: { connected: string[]; contactFields: string[]; /** false: texts can't go from this account yet. */ texts?: boolean }): AdviceItem[] {
  const out: AdviceItem[] = [];
  const lines = spokenLines(flow);

  // A fact the agent says, left blank: it would say nothing there. The one blocker.
  const used = factKeysUsed(flow);
  for (const f of flow.facts ?? []) if (used.has(f.key) && !f.value.trim()) out.push({ level: "block", message: `Fill in ${f.label}: the agent says it on calls (Setup → Business facts).` });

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

  // Bookings nothing confirms by text (owner 2026-12-16: calls never ask for an email, so someone with no email on file
  // gets no details; owners forget to set the text up).
  if (booksOnCalendar(flow) && !confirmsBookingsByText(flow))
    out.push({
      level: "suggest",
      fix: "booking_text",
      message:
        ctx.texts === false
          ? "No text confirms a booking. Texts aren't switched on for your account yet, so for now people with no email on file get no details. Add the confirmation text so it's ready."
          : "No text confirms a booking, so people with no email on file get no details. Add a confirmation text (it's written for you).",
    });

  // An email question: calls leave it out (owner 2026-12-16: "taking an email over the phone call is next to impossible").
  for (const s of emailAsks({ steps: flow.steps, dataFields: flow.dataFields ?? [] })) out.push({ level: "suggest", stepId: s.id, message: "Calls skip this question: an email can't be taken reliably over the phone. Bookings go out on the number they're on, and any email you already have for them." });

  // Lines said one after another with no question between: together they are one long speech.
  for (const run of spokenRuns(flow.steps)) {
    const total = run.reduce((n, s) => n + words(s.text), 0);
    if (run.length > 1 && total > LONG_RUN_WORDS && !run.some((s) => words(s.text) > LONG_LINE_WORDS))
      out.push({ level: "suggest", stepId: run[0].stepId, message: `${run.length} lines are said one after another with no pause for the person (about ${Math.round(total / 2.6)} seconds: "${run[0].text.trim().slice(0, 50)}…"). Shorten them, or put a question between so they can answer.` });
  }

  // "You're booked" with no booking that can really happen.
  const book = hasBookStep(flow.steps, new Set(ctx.connected));
  for (const l of lines)
    if ((l.kind === "end" || l.kind === "say") && CLAIMS_BOOKED.test(l.text) && !book.live)
      out.push({ level: "suggest", stepId: l.stepId, message: book.any ? "This line says they're booked, but the calendar its booking step uses isn't connected: nothing would really be booked. Connect it, or change the line." : "This line says they're booked, but there's no booking step: nothing would really be booked. Add a Book step on a connected calendar, or say the team will confirm." });

  // A promise of something a call can't do yet.
  for (const l of lines) {
    // An agent with people to put through or messages to send can offer those (owner 2026-12-11).
    const hit = CANT_DO.find((c) => !c.can?.(flow) && c.test.test(l.text));
    if (hit) out.push({ level: "suggest", stepId: l.stepId, message: `${l.kind === "welcome" ? "The welcome" : "A line"} offers to ${hit.what} ("${l.text.trim().slice(0, 70)}${l.text.trim().length > 70 ? "…" : ""}"), which a call can't do yet. Take the offer out, or offer to call them back instead.` });
  }

  // The welcome's AI and recording wording: advice only (owner 2026-12-03). On calls it makes, saying it's an AI in
  // the closing lines counts (owner 2026-12-15, CEO's framework: said before the call ends, not in the opening).
  const welcome = flow.greeting;
  if (welcome.trim()) {
    const saysAi = (t: string) => /\b(ai|a\.i\.|artificial|virtual assistant|automated)\b/i.test(t);
    const ends = lines.filter((l) => l.kind === "end").map((l) => l.text);
    const ai = saysAi(welcome) || (flow.direction !== "inbound" && ends.length > 0 && ends.every(saysAi));
    const rec = /\brecord/i.test(welcome);
    if (!ai || !rec) out.push({ level: "suggest", message: `The welcome doesn't say ${!ai && !rec ? "it's an AI or that the call is recorded" : !ai ? "it's an AI" : "the call is recorded"}. Many places expect both; add them if you want.` });
  }
  return out;
}
