"use client";

// The strip across the top of the agent's editor (owner 2026-12-03; Rehearsal 2026-12-05). While a rehearsal runs:
// what it's doing, a bar and a percentage, and "Watch" (the Rehearsal tab); the agent is locked meanwhile. For a day
// after: how it went (before → after), or, for an agent Minti just built, "What was built" and "Rehearse". An agent
// with a workflow that was never rehearsed is invited to be, once (dismissed per agent). Everything finished can be
// dismissed (remembered in this browser). What it shows is decided by stripState() in lib/agent-build.ts (tested).

import { AlertTriangle, CheckCircle2, Loader2, PhoneCall, Sparkles, X } from "lucide-react";
import { useState } from "react";
import type { AgentBuildOut } from "@outreach/core/agent-build";
import { stripState } from "@/lib/agent-build";

const DISMISSED_KEY = "minti.buildStrip.dismissed";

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
    window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(ids.slice(-100)));
  } catch {
    // It stays dismissed until the page is reloaded.
  }
}

export function BuildStrip({ builds, agent, onRehearsal, onBuilt }: {
  builds: AgentBuildOut[] | undefined;
  agent: { id: string; name: string; hasSteps: boolean };
  /** The Rehearsal tab. */
  onRehearsal: () => void;
  /** "What was built". */
  onBuilt: () => void;
}) {
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  const state = stripState(builds, agent, dismissed, Date.now());
  if (state.kind === "none") return null;

  const key = state.kind === "invite" ? state.key : "buildId" in state ? state.buildId : "";
  const dismiss = () => {
    // Dismissing what was just built also stops the invitation that would follow it.
    const ids = [key, ...(state.kind === "built" ? [`invite:${agent.id}`] : [])];
    const next = [...dismissed.filter((id) => !ids.includes(id)), ...ids];
    setDismissed(next);
    saveDismissed(next);
  };
  const shell = "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-subtle px-3 py-2 sm:px-4";
  const close = (
    <button type="button" className="btn-icon h-7 w-7 shrink-0" onClick={dismiss} aria-label="Dismiss">
      <X size={14} />
    </button>
  );
  const name = agent.name.trim() || "it";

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
          <div className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-muted sm:w-28 sm:flex-none" role="progressbar" aria-label="Rehearsal progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.percent}>
            <div className="h-full rounded-full bg-fg transition-[width] duration-500" style={{ width: `${state.percent}%` }} />
          </div>
          <span className="w-9 shrink-0 text-right font-mono text-xs tabular-nums text-fg-2">{state.percent}%</span>
          <button type="button" className="btn-secondary h-7 shrink-0 px-2.5 text-xs" onClick={onRehearsal}>Watch</button>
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
            <span className="font-medium text-rose-700 dark:text-rose-400">{builds?.[0]?.kind === "practice" ? "The rehearsal stopped. " : "The build stopped. "}</span>
            <span className="text-fg-2">{state.error}</span>
          </p>
        </div>
        {close}
      </div>
    );
  }

  if (state.kind === "rehearsed") {
    return (
      <div className={shell}>
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <CheckCircle2 size={15} className={state.good ? "mt-[3px] shrink-0 text-emerald-700 dark:text-emerald-400" : "mt-[3px] shrink-0 text-fg-3"} aria-hidden />
          <p className="min-w-0 text-sm" role="status">
            <span className="font-medium text-fg">Rehearsed{state.good ? " · Good to go" : ""}</span>
            <span className="text-fg-2"> · {state.before === state.after ? `${state.after}%` : `${state.before}% → ${state.after}%`} of calls handled well</span>
          </p>
        </div>
        <button type="button" className="btn-secondary h-7 shrink-0 px-2.5 text-xs" onClick={onRehearsal}>See the result</button>
        {close}
      </div>
    );
  }

  // Just built, or never rehearsed: the invitation.
  return (
    <div className={shell}>
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-2">
        {state.kind === "built" ? <Sparkles size={15} className="mt-[3px] shrink-0 text-accent" aria-hidden /> : <PhoneCall size={15} className="mt-[3px] shrink-0 text-fg-3" aria-hidden />}
        <p className="min-w-0 text-sm">
          <span className="font-medium text-fg">{state.kind === "built" ? `${name} is ready to test.` : `Rehearse ${name} before real calls.`}</span>
          <span className="text-fg-2"> {state.kind === "built" ? "It's a draft: no real calls until you put it live. Talk to it in Preview." : "AI callers ring it and Minti improves what goes wrong."}</span>
        </p>
      </div>
      {state.kind === "built" && <button type="button" className="btn-ghost h-7 shrink-0 px-2.5 text-xs" onClick={onBuilt}>What was built</button>}
      <button type="button" className="btn-secondary h-7 shrink-0 px-2.5 text-xs" onClick={onRehearsal}>Rehearse</button>
      {close}
    </div>
  );
}
