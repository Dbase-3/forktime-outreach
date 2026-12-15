"use client";

// "Said as" in the editor (owner 2026-12-16: "show it under the owner's text"). The owner's line stays as typed; when
// Minti gave it a spoken version, it shows underneath, and calls say that. Lines changed since they were checked are
// sent once typing has stopped (POST /agents/:id/said-as); the answer is merged into the draft and saved with it.
// Each line's version is tied to the text it was made from (@outreach/core/said-as), so nothing stale is ever said.

import { useEffect, useRef, useState } from "react";
import { lineFingerprint, staleSaidAs } from "@outreach/core/said-as";
import type { Flow } from "@outreach/core/types";
import { ws } from "@/lib/api";
import { flush, update, nowIso } from "@/lib/store";

/** How long after the last edit the lines are checked. */
const QUIET_MS = 4000;

/** Checks the agent's changed lines once edits have settled. Returns whether a check is running. */
export function useSaidAs(flow: Flow | undefined, locked: boolean): boolean {
  const [checking, setChecking] = useState(false);
  // Each line text is asked about once per session: a check that couldn't help it isn't repeated in a loop.
  const tried = useRef(new Set<string>());
  const pending = flow && !locked ? staleSaidAs(flow).filter((l) => !tried.current.has(`${l.key}:${lineFingerprint(l.text)}`)) : [];
  const signature = pending.map((l) => `${l.key}:${lineFingerprint(l.text)}`).join("|");

  useEffect(() => {
    if (!flow || !signature || checking) return;
    const id = flow.id;
    const timer = setTimeout(async () => {
      for (const s of signature.split("|")) tried.current.add(s);
      setChecking(true);
      try {
        await flush(); // the server checks the saved lines
        const { saidAs } = await ws<{ saidAs: NonNullable<Flow["saidAs"]> }>(`/agents/${id}/said-as`, { body: {} });
        update((st) => ({ ...st, flows: st.flows.map((f) => (f.id === id ? { ...f, saidAs: { ...f.saidAs, ...saidAs }, updatedAt: nowIso() } : f)) }));
      } catch {
        // Calls say those lines as written; the next edit to them tries again.
      } finally {
        setChecking(false);
      }
    }, QUIET_MS);
    return () => clearTimeout(timer);
  }, [flow, signature, checking]);

  return checking;
}

/** Under a Say or Ask line: what calls actually say. */
export function SaidAsNote({ text, checking }: { text: string | null; checking?: boolean }) {
  if (!text && !checking) return null;
  return (
    <div className="mt-2 rounded-lg border border-line bg-subtle px-3 py-2 text-sm">
      <span className="metric-label mr-2">Said as</span>
      {text ? <span className="text-fg-2">{text}</span> : <span className="text-fg-3">Checking how it sounds…</span>}
      {text && <p className="mt-1 text-xs text-fg-3">Calls say it this way: your line as a spoken sentence, every fact kept. Edit your line to change it.</p>}
    </div>
  );
}
