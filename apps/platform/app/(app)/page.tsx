"use client";

// Home: one request (GET /home) carries the figures, each agent's numbers and
// trend, the recent calls and who's due next. Live calls refresh it.

import clsx from "clsx";
import { ArrowRight, ArrowUpRight, Bot, CalendarCheck, CalendarClock, Check, Phone, Plus, Users, X, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { dayLabel, duration, humanize, relativeTime } from "@outreach/core/format";
import { isWin } from "@outreach/core/stats";
import { useHome, type HomeData } from "@/lib/home";
import { useApp, type Loaded } from "@/lib/store";
import { PROVIDER_LABEL, voiceById } from "@outreach/core/voices";
import type { Flow } from "@outreach/core/types";
import { AreaChart, Legend, Sparkline, type Series } from "@/components/charts";
import { CallSheet, outcomeTone } from "@/components/call-sheet";
import { IncludedNumberCard } from "@/components/numbers/included-number";
import { FreePlanCard, useBilling, useLiveHeld } from "@/components/billing";
import { onFreePlan } from "@outreach/core/billing";
import { setupSteps } from "@/lib/setup-steps";
import { Avatar, Badge, EmptyState, Segmented } from "@/components/ui";

const SERIES: Series[] = [
  { key: "calls", label: "Calls", color: "rgb(var(--series-1))" },
  { key: "wins", label: "Booked or done", color: "rgb(var(--series-2))" },
];

export default function HomePage() {
  const app = useApp();
  const [open, setOpen] = useState<string | null>(null);
  const now = useMemo(() => new Date(), []);
  const home = useHome();
  const data = home.data;
  const setup = useSetup(app, data);
  // Until the first real call there is nothing to chart: the setup steps take that room instead of empty graphs
  // and a row of shortcuts that say the same thing.
  const quiet = setup.showing && setup.realCalls === 0;
  return (
    <div className="space-y-10">
      <IncludedNumberCard />
      {setup.showing && <SetupCard setup={setup} />}
      <FreePlanCard />
      <StatusStrip app={app} data={data} />
      {!setup.showing && <QuickActions />}
      {/* With no agent yet the setup card already says "create one": no second empty box saying it again. */}
      {!(setup.showing && app.flows.length === 0) && <Agents app={app} data={data} now={now} onOpen={setOpen} />}
      {home.isError ? <p className="text-sm text-fg-2">Couldn&apos;t load the figures. <button type="button" className="text-accent hover:underline" onClick={() => void home.refetch()}>Try again</button></p> : quiet ? null : <Insights data={data} now={now} onOpen={setOpen} />}
      <CallSheet callId={open} onClose={() => setOpen(null)} />
    </div>
  );
}

// ---- Get set up: the order of things, until the workspace is really running (lib/setup-steps.ts) ----

const SETUP_HIDDEN = "minti.setup.hidden";

function useSetup(app: Loaded, data?: HomeData) {
  const { data: billing } = useBilling();
  // "Hide" is remembered per workspace in this browser; the steps themselves are read from the workspace.
  const [hidden, setHidden] = useState(true); // true until read, so it never flashes for someone who hid it
  useEffect(() => {
    try {
      setHidden(window.localStorage.getItem(`${SETUP_HIDDEN}.${app.workspace.id}`) === "1");
    } catch {
      setHidden(false);
    }
  }, [app.workspace.id]);
  const hide = () => {
    setHidden(true);
    try {
      window.localStorage.setItem(`${SETUP_HIDDEN}.${app.workspace.id}`, "1");
    } catch {
      // Private window: it's back on the next visit.
    }
  };
  const realCalls = (data?.windows["14"].calls ?? 0) + (data?.recent.length ?? 0);
  const result = setupSteps({
    agents: app.flows.map((f) => ({ id: f.id, status: f.status === "live" ? "live" : "draft", direction: f.direction })),
    anyCall: app.counts.calls > 0,
    realCalls,
    contacts: app.counts.contacts,
    campaigns: app.campaigns.map((c) => ({ status: c.status })),
    free: billing ? onFreePlan(billing) : false,
  });
  // Shown once the figures are in (so "done" is never wrong for a moment), until every step is done or it's hidden.
  return { ...result, realCalls, showing: Boolean(data) && !hidden && !result.allDone, hide };
}

function SetupCard({ setup }: { setup: ReturnType<typeof useSetup> }) {
  const { steps, next } = setup;
  const doneCount = steps.filter((s) => s.done).length;
  return (
    <section className="card overflow-hidden" aria-label="Get set up">
      <div className="flex items-start gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
        <div className="min-w-0 flex-1">
          <div className="metric-label">Get set up</div>
          <h2 className="mt-1.5 text-base font-semibold tracking-[-0.01em]">{doneCount === 0 ? "Your first agent is a few minutes away" : `${doneCount} of ${steps.length} done`}</h2>
        </div>
        <button type="button" className="btn-icon -mr-1.5 -mt-1.5 shrink-0" onClick={setup.hide} aria-label="Hide these steps">
          <X size={15} />
        </button>
      </div>
      <div className="mx-4 mt-3 h-1.5 overflow-hidden rounded-full bg-muted sm:mx-5" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={doneCount}>
        <div className="h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
      </div>
      <ol className="mt-3 divide-y divide-line border-t border-line">
        {steps.map((step, i) => {
          const isNext = step.id === next?.id;
          return (
            <li key={step.id} className={clsx("flex items-start gap-3 px-4 py-3 sm:px-5", isNext && "bg-subtle/60")}>
              <span
                className={clsx(
                  "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs",
                  step.done ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : isNext ? "bg-accent text-background" : "border border-line-strong bg-surface text-fg-3",
                )}
              >
                {step.done ? <Check size={13} strokeWidth={3} aria-label="Done" /> : i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className={clsx("text-sm font-medium", step.done ? "text-fg-3" : "text-fg")}>{step.title}</div>
                {/* Only the next step explains itself: one thing to read, one button to press. */}
                {isNext && <p className="mt-0.5 text-sm leading-relaxed text-fg-3">{step.detail}</p>}
              </div>
              {isNext && (
                <Link href={step.href} className="btn-primary shrink-0 max-sm:hidden">
                  {step.action}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
      {next && (
        <div className="border-t border-line p-3 sm:hidden">
          <Link href={next.href} className="btn-primary h-10 w-full">
            {next.action}
          </Link>
        </div>
      )}
    </section>
  );
}

// ---- Top strip: the few things you check first ----

function StatusStrip({ app, data }: { app: Loaded; data?: HomeData }) {
  const live = data?.liveNow ?? 0;
  const held = useLiveHeld();
  const liveAgents = app.flows.filter((f) => f.status === "live").length;
  const items: { label: string; value: ReactNode }[] = [
    { label: "Agents live", value: held ? <span className="text-fg-3">0 · paused, plan ended</span> : liveAgents },
    { label: "On a call now", value: data ? <span className={clsx(live > 0 && "text-emerald-700 dark:text-emerald-400")}>{live}</span> : "…" },
    { label: "Calls today", value: data ? data.today : "…" },
    {
      // What's true for this workspace, not a fixed "all systems normal" (review 2026-12-16).
      label: "Status",
      value: held ? (
        <span className="flex items-center gap-1.5 font-mono text-2xs font-medium uppercase tracking-[0.08em] text-amber-700 dark:text-amber-400">
          <span className="h-1.5 w-1.5 rounded-[1px] bg-amber-500" /> Paused · plan ended
        </span>
      ) : liveAgents > 0 ? (
        <span className="flex items-center gap-1.5 font-mono text-2xs font-medium uppercase tracking-[0.08em] text-emerald-700 dark:text-emerald-400">
          <span className="h-1.5 w-1.5 rounded-[1px] bg-emerald-500" /> Taking calls
        </span>
      ) : (
        <span className="flex items-center gap-1.5 font-mono text-2xs font-medium uppercase tracking-[0.08em] text-fg-3">
          <span className="h-1.5 w-1.5 rounded-[1px] bg-fg-4" /> No agent live yet
        </span>
      ),
    },
  ];
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-5 lg:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <div className="metric-label">{item.label}</div>
          <div className="mt-2 truncate text-base text-fg">{item.value}</div>
        </div>
      ))}
    </div>
  );
}

// ---- Shortcuts: a few plain things people come here to do ----

const ACTIONS: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/agents?new=1", label: "Create an agent", icon: Plus },
  { href: "/contacts", label: "Add contacts", icon: Users },
  { href: "/campaigns?new=1", label: "Start a campaign", icon: CalendarClock },
  { href: "/integrations", label: "Connect your calendar", icon: CalendarCheck },
];

function QuickActions() {
  return (
    <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
      {ACTIONS.map(({ href, label, icon: Icon }) => (
        <Link key={href} href={href} className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-sm text-fg-2 transition-colors hover:border-line-strong hover:bg-subtle hover:text-fg">
          <Icon size={14} className="text-fg-3" />
          {label}
        </Link>
      ))}
    </div>
  );
}

// ---- Agents: each flow with its voice, live state and recent trend ----

function Agents({ app, data, now, onOpen }: { app: Loaded; data?: HomeData; now: Date; onOpen: (id: string) => void }) {
  // The three most recent (owner 2026-11-26): on a call now first, then the latest call or edit. "All agents" shows the rest.
  const lastActive = (flow: Flow) => {
    const lastCall = data?.agents[flow.id]?.stats.lastCallAt ?? "";
    return lastCall > flow.updatedAt ? lastCall : flow.updatedAt;
  };
  const onCall = (flow: Flow) => Boolean(data?.agents[flow.id]?.liveCallId);
  const flows = [...app.flows].sort((a, b) => Number(onCall(b)) - Number(onCall(a)) || lastActive(b).localeCompare(lastActive(a))).slice(0, 3);
  return (
    <section>
      <SectionHead title="Your agents" action={<Link href="/agents" className="btn-secondary h-7 px-2.5 text-xs">All agents{app.flows.length > 3 ? ` (${app.flows.length})` : ""}</Link>} />
      {flows.length === 0 && (
        <EmptyState icon={<Bot size={18} />} title="No agents yet" body="Create your first agent: describe what it should do, and Minti writes it for you." action={<Link href="/agents?new=1" className="btn-primary">Create an agent</Link>} />
      )}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {flows.map((flow, i) => (
          <div key={flow.id} className={clsx("flex", i === 2 && "md:max-xl:hidden")}>
            <AgentCard flow={flow} app={app} info={data?.agents[flow.id]} now={now} onOpen={onOpen} />
          </div>
        ))}
      </div>
    </section>
  );
}

function AgentCard({ flow, app, info, now, onOpen }: { flow: Flow; app: Loaded; info?: HomeData["agents"][string]; now: Date; onOpen: (id: string) => void }) {
  const stats = info?.stats;
  const trend = info?.trend ?? [];
  const liveCallId = info?.liveCallId ?? null;
  const voice = voiceById(flow.agent.voiceId);
  const held = useLiveHeld();
  const isLive = flow.status === "live" && !held;
  const number = app.numbers.find((n) => n.id === flow.numberId);
  return (
    <div className="card flex w-full flex-col overflow-hidden transition-colors hover:border-line-strong">
      <Link href={`/agents/${flow.id}`} className="block p-4 pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate font-medium text-fg">{flow.name}</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-fg-3">
              <Avatar name={flow.agent.name} className="h-4 w-4 border-0 text-[8px]" />
              {flow.agent.name} · {voice.accent} ({PROVIDER_LABEL[voice.provider]}) · {flow.direction === "inbound" ? "Answers calls" : flow.direction === "outbound" ? "Makes calls" : "Both ways"}
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 text-xs">
              <Phone size={12} className="shrink-0 text-fg-4" />
              {number ? <span className="font-mono text-fg-2">{number.display}</span> : <span className="text-amber-700 dark:text-amber-400">No number yet</span>}
            </div>
          </div>
          <ArrowUpRight size={15} className="shrink-0 text-fg-4" />
        </div>
        <div className="mt-4 grid grid-cols-3 gap-3">
          <Metric label="Live now" value={stats ? stats.liveNow : "…"} highlight={(stats?.liveNow ?? 0) > 0} />
          <Metric label="Today" value={stats ? stats.today : "…"} />
          <Metric label="Answered" value={!stats ? "…" : stats.answerRate === null ? "—" : `${Math.round(stats.answerRate * 100)}%`} />
        </div>
        <div className="mt-3">
          {info ? <Sparkline values={trend} /> : <span className="skeleton block h-8 rounded" />}
        </div>
      </Link>
      <div className="mt-auto flex h-10 items-center justify-between gap-2 border-t border-line bg-subtle/60 px-4">
        <span className={clsx("flex items-center gap-1.5 font-mono text-2xs font-medium uppercase tracking-[0.08em]", isLive ? "text-emerald-700 dark:text-emerald-400" : "text-fg-4")}>
          <span className={clsx("h-1.5 w-1.5 rounded-[1px]", isLive ? "bg-emerald-500" : "bg-fg-4")} />
          {isLive ? "Live" : flow.status === "live" ? "Paused · plan ended" : "Draft"}
        </span>
        {liveCallId ? (
          <button type="button" onClick={() => onOpen(liveCallId)} className="flex items-center gap-1.5 text-xs text-fg-2 hover:text-fg">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />
              <span className="relative h-1.5 w-1.5 rounded-full bg-emerald-500" />
            </span>
            On a call · listen
          </button>
        ) : (
          <span className="text-xs text-fg-4">{stats?.lastCallAt ? `Last call ${relativeTime(stats.lastCallAt, now)}` : stats ? "No calls yet" : ""}</span>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value, highlight }: { label: string; value: ReactNode; highlight?: boolean }) {
  return (
    <div>
      <div className="metric-label text-2xs">{label}</div>
      <div className={clsx("mt-1 font-mono text-base tabular-nums", highlight ? "text-emerald-700 dark:text-emerald-400" : "text-fg")}>{value}</div>
    </div>
  );
}

// ---- Insights ----

type Range = "7" | "14";

function Insights({ data, now, onOpen }: { data?: HomeData; now: Date; onOpen: (id: string) => void }) {
  const [range, setRange] = useState<Range>("14");
  const w = data?.windows[range];
  const sum = { calls: w?.perDay.reduce((s, p) => s + p.calls, 0) ?? 0, wins: w?.perDay.reduce((s, p) => s + p.wins, 0) ?? 0 };
  const chartPoints = (w?.perDay ?? []).map((p) => {
    const day = new Date(p.day);
    return { label: day.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }), tick: day.toLocaleDateString(undefined, { day: "numeric", month: "short" }), values: { calls: p.calls, wins: p.wins } };
  });

  return (
    <section className="space-y-3">
      <SectionHead
        title="Insights"
        action={<Segmented<Range> value={range} onChange={setRange} options={[{ value: "7", label: "7 days" }, { value: "14", label: "14 days" }]} />}
      />
      <div className="card p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="metric-label">Calls handled</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-3xl font-semibold tabular-nums tracking-[-0.03em]">{w ? sum.calls : "…"}</span>
              <span className="text-sm text-fg-3">{!w ? "" : sum.calls ? `${Math.round((sum.wins / sum.calls) * 100)}% booked or done` : "no calls yet"}</span>
            </div>
          </div>
          <Legend series={SERIES} totals={sum} />
        </div>
        {w ? <AreaChart points={chartPoints} series={SERIES} /> : <span className="skeleton block h-56 rounded-lg" />}
      </div>
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Figure label="Average call" value={!w ? "…" : w.answered ? duration(Math.round(w.talkSec / w.answered)) : "—"} />
        <Figure label="Minutes on calls" value={w ? Math.round(w.talkSec / 60) : "…"} sub={`in the last ${range} days`} />
        <Figure label="Answered" value={!w ? "…" : w.calls ? `${Math.round((w.answered / w.calls) * 100)}%` : "—"} sub={w ? `${w.calls - w.answered} not picked up` : undefined} />
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        <Outcomes counts={w?.outcomes} />
        <NextUp upcoming={data?.upcoming} now={now} />
        <RecentCalls recent={data?.recent} onOpen={onOpen} />
      </div>
    </section>
  );
}

function Figure({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="card min-w-0 p-3 sm:p-5">
      <div className="metric-label truncate text-2xs sm:text-2xs">{label}</div>
      <div className="mt-2 truncate text-lg font-semibold tabular-nums tracking-[-0.03em] sm:mt-3 sm:text-2xl">{value}</div>
      {sub && <div className="mt-0.5 hidden text-xs text-fg-4 sm:block">{sub}</div>}
    </div>
  );
}

function Panel({ title, href, children }: { title: string; href?: string; children: ReactNode }) {
  return (
    <div className="card flex flex-col overflow-hidden">
      <div className="flex h-10 items-center justify-between border-b border-line px-4">
        <span className="metric-label">{title}</span>
        {href && (
          <Link href={href} className="flex items-center gap-1 text-xs text-fg-3 hover:text-fg">
            See all <ArrowRight size={12} />
          </Link>
        )}
      </div>
      {children}
    </div>
  );
}

function Outcomes({ counts }: { counts?: { outcome: string; count: number }[] }) {
  return (
    <Panel title="Outcomes">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left">
            <th className="metric-label px-4 py-2 font-normal text-2xs">Outcome</th>
            <th className="metric-label px-4 py-2 text-right font-normal text-2xs">Calls</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {(counts ?? []).slice(0, 6).map(({ outcome, count }) => (
            <tr key={outcome}>
              <td className="px-4 py-2">
                <span className="flex items-center gap-2">
                  <span className={clsx("h-1.5 w-1.5 rounded-full", isWin(outcome) ? "bg-emerald-500" : outcome === "no_answer" ? "bg-fg-4" : "bg-amber-500")} />
                  {humanize(outcome)}
                </span>
              </td>
              <td className="px-4 py-2 text-right font-mono tabular-nums">{count}</td>
            </tr>
          ))}
          {counts && counts.length === 0 && (
            <tr><td className="px-4 py-3 text-fg-3" colSpan={2}>No calls in this range.</td></tr>
          )}
          {!counts && (
            <tr><td className="px-4 py-3" colSpan={2}><span className="skeleton block h-16 rounded" /></td></tr>
          )}
        </tbody>
      </table>
    </Panel>
  );
}

function NextUp({ upcoming, now }: { upcoming?: HomeData["upcoming"]; now: Date }) {
  return (
    <Panel title="Next up" href="/campaigns">
      <div className="divide-y divide-line">
        {!upcoming && <div className="px-4 py-3"><span className="skeleton block h-16 rounded" /></div>}
        {upcoming?.length === 0 && <p className="px-4 py-3 text-sm text-fg-3">Nothing scheduled in the next 30 days.</p>}
        {upcoming?.map(({ contact, due, campaignId, campaignName }) => (
          <div key={`${campaignId}-${contact.id}`} className="flex items-center gap-3 px-4 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{contact.name}</span>
              <span className="block truncate text-xs text-fg-4">{campaignName}</span>
            </span>
            <span className="font-mono text-2xs text-fg-3">{dayLabel(new Date(due), now)}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

function RecentCalls({ recent, onOpen }: { recent?: HomeData["recent"]; onOpen: (id: string) => void }) {
  return (
    <Panel title="Recent calls" href="/calls">
      <div className="divide-y divide-line">
        {!recent && <div className="px-4 py-3"><span className="skeleton block h-16 rounded" /></div>}
        {recent?.length === 0 && <p className="px-4 py-3 text-sm text-fg-3">No calls yet.</p>}
        {recent?.map(({ call, contact }) => (
          <button key={call.id} type="button" onClick={() => onOpen(call.id)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-subtle">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{contact?.name ?? "Unknown caller"}</span>
              <span className="block truncate text-xs text-fg-4">{call.live ? "Now" : relativeTime(call.startedAt)}</span>
            </span>
            {call.live ? <Badge tone="green" dot>Live</Badge> : <Badge tone={outcomeTone(call.outcome)}>{humanize(call.outcome)}</Badge>}
          </button>
        ))}
      </div>
    </Panel>
  );
}

function SectionHead({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="text-base font-semibold tracking-[-0.01em]">{title}</h2>
      {action}
    </div>
  );
}
