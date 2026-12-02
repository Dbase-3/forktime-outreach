// The upgrade sheet, opened from anywhere (owner 2026-12-03: sign up, build and test free; pay at the point of going
// live). A button that needs the plan calls `openUpgrade` with what it was doing; an API answer 402 "upgrade" opens it
// too (lib/api.ts), so nothing paid ever fails silently. `next` is where Checkout brings them back (e.g. the agent
// with ?golive=1, which carries on putting it live). The sheet itself is `UpgradeSheet` in components/billing.tsx.

import { useSyncExternalStore } from "react";

export interface UpgradeAsk {
  /** The heading: what they were doing ("Put Front desk live"). */
  title?: string;
  /** Why it needs the plan (the API's message, or the caller's). */
  reason?: string;
  /** A path in this app to come back to after paying. */
  next?: string;
  /** For the note to owners when a member asks ("put Front desk live"). */
  what?: string;
}

let current: UpgradeAsk | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function openUpgrade(ask: UpgradeAsk = {}): void {
  current = ask;
  notify();
}

export function closeUpgrade(): void {
  current = null;
  notify();
}

export function useUpgradeAsk(): UpgradeAsk | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => current,
    () => null,
  );
}
