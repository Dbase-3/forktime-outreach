"use client";

import { Megaphone, Pause, Play, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { describeTrigger } from "@outreach/core/campaign";
import { useQuery } from "@tanstack/react-query";
import { ApiError, ws } from "@/lib/api";
import { createCampaign, pauseCampaign, syncCampaign } from "@/lib/actions";
import { livePoll, useLiveConnected } from "@/lib/live";
import { update, useApp } from "@/lib/store";
import type { Campaign } from "@outreach/core/types";
import { STATUS } from "@/components/campaign/campaign-editor";
import { Badge, EmptyState, Notice, PageHeader } from "@/components/ui";

export default function CampaignsPage() {
  const app = useApp();
  const live = useLiveConnected();
  // Audience sizes and the first thing stopping each campaign, worked out on the server.
  // Refreshed while any is calling: the engine updates counts, and pauses or finishes campaigns by itself.
  const list = useQuery({
    queryKey: ["campaign-list", app.workspace.id, app.campaigns.map((c) => `${c.id}:${(c as { version?: number }).version}:${c.status}`).join()],
    queryFn: () => ws<(Campaign & { version: number; audienceCount: number; firstIssue: string | null })[]>("/campaigns"),
    refetchInterval: livePoll(app.campaigns.some((c) => c.status === "running") ? 10_000 : false, live),
  });
  const facts = new Map((list.data ?? []).map((c) => [c.id, c]));
  useEffect(() => {
    for (const c of list.data ?? []) syncCampaign(c);
  }, [list.data]);
  const [problem, setProblem] = useState<string | null>(null);
  const router = useRouter();
  const [query, setQuery] = useState("");

  // A campaign is an agent calling people: with no agent there's nothing to pick, so none is made (it used to
  // open a draft with an empty Agent box).
  const noAgents = app.flows.length === 0;
  const create = async (list?: string) => {
    if (noAgents) return;
    const agent = app.flows.find((f) => f.status === "live" && f.direction !== "inbound") ?? app.flows[0];
    try {
      const campaign = await createCampaign(agent?.id ?? "");
      // "Call this list" after an import (?new=1&list=…): the draft opens with that list already picked.
      if (list) update((s) => ({ ...s, campaigns: s.campaigns.map((c) => (c.id === campaign.id ? { ...c, audience: { ...c.audience, list } } : c)) }));
      router.push(`/campaigns/${campaign.id}`);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't create the campaign.");
    }
  };
  // Home's "Start a campaign" links here with ?new=1. Once only: effects run twice in development.
  const handled = useRef(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (handled.current || params.get("new") !== "1") return;
    handled.current = true;
    void create(params.get("list")?.trim() || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pause = async (id: string) => {
    setProblem(null);
    try {
      await pauseCampaign(id);
    } catch (err) {
      const issues = err instanceof ApiError ? (err.details as { issues?: string[] } | undefined)?.issues : undefined;
      setProblem(issues?.length ? issues.join(" ") : err instanceof Error ? err.message : "That didn't work.");
    }
  };
  const q = query.trim().toLowerCase();
  const shown = app.campaigns.filter((c) => !q || c.name.toLowerCase().includes(q));
  const newButton = noAgents ? <Link href="/agents?new=1" className="btn-primary"><Plus size={15} /> Create an agent</Link> : <button type="button" className="btn-primary" onClick={() => void create()}><Plus size={15} /> New campaign</button>;

  return (
    <div>
      <PageHeader title="Campaigns" subtitle="Pick an agent, who to call and when. Calls can go out once, or keep going as people qualify." actions={newButton} />
      {problem && <Notice className="mb-4" tone="danger" role="alert">{problem}</Notice>}
      {noAgents && app.campaigns.length === 0 ? (
        <EmptyState icon={<Megaphone size={20} />} title="Create an agent first" body="A campaign is an agent calling a list of people. Build the agent, then come back." action={<Link href="/agents?new=1" className="btn-primary">Create an agent</Link>} />
      ) : app.campaigns.length === 0 ? (
        <EmptyState icon={<Megaphone size={20} />} title="No campaigns yet" body="A campaign is an agent, a list of people and calling hours. Everything else is up to you." action={newButton} />
      ) : (
        <>
          {noAgents && <p className="mb-3 text-sm text-fg-2" role="status">A new campaign needs an agent to make the calls. Create an agent, then come back.</p>}
          <div className="relative mb-3 sm:w-72">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-4" />
            <input className="field pl-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search campaigns" aria-label="Search campaigns" />
          </div>
          <div className="card overflow-hidden">
            <table className="w-full table-fixed text-sm">
              <thead className="bg-subtle/60 text-left">
                <tr>
                  <th className="metric-label px-4 py-2.5 font-normal">Campaign</th>
                  <th className="metric-label hidden w-56 px-4 py-2.5 font-normal lg:table-cell">Calls</th>
                  <th className="metric-label hidden w-32 px-4 py-2.5 font-normal md:table-cell">People</th>
                  <th className="metric-label hidden w-32 px-4 py-2.5 font-normal sm:table-cell">Answered</th>
                  <th className="metric-label w-40 px-4 py-2.5 text-right font-normal">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((c) => {
                  const agent = app.flows.find((f) => f.id === c.agentId);
                  const count = facts.get(c.id)?.audienceCount;
                  const blocked = facts.get(c.id)?.firstIssue ?? undefined;
                  return (
                    <tr key={c.id} onClick={() => router.push(`/campaigns/${c.id}`)} className="cursor-pointer transition-colors hover:bg-subtle">
                      <td className="px-4 py-3">
                        <Link href={`/campaigns/${c.id}`} onClick={(e) => e.stopPropagation()} className="block truncate font-medium">{c.name}</Link>
                        <span className="block truncate text-xs text-fg-3">{agent?.name ?? "No agent"} · {c.audience.list ?? "All contacts"}</span>
                        {/* Why it paused itself, on the row (it was only a tooltip on the badge). */}
                        {c.status === "paused" && c.pausedReason && <span className="mt-0.5 block text-xs text-fg-3">Paused: {c.pausedReason}</span>}
                        {/* The same for a draft that can't start: it was only the play button's tooltip. */}
                        {c.status === "draft" && blocked && <span className="mt-0.5 block truncate text-xs text-fg-3">Can&apos;t start yet: {blocked}</span>}
                      </td>
                      <td className="hidden truncate px-4 py-3 text-fg-2 lg:table-cell">{c.mode === "always" ? describeTrigger(c.trigger, app.fieldDefs) : "Everyone once"}</td>
                      <td className="hidden px-4 py-3 font-mono text-xs md:table-cell">{count ?? <span className="skeleton inline-block h-3 w-8 rounded" />}</td>
                      <td className="hidden px-4 py-3 font-mono text-xs sm:table-cell">{facts.get(c.id)?.answered ?? c.answered} / {facts.get(c.id)?.called ?? c.called}</td>
                      <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <span className="inline-flex items-center gap-2">
                          <Badge tone={STATUS[c.status].tone} dot>{STATUS[c.status].label}</Badge>
                          {c.status === "running" ? (
                            <button type="button" className="btn-icon h-7 w-7" onClick={() => void pause(c.id)} aria-label="Pause"><Pause size={14} /></button>
                          ) : c.status === "done" ? (
                            <span className="h-7 w-7" aria-hidden />
                          ) : (
                            // Starting rings real people: it's done on the campaign's page, which asks first.
                            <Link href={`/campaigns/${c.id}`} className="btn-icon h-7 w-7" title={blocked ?? "Open it to start"} aria-label={`Open ${c.name} to start it`}><Play size={14} /></Link>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
