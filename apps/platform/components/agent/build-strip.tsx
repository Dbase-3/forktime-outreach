"use client";

// The strip across the top of the agent's editor (owner 2026-12-03: nobody should sit on the build page for 5 to 8
// minutes; the agent opens as soon as it exists, locked, with the build's progress here). While a build or practice
// run goes: the stage, the finer line ("Practice call 4 of 10"), a bar and a percentage, and "Details" (stages, the
// blanks to fill in, the practice calls so far: build-details.tsx). For a day after: how the practice calls went and
// "See the report" (Readiness), or why it stopped, until dismissed (remembered per build in this browser).
// What it shows is decided by stripState() in lib/agent-build.ts (tested).

import { goodToGo } from "@outreach/core/agent-build";
import { AlertTriangle, CheckCircle2, ClipboardCheck, Loader2, X } from "lucide-react";
import { useState } from "react";
import type { AgentBuildOut } from "@outreach/core/agent-build";
import { stripState } from "@/lib/agent-build";

const DISMISSED_KEY = "lisna.buildStrip.dismissed";

function readDismissed(): string[] {
  try {
    const list: unknown = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return []; // no storage (private window) or not in a browser: nothing is remembered
  }
}
function saveDismissed(ids: string[]): void {
  try {
    window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(ids.slice(-50)));
  } catch {
    // It stays dismissed until the page is reloaded.
  }
}

export function BuildStrip({ latest, onDetails, onReport }: { latest: AgentBuildOut | null; onDetails: () => void; onReport: () => void }) {
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  const state = stripState(latest, dismissed, Date.now());
  if (state.kind === "none" || !latest) return null;

  const dismiss = () => {
    const next = [...dismissed.filter((id) => id !== state.buildId), state.buildId];
    setDismissed(next);
    saveDismissed(next);
  };
  const shell = "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-subtle px-3 py-2 sm:px-4";
  const close = (
    <button type="button" className="btn-icon h-7 w-7 shrink-0" onClick={dismiss} aria-label="Dismiss">
      <X size={14} />
    </button>
  );

  if (state.kind === "running") {
    return (
      <div className={shell}>
        <div className="flex min-w-0 flex-1 basis-full items-start gap-2 sm:basis-0">
          <Loader2 size={15} className="mt-[3px] shrink-0 animate-spin text-fg-3" aria-hidden />
          <p className="min-w-0 text-sm">
            <span role="status">
              <span className="font-medium text-fg">{state.label}</span>
              {state.detail && <span className="text-fg-2"> · {state.detail}</span>}
            </span>
            <span className="text-fg-3"> · You can talk to it in Preview meanwhile. Editing unlocks when it&apos;s done.</span>
          </p>
        </div>
        <div className="flex flex-1 items-center gap-2.5 sm:flex-none">
          <div className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-muted sm:w-28 sm:flex-none" role="progressbar" aria-label="Build progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.percent}>
            <div className="h-full rounded-full bg-fg transition-[width] duration-500" style={{ width: `${state.percent}%` }} />
          </div>
          <span className="w-9 shrink-0 text-right font-mono text-xs tabular-nums text-fg-2">{state.percent}%</span>
          <button type="button" className="btn-secondary h-7 shrink-0 px-2.5 text-xs" onClick={onDetails}>Details</button>
        </div>
      </div>
    );
  }

  if (state.kind === "failed") {
    return (
      <div className={shell} role="alert">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <AlertTriangle size={15} className="mt-[3px] shrink-0 text-rose-700 dark:text-rose-400" aria-hidden />
          <p className="min-w-0 text-sm">
            <span className="font-medium text-rose-700 dark:text-rose-400">{latest.kind === "practice" ? "The practice calls stopped. " : "The build stopped. "}</span>
            <span className="text-fg-2">{state.error}</span>
          </p>
        </div>
        {close}
      </div>
    );
  }

  const all = state.practice !== null && state.practice.passed >= state.practice.total;
  return (
    <div className={shell}>
      <div className="flex min-w-0 flex-1 items-start gap-2">
        {all ? <CheckCircle2 size={15} className="mt-[3px] shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden /> : <ClipboardCheck size={15} className="mt-[3px] shrink-0 text-fg-3" aria-hidden />}
        <p className="min-w-0 text-sm font-medium text-fg" role="status">
          {state.practice ? `${state.practice.passed} of ${state.practice.total} practice calls passed${goodToGo(state.practice.passed, state.practice.total) ? " · Good to go" : ""}` : latest.kind === "practice" ? "The practice run has finished" : "Your agent is built"}
        </p>
      </div>
      <button type="button" className="btn-secondary h-7 shrink-0 px-2.5 text-xs" onClick={onReport}>See the report</button>
      {close}
    </div>
  );
}
