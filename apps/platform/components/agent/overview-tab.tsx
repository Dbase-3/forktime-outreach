"use client";

// The agent editor's first tab (owner 2026-12-18: "phone number is crucial and it gets hidden in the setup… land them
// on an about page"). Where the agent stands at a glance: its phone number (moved here from Setup; the header shows it
// on every tab too), which version calls use, the campaigns that call with it, its last calls, and "About this agent"
// (description, speaks for, used for; also moved from Setup). Setup keeps what changes how it talks.

import { useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowUpRight, Megaphone, Phone, PhoneCall, Radio, Settings2 } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { duration, humanize, relativeTime } from "@outreach/core/format";
import { numberOwner } from "@outreach/core/numbers";
import { displayNumber } from "@outreach/core/phone";
import type { Call, Direction, Flow } from "@outreach/core/types";
import { ws } from "@/lib/api";
import { setAgentNumber } from "@/lib/actions";
import { whoOnCall } from "@/lib/calls-view";
import { liveState, numberChip } from "@/lib/editor-view";
import { useApp } from "@/lib/store";
import { CallSheet, outcomeTone } from "../call-sheet";
import { NumberPicker } from "../numbers/number-picker";
import { Badge, Field, Segmented } from "../ui";

export const NUMBER_ANCHOR = "agent-number";
const RECENT = 5;

type Person = { name?: string };

