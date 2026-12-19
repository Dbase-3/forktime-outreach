"use client";

// How far a started campaign has got (Phase 4): everyone it will call, by where
// they are, how the finished ones ended, when the next call is due, and the
// latest calls. Read from the engine every few seconds while it runs.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import Link from "next/link";
import { useEffect, useState } from "react";
import { humanize } from "@outreach/core/format";
import type { Campaign } from "@outreach/core/types";
import { ws } from "@/lib/api";
import { syncCampaign } from "@/lib/actions";
import { livePoll, useLiveConnected } from "@/lib/live";
import { Confirm } from "../confirm";

export interface Progress {
  status: Campaign["status"];
  pausedReason: string | null;
  people: number;
  waiting: number;
  calling: number;
  done: number;
  skipped: number;
  results: { result: string; n: number }[];
  /** When the next call really goes out (inside the campaign's days and hours), and in whose time. */
  nextAt: string | null;
  nextZone?: string | null;
  upNext?: { id: string; name: string; at: string; zone: string; reason: string }[];
  called: number;
  answered: number;
  recent: { id: string; contact: string; startedAt: string; live: boolean; outcome: string; endReason: string | null; attempt: number; durationSec: number }[];
}

/** Why someone was never called, or how their last try went, in words. */
const RESULT: Record<string, string> = {
  no_answer: "No answer, every try",
  busy: "Busy, every try",
  failed: "Couldn't connect",
  voicemail: "Voicemail",
  do_not_call: "On the do-not-call list",
  no_number: "No number to call",
  removed: "Contact deleted",
  no_calling_time: "No calling time fits",
  no_time_zone: "Time zone not known (set to skip)",
  agent_unavailable: "Follow-up agent can't call",
  no_longer_matches: "No longer matches who to call",
  blocked_number: "Premium-rate or satellite number (never called)",
};
const resultLabel = (r: string) => RESULT[r] ?? humanize(r);

/** Why someone is waiting, in words. */
function waitWords(reason: string): string {
  switch (reason) {
    case "campaign_hours": return "outside this campaign's days and hours";
    case "retry": return "trying again after no answer";
    case "weekly_cap": return "already spoken to this week";
    case "on_call": return "on another call right now";
    case "start_time": return "the campaign's start time";
    case "delay": return "the delay the link asked for";
    case "follow_up": return "follow-up";
    case "call_back": return "they asked to be called back then";
    default: return "";
  }
}

/** "Mon 28 Dec, 10:00 am" at their place, and which place (the date too: a wait can be a week or more). */
function theirTime(iso: string, zone: string): string {
  try {
    const t = new Intl.DateTimeFormat(undefined, { timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
    return `${t} their time (${(zone.split("/").pop() ?? zone).replace(/_/g, " ")})`;
  } catch {
    return new Date(iso).toLocaleString();
  }
}

const when = (iso: string, zone?: string | null) => (zone ? theirTime(iso, zone) : new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }));

export function useCampaignProgress(c: Campaign & { version?: number }, workspaceId: string) {
  const started = c.status !== "draft" || Boolean(c.startedAt);
  const live = useLiveConnected();
  const q = useQuery({
    // The version too: a save, pause or resume reads it again (2026-12-21: a start time changed while paused kept
    // showing the old times, since nothing reloads it while paused).
    queryKey: ["campaign-progress", workspaceId, c.id, c.version ?? 0],
    queryFn: () => ws<Progress>(`/campaigns/${c.id}/progress`),
    enabled: started,
    placeholderData: (prev) => prev, // keep the panel while the new version loads
    refetchInterval: livePoll(c.status === "running" ? 4000 : false, live),
  });
  // The engine paused or finished it: take the server's copy so the page (and the next edit) agree.
  const status = q.data?.status;
  useEffect(() => {
    if (!status || status === c.status) return;
    void ws<Campaign & { version: number }>(`/campaigns/${c.id}`).then(syncCampaign).catch(() => undefined);
  }, [status, c.status, c.id]);
  return q;
}

