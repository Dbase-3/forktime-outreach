"use client";

// Undo and Redo in the agent editor's header (owner 2026-12-18), over the whole draft: typing, the workflow, Change
// with AI, a Discard or Restore. ⌘Z / ⇧⌘Z (Ctrl+Z / Ctrl+Y) work when the cursor isn't in a text box (a text box keeps
// its own undo). The history lives in this tab and starts again when the agent is loaded again from the server (a
// rehearsal or build changed it). The rules are in lib/draft-history.ts.

import { Redo2, Undo2 } from "lucide-react";
import { useEffect, useReducer, useRef } from "react";
import type { Flow } from "@outreach/core/types";
import { emptyHistory, record, redo, undo } from "@/lib/draft-history";

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function useUndoRedo(flow: Flow | undefined, apply: (patch: Partial<Flow>) => void, off: boolean, resetKey: unknown) {
  const h = useRef(emptyHistory());
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const id = flow?.id;
  const flowNow = useRef(flow);
  flowNow.current = flow;
  useEffect(() => {
    // Start over from the draft as it is now, so the first edit after a reload can be undone.
    h.current = flowNow.current ? record(emptyHistory(), flowNow.current, 0) : emptyHistory();
    rerender();
  }, [id, resetKey]);
  useEffect(() => {
    if (!flow) return;
    const next = record(h.current, flow, Date.now());
    if (next !== h.current) {
      h.current = next;
      rerender();
    }
  }, [flow]);
  const run = (fn: typeof undo) => {
    if (off || !flow) return;
    const r = fn(h.current, flow);
    if (!r) return;
    h.current = r.history;
    apply(r.patch);
    rerender();
  };
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || typing(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "z") latest.current(e.shiftKey ? redo : undo);
      else if (k === "y" && !isMac()) latest.current(redo);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return { canUndo: !off && h.current.past.length > 0, canRedo: !off && h.current.future.length > 0, undo: () => run(undo), redo: () => run(redo) };
}

export function UndoRedoButtons({ state }: { state: ReturnType<typeof useUndoRedo> }) {
  const mod = isMac() ? "⌘" : "Ctrl+";
  return (
    <div className="flex items-center max-sm:hidden">
      <button type="button" className="btn-icon" onClick={state.undo} disabled={!state.canUndo} aria-label="Undo" title={`Undo (${mod}Z)`}>
        <Undo2 size={16} />
      </button>
      <button type="button" className="btn-icon" onClick={state.redo} disabled={!state.canRedo} aria-label="Redo" title={`Redo (${isMac() ? "⇧⌘Z" : "Ctrl+Y"})`}>
        <Redo2 size={16} />
      </button>
    </div>
  );
}
