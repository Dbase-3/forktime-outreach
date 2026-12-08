"use client";

// Numbers that need documents (Australia, the UK, NZ…; owner 2026-12-02). The customer asks from Get a number;
// the Minti team buys the number in Telnyx by hand and gives it to the workspace on /numbers/requests.
// `WaitingRequests` is the customer's view, `TeamRequests` the team's (MINTI_TEAM_EMAILS only; the API checks).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Inbox, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { relativeTime } from "@outreach/core/format";
import { KIND_LABEL, type NumberKind } from "@outreach/core/numbers";
import { ApiError, request, ws } from "@/lib/api";
import { refreshNumbers } from "@/lib/actions";
import { useApp } from "@/lib/store";
import { Badge, EmptyState } from "../ui";

const countryName = (code: string) => {
  try {
    return new Intl.DisplayNames(undefined, { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

const kindLabel = (kind: string) => KIND_LABEL[kind as NumberKind]?.toLowerCase() ?? kind;

type Waiting = { id: string; country: string; kind: string; area: string | null; askedAt: string };

export const waitingKey = (wsId: string) => ["number-requests", wsId];

/** This workspace's open requests to the team. */
export function useWaitingRequests() {
  const app = useApp();
  return useQuery({ queryKey: waitingKey(app.workspace.id), queryFn: () => ws<Waiting[]>("/numbers/requests"), refetchInterval: 60_000, refetchOnWindowFocus: true });
}

/** On Numbers: what this workspace asked the team for. When one is done, the numbers are loaded again. */
export function WaitingRequests() {
  const { data } = useWaitingRequests();
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!data) return;
    const now = new Set(data.map((r) => r.id));
    if (seen.current && [...seen.current].some((id) => !now.has(id))) void refreshNumbers().catch(() => undefined);
    seen.current = now;
  }, [data]);
  if (!data?.length) return null;
  return (
    <div className="mb-4 rounded-lg border border-line bg-surface px-4 py-3">
      <div className="metric-label">Waiting for the phone company</div>
      <ul className="mt-2 space-y-1.5">
        {data.map((r) => (
          <li key={r.id} className="flex items-start gap-2 text-sm">
            <Clock size={15} className="mt-0.5 shrink-0 text-fg-3" aria-hidden />
            <span>
              A {kindLabel(r.kind)} number in {countryName(r.country)}
              {r.area ? ` (area ${r.area})` : ""}, asked {relativeTime(r.askedAt)}. <span className="text-fg-3">We&apos;re setting it up with you by email; it shows here when it&apos;s ready.</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

type TeamRow = {
  id: string;
  status: "open" | "done" | "cancelled";
  workspace: { id: string; name: string; numbers: number; subscribed?: boolean; exempt?: boolean };
  country: string;
  countryName: string;
  kind: string;
  area: string | null;
  note: string | null;
  email: string | null;
  documents: string[];
  askedAt: string;
  closedAt?: string | null;
  closedBy?: string | null;
  closedReason?: string | null;
  e164?: string | null;
};

const TEAM_KEY = ["team", "number-requests"];

/** /numbers/requests: every workspace's requests, for the Minti team. */
export function TeamRequests() {
  const { data, error } = useQuery({ queryKey: TEAM_KEY, queryFn: () => request<TeamRow[]>("/team/number-requests"), refetchOnWindowFocus: true, retry: false });
  if (error) return <p className="text-sm text-rose-700 dark:text-rose-400">{error instanceof ApiError && error.status === 403 ? "This page is for the Minti team." : error.message}</p>;
  if (!data) return <div className="skeleton h-48 w-full rounded-xl" />;
  const open = data.filter((r) => r.status === "open");
  const closed = data.filter((r) => r.status !== "open");
  return (
    <div className="space-y-8">
      {open.length === 0 ? (
        <EmptyState icon={<Inbox size={20} />} title="No requests waiting" body="When a customer asks for a number that needs documents, it shows here and you get an email." />
      ) : (
        <ul className="space-y-3">
          {open.map((r) => <OpenRequest key={r.id} r={r} />)}
        </ul>
      )}
      {closed.length > 0 && (
        <section>
          <h2 className="metric-label mb-2">Closed</h2>
          <div className="card divide-y divide-line">
            {closed.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                <Badge tone={r.status === "done" ? "green" : "gray"}>{r.status === "done" ? "Given" : "Closed"}</Badge>
                <span className="font-medium">{r.workspace.name}</span>
                <span className="text-fg-3">
                  {r.countryName} {kindLabel(r.kind)}
                </span>
                <span className="min-w-0 flex-1 truncate">{r.status === "done" ? <span className="font-mono">{r.e164}</span> : <span className="text-fg-2">{r.closedReason || "No reason given"}</span>}</span>
                <span className="text-xs text-fg-3">
                  {r.closedAt ? relativeTime(r.closedAt) : ""}
                  {r.closedBy ? ` · ${r.closedBy}` : ""}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function OpenRequest({ r }: { r: TeamRow }) {
  const queries = useQueryClient();
  const [e164, setE164] = useState("");
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const done = () => void queries.invalidateQueries({ queryKey: TEAM_KEY });
  const attach = useMutation({
    mutationFn: () => request<{ number: { display: string }; emailed: boolean }>(`/team/number-requests/${r.id}/attach`, { body: { e164: e164.replace(/[\s()-]/g, "") } }),
    onSuccess: (res) => {
      setResult(`${res.number.display} is in ${r.workspace.name}. ${res.emailed ? `${r.email} was emailed.` : "No email went out: tell them yourself."}`);
      done();
    },
  });
  const cancel = useMutation({ mutationFn: () => request(`/team/number-requests/${r.id}/cancel`, { body: { reason } }), onSuccess: done });
  const problem = (attach.error ?? cancel.error) as Error | null;
  // A workspace that doesn't pay is never charged for a number (review B13).
  const next = r.workspace.exempt ? `Their number ${r.workspace.numbers + 1}: no charge (they don't pay)` : r.workspace.numbers === 0 ? "Their first number: included in the plan" : `Their number ${r.workspace.numbers + 1}: charged as an extra`;
  return (
    <li className="card space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-base font-medium">
            {r.countryName} · {kindLabel(r.kind)}
            {r.area ? ` · area ${r.area}` : ""}
          </div>
          <div className="mt-0.5 text-sm text-fg-2">
            {r.workspace.name}
            {r.email && (
              <>
                {" · "}
                <a className="underline underline-offset-2" href={`mailto:${r.email}`}>{r.email}</a>
              </>
            )}
            {" · "}asked {relativeTime(r.askedAt)}
          </div>
        </div>
        {r.workspace.subscribed === false ? <Badge tone="amber">Not subscribed</Badge> : <Badge tone="green">{r.workspace.exempt ? "Doesn't pay" : "Subscribed"}</Badge>}
      </div>
      {r.note && <p className="rounded-md bg-subtle px-3 py-2 text-sm">&ldquo;{r.note}&rdquo;</p>}
      {r.documents.length > 0 && (
        <div className="text-sm">
          <span className="text-fg-3">Telnyx needs: </span>
          {r.documents.join(" · ")}
        </div>
      )}
      <p className="text-sm text-fg-3">{next}. Buy it in Telnyx with its requirement group and no connection (Minti moves it onto its own), then attach it here.</p>
      {result ? (
        <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status">{result}</p>
      ) : (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (e164.trim()) attach.mutate();
          }}
        >
          <input className="field h-9 w-56 font-mono" value={e164} onChange={(e) => setE164(e.target.value)} placeholder="+61 2 9123 4567" aria-label="The number bought in Telnyx" inputMode="tel" />
          <button type="submit" className="btn-primary h-9 px-3 text-sm" disabled={attach.isPending || !e164.trim()}>
            {attach.isPending && <Loader2 size={14} className="animate-spin" />} Give it to {r.workspace.name}
          </button>
          {!closing && (
            <button type="button" className="btn-ghost h-9 px-3 text-sm" onClick={() => setClosing(true)}>
              Close without a number
            </button>
          )}
        </form>
      )}
      {closing && !result && (
        <div className="flex flex-wrap items-center gap-2">
          <input className="field h-9 min-w-0 flex-1 text-sm" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why (only the team sees this)" aria-label="Why it's closed" />
          <button type="button" className="btn-secondary h-9 px-3 text-sm" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            {cancel.isPending && <Loader2 size={14} className="animate-spin" />} Close request
          </button>
          <button type="button" className="btn-ghost h-9 px-3 text-sm" onClick={() => setClosing(false)}>
            Keep it open
          </button>
        </div>
      )}
      {problem && <p className="text-sm text-rose-700 dark:text-rose-400">{problem.message}</p>}
    </li>
  );
}