/** `held`: running, but billing holds every call (the reason is in the campaign's status line). */
export function CampaignProgress({ p, campaignId, held = false }: { p: Progress; campaignId: string; held?: boolean }) {
  const queries = useQueryClient();
  const [calling, setCalling] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** "Call now" bypasses the campaign's hours and weekly limit once. */
  const callNow = async (id: string) => {
    setCalling(id);
    setProblem(null);
    try {
      await ws(`/campaigns/${campaignId}/people/${id}/call-now`, { method: "POST" });
      void queries.invalidateQueries({ queryKey: ["campaign-progress"] });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setCalling(null);
    }
  };
  const finished = p.done + p.skipped;
  const pct = p.people ? Math.round((finished / p.people) * 100) : 0;
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <h2 className="text-sm font-semibold">Progress</h2>
        {p.calling > 0 && (
          <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" aria-hidden /> {p.calling} on the phone
          </span>
        )}
      </div>
      <div className="px-4 pt-3">
        <div className="mb-1.5 flex items-baseline justify-between text-xs text-fg-3">
          <span>{finished} of {p.people} {p.people === 1 ? "person" : "people"} finished</span>
          <span className="font-mono">{pct}%</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Finished">
          <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <dl className="grid grid-cols-4 divide-x divide-line border-b border-line py-3 text-center">
        {[{ label: "Waiting", value: p.waiting }, { label: "Calling", value: p.calling }, { label: "Done", value: p.done }, { label: "Skipped", value: p.skipped }].map((m) => (
          <div key={m.label}>
            <dt className="metric-label text-2xs">{m.label}</dt>
            <dd className="mt-1 font-mono text-base tabular-nums">{m.value}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-4 p-4">
        {p.waiting > 0 && p.nextAt && (
          <p className="text-sm text-fg-2">
            {new Date(p.nextAt).getTime() <= Date.now() ? (p.status !== "running" ? "Next calls are due; it's paused." : held ? "Next calls are due, but calls are on hold." : "Next calls go out now.") : <>Next call {when(p.nextAt, p.nextZone)}.</>}
          </p>
        )}
        {(p.upNext?.length ?? 0) > 0 && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-2">Up next</div>
            <ul className="space-y-1.5 text-sm">
              {p.upNext!.map((u, i) => {
                const due = new Date(u.at).getTime() <= Date.now();
                const why = waitWords(u.reason);
                return (
                  <li key={u.id ?? i} className="flex flex-col">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate">{u.name || "Unknown"}</span>
                      {!due && p.status === "running" && u.id && (
                        // It rings a real person outside the campaign's hours: asked first, and said on screen (it was one tap with a tooltip).
                        <Confirm
                          title={`Call ${u.name || "them"} now?`}
                          body="They're rung at the next chance, even outside this campaign's days and hours and the weekly limit."
                          action="Call now"
                          onConfirm={() => void callNow(u.id)}
                          trigger={<button type="button" className="btn-ghost h-7 shrink-0 px-2 text-xs" disabled={calling === u.id}>{calling === u.id ? "Calling…" : "Call now"}</button>}
                        />
                      )}
                    </span>
                    <span className="text-xs text-fg-3">
                      {due ? (p.status !== "running" ? "Due, but the campaign is paused" : held ? "Due, but calls are on hold" : "Due now") : `${theirTime(u.at, u.zone)}${why ? ` · ${why}` : ""}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {problem && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
        {p.results.length > 0 && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-2">How they ended</div>
            <ul className="space-y-1 text-sm">
              {p.results.slice(0, 6).map((r) => (
                <li key={r.result} className="flex justify-between gap-3">
                  <span className="truncate text-fg-2">{resultLabel(r.result)}</span>
                  <span className="font-mono tabular-nums">{r.n}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {p.recent.length > 0 && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-2">Latest calls</div>
            <ul className="divide-y divide-line">
              {p.recent.map((r) => (
                <li key={r.id}>
                  <Link href={`/calls?open=${r.id}`} className="flex items-center gap-2 py-2 text-sm hover:text-fg">
                    <span className={clsx("h-2 w-2 shrink-0 rounded-full", r.live ? "animate-pulse bg-emerald-500" : r.endReason && ["no_answer", "busy", "failed", "voicemail"].includes(r.endReason) ? "bg-fg-4" : "bg-accent")} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{r.contact || "Unknown"}</span>
                    <span className="shrink-0 text-xs text-fg-3">{r.live ? "On the phone" : r.endReason && ["no_answer", "busy", "failed", "voicemail"].includes(r.endReason) ? humanize(r.endReason) : humanize(r.outcome || "done")}{r.attempt > 1 ? ` · try ${r.attempt}` : ""}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        {p.people === 0 && <p className="text-sm text-fg-3">{p.status === "running" ? "Finding who to call…" : "Nobody has been added yet."}</p>}
      </div>
    </div>
  );
}
