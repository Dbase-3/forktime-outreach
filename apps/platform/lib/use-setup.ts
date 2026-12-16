"use client";

// The "Finish setup" steps for the open workspace, shared by the top bar's pill (components/setup-pill.tsx) and Home
// (which keeps its charts out of the way until the first real call). What's done is read from the workspace
// (lib/setup-steps.ts); "Hide" is remembered per workspace in this browser, and every reader hears it at once.

import { useSyncExternalStore } from "react";
import { onFreePlan } from "@outreach/core/billing";
import { useBilling } from "@/components/billing";
import { useHome } from "@/lib/home";
import { setupSteps } from "@/lib/setup-steps";
import { useApp } from "@/lib/store";

const KEY = (ws: string) => `minti.setup.hidden.${ws}`;
const listeners = new Set<() => void>();

function subscribe(fn: () => void) {
  listeners.add(fn);
  window.addEventListener("storage", fn); // hidden in another tab
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", fn);
  };
}

function readHidden(ws: string): boolean {
  try {
    return window.localStorage.getItem(KEY(ws)) === "1";
  } catch {
    return false;
  }
}

export function useSetup() {
  const app = useApp();
  const home = useHome();
  const { data: billing } = useBilling();
  // Hidden until read (the server snapshot), so it never flashes for someone who hid it.
  const hidden = useSyncExternalStore(subscribe, () => readHidden(app.workspace.id), () => true);
  const hide = () => {
    try {
      window.localStorage.setItem(KEY(app.workspace.id), "1");
    } catch {
      // Private window: it's back on the next visit.
    }
    listeners.forEach((fn) => fn());
  };
  const data = home.data;
  const realCalls = (data?.windows["14"].calls ?? 0) + (data?.recent.length ?? 0);
  const result = setupSteps({
    agents: app.flows.map((f) => ({ id: f.id, name: f.name, status: f.status === "live" ? "live" : "draft", direction: f.direction })),
    anyCall: app.counts.calls > 0,
    realCalls,
    contacts: app.counts.contacts,
    campaigns: app.campaigns.map((c) => ({ status: c.status })),
    free: billing ? onFreePlan(billing) : false,
  });
  const doneCount = result.steps.filter((s) => s.done).length;
  // Shown once the figures are in (so "done" is never wrong for a moment), until every step is done or it's hidden.
  return { ...result, doneCount, realCalls, showing: Boolean(data) && !hidden && !result.allDone, hide };
}