export function OverviewTab({ flow, onEdit }: { flow: Flow; onEdit: (fn: (f: Flow) => Flow) => void }) {
  const app = useApp();
  const chip = numberChip(flow, app.numbers);
  const campaigns = app.campaigns.filter((c) => c.agentId === flow.id);
  return (
    <div className="space-y-4 p-4">
      <Card id={NUMBER_ANCHOR} icon={<Phone size={16} />} title="Phone number" line={chip.missing ? "Needs a number to go live" : undefined}>
        <p className="mb-3 text-sm text-fg-3">It makes and answers calls on this number. Each number belongs to one agent.</p>
        <NumberField flow={flow} />
      </Card>

      <Card icon={<Radio size={16} />} title={flow.status === "live" ? "Live" : "Draft"}>
        <p className="text-sm text-fg-2">{liveState(flow)}</p>
        <div className="mt-3 border-t border-line pt-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-sm font-medium"><Megaphone size={14} className="text-fg-3" aria-hidden /> Campaigns</div>
          {campaigns.length ? (
            <ul className="space-y-1">
              {campaigns.map((c) => (
                <li key={c.id}>
                  <Link href={`/campaigns/${c.id}`} className="-mx-2 flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-subtle">
                    <span className="min-w-0 flex-1 truncate text-fg">{c.name}</span>
                    <Badge tone={c.status === "running" ? "green" : "gray"} dot={c.status === "running"}>{humanize(c.status)}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-fg-3">
              {flow.direction === "inbound" ? "It answers calls, so it needs no campaign." : "No campaign calls with it yet."}
              {flow.direction !== "inbound" && <> <Link href="/campaigns?new=1" className="font-medium text-fg underline-offset-4 hover:underline">New campaign</Link></>}
            </p>
          )}
        </div>
      </Card>

      <RecentCalls flow={flow} />

      <Card icon={<Settings2 size={16} />} title="About this agent">
        <div className="space-y-5">
          <Field label="Description" hint="One line, shown in the agents list.">
            <input className="field" value={flow.description} onChange={(e) => onEdit((f) => ({ ...f, description: e.target.value }))} placeholder="What this agent is for" />
          </Field>
          <SpeaksFor flow={flow} onEdit={onEdit} />
          <div>
            <span className="label">Used for</span>
            <Segmented<Direction>
              value={flow.direction}
              onChange={(direction) => onEdit((f) => ({ ...f, direction }))}
              options={[
                { value: "outbound", label: "Making calls" },
                { value: "inbound", label: "Answering" },
                { value: "both", label: "Both" },
              ]}
            />
          </div>
          {/* No time zone here (owner 2026-12-18: "agent is stateless"): calls go by each person's clock, set on the
              campaign; calls to the business and test calls by the workspace's (Settings → General). */}
        </div>
      </Card>
    </div>
  );
}

/** One card, always open, in the same build as Setup's folding cards. `line` = something to fix, with the amber dot. */
function Card({ id, icon, title, line, action, children }: { id?: string; icon: ReactNode; title: string; line?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-4 rounded-xl border border-card-line bg-card shadow-card">
      <div className="flex items-center gap-3 rounded-t-xl bg-card-head px-4 py-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-2" aria-hidden>{icon}</span>
        <span className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-fg">{title}</h3>
          {line && (
            <span className="mt-0.5 flex items-center gap-1.5 text-sm text-fg-2">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden />
              {line}
            </span>
          )}
        </span>
        {action}
      </div>
      <div className="border-t border-card-line p-4">{children}</div>
    </section>
  );
}

/** Its last few calls (test calls too, marked), each opening the call drawer; all of them on the Calls page. */
function RecentCalls({ flow }: { flow: Flow }) {
  const app = useApp();
  const [openId, setOpenId] = useState<string | null>(null);
  const body = { agentId: flow.id, page: 1, pageSize: RECENT };
  const list = useQuery({
    queryKey: ["calls", app.workspace.id, body],
    queryFn: () => ws<{ rows: Call[]; contacts: Record<string, Person>; total: number }>("/calls/query", { body }),
  });
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  return (
    <Card
      icon={<PhoneCall size={16} />}
      title="Recent calls"
      action={total > 0 ? <Link href={`/calls?agent=${flow.id}`} className="btn-ghost h-7 px-2 text-xs">See all {total.toLocaleString()}</Link> : undefined}
    >
      {list.isLoading ? (
        <div className="space-y-2">{Array.from({ length: 3 }, (_, i) => <span key={i} className="skeleton block h-10 rounded-lg" />)}</div>
      ) : list.isError ? (
        <p className="text-sm text-fg-3">Couldn&apos;t load its calls. <button type="button" className="font-medium text-fg underline-offset-4 hover:underline" onClick={() => void list.refetch()}>Try again</button></p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-fg-3">No calls yet. Talk to it in Preview: test calls show up here too.</p>
      ) : (
        <ul className="-mx-2 divide-y divide-line">
          {rows.map((call) => {
            const person = call.contactId ? list.data?.contacts[call.contactId] : undefined;
            const Dir = call.direction === "inbound" ? ArrowDownLeft : ArrowUpRight;
            return (
              <li key={call.id}>
                <button type="button" onClick={() => setOpenId(call.id)} className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-subtle">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-sm font-medium">
                      <span className="truncate">{whoOnCall(call, person?.name, displayNumber)}</span>
                      <Dir size={13} className="shrink-0 text-fg-4" role="img" aria-label={call.direction === "inbound" ? "Called in" : "We called"} />
                    </span>
                    <span className="block truncate text-xs text-fg-3">
                      {[call.live ? "Now" : relativeTime(call.startedAt), call.test ? "Test call" : null, call.live ? "in progress" : duration(call.durationSec)].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {call.live ? <Badge tone="green" dot>Live</Badge> : <Badge tone={outcomeTone(call.outcome)}>{humanize(call.outcome)}</Badge>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <CallSheet callId={openId} onClose={() => setOpenId(null)} />
    </Card>
  );
}

/** The company the agent says it's from ({business}). Blank = the workspace's own name, shown as the placeholder. */
function SpeaksFor({ flow, onEdit }: { flow: Flow; onEdit: (fn: (f: Flow) => Flow) => void }) {
  const app = useApp();
  const own = app.settings.businessName || "your business";
  return (
    <Field label="Speaks for" hint={`The company it says it's from, as {business}. Leave blank for ${own}.`}>
      <input className="field" value={flow.business ?? ""} maxLength={120} onChange={(e) => onEdit((f) => ({ ...f, business: e.target.value }))} placeholder={own} />
    </Field>
  );
}

/** The agent's number. A taken one can be clicked (to see who has it) but is never saved. */
function NumberField({ flow }: { flow: Flow }) {
  const app = useApp();
  const [pending, setPending] = useState<string | null>(null);
  const [liveNote, setLiveNote] = useState(false);
  const [numberProblem, setNumberProblem] = useState<string | null>(null);
  return (
    <>
      <NumberPicker
        numbers={app.numbers}
        flows={app.flows}
        exceptFlowId={flow.id}
        value={pending ?? flow.numberId}
        onChange={(id) => {
          if (id && numberOwner(app.flows, id, flow.id)) {
            setPending(id);
            return;
          }
          if (!id && flow.status === "live") {
            setLiveNote(true);
            return;
          }
          setLiveNote(false);
          setPending(null);
          setNumberProblem(null);
          // The number is saved on its own route (the draft save leaves it out), so it really changes on the server.
          void setAgentNumber(flow.id, id ?? null).catch((err) => setNumberProblem(err instanceof Error ? err.message : "Couldn't change the number."));
        }}
      />
      {liveNote && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">A live agent needs a number. Switch it to draft first, or pick another number.</p>}
      {numberProblem && <p className="mt-2 text-xs text-rose-700 dark:text-rose-400">{numberProblem}</p>}
    </>
  );
}

