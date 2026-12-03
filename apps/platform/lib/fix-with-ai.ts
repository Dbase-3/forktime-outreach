// "Fix with AI" on the build report (owner 2026-12-03): opens the agent with the practice call's problem already in
// the Change with AI box, ready to send. Carried in memory, not in the address: "Fix all" is up to 7,000 characters
// (several times that once encoded, for an agent in Hindi or Arabic), more than a link can safely hold.

import { useSyncExternalStore } from "react";

let waiting: { agentId: string; text: string } | null = null;

export function askToFix(agentId: string, text: string): void {
  waiting = { agentId, text };
}

/** Once, on that agent's page: the request to put in the Change with AI box. */
export function takeFix(agentId: string): string | null {
  if (!waiting || waiting.agentId !== agentId) return null;
  const { text } = waiting;
  waiting = null;
  return text;
}

// ---- Which practice calls a fix has been sent for (owner 2026-12-03: "I send that to the AI… still in the report
// those buttons exist, their state is not changed"). The report offers a fix (`offerFix`), Change with AI says when
// a message that carries it really changed the agent (`fixWasSent`), and the report shows "Fix sent" on those calls
// until the practice calls are run again (a new build has a new id). Kept per browser: a convenience, not a record.


const KEY = "lisna.fixSent.v1";
const KEEP_BUILDS = 20;
let pending: { buildId: string; ids: string[]; text: string } | null = null;
let memory: Record<string, string[]> | null = null;
const listeners = new Set<() => void>();
const EMPTY: readonly string[] = Object.freeze([]);

function load(): Record<string, string[]> {
  if (memory) return memory;
  try {
    const raw = typeof window === "undefined" ? null : window.localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    memory = parsed && typeof parsed === "object" ? (parsed as Record<string, string[]>) : {};
  } catch {
    memory = {};
  }
  return memory;
}

function save(next: Record<string, string[]>): void {
  memory = Object.fromEntries(Object.entries(next).slice(-KEEP_BUILDS));
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    // private window, blocked storage: the state lasts for this visit
  }
  listeners.forEach((l) => l());
}

/** The report put this fix in the Change with AI box: these calls are "sent" once a message carrying it changes the agent. */
export function offerFix(buildId: string, ids: string[], text: string): void {
  pending = { buildId, ids, text };
}

/** Whether a message that was sent still carries the fix that was offered (the user may have added to it). */
export function carriesFix(message: string, offered: string): boolean {
  const head = offered.trim().slice(0, 80);
  return head.length > 0 && message.includes(head);
}

/** Change with AI changed the agent with this message. */
export function fixWasSent(message: string): void {
  if (!pending || !carriesFix(message, pending.text)) return;
  const all = load();
  const { [pending.buildId]: had = [], ...rest } = all;
  save({ ...rest, [pending.buildId]: [...new Set([...had, ...pending.ids])] }); // re-inserted last = most recent
  pending = null;
}

export function fixSentFor(buildId: string | undefined): readonly string[] {
  return (buildId && load()[buildId]) || EMPTY;
}

/** The practice calls of this build a fix has been sent for. */
export function useFixSent(buildId: string | undefined): readonly string[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => fixSentFor(buildId),
    () => EMPTY,
  );
}

/** Tests only. */
export function resetFixSent(): void {
  pending = null;
  memory = {};
}

