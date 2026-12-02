// Business facts (owner 2026-12-03): details the agent says on calls, like the ABN or the call-back number, each a
// variable {key} in any line. The key is made from the label once, when the fact is added, and never changes after
// (lines already say {key}). Pure, tested in tests/facts.test.ts.

import type { AgentFact } from "@outreach/core/types";
import { CALL_VARS } from "@outreach/core/variables";

/** What the API accepts (AgentDraftSchema.facts). */
export const FACTS_MAX = 40;
export const FACT_KEY = /^[a-z][a-z0-9_]{0,59}$/;

/** Variables every call already fills in: a fact can't take their name. */
const BUILT_IN = new Set([...CALL_VARS.map((v) => v.key), "first_name", "last_name", "name", "phone", "email"]);

/**
 * A fact's variable name from its label: "Call-back number" → call_back_number. Never one in `taken` (other facts,
 * the contact's fields, the call's answers) or a built-in variable: a clash gets _2, _3…
 */
export function factKey(label: string, taken: Iterable<string> = []): string {
  let base = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50)
    .replace(/_+$/, "");
  if (!base) base = "fact";
  if (!/^[a-z]/.test(base)) base = `fact_${base}`.slice(0, 50);
  const used = new Set([...taken, ...BUILT_IN]);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
}

/** Adds a fact from a label and value; the key is made here, once. */
export function addFact(facts: AgentFact[], label: string, value: string, taken: Iterable<string> = []): AgentFact[] {
  const key = factKey(label, [...facts.map((f) => f.key), ...taken]);
  return [...facts, { key, label: label.trim(), value }];
}

/**
 * Sets the value of the fact with this key, adding it (with this key and label) when the agent doesn't have it yet.
 * The build's key is kept (the agent's lines already say it); only one the API wouldn't take is remade from the label.
 */
export function setFactValue(facts: AgentFact[], want: { key: string; label: string }, value: string, taken: Iterable<string> = []): AgentFact[] {
  const have = findFact(facts, want);
  if (have) return facts.map((f) => (f.key === have.key ? { ...f, value } : f));
  const key = FACT_KEY.test(want.key) ? want.key : factKey(want.label, [...facts.map((f) => f.key), ...taken]);
  return [...facts, { key, label: want.label.trim() || key, value }];
}

/** The agent's fact for a fill-in: by key, or (for a key that had to be remade) by label. */
export function findFact(facts: AgentFact[] | undefined, want: { key: string; label: string }): AgentFact | undefined {
  const list = facts ?? [];
  return list.find((f) => f.key === want.key) ?? (FACT_KEY.test(want.key) ? undefined : list.find((f) => f.label.trim().toLowerCase() === want.label.trim().toLowerCase()));
}
