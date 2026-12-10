"use client";

// What calls cost us (owner 2026-12-11), for the Minti team only: the API refuses everyone else (`/team/costs`).
// Each finished call is priced when it ends (core call-cost); this shows per minute overall, where the money goes,
// phone vs browser calls, by voice company and country, and the latest calls. Never shown to a workspace.

import { useQuery } from "@tanstack/react-query";
import { Receipt } from "lucide-react";
import { useState } from "react";
import { relativeTime } from "@outreach/core/format";
import type { CostPart } from "@outreach/core/call-cost";
import { ApiError, request } from "@/lib/api";
import { Badge, EmptyState, Segmented } from "../ui";

type Group = { key: string; calls: number; usd: number; minutes: number; perMinute: number; estimated: number; parts: Record<CostPart, number> };
type Recent = { id: string; workspace: string; startedAt: string; durationSec: number; kind: string; country: string | null; test: boolean; voice: string; usd: number; perMinute: number; estimated: boolean; parts: Record<CostPart, number> };
type Costs = { days: number; asOf: string; capped: boolean; overall: Group; byKind: Group[]; byVoice: Group[]; byCountry: Group[]; recent: Recent[] };

const PART_LABEL: Record<CostPart, string> = {
  model: "AI model (Claude)",
  voice: "Voice (ElevenLabs / Fish)",
  listening: "Listening (Soniox)",
  agent: "Agent session (LiveKit)",
  phone: "Phone line (LiveKit SIP + Telnyx)",
  recording: "Recording (LiveKit)",
};
const KIND_LABEL: Record<string, string> = { browser: "Browser test calls", phone_out: "Phone, outbound", phone_in: "Phone, inbound" };
const VOICE_LABEL: Record<string, string> = { elevenlabs: "ElevenLabs", fishaudio: "Fish Audio", unknown: "Not reported" };
const countryName = (code: string) => {
  if (code === "browser") return "Browser (no phone)";
  if (code === "unknown") return "Unknown";
  try {
    return new Intl.DisplayNames(undefined, { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

/** $0.0725 below a dollar (cents matter here), $12.40 above. */
export const usd = (n: number) => (Math.abs(n) < 1 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
const mins = (sec: number) => (sec < 60 ? `${Math.round(sec)} s` : `${Math.floor(sec / 60)} min ${Math.round(sec % 60)} s`);

export function CallCosts() {
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const { data, error } = useQuery({ queryKey: ["team-costs", days], queryFn: () => request<Costs>(`/team/costs?days=${days}`), retry: false });
  if (error) return <p className="text-sm text-rose-700 dark:text-rose-400">{error instanceof ApiError && error.status === 403 ? "This page is for the Minti team." : error.message}</p>;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented value={days} onChange={setDays} options={[{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }]} />
        {data && <span className="text-xs text-fg-3">List prices of {data.asOf}, in US dollars</span>}
      </div>
      {!data ? (
        <div className="skeleton h-64 w-full rounded-xl" />
      ) : data.overall.calls === 0 ? (
        <EmptyState icon={<Receipt size={20} />} title="No priced calls yet" body="Calls are priced when they end. Calls from before 11 Dec 2026 have no price." />
      ) : (
        <>
          <Headline data={data} />
          <Breakdown g={data.overall} />
          <div className="grid gap-4 lg:grid-cols-3">
            <GroupTable title="By kind of call" rows={data.byKind} label={(k) => KIND_LABEL[k] ?? k} />
            <GroupTable title="By voice company" rows={data.byVoice} label={(k) => VOICE_LABEL[k] ?? k} />
            <GroupTable title="By country" rows={data.byCountry} label={countryName} />
          </div>
          <RecentCalls rows={data.recent} />
        </>
      )}
    </div>
  );
}

function Headline({ data }: { data: Costs }) {
  const o = data.overall;
  const figures = [
    { label: "Per minute", value: usd(o.perMinute) },
    { label: "Spent", value: usd(o.usd) },
    { label: "Talk time", value: `${o.minutes.toLocaleString()} min` },
    { label: "Calls", value: o.calls.toLocaleString() },
  ];
  return (
    <div className="card p-4">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {figures.map((f) => (
          <div key={f.label}>
            <div className="metric-label">{f.label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{f.value}</div>
          </div>
        ))}
      </div>
      {(o.estimated > 0 || data.capped) && (
        <p className="mt-3 text-xs text-fg-3">
          {o.estimated > 0 && `${o.estimated} of ${o.calls} calls are estimated (no usage report from the agent, or a model, voice or country not in the price list). `}
          {data.capped && "Only the newest 5,000 calls are counted."}
        </p>
      )}
    </div>
  );
}

/** Where the money goes: each part's share, as one-colour bars (magnitude, not identity). */
function Breakdown({ g }: { g: Group }) {
  const parts = (Object.keys(PART_LABEL) as CostPart[]).map((k) => ({ k, usd: g.parts[k] ?? 0 })).sort((a, b) => b.usd - a.usd);
  const total = parts.reduce((a, p) => a + p.usd, 0) || 1;
  return (
    <section className="card p-4">
      <h2 className="metric-label mb-3">Where a minute goes</h2>
      <ul className="space-y-2.5">
        {parts.map((p) => {
          const share = p.usd / total;
          return (
            <li key={p.k} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[14rem_minmax(0,1fr)_7rem]">
              <span className="truncate">{PART_LABEL[p.k]}</span>
              <span className="order-3 col-span-2 h-2 rounded-full bg-subtle sm:order-none sm:col-span-1" title={`${Math.round(share * 100)}%`}>
                <span className="block h-2 rounded-full bg-accent" style={{ width: `${Math.max(share * 100, p.usd > 0 ? 1 : 0)}%` }} />
              </span>
              <span className="text-right tabular-nums text-fg-2">
                {usd(g.minutes > 0 ? p.usd / g.minutes : 0)}
                <span className="text-fg-3"> · {Math.round(share * 100)}%</span>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function GroupTable({ title, rows, label }: { title: string; rows: Group[]; label: (key: string) => string }) {
  return (
    <section className="card overflow-hidden">
      <h2 className="metric-label px-4 pt-3">{title} · answered calls</h2>
      <table className="mt-2 w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-fg-3">
            <th className="px-4 py-1.5 font-medium" />
            <th className="whitespace-nowrap px-2 py-1.5 text-right font-medium">Per min</th>
            <th className="px-4 py-1.5 text-right font-medium">Calls</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="w-full px-4 py-2">{label(r.key)}</td>
              <td className="px-2 py-2 text-right tabular-nums">{r.minutes > 0 ? usd(r.perMinute) : "–"}</td>
              <td className="px-4 py-2 text-right tabular-nums text-fg-2">{r.calls}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function RecentCalls({ rows }: { rows: Recent[] }) {
  return (
    <section className="card overflow-hidden">
      <h2 className="metric-label px-4 pt-3">Latest calls</h2>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[40rem] text-sm">
          <thead>
            <tr className="text-left text-xs text-fg-3">
              <th className="px-4 py-1.5 font-medium">Workspace</th>
              <th className="px-2 py-1.5 font-medium">Call</th>
              <th className="px-2 py-1.5 text-right font-medium">Length</th>
              <th className="px-2 py-1.5 text-right font-medium">Cost</th>
              <th className="px-4 py-1.5 text-right font-medium">Per min</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="max-w-[12rem] truncate px-4 py-2">
                  {r.workspace || "–"}
                  <div className="text-xs text-fg-3">{relativeTime(r.startedAt)}</div>
                </td>
                <td className="px-2 py-2">
                  <span className="text-fg-2">{KIND_LABEL[r.kind] ?? r.kind}</span>
                  {r.country && <span className="text-fg-3"> · {r.country}</span>}
                  <span className="text-fg-3"> · {VOICE_LABEL[r.voice] ?? r.voice}</span>
                  {r.test && r.kind !== "browser" && <Badge tone="gray">Test</Badge>}
                </td>
                <td className="px-2 py-2 text-right tabular-nums text-fg-2">{mins(r.durationSec)}</td>
                <td className="px-2 py-2 text-right tabular-nums">
                  {usd(r.usd)}
                  {r.estimated && <span className="ml-1 text-xs text-fg-3" title="Estimated">≈</span>}
                </td>
                <td className="px-4 py-2 text-right tabular-nums text-fg-2">{r.durationSec > 0 ? usd(r.perMinute) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
