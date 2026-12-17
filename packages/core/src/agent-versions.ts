// Agent versions (owner 2026-12-18: "versioning like Dialora with restore"). What changed between two versions of an
// agent, in the editor's own words and order: shown on each published version in History and as "Not published yet"
// above them. Pure; the API stores it on the version when it's published.

import { stableJson } from "./campaign";
import { allSteps } from "./flow-tree";
import type { AgentDraft } from "./schemas";
import type { Step } from "./types";

type Draft = Partial<AgentDraft>;

/** The voice card's settings, by AgentVoice key. */
const VOICE: [keyof AgentDraft["agent"], string][] = [
  ["name", "Its name"],
  ["voiceId", "Voice"],
  ["personality", "Personality"],
  ["speed", "Speaking speed"],
  ["language", "Language"],
  ["alsoSpeaks", "Also speaks"],
];

/** Every other setting, in the editor's order (Setup, Knowledge, Data, Tools). Keys nobody edits by hand are left out:
 * saidAs and translations follow the lines, brief is what it was built from, timezone isn't read since 2026-12-18. */
const SECTIONS: [keyof AgentDraft | (keyof AgentDraft)[], string][] = [
  ["name", "Name"],
  ["greeting", "Welcome message"],
  ["prompt", "Instructions"],
  ["facts", "Business facts"],
  ["modes", "Who it talks to"],
  [["description", "business", "direction"], "About this agent"],
  ["knowledgeIds", "Knowledge"],
  [["dataFields", "askRequired"], "Data it collects"],
  ["checks", "Success checks"],
  ["afterCall", "After the call"],
  ["transfers", "Put calls through"],
  ["messages", "Texts and emails"],
  ["tools", "Your own systems"],
];

const same = (a: unknown, b: unknown) => stableJson(a ?? null) === stableJson(b ?? null);
const blankish = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);
const sameSetting = (a: unknown, b: unknown) => same(a, b) || (blankish(a) && blankish(b));

/** A step on its own: a decision without the steps under it (those are compared one by one). */
const ownPart = (s: Step) => (s.kind === "branch" ? { id: s.id, kind: s.kind, condition: s.condition } : s);

/** "Workflow: 2 steps added, 1 changed", or null when the workflow is the same. */
export function workflowChange(before: Step[] = [], after: Step[] = []): string | null {
  const was = new Map(allSteps(before).map((s) => [s.id, stableJson(ownPart(s))]));
  const now = allSteps(after);
  const ids = new Set(now.map((s) => s.id));
  const added = now.filter((s) => !was.has(s.id)).length;
  const removed = [...was.keys()].filter((k) => !ids.has(k)).length;
  const changed = now.filter((s) => was.has(s.id) && was.get(s.id) !== stableJson(ownPart(s))).length;
  const parts = [
    added && `${added} ${added === 1 ? "step" : "steps"} added`,
    changed && `${changed} changed`,
    removed && `${removed} removed`,
  ].filter(Boolean);
  if (parts.length) return `Workflow: ${parts.join(", ")}`;
  return same(before, after) ? null : "Workflow: steps moved";
}

/** What changed from one version of an agent to the next, in the editor's order. Empty when nothing did. */
export function agentChanges(before: Draft, after: Draft): string[] {
  const out: string[] = [];
  for (const [keys, label] of SECTIONS.slice(0, 3)) if (!sameSetting(before[keys as keyof AgentDraft], after[keys as keyof AgentDraft])) out.push(label);
  for (const [key, label] of VOICE) if (!sameSetting(before.agent?.[key], after.agent?.[key])) out.push(label);
  const flow = workflowChange(before.steps, after.steps);
  if (flow) out.push(flow);
  for (const [keys, label] of SECTIONS.slice(3)) {
    const list = Array.isArray(keys) ? keys : [keys];
    if (list.some((k) => !sameSetting(before[k], after[k]))) out.push(label);
  }
  return out;
}
