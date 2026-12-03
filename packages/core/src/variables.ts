// Variables a line can use, like {first_name}: what's available (the call's
// own, the contact's fields, answers saved earlier in the call), which ones a
// text uses, and which it uses that don't exist. Pure.

import type { FieldDef } from "./types";

export interface Var {
  key: string;
  label: string;
}

export interface VarGroup {
  title: string;
  vars: Var[];
}

/** Filled in on every call, whoever the contact is. */
export const CALL_VARS: Var[] = [
  { key: "agent", label: "Agent's name" },
  { key: "business", label: "Your business name" },
  { key: "today", label: "Today's date" },
];

const CONTACT_BASICS: Var[] = [
  { key: "first_name", label: "First name" },
  { key: "name", label: "Full name" },
  { key: "phone", label: "Phone number" },
  { key: "email", label: "Email" },
];

/**
 * Everything a line can use. `fields` are the contact's fields; `answers` are
 * the keys this call saves before the line is said (all Ask fields, for the
 * agent's instructions).
 */
export function variableGroups(fields: Pick<FieldDef, "key" | "label">[], answers: Pick<FieldDef, "key" | "label">[] = []): VarGroup[] {
  const answerKeys = new Set(answers.map((a) => a.key));
  const contact = [...CONTACT_BASICS, ...fields.filter((f) => !answerKeys.has(f.key)).map((f) => ({ key: f.key, label: f.label }))];
  const uniqueContact = contact.filter((v, i) => contact.findIndex((x) => x.key === v.key) === i);
  const groups: VarGroup[] = [
    { title: "This call", vars: CALL_VARS },
    { title: "Contact", vars: uniqueContact },
  ];
  if (answers.length) groups.push({ title: "Answers on this call", vars: answers.map((a) => ({ key: a.key, label: a.label })) });
  return groups;
}

// A variable is {key}, or {key|fallback} to say something else when it's empty,
// e.g. "Hi {first_name|there}". Keys are letters, numbers and underscores.
const VAR = /\{(\w+)(?:\|([^{}]*))?\}/g;

/** The company an agent speaks for, which {business} says: its own "Speaks for", else the workspace's business name. The one rule, used by calls, previews and call review. */
export function businessOf(flow: { business?: string }, workspaceBusiness: string): string {
  return flow.business?.trim() || workspaceBusiness.trim();
}

/** The variables a text uses, in order, once each. */
export function varsIn(text: string): string[] {
  return [...new Set([...text.matchAll(VAR)].map((m) => m[1]))];
}

/**
 * Fills in variables (bug B30: an empty one used to be spoken as "{first_name}").
 * Empty with a fallback → the fallback; empty without one → left out, and the
 * spacing and punctuation around it tidied ("Hi {first_name}, …" → "Hi, …").
 */
export function fill(text: string, values: Record<string, string>): string {
  // More than one pass: a fallback can hold another variable ("{first_name|the owner of {business_name|the business}}"
  // was built into a welcome, 2026-12-03, and one pass left the outer braces to be read out). Inner ones go first.
  let out = text;
  for (let pass = 0; pass < 4; pass++) {
    const next = out.replace(VAR, (_m, key: string, fallback?: string) => {
      const value = (values[key] ?? "").trim();
      return value || (fallback ?? "").trim() || "\u0000";
    });
    if (next === out) break;
    out = next;
  }
  // Tidy only where a variable was left out, so the owner's own punctuation stays as written.
  return out
    .replace(/([,;:])\s*\u0000\s*([,.!?;:])/g, "$2") // "Hi, {x}, welcome" → "Hi, welcome"
    .replace(/\s*\u0000(?=[,.!?;:])/g, "") // "Hi {x}," → "Hi,"
    .replace(/^\s*\u0000\s*/g, "") // "{x} here" at the start
    .replace(/\s*\u0000\s*/g, " ") // in the middle of a sentence
    .replace(/ {2,}/g, " ")
    .trim();
}

/** Variables the text uses that nothing fills in (likely a typo). */
export function unknownVars(text: string, groups: VarGroup[]): string[] {
  const known = new Set(groups.flatMap((g) => g.vars.map((v) => v.key)));
  return varsIn(text).filter((key) => !known.has(key));
}

/** Puts {key} where the cursor is (replacing any selection); returns the new text and where the cursor goes. */
export function insertVar(text: string, start: number, end: number, key: string): { text: string; caret: number } {
  const token = `{${key}}`;
  const before = text.slice(0, start);
  const pad = before && !/[\s([{"'“]$/.test(before) ? " " : "";
  const next = `${before}${pad}${token}${text.slice(end)}`;
  return { text: next, caret: before.length + pad.length + token.length };
}

/** What a blank business fact reads as inside the agent's knowledge on a call. */
export const FACT_NOT_SET = "(not set yet: say the team will confirm it)";

/**
 * Fills only the variables it is given, and leaves every other {…} alone: for an agent's knowledge, which may hold
 * braces of its own (a JSON sample, a template) but can use the agent's business facts ("we send a {voucher_type}").
 * A fact with no value reads as its fallback, or `blank`.
 */
export function fillKnown(text: string, values: Record<string, string>, blank = FACT_NOT_SET): string {
  return text.replace(/\{\{?\s*(\w+)\s*(?:\|([^{}]*))?\}\}?/g, (whole, key: string, fallback?: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return whole;
    return (values[key] ?? "").trim() || (fallback ?? "").trim() || blank;
  });
}
