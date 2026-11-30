"use client";

// Live updates (Phase 4): one Server-Sent Events stream per open workspace
// (GET /w/:ws/events through /api/v1). Each message names what changed (a call,
// a campaign, contacts) and the screens showing it refetch, batched every half
// second. While the stream is up, polling drops to a slow safety net
// (`livePoll`); if it can't connect (a proxy that buffers, a network that drops
// it) the screens keep their normal polling, and the browser keeps retrying.

import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";

type Change = { type: "call" | "campaign" | "contacts"; id?: string };

let connected = false;
const listeners = new Set<() => void>();
function setConnected(next: boolean) {
  if (connected === next) return;
  connected = next;
  listeners.forEach((l) => l());
}

export function useLiveConnected(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => connected,
    () => false,
  );
}

/** How often to poll: as asked when there's no live stream, at most every 30 s when there is. */
export function livePoll(ms: number | false, live: boolean): number | false {
  if (ms === false) return false;
  return live ? Math.max(ms, 30_000) : ms;
}

/** The queries each kind of change touches (prefixes: every page and filter of them). */
function keysFor(ws: string, e: Change): QueryKey[] {
  if (e.type === "campaign") return [["campaign-progress", ws, e.id], ["campaign-list", ws], ["home", ws]];
  if (e.type === "call") return [["calls", ws], ["call", ws, e.id], ["live-calls", ws], ["home", ws], ["contact-calls", ws]];
  return [["contacts", ws], ["contact-lists", ws], ["fields-filled"]];
}

/** Keep this workspace's screens up to date while it's open. Mounted once, in the shell. */
export function useLiveUpdates(ws: string | null | undefined): void {
  const queries = useQueryClient();
  useEffect(() => {
    if (!ws || typeof EventSource === "undefined") return;
    const pending = new Map<string, QueryKey>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      for (const key of pending.values()) void queries.invalidateQueries({ queryKey: key });
      pending.clear();
    };
    const source = new EventSource(`/api/v1/w/${ws}/events`, { withCredentials: true });
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false); // it reconnects by itself
    source.addEventListener("change", (m) => {
      try {
        for (const key of keysFor(ws, JSON.parse((m as MessageEvent<string>).data) as Change)) pending.set(JSON.stringify(key), key);
        timer ??= setTimeout(flush, 500);
      } catch {
        // A message we don't understand: the slow poll still catches up.
      }
    });
    return () => {
      source.close();
      setConnected(false);
      if (timer) clearTimeout(timer);
    };
  }, [ws, queries]);
}
