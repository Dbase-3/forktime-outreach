"use client";

// An agent's call link (owner 2026-12-11, AppSumo build step 4): another app sends a phone number to it and the
// agent calls them. It is a campaign of the agent's own (API: /agents/:id/call-link), so calling hours in their time
// zone, tries and the do-not-call list hold; those are changed on that campaign's page.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2, Loader2, Pause, Play } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { hoursLabel } from "@outreach/core/transfer";
import type { Flow } from "@outreach/core/types";
import { adoptCampaign, pauseCampaign, startCampaign } from "@/lib/actions";
import { ApiError, ws } from "@/lib/api";
import { useApp, useCanManage } from "@/lib/store";
import { Badge } from "../ui";

export type LinkOut = {
  campaign: { id: string; name: string; status: "draft" | "running" | "paused" | "done"; version: number; pausedReason: string | null; days: number[]; startHour: number; endHour: number; anyTime: boolean; attempts: number } | null;
  url: string | null;
};

const clock = (h: number) => `${String(h).padStart(2, "0")}:00`;
const EXAMPLE = `{ "phone": "+14165550123", "name": "Sam Lee", "purpose": "Asked for a quote on the website" }`;

/** The agent's call link (owners and admins only; null for others). Shared with the Tools tab's card line. */
export function useCallLink(flowId: string): { data: LinkOut | undefined; key: readonly unknown[]; canManage: boolean } {
  const app = useApp();
  const canManage = useCanManage();
  const key = ["call-link", app.workspace.id, flowId] as const;
  const { data } = useQuery({ queryKey: key, queryFn: () => ws<LinkOut>(`/agents/${flowId}/call-link`), enabled: canManage });
  return { data, key, canManage };
}

export function CallLinkSection({ flow, bare }: { flow: Flow; /** Inside a card that has the title. */ bare?: boolean }) {
  const queries = useQueryClient();
  const { data, key, canManage } = useCallLink(flow.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!canManage) return null; // anyone with the link can have the agent call a number: owners and admins only
  const c = data?.campaign ?? null;
  const answersOnly = flow.direction === "inbound";

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await queries.invalidateQueries({ queryKey: key });
    } catch (err) {
      const issues = err instanceof ApiError ? ((err.details as { issues?: string[] } | undefined)?.issues ?? []) : [];
      setError(issues.length ? issues.join(" ") : err instanceof ApiError ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const make = () =>
    run(async () => {
      const out = await ws<LinkOut>(`/agents/${flow.id}/call-link`, { method: "POST" });
      if (out.campaign) await adoptCampaign(out.campaign.id);
    });
  const turnOn = () => {
    if (!c) return;
    if (!window.confirm(`Turn on ${flow.name}'s call link? From now on, anyone with the link can have ${flow.name} call a number, inside its calling hours.`)) return;
    void run(async () => {
      await adoptCampaign(c.id);
      await startCampaign(c.id);
    });
  };
  const copy = async () => {
    if (!data?.url) return;
    await navigator.clipboard.writeText(data.url).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section>
      {!bare && <h3 className="eyebrow mb-1">Call link</h3>}
      <p className="mb-3 text-sm text-fg-3">Send a phone number to this link from Zapier, GoHighLevel, a website form or your own app, and {flow.name} calls them.</p>
      {answersOnly ? (
        <p className="rounded-lg bg-subtle px-3.5 py-2.5 text-sm text-fg-2">{flow.name} only answers calls. To give it a call link, set “Used for” on Setup to making calls too.</p>
      ) : !data ? (
        <div className="flex items-center gap-2 text-sm text-fg-3"><Loader2 size={14} className="animate-spin" /> Loading…</div>
      ) : !c ? (
        <button type="button" className="btn-secondary" onClick={() => void make()} disabled={busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />} Make a call link
        </button>
      ) : (
        <div className="rounded-xl border border-line">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
            <code className="min-w-0 flex-1 truncate font-mono text-sm">{data.url}</code>
            <button type="button" className="btn-ghost h-8 shrink-0 px-2" onClick={() => void copy()} aria-label="Copy the link">
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
            <div className="min-w-0 text-sm">
              {c.status === "running" ? <Badge tone="green" dot>On</Badge> : <Badge tone="gray">{c.status === "paused" ? "Paused" : "Off"}</Badge>}
              <span className="ml-2 text-fg-3">
                {c.anyTime ? "Calls straight away" : `Calls ${hoursLabel({ days: c.days, from: clock(c.startHour), to: clock(c.endHour) })}, their time`} · {c.attempts} {c.attempts === 1 ? "try" : "tries"}
              </span>
            </div>
            {c.status === "running" ? (
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run(async () => (await adoptCampaign(c.id), await pauseCampaign(c.id)))}>
                {busy ? <Loader2 size={14} className="animate-spin" /> : <Pause size={14} />} Pause
              </button>
            ) : (
              c.status !== "done" && (
                <button type="button" className="btn-primary" disabled={busy} onClick={turnOn}>
                  {busy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />} Turn on
                </button>
              )
            )}
          </div>
          {c.pausedReason && <p className="px-3 pb-2.5 text-sm text-amber-800 dark:text-amber-400">{c.pausedReason}</p>}
          <details className="border-t border-line">
            <summary className="cursor-pointer px-3 py-2.5 text-sm font-medium">How to send a number</summary>
            <div className="space-y-2 px-3 pb-3 text-sm text-fg-2">
              <p>POST JSON (or form fields) to the link. Only the phone number is needed, with its country code.</p>
              <pre className="overflow-auto rounded-lg bg-subtle p-2.5 font-mono text-xs leading-5">{EXAMPLE}</pre>
              <p className="text-fg-3">Also: <code className="font-mono">email</code>, <code className="font-mono">delay</code> (like 5m or 2h, to wait first), and any contact field by its name. Someone already waiting isn&rsquo;t called twice.</p>
            </div>
          </details>
          <div className="border-t border-line px-3 py-2.5 text-sm">
            <Link href={`/campaigns/${c.id}`} className="font-medium text-accent hover:underline">Calling hours, tries and who it called</Link>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400">{error}</p>}
    </section>
  );
}
