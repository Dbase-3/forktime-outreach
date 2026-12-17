// Undo and Redo for an agent's draft (owner 2026-12-18: "agent changes as a draft with Undo and Publish"). Pure: the
// editor's hook (components/agent/undo-redo.tsx) records each version of the draft and applies what this gives back.
// Typing is grouped: changes less than GROUP_MS apart are one step. "Said as" is left out: the server fills it in
// after an edit, and that isn't something to undo.

import { stableJson } from "@outreach/core/campaign";
import { AgentDraftSchema } from "@outreach/core/schemas";
import type { Flow } from "@outreach/core/types";

export const GROUP_MS = 1000;
const LIMIT = 100;

const EDITABLE = Object.keys(AgentDraftSchema.shape).filter((k) => k !== "saidAs") as (keyof Flow)[];

export type Snapshot = Partial<Record<keyof Flow, unknown>>;

export interface DraftHistory {
  past: Snapshot[];
  future: Snapshot[];
  current: Snapshot | null;
  key: string;
  at: number;
}

export const emptyHistory = (): DraftHistory => ({ past: [], future: [], current: null, key: "", at: 0 });

const blank = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);

export function snapshotOf(flow: Flow): Snapshot {
  return Object.fromEntries(EDITABLE.filter((k) => !blank(flow[k])).map((k) => [k, flow[k]]));
}

const keyOf = (s: Snapshot) => stableJson(s);

/** The draft as it is now. A change within GROUP_MS of the last one joins it (typing a sentence is one step). */
export function record(h: DraftHistory, flow: Flow, now: number): DraftHistory {
  const snap = snapshotOf(flow);
  const key = keyOf(snap);
  if (key === h.key) return h;
  if (!h.current) return { ...h, current: snap, key, at: 0 };
  const joins = now - h.at < GROUP_MS && h.past.length > 0;
  return { past: joins ? h.past : [...h.past, h.current].slice(-LIMIT), future: [], current: snap, key, at: now };
}

/** Undo: the draft to put back (as a change to the flow) and the history after it; null when there's nothing to undo. */
export function undo(h: DraftHistory, flow: Flow): { history: DraftHistory; patch: Partial<Flow> } | null {
  const back = h.past.at(-1);
  if (!back || !h.current) return null;
  return { history: { past: h.past.slice(0, -1), future: [h.current, ...h.future], current: back, key: keyOf(back), at: 0 }, patch: patchFor(flow, back) };
}

export function redo(h: DraftHistory, flow: Flow): { history: DraftHistory; patch: Partial<Flow> } | null {
  const next = h.future[0];
  if (!next || !h.current) return null;
  return { history: { past: [...h.past, h.current], future: h.future.slice(1), current: next, key: keyOf(next), at: 0 }, patch: patchFor(flow, next) };
}

/** Every editable part set to the snapshot's; a part the snapshot didn't have is emptied (saving drops undefined). */
export function patchFor(flow: Flow, snap: Snapshot): Partial<Flow> {
  const out: Record<string, unknown> = {};
  for (const k of EDITABLE) {
    if (k in snap) out[k] = snap[k];
    else if (!blank(flow[k])) out[k] = Array.isArray(flow[k]) ? [] : typeof flow[k] === "object" ? {} : typeof flow[k] === "string" ? "" : undefined;
  }
  return out as Partial<Flow>;
}
