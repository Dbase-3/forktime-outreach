// What an agent hands over at the end of a call: one structured record. Each
// Ask step's answer, plus the extra fields it listens for, each with a type;
// required fields can come back missing (and are flagged), the rest fall back
// to their default. Pure.

import { MODE_FIELD, modeField } from "./modes";
import { FRONT_DESK_FIELDS, frontDeskFields } from "./front-desk";
import { allSteps, removeStep } from "./flow-tree";
import type { AnswerType, DataField, FieldType, Flow, Step } from "./types";

export interface SchemaField {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  fallback?: string;
  description: string;
  from: "step" | "listen"; // asked by a step, or picked up from the conversation
  stepId?: string;
}

const ANSWER_TO_FIELD: Record<AnswerType, FieldType> = { text: "text", yesno: "yesno", number: "number", date: "date", choice: "choice" };

/** Every field the agent collects, Ask steps first (in the order they appear), each key once. */
export function dataSchema(flow: Pick<Flow, "steps" | "dataFields" | "askRequired"> & Partial<Pick<Flow, "modes">>): SchemaField[] {
  const seen = new Set<string>();
  const fromSteps: SchemaField[] = [];
  for (const step of allSteps(flow.steps)) {
    if (step.kind !== "ask" || !step.field || seen.has(step.field)) continue;
    seen.add(step.field);
    fromSteps.push({
      key: step.field,
      label: step.field.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
      type: ANSWER_TO_FIELD[step.answerType],
      required: flow.askRequired[step.field] ?? true,
      description: step.question,
      from: "step",
      stepId: step.id,
    });
  }
  // Who it's talking to (modes): noted by the model like any listen-for field, branched on by the workflow.
  const mode = modeField(flow);
  // Staff first: Minti saves the decider's name and best time on every call (front-desk.ts), whatever the agent asks.
  const listen = [...flow.dataFields.filter((f) => f.key && f.key !== MODE_FIELD && !FRONT_DESK_FIELDS.includes(f.key)), ...(mode ? [mode] : []), ...frontDeskFields(flow)];
  const extra = listen.filter((f) => !seen.has(f.key)).map((f: DataField) => ({ ...f, from: "listen" as const }));
  return [...fromSteps, ...extra];
}

/**
 * Each field's list of allowed answers: data fields, Ask steps (nested ones too) and who it's talking to (modes).
 * `note` checks a choice answer against it; without the talking_to list a name like "Raj, owner" was saved as typed
 * and the workflow never moved to the owner's side (bench, 2026-12-15). One owner: practice and real calls use it.
 */
export function choiceLists(flow: Pick<Flow, "steps" | "dataFields"> & Partial<Pick<Flow, "modes">>): Record<string, string[]> {
  const lists: Record<string, string[]> = {};
  for (const f of flow.dataFields) if (f.choices?.length) lists[f.key] = f.choices;
  for (const s of allSteps(flow.steps)) if (s.kind === "ask" && s.choices?.length) lists[s.field] = s.choices;
  const mode = modeField(flow);
  if (mode?.choices?.length) lists[MODE_FIELD] = mode.choices;
  return lists;
}

export interface StructuredResult {
  data: Record<string, string | null>;
  missingRequired: string[]; // labels
  usedFallback: string[]; // keys filled from their fallback
}

/** The record a call produces from what it saved: fallbacks for optional fields, nulls (flagged) for required ones. */
export function structuredResult(schema: SchemaField[], saved: Record<string, string>): StructuredResult {
  const data: Record<string, string | null> = {};
  const missingRequired: string[] = [];
  const usedFallback: string[] = [];
  for (const field of schema) {
    const value = (saved[field.key] ?? "").trim();
    if (value) {
      data[field.key] = value;
      continue;
    }
    if (field.required) {
      data[field.key] = null;
      missingRequired.push(field.label);
      continue;
    }
    data[field.key] = field.fallback?.trim() ? field.fallback.trim() : null;
    if (field.fallback?.trim()) usedFallback.push(field.key);
  }
  return { data, missingRequired, usedFallback };
}

/**
 * Calls never ask for an email (owner 2026-12-16: "taking an email over the phone call is next to impossible"; bench
 * builds kept adding "the best email for the invite"). A booking goes out on the number they're on and any email on file.
 * Told to every builder (create, Write with AI, Change with AI); the call is told its own line (call-instructions).
 */
export const NO_EMAIL_ASKS =
  "Never ask for an email on a call, in any step, line or rule: nobody can get an email address right by voice. A booking goes out on the number they're on and any email already on file, so don't add an ask step, a field to capture or a read-back for an email.";

/**
 * What a built agent's own lines and rules must not do to the base (owner 2026-12-25: "we want to make our base agent
 * strong"). Five answering agents built from one-line descriptions all promised "they'll get back to you soon" at the
 * end, carried a "not interested" goodbye for people who had rung them, and one asked callers whether their address was
 * in its service area. A message left on a call that came in is emailed to the business since then (left-message.ts), so
 * there "the team will get back to you" is fair to say, never with a time. Told to every builder (create, Write with AI, Change with AI), like NO_EMAIL_ASKS.
 */
export const HONEST_LINES =
  "Every line and rule is true when it's said: after a message, that it's noted and will be passed on (on calls the agent answers, also that the team will get back to them: the message is emailed to the business). Never when or how soon (\"soon\", \"shortly\", \"today\"), never that it will be confirmed or sorted out, unless the owner's own description says so (then only what it says). No line or rule has the agent say it's an AI unless the owner asks for that; asked, it always says so.";

export const CALLS_IN_BUILD =
  `On calls the agent answers, the caller rang the business:
   - No rule, step or goodbye for "not interested" or "stop calling": those belong to calls the agent makes. Someone who decides not to go ahead gets a short, warm goodbye.
   - Handled for every agent already, so no step or rule about them: someone in danger, someone who only wants a call back, and a caller who wants to move, change or cancel a booking they have on a connected calendar (never the book action for that: it would make a second booking).
   - Ask for a detail, never for a judgement the business makes: the address, not whether it's inside the service area. What the business covers goes in a rule.
   - Everything the business needs for a booking is asked before the book action, nothing after it.`;

const EMAIL_KEY = /(^|_)e_?mails?($|_)/i;

/** The Ask steps that save an email: the field is an email field, or named as one. Structural only, never the question's words. */
export function emailAsks(flow: Pick<Flow, "steps" | "dataFields">): Step[] {
  const typed = new Set(flow.dataFields.filter((f) => f.type === "email").map((f) => f.key));
  return allSteps(flow.steps).filter((s) => s.kind === "ask" && !!s.field && (typed.has(s.field) || EMAIL_KEY.test(s.field)));
}

/** The flow a call runs: its email questions left out (agents built before the rule keep them in the editor, flagged). */
export function withoutEmailAsks<F extends Pick<Flow, "steps" | "dataFields">>(flow: F): F {
  const asks = emailAsks(flow);
  if (!asks.length) return flow;
  return { ...flow, steps: asks.reduce((steps, s) => removeStep(steps, s.id), flow.steps) };
}
