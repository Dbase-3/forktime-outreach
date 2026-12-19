"use client";

// One campaign. The basics are always there (agent, who, when); conditions,
// triggers, follow-ups and what happens after the call are added as needed.
// Starting it really rings people from the Minti line (Phase 4), so Start asks
// first; once started, the progress card shows where everyone is.

import { DEFAULT_UNKNOWN_ZONE, SKIP_UNKNOWN_ZONE, startZone, wallClock, zonedInstant } from "@outreach/core/dialing";
import { zoneName } from "@outreach/core/timezones";
import { zoneCity } from "@outreach/core/calendar";
import { TimezoneSelect } from "../timezone-select";
import type { CampaignCheck } from "./use-check";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowLeft, ArrowRight, Clock, Lock, Pause, Play, Plus, Sparkles, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Confirm } from "../confirm";
import { dataSchema } from "@outreach/core/agent-data";
import { daysLabel } from "@outreach/core/automation";
import { callBlock, goLiveBlock, onFreePlan, stageOf } from "@outreach/core/billing";
import { openUpgrade } from "@/lib/upgrade";
import { FOLLOW_UP_TEXT_MAX, NEVER_ANSWERED, campaignChanges, campaignSummary } from "@outreach/core/campaign";
import { ApiError, ws } from "@/lib/api";
import { addField, deleteCampaign, pauseCampaign, startCampaign } from "@/lib/actions";
import { concernsAgent, paceSummary, scheduledStart, startWords } from "@/lib/campaign-words";
import { useCampaignCheck } from "./use-check";
import { CampaignProgress, useCampaignProgress } from "./campaign-progress";
import { allColumns } from "@outreach/core/contacts-table";
import { newId, outcomesOf } from "@outreach/core/flow-tree";
import { WEEKDAYS, dayLabel, hourLabel, humanize } from "@outreach/core/format";
import { integrationInfo } from "@outreach/core/integrations";
import { contactLists } from "@/lib/contacts-api";
import { update, useApp, useCanManage, type Loaded } from "@/lib/store";
import type { AppState, Campaign, Flow, FollowUp, Trigger, WriteBack } from "@outreach/core/types";
import { useBilling } from "../billing";
import { IntegrationLogo } from "../integrations";
import { RulesEditor } from "../rules-editor";
import { Avatar, Badge, Disclosure, EmptyState, Notice, Segmented, Toggle } from "../ui";

function save(id: string, fn: (c: Campaign) => Campaign): void {
  update((s) => ({ ...s, campaigns: s.campaigns.map((c) => (c.id === id ? fn(c) : c)) }));
}

export const STATUS: Record<Campaign["status"], { label: string; tone: "gray" | "green" | "amber" | "brand" }> = {
  draft: { label: "Draft", tone: "gray" },
  running: { label: "Running", tone: "green" },
  paused: { label: "Paused", tone: "amber" },
  done: { label: "Done", tone: "brand" },
};

export function CampaignEditor({ id }: { id: string }) {
  const app = useApp();
  const router = useRouter();
  const c = app.campaigns.find((x) => x.id === id);
  const check = useCampaignCheck(c, app.workspace.id);
  const progress = useCampaignProgress(c ?? ({ id, status: "draft" } as Campaign), app.workspace.id);
  const billing = useBilling();
  const [busy, setBusy] = useState(false);
  const [actionProblem, setActionProblem] = useState<string | null>(null);
  if (!c) return <EmptyState icon={<Play size={20} />} title="This campaign isn't here" body="It may have been deleted." action={<Link href="/campaigns" className="btn-primary">Back to campaigns</Link>} />;

  const edit = (fn: (c: Campaign) => Campaign) => save(c.id, fn);
  // Running but nothing dials (minutes used up, no subscription): the runner holds every call, so say why here,
  // not only in the banner at the top of the app (review W7).
  const held = c.status === "running" && billing.data && stageOf(billing.data) === "active" ? callBlock(billing.data) : null;
  const badge = held ? { label: "On hold", tone: "amber" as const } : STATUS[c.status];
  const count = check.data?.audienceCount ?? 0;
  const skipped = check.data?.skipped ?? { doNotCall: 0, badPhone: 0 };
  // Until the first check is back, Start waits and nothing is listed (it used to flash "Checking…" as a problem).
  const checking = !check.data;
  const issues = check.data?.issues ?? [];
  // What stops it starting is said on the page, above everything, not in the button's tooltip (phones have none).
  const blockers = c.status === "draft" || c.status === "paused" ? issues : [];
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setActionProblem(null);
    try {
      await fn();
    } catch (err) {
      const list = err instanceof ApiError ? (err.details as { issues?: string[] } | undefined)?.issues : undefined;
      setActionProblem(list?.length ? list.join(" ") : err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  };
  const remove = () => run(async () => {
    await deleteCampaign(c.id);
    router.push("/campaigns");
  });
  const agent = app.flows.find((f) => f.id === c.agentId);
  /** Its agent isn't live: the plan first when they don't have it, then the agent's go-live path, then back here. */
  const goLiveFirst = (a: Flow) => {
    const next = `/agents/${a.id}?golive=1&back=${encodeURIComponent(`/campaigns/${c.id}`)}`;
    const name = a.name.trim() || "the agent";
    if (billing.data && onFreePlan(billing.data)) openUpgrade({ title: `Put ${name} live`, reason: `This campaign calls with ${name}, which isn't live yet. ${goLiveBlock(billing.data) ?? ""}`.trim(), next, what: `start the campaign “${c.name}”` });
    else router.push(next);
  };
  // The agent's own number, else the shared Minti line (what the runner dials from).
  const own = app.numbers.find((n) => n.id === agent?.numberId && n.real);
  const line = own ?? app.numbers.find((n) => n.shared);
  // A set time still ahead: Start must still be pressed (the engine only looks at started campaigns), and it then
  // holds everyone until that time. So on a draft the button says Schedule, and the confirm names the time.
  const scheduled = scheduledStart(c);
  const startsLater = c.startAt && new Date(c.startAt).getTime() > Date.now() ? c.startAt : null;
  const startBody = startWords({ agentName: agent?.name ?? "", mode: c.mode, count, from: own ? own.display : `the Minti line${line ? ` (${line.display})` : ""}`, anyTime: c.anyTime, days: c.days, startHour: c.startHour, endHour: c.endHour, startAt: startsLater, startZone: startZone(c, app.settings.timezone), oneZone: c.contactTimezone === false ? zoneCity(c.unknownZone && c.unknownZone !== SKIP_UNKNOWN_ZONE ? c.unknownZone : app.settings.timezone) : null });
  const startLabel = c.status === "paused" ? "Resume" : scheduled ? "Schedule" : "Start";
  // Resume says which cards were changed while it was paused (owner 2026-12-18: a running campaign is paused to edit).
  const changed = c.status === "paused" ? campaignChanges(c.ranWith, c) : [];
  const confirmBody = changed.length ? `${startBody} Changed since it last ran: ${changed.join(", ")}.` : startBody;

  return (
    <div>
      <Link href="/campaigns" className="mb-3 inline-flex items-center gap-1.5 text-sm text-fg-3 hover:text-fg"><ArrowLeft size={15} /> Campaigns</Link>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <input className="-ml-1 min-w-0 flex-1 rounded-lg bg-transparent px-1 py-0.5 text-xl font-semibold tracking-[-0.02em] outline-none transition-colors hover:bg-subtle focus:bg-surface focus:ring-[3px] focus:ring-fg/5" value={c.name} onChange={(e) => edit((x) => ({ ...x, name: e.target.value }))} disabled={c.status === "running"} aria-label="Campaign name" />
        <Badge tone={badge.tone} dot>{badge.label}</Badge>
        {c.status === "running" ? (
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run(() => pauseCampaign(c.id))}><Pause size={15} /> Pause</button>
        ) : c.status === "done" ? null : agent && agent.status !== "live" ? (
          // Its agent isn't live yet (owner 2026-12-03): the way forward is putting it live (the upgrade, the number),
          // and back here to start.
          <button type="button" className="btn-primary" onClick={() => goLiveFirst(agent)}>
            {billing.data && onFreePlan(billing.data) ? <Sparkles size={15} /> : <Play size={15} />} Put {agent.name.trim() || "the agent"} live
          </button>
        ) : (
          <Confirm
            title={c.status === "paused" ? "Resume calling?" : scheduled ? "Schedule the calls?" : "Start calling?"}
            body={confirmBody}
            action={c.status === "paused" ? "Resume" : scheduled ? "Schedule" : "Start calling"}
            onConfirm={() => void run(() => startCampaign(c.id))}
            trigger={<button type="button" className="btn-primary" disabled={checking || issues.length > 0 || busy}>{scheduled ? <Clock size={15} /> : <Play size={15} />} {startLabel}</button>}
          />
        )}
      </div>

      {/* Why it can't start, what went wrong, why it's paused: one quiet line each (Notice), never a tinted box. */}
      {blockers.length > 0 && (
        <Notice
          className="mb-4"
          title={c.status === "paused" ? "Can't resume yet." : "Can't start yet."}
          // A problem with the agent itself is fixed on the agent's page. When the agent isn't live the header's own
          // "Put … live" button already goes there, so it isn't offered twice.
          action={agent && agent.status === "live" && blockers.some(concernsAgent) ? <Link href={`/agents/${agent.id}`} className="btn-secondary h-7 px-2.5 text-xs">Open {agent.name.trim() || "the agent"}</Link> : undefined}
        >
          {blockers.length === 1 ? blockers[0] : <ul className="mt-0.5 space-y-0.5">{blockers.map((i) => <li key={i}>{i}</li>)}</ul>}
        </Notice>
      )}

      {actionProblem && <Notice className="mb-4" tone="danger" role="alert">{actionProblem}</Notice>}
      {c.status === "paused" && c.pausedReason && <Notice className="mb-4" title="Paused.">{c.pausedReason}</Notice>}
      {held ? (
        <Notice className="mb-4" title="Nobody is being called right now.">{held}</Notice>
      ) : c.status === "running" && <p className="mb-4 flex items-center gap-1.5 text-sm text-fg-3"><Lock size={13} className="shrink-0" /> It&apos;s calling, so nothing here can be changed. Pause it to edit.</p>}
      {c.status === "done" && <p className="mb-4 text-sm text-fg-3">Finished: everyone it was going to call has been called. Make a new campaign to call them again.</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-3">
          <AgentSection c={c} app={app} edit={edit} />
          <AudienceSection c={c} app={app} edit={edit} count={count} skipped={skipped} />
          <WhenSection c={c} app={app} edit={edit} zones={check.data?.zones ?? null} />
          <FollowUpSection c={c} app={app} edit={edit} />
          <AfterCallSection c={c} app={app} edit={edit} />
          <Confirm
            title={`Delete “${c.name}”?`}
            body={c.status === "running" ? "It's calling right now. Deleting stops it; calls already made keep their history." : "Calls already made keep their history."}
            action="Delete"
            danger
            onConfirm={remove}
            trigger={<button type="button" className="btn-ghost text-rose-600 hover:bg-rose-500/10"><Trash2 size={15} /> Delete campaign</button>}
          />
        </div>
        <aside className="space-y-3 lg:sticky lg:top-20 lg:self-start">
          {progress.data && <CampaignProgress p={progress.data} campaignId={c.id} held={Boolean(held)} />}
          {/* The strip at the top already lists what stops a draft or paused one; here only for one that's calling. */}
          <Summary c={c} app={app} count={count} issues={blockers.length ? [] : issues} upcoming={check.data?.upcoming.next ?? []} called={progress.data?.called ?? c.called} answered={progress.data?.answered ?? c.answered} />
        </aside>
      </div>
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * A card most campaigns don't need at first (follow-ups, after the call): folded to its title row with what's set
 * beside it, open when it already holds something. A fresh draft showed some 22 controls at once (review 2026-12-16).
 */
function FoldSection({ title, summary, holds, locked, children }: { title: string; summary: string; holds: boolean; locked: boolean; children: ReactNode }) {
  return (
    <section className="card p-3 sm:p-4" aria-label={title}>
      <Disclosure title={title} summary={summary} defaultOpen={holds}>
        <LockedWhileRunning running={locked} className="px-1 pb-1">{children}</LockedWhileRunning>
      </Disclosure>
    </section>
  );
}

/** "not_interested" → "not interested": how a call ends, said mid-sentence ("If it ends not interested"). */
const endWords = (outcome: string) => outcome.replace(/_/g, " ").trim() || "…";

/**
 * A running campaign can't be changed at all (owner 2026-12-18; the API refuses any change): every card's controls
 * are read-only while it calls, so an edit never sits unsaved in the tab (review W6). Fold-away cards still open and
 * the campaign's link can still be copied. Pause to edit; Resume says what changed (`campaignChanges`).
 */
function LockedWhileRunning({ running, className, children }: { running: boolean; className?: string; children: ReactNode }) {
  return (
    <fieldset disabled={running} className={clsx("min-w-0 [&_:disabled]:cursor-not-allowed", className)}>
      {children}
    </fieldset>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 py-2 sm:flex-row sm:items-center sm:gap-4">
      <span className="w-40 shrink-0 text-sm text-fg-2">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-fg-3 transition-colors hover:bg-muted hover:text-fg">
      <Plus size={14} /> {label}
    </button>
  );
}

type Edit = (fn: (c: Campaign) => Campaign) => void;

function AgentSection({ c, app, edit }: { c: Campaign; app: AppState; edit: Edit }) {
  const agent = app.flows.find((f) => f.id === c.agentId);
  return (
    <Section title="Agent" aside={agent && <Link href={`/agents/${agent.id}`} className="flex items-center gap-1 text-xs text-fg-3 hover:text-fg">Open agent <ArrowRight size={12} /></Link>}>
      {app.flows.length === 0 ? (
        // Nothing to pick from: say what's missing and where to make one, never an empty dropdown.
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-fg-2">You don&apos;t have an agent yet. A campaign needs one to make the calls.</p>
          <Link href="/agents?new=1" className="btn-secondary">Create an agent</Link>
        </div>
      ) : (
      <LockedWhileRunning running={c.status === "running"}>
      <div className="flex flex-wrap items-center gap-3">
        <select className="field sm:w-72" value={c.agentId} onChange={(e) => edit((x) => ({ ...x, agentId: e.target.value }))} aria-label="Agent">
          {/* Its agent was deleted: without this line the box shows the first agent as if it were picked. */}
          {!agent && <option value={c.agentId}>Pick an agent</option>}
          {app.flows.map((f) => <option key={f.id} value={f.id}>{f.name}{f.status === "draft" ? " (draft)" : ""}</option>)}
        </select>
        {agent && (
          <span className="flex items-center gap-2 text-sm text-fg-3">
            <Avatar name={agent.agent.name} className="h-6 w-6 text-2xs" /> {agent.agent.name} · collects {dataSchema(agent).length} fields
          </span>
        )}
      </div>
      </LockedWhileRunning>
      )}
    </Section>
  );
}

function AudienceSection({ c, app, edit, count, skipped }: { c: Campaign; app: Loaded; edit: Edit; count: number; skipped: { doNotCall: number; badPhone: number } }) {
  const listsQuery = useQuery({ queryKey: ["contact-lists", app.workspace.id], queryFn: contactLists });
  const lists = [...new Set([...(listsQuery.data ?? []), ...(c.audience.list ? [c.audience.list] : [])])].sort();
  if (c.mode === "always" && c.trigger.kind === "webhook") {
    // People come from the link, not from a list: the list is only where they're filed.
    const setList = (v: string) => edit((x) => ({ ...x, audience: { ...x.audience, list: v.trimStart() || null } }));
    return (
      <Section title="Who to call">
        <LockedWhileRunning running={c.status === "running"}>
        <p className="mb-2 text-sm text-fg-2">Whoever GoHighLevel (or another app) sends to this campaign&apos;s link. New people are added to your contacts by their number.</p>
        <Row label="Add them to list">
          <input className="field sm:w-72" list="campaign-lists" value={c.audience.list ?? ""} onChange={(e) => setList(e.target.value)} placeholder="e.g. From GoHighLevel" aria-label="List" />
          <datalist id="campaign-lists">{lists.map((l) => <option key={l} value={l} />)}</datalist>
        </Row>
        </LockedWhileRunning>
      </Section>
    );
  }
  const fields = allColumns(app.fieldDefs).filter((f) => !["lists", "last_call", "last_outcome", "created"].includes(f.key));
  return (
    <Section title="Who to call" aside={<span className="font-mono text-xs text-fg-3">{count} {count === 1 ? "person" : "people"}</span>}>
      <LockedWhileRunning running={c.status === "running"}>
      <Row label="From">
        <select className="field sm:w-72" value={c.audience.list ?? ""} onChange={(e) => edit((x) => ({ ...x, audience: { ...x.audience, list: e.target.value || null } }))} aria-label="List">
          <option value="">All contacts</option>
          {lists.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </Row>
      <div className="mt-1 border-t border-line pt-3">
        <RulesEditor group={c.audience.filter} fields={fields} onChange={(filter) => edit((x) => ({ ...x, audience: { ...x.audience, filter } }))} addLabel="Add a condition" />
      </div>
      </LockedWhileRunning>
      {(skipped.doNotCall > 0 || skipped.badPhone > 0) && (
        <p className="mt-3 text-xs text-fg-3">
          Never called:{" "}
          {[skipped.doNotCall ? `${skipped.doNotCall} on the do-not-call list` : "", skipped.badPhone ? `${skipped.badPhone} without a number that can be dialled` : ""].filter(Boolean).join(", ")}.
        </p>
      )}
    </Section>
  );
}

const TRIGGERS: { kind: Trigger["kind"]; label: string }[] = [
  { kind: "added", label: "When they join" },
  { kind: "date_field", label: "Around a date" },
  { kind: "field_change", label: "When a field changes" },
  { kind: "schedule", label: "On a schedule" },
  { kind: "webhook", label: "From GoHighLevel or another app" },
];

function WhenSection({ c, app, edit, zones }: { c: Campaign; app: AppState; edit: Edit; zones: CampaignCheck["zones"] }) {
  const dateFields = app.fieldDefs.filter((d) => d.type === "date");
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const setTrigger = (kind: Trigger["kind"]) => {
    const t: Trigger = kind === "date_field" ? { kind, field: dateFields[0]?.key ?? "", offsetDays: 30, when: "after" } : kind === "field_change" ? { kind, field: app.fieldDefs[0]?.key ?? "", becomes: "" } : kind === "schedule" ? { kind, every: "week", time: "10:00" } : kind === "webhook" ? { kind } : { kind: "added" };
    edit((x) => ({ ...x, trigger: t }));
  };
  const t = c.trigger;
  const running = c.status === "running";
  /** The zone the start time is typed in. */
  const beginsIn = startZone(c, app.settings.timezone);
  return (
    <Section title="When to call">
      <LockedWhileRunning running={running}>
        <Segmented<Campaign["mode"]> value={c.mode} onChange={(mode) => edit((x) => ({ ...x, mode }))} options={[{ value: "once", label: "Call everyone once" }, { value: "always", label: "Keep calling as people qualify" }]} />
      </LockedWhileRunning>
      {/* What the picked choice means: the people are fixed at the first start, or each is called when one of the ways below makes them due. */}
      <p className="mt-2 text-xs text-fg-3">{c.mode === "once" ? "Everyone who matches when you start it is called once. People added later aren't called." : "People are called as they become due: when they join the list, around a date, when a detail changes, on a schedule, or when another app sends them."}</p>

      <div className="mt-3 divide-y divide-line">
        {c.mode === "once" ? (
          <LockedWhileRunning running={running}>
          <Row label="Start">
            <Segmented<"now" | "at"> value={c.startAt ? "at" : "now"} onChange={(v) => edit((x) => ({ ...x, startAt: v === "now" ? null : new Date(Date.now() + 86400000).toISOString() }))} options={[{ value: "now", label: "When I start it" }, { value: "at", label: "At a set time" }]} />
            {/* Saved as an instant (bug B5); typed and shown in the campaign's zone, named beside it (core startZone; owner
                2026-12-21: it was this browser's time, so 10 am typed in Pakistan was 4 pm in Sydney). */}
            {c.startAt && (
              <span className="flex flex-wrap items-center gap-2">
                <input type="datetime-local" className="field w-auto" value={wallClock(new Date(c.startAt), beginsIn)} onChange={(e) => { const at = e.target.value && zonedInstant(e.target.value, beginsIn); if (at) edit((x) => ({ ...x, startAt: at.toISOString() })); }} aria-label={`Start at, ${zoneCity(beginsIn)} time`} />
                <span className="text-sm text-fg-2">{zoneCity(beginsIn)} time</span>
              </span>
            )}
          </Row>
          </LockedWhileRunning>
        ) : (
          <div className="py-2">
            <LockedWhileRunning running={running}>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {TRIGGERS.map((opt) => (
                <button key={opt.kind} type="button" onClick={() => opt.kind !== t.kind && setTrigger(opt.kind)} className={clsx("h-8 rounded-full border px-3 text-sm transition-colors", t.kind === opt.kind ? "border-fg bg-fg text-background" : "border-line text-fg-2 hover:border-line-strong")}>{opt.label}</button>
              ))}
            </div>
            {t.kind === "added" && <p className="text-sm text-fg-3">Calls everyone who matches when it starts, then each new person within minutes, inside calling hours: new CRM records, imports or contacts added by hand. Each person once.</p>}
            {t.kind === "date_field" && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {t.when !== "on" && <input type="number" min={0} className="field h-9 w-20" value={t.offsetDays} onChange={(e) => edit((x) => ({ ...x, trigger: { ...t, offsetDays: Math.max(0, Number(e.target.value)) } }))} aria-label="Days" />}
                {t.when !== "on" && <span className="text-fg-3">days</span>}
                <select className="field h-9 w-auto" value={t.when} onChange={(e) => edit((x) => ({ ...x, trigger: { ...t, when: e.target.value as "after" | "before" | "on" } }))} aria-label="Before or after">
                  <option value="after">after</option>
                  <option value="before">before</option>
                  <option value="on">on</option>
                </select>
                <span className="text-fg-3">their</span>
                <select className="field h-9 w-auto" value={t.field} onChange={(e) => edit((x) => ({ ...x, trigger: { ...t, field: e.target.value } }))} aria-label="Date field">
                  {dateFields.length === 0 && <option value="">Add a date field in Contacts first</option>}
                  {dateFields.map((d) => <option key={d.key} value={d.key}>{d.label.toLowerCase()}</option>)}
                </select>
              </div>
            )}
            {t.kind === "field_change" && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-fg-3">When</span>
                <select className="field h-9 w-auto" value={t.field} onChange={(e) => edit((x) => ({ ...x, trigger: { ...t, field: e.target.value } }))} aria-label="Field">
                  {app.fieldDefs.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                </select>
                <span className="text-fg-3">becomes</span>
                <input className="field h-9 w-40" value={t.becomes} onChange={(e) => edit((x) => ({ ...x, trigger: { ...t, becomes: e.target.value } }))} placeholder="e.g. Sold" aria-label="Becomes" />
                <p className="w-full text-fg-3">Calls people whose field changes to this after you start it: by hand, an import or a call. People who already have it aren&apos;t called.</p>
              </div>
            )}
            {t.kind === "schedule" && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-fg-3">Every</span>
                <select className="field h-9 w-auto" value={t.every} onChange={(e) => edit((x) => ({ ...x, trigger: { ...t, every: e.target.value as "day" | "week" | "month" } }))} aria-label="Every">
                  <option value="day">day</option>
                  <option value="week">week</option>
                  <option value="month">month</option>
                </select>
                <span className="text-fg-3">at</span>
                <input type="time" className="field h-9 w-auto" value={t.time} onChange={(e) => edit((x) => ({ ...x, trigger: { ...t, time: e.target.value } }))} aria-label="Time" />
              </div>
            )}
            </LockedWhileRunning>
            {/* The link itself stays usable while it runs (copy it, make a new one). */}
            {t.kind === "webhook" && <CampaignLink c={c} />}
          </div>
        )}

        <LockedWhileRunning running={running}>
        <Row label="Days and hours">
          <Segmented<"set" | "any"> value={c.anyTime ? "any" : "set"} onChange={(v) => edit((x) => ({ ...x, anyTime: v === "any" }))} options={[{ value: "set", label: "Set days and hours" }, { value: "any", label: "Call any time" }]} />
          {c.anyTime && <p className="w-full text-xs text-fg-3">Calls can go out as soon as people are due, any day and hour.</p>}
        </Row>
        </LockedWhileRunning>
        {!c.anyTime && <LockedWhileRunning running={running} className="divide-y divide-line">
        <Row label="Days">
          {WEEKDAYS.map((day, d) => {
            const on = c.days.includes(d);
            return <button key={day} type="button" aria-pressed={on} onClick={() => edit((x) => ({ ...x, days: on ? x.days.filter((y) => y !== d) : [...x.days, d].sort() }))} className={clsx("h-8 w-11 rounded-lg border text-sm transition-colors", on ? "border-fg bg-fg text-background" : "border-line text-fg-3 hover:border-line-strong")}>{day}</button>;
          })}
        </Row>
        <Row label="Hours">
          <select className="field h-9 w-auto" value={c.startHour} onChange={(e) => edit((x) => ({ ...x, startHour: Number(e.target.value) }))} aria-label="From">{hours.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}</select>
          <span className="text-sm text-fg-3">to</span>
          <select className="field h-9 w-auto" value={c.endHour} onChange={(e) => edit((x) => ({ ...x, endHour: Number(e.target.value) }))} aria-label="Until">{[...hours.slice(1), 24].map((h) => <option key={h} value={h}>{h === 24 ? "midnight" : hourLabel(h)}</option>)}</select>
        </Row>
        {/* One of two (owner 2026-12-18: "at a time only one can be true"): each person's own hours, with a fallback
            only for people it can't place, or one time zone for everyone. */}
        <Row label="Whose time">
          <WhoseTime c={c} app={app} edit={edit} zones={zones} />
        </Row>
        </LockedWhileRunning>}
        {/* Most campaigns never touch these: folded to one row that says what's set. */}
        <Disclosure title="Retries, voicemail and pace" summary={paceSummary(c)} className="py-1">
        <LockedWhileRunning running={running} className="divide-y divide-line px-1">
        <Row label="No answer">
          <select className="field h-9 w-auto" value={c.attempts} onChange={(e) => edit((x) => ({ ...x, attempts: Number(e.target.value) }))} aria-label="Tries">{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n === 1 ? "Don't try again" : `Try ${n - 1} more ${n === 2 ? "time" : "times"}`}</option>)}</select>
          {c.attempts > 1 && <select className="field h-9 w-auto" value={c.retryHours} onChange={(e) => edit((x) => ({ ...x, retryHours: Number(e.target.value) }))} aria-label="Gap">{[1, 2, 4, 24].map((h) => <option key={h} value={h}>{h === 24 ? "next day" : `${h} h later`}</option>)}</select>}
        </Row>
        <Row label="Voicemail">
          <Segmented<Campaign["voicemail"]> value={c.voicemail} onChange={(voicemail) => edit((x) => ({ ...x, voicemail }))} options={[{ value: "leave_message", label: "Leave a message" }, { value: "hang_up", label: "Hang up" }]} />
          <p className="w-full text-xs text-fg-3">{c.voicemail === "leave_message" ? "The first time someone's voicemail answers, the agent leaves a short message (yours below, or its own: who it is, the business, why it called, that it'll try again). Later tries hang up quietly. A phone's call screening (iPhone, Google, Samsung) is always answered: the agent says who's calling and waits for them." : "The agent hangs up on voicemail; the person is tried again like a missed call. A phone's call screening is still answered: the agent says who's calling and waits for them."}</p>
          {c.voicemail === "leave_message" && <textarea className="field mt-1 min-h-16 w-full" value={c.voicemailText} onChange={(e) => edit((x) => ({ ...x, voicemailText: e.target.value }))} placeholder="Leave empty and the agent says its own. Or write it: Hi {first_name}, it's {agent}, the AI assistant from {business}. Sorry we missed you, we'll try again soon." aria-label="Voicemail message" />}
        </Row>
        <Row label="Pace and limits">
          <select className="field h-9 w-auto" value={c.concurrent} onChange={(e) => edit((x) => ({ ...x, concurrent: Number(e.target.value) }))} aria-label="Calls at once">{[1, 2, 3, 5, 10].map((n) => <option key={n} value={n}>{n} {n === 1 ? "call" : "calls"} at once</option>)}</select>
          <select className="field h-9 w-auto" value={c.maxPerWeek} onChange={(e) => edit((x) => ({ ...x, maxPerWeek: Number(e.target.value) }))} aria-label="Per person">{[1, 2, 3].map((n) => <option key={n} value={n}>at most {n} a week per person</option>)}</select>
        </Row>
        </LockedWhileRunning>
        </Disclosure>
      </div>
    </Section>
  );
}

const AFTER_DAYS = [0, 1, 2, 7, 14, 30, 90, 180];

/** A follow-up text: what it says, how long it is, and what's added when it's sent. */
function FollowUpTextBox({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const over = value.length > FOLLOW_UP_TEXT_MAX;
  return (
    <div className="w-full">
      <textarea className="field min-h-[4.5rem] w-full py-2" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Hi {first_name|there}, thanks for your time today. Book a time here: …" aria-label="Text" rows={2} />
      <p className={clsx("mt-1 text-xs", over ? "text-rose-700 dark:text-rose-300" : "text-fg-3")}>
        {value.length} / {FOLLOW_UP_TEXT_MAX} · Starts with your business name if the text doesn&apos;t say it, and ends with an opt-out link. Sent inside the campaign&apos;s calling hours.
      </p>
    </div>
  );
}

function FollowUpSection({ c, app, edit }: { c: Campaign; app: AppState; edit: Edit }) {
  const agent = app.flows.find((f) => f.id === c.agentId);
  const outcomes = agent ? outcomesOf(agent) : [];
  const set = (id: string, patch: Partial<FollowUp>) => edit((x) => ({ ...x, followUps: x.followUps.map((f) => (f.id === id ? { ...f, ...patch } : f)) }));
  const add = () => edit((x) => ({ ...x, followUps: [...x.followUps, { id: newId("fu"), outcome: outcomes[0] ?? "", action: "call", afterDays: 7 }] }));
  return (
    <FoldSection title="Follow-ups" summary={c.followUps.length ? `${c.followUps.length} ${c.followUps.length === 1 ? "follow-up" : "follow-ups"}` : "None yet"} holds={c.followUps.length > 0} locked={c.status === "running"}>
      <div className="space-y-2">
        {c.followUps.map((f) => (
          <div key={f.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-subtle p-2.5 text-sm">
            <span className="text-fg-3">If</span>
            <select className="field h-8 w-auto py-0" value={f.outcome} onChange={(e) => set(f.id, { outcome: e.target.value })} aria-label="Outcome">
              {f.outcome !== NEVER_ANSWERED && !outcomes.includes(f.outcome) && <option value={f.outcome}>it ends {endWords(f.outcome)} (this agent never ends that way)</option>}
              {outcomes.map((o) => <option key={o} value={o}>it ends {endWords(o)}</option>)}
              <option value={NEVER_ANSWERED}>they never pick up</option>
            </select>
            <select className="field h-8 w-auto py-0" value={f.action} onChange={(e) => set(f.id, { action: e.target.value as FollowUp["action"] })} aria-label="Then">
              <option value="call">call again</option>
              <option value="text">send a text</option>
            </select>
            <select className="field h-8 w-auto py-0" value={f.afterDays} onChange={(e) => set(f.id, { afterDays: Number(e.target.value) })} aria-label="When">{AFTER_DAYS.map((d) => <option key={d} value={d}>{d === 0 ? "straight away" : `after ${daysLabel(d)}`}</option>)}</select>
            {f.action === "call" && (
              <select className="field h-8 w-auto py-0" value={f.agentId ?? c.agentId} onChange={(e) => set(f.id, { agentId: e.target.value })} aria-label="With agent">{app.flows.map((a) => <option key={a.id} value={a.id}>with {a.name}</option>)}</select>
            )}
            <button type="button" className="btn-icon ml-auto h-8 w-8" onClick={() => edit((x) => ({ ...x, followUps: x.followUps.filter((y) => y.id !== f.id) }))} aria-label="Remove follow-up"><X size={14} /></button>
            {f.action === "text" && <FollowUpTextBox value={f.text ?? ""} onChange={(text) => set(f.id, { text })} />}
          </div>
        ))}
        {c.followUps.length === 0 && <p className="text-sm text-fg-3">Call again later or send a text, depending on how a call ends, or when someone never picks up.</p>}
        <AddButton label="Add a follow-up" onClick={add} />
      </div>
    </FoldSection>
  );
}

function AfterCallSection({ c, app, edit }: { c: Campaign; app: AppState; edit: Edit }) {
  const agent = app.flows.find((f) => f.id === c.agentId);
  const schema = agent ? dataSchema(agent) : [];
  const connected = app.integrations.filter((i) => i.connected && ["crm", "messaging", "data"].includes(integrationInfo(i.id)?.category ?? ""));
  const ensureField = (key: string) => {
    if (app.fieldDefs.some((d) => d.key === key)) return;
    const field = schema.find((s) => s.key === key);
    void addField({ key, label: field?.label || key.replace(/_/g, " "), type: field?.type ?? "text", source: "call" });
  };
  const addWriteBack = () => {
    const first = schema.find((s) => !c.writeBacks.some((w) => w.from === s.key));
    if (!first) return;
    // The contact field exists from the start, so answers never land somewhere the table can't show (B21).
    ensureField(first.key);
    edit((x) => ({ ...x, writeBacks: [...x.writeBacks, { from: first.key, to: first.key }] }));
  };
  const setRow = (i: number, patch: Partial<WriteBack>) => edit((x) => ({ ...x, writeBacks: x.writeBacks.map((w, j) => (j === i ? { ...w, ...patch } : w)) }));
  // An answer by the name its question has on the agent, never its key.
  const answerName = (key: string) => schema.find((x) => x.key === key)?.label || humanize(key);
  // The webhook box is opt-in: a "+ Add" row until asked for, open when an address is already set.
  const [webhookOpen, setWebhookOpen] = useState(Boolean(c.webhook.trim()));
  const logging = connected.filter((i) => c.logTo.includes(i.id)).map((i) => integrationInfo(i.id)?.name ?? "").filter(Boolean);
  const goesTo = [...logging, ...(c.webhook.trim() ? ["another app"] : [])];
  const set = [c.writeBacks.length ? `saves ${c.writeBacks.length} ${c.writeBacks.length === 1 ? "answer" : "answers"}` : "", goesTo.length ? `each call goes to ${goesTo.join(", ")}` : ""].filter(Boolean).join(" · ");
  return (
    <FoldSection title="After the call" summary={set ? set.charAt(0).toUpperCase() + set.slice(1) : "None yet"} holds={Boolean(set)} locked={c.status === "running"}>
      <div className="space-y-4">
        {!set && <p className="text-sm text-fg-3">Save what people said to their contact, or pass each finished call on to another app.</p>}
        {/* Nothing to save from an agent that collects no answers: the whole block goes, heading too. Rows left from another agent stay so they can be removed. */}
        {(schema.length > 0 || c.writeBacks.length > 0) && (
        <div>
          <div className="mb-1.5 text-sm text-fg-2">Save answers to the contact</div>
          <div className="space-y-2">
            {c.writeBacks.map((w, i) => {
              // Each answer can be saved once: other rows' answers aren't offered (B20).
              const taken = new Set(c.writeBacks.filter((_, j) => j !== i).map((x) => x.from));
              const known = schema.some((s) => s.key === w.from);
              return (
                <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <select className="field h-8 w-auto py-0" value={w.from} onChange={(e) => setRow(i, { from: e.target.value })} aria-label="Answer">
                    {!known && <option value={w.from}>{answerName(w.from)} (this agent doesn&apos;t ask it)</option>}
                    {schema.filter((s) => !taken.has(s.key)).map((s) => <option key={s.key} value={s.key}>{answerName(s.key)}</option>)}
                  </select>
                  <ArrowRight size={14} className="text-fg-4" />
                  <select
                    className="field h-8 w-auto py-0"
                    value={w.to}
                    onChange={(e) => {
                      ensureField(e.target.value);
                      setRow(i, { to: e.target.value });
                    }}
                    aria-label="Contact field"
                  >
                    {!app.fieldDefs.some((d) => d.key === w.from) && <option value={w.from}>New field: {answerName(w.from)}</option>}
                    {app.fieldDefs.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                  </select>
                  <button type="button" className="btn-icon h-8 w-8" onClick={() => edit((x) => ({ ...x, writeBacks: x.writeBacks.filter((_, j) => j !== i) }))} aria-label="Remove"><X size={14} /></button>
                </div>
              );
            })}
            {schema.length > c.writeBacks.length && <AddButton label="Save an answer" onClick={addWriteBack} />}
          </div>
        </div>
        )}
        {connected.length > 0 && (
          <div className="divide-y divide-line rounded-lg border border-line">
            {connected.map((i) => {
              const info = integrationInfo(i.id);
              if (!info) return null;
              const on = c.logTo.includes(i.id);
              const verb = info.category === "crm" ? `Log each call in ${info.name}` : info.category === "messaging" ? `Post each call to ${info.name}` : `Send each call to ${info.name}`;
              return (
                <label key={i.id} className="flex items-center gap-3 px-3 py-2.5">
                  <IntegrationLogo info={info} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm">{verb}</span>
                    <span className="block truncate text-xs text-fg-3">{i.account}</span>
                  </span>
                  <Toggle checked={on} onChange={(v) => edit((x) => ({ ...x, logTo: v ? [...x.logTo, i.id] : x.logTo.filter((y) => y !== i.id) }))} label={verb} />
                </label>
              );
            })}
          </div>
        )}
        {webhookOpen ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-fg-2">Send each finished call to another app</span>
              <button type="button" className="btn-icon h-8 w-8" onClick={() => { edit((x) => ({ ...x, webhook: "" })); setWebhookOpen(false); }} aria-label="Remove the webhook"><X size={14} /></button>
            </div>
            <input className="field h-9 w-full font-mono text-sm" value={c.webhook} onChange={(e) => edit((x) => ({ ...x, webhook: e.target.value }))} placeholder="https://…" aria-label="Web address that gets each finished call" />
            <p className="text-xs text-fg-3">Paste the web address the other app gave you for receiving data (its webhook address). It gets each call as it ends: who was called, how it ended and what they answered.</p>
            {c.webhook.trim() && <WebhookSecret />}
          </div>
        ) : (
          <div><AddButton label="Add a webhook" onClick={() => setWebhookOpen(true)} /></div>
        )}
      </div>
    </FoldSection>
  );
}

/** "From GoHighLevel or another app": the campaign's secret link, how to use it in a GoHighLevel workflow, and a way to replace it. */
function CampaignLink({ c }: { c: Campaign }) {
  const canManage = useCanManage(); // the link and a new one are owners/admins only (anyone with it can queue calls)
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const load = async (renew = false) => {
    setProblem(null);
    try {
      setUrl((await ws<{ url: string }>(`/campaigns/${c.id}/link${renew ? "/new" : ""}`, renew ? { method: "POST" } : {})).url);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't load the link.");
    }
  };
  const copy = async () => {
    if (!url) return;
    await navigator.clipboard?.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="space-y-3 text-sm">
      <p className="text-fg-3">Another app sends people to this campaign&apos;s link, and they&apos;re called. Your calling hours, retries, weekly limit and do-not-call list still apply, and someone already waiting isn&apos;t called twice.</p>
      {!canManage ? (
        <p className="text-fg-3">Only owners and admins can see or replace the link.</p>
      ) : url ? (
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-md bg-subtle px-2 py-1.5 font-mono text-xs text-fg-2">{url}</code>
          <button type="button" className="btn-secondary h-8 px-3 text-sm" onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</button>
          <Confirm title="Make a new link?" body="The old link stops working at once: update it in GoHighLevel too." action="Make a new link" onConfirm={() => void load(true)} trigger={<button type="button" className="btn-ghost h-8 px-2 text-sm">New link</button>} />
        </div>
      ) : (
        <button type="button" className="btn-secondary h-8 px-3 text-sm" onClick={() => void load()}>Show the link</button>
      )}
      {problem && <p className="text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
      {c.status === "draft" && <p className="text-fg-3">The link starts calling people once you start the campaign.</p>}
      <div className="rounded-lg bg-subtle p-3 text-fg-2">
        <div className="mb-1.5 font-medium text-fg">In your GoHighLevel workflow</div>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Add a <span className="font-medium">Webhook</span> action, method POST, with this link as the URL. GoHighLevel sends the contact&apos;s phone, name and email by itself.</li>
          <li>Under Custom Data you can add <span className="font-mono text-xs">delay</span> (like 5m, 2h, 3d), <span className="font-mono text-xs">purpose</span> (like &quot;1-week check-in&quot;, the agent hears it), <span className="font-mono text-xs">consent</span>, and any of your contact fields by name.</li>
          <li>For follow-ups, add a Webhook action at each step that should call (after 1 week, 1 month…). Each call knows what was said on the earlier ones. To use another agent for a step, point it at that campaign&apos;s link.</li>
        </ol>
        <p className="mt-2 text-fg-3">After each call, GoHighLevel gets a note and the tags <span className="font-mono text-xs">minti</span> and <span className="font-mono text-xs">minti-&lt;outcome&gt;</span> when the agent saves to GoHighLevel, so your workflow can stop once someone has booked.</p>
      </div>
    </div>
  );
}

/** How the receiver checks a webhook came from us: the workspace's signing secret, shown on request. */
function WebhookSecret() {
  const canManage = useCanManage(); // owners/admins only on the API
  const [secret, setSecret] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const show = async () => {
    try {
      setSecret((await ws<{ secret: string }>("/campaigns/webhook-secret")).secret);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't load it.");
    }
  };
  return (
    <div className="w-full space-y-1.5 text-xs text-fg-3">
      <p>
        Each finished call is sent as JSON (<span className="font-mono">call.ended</span>), signed in the <span className="font-mono">X-Minti-Signature</span> header: <span className="font-mono">t=…,v1=…</span>, where v1 is the HMAC-SHA256 of <span className="font-mono">t.body</span> with your signing secret. A send that fails is tried again.
      </p>
      {!canManage ? (
        <p>Only owners and admins can see the signing secret.</p>
      ) : secret ? (
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-md bg-subtle px-2 py-1 font-mono text-fg-2">{secret}</code>
          <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => void navigator.clipboard?.writeText(secret)}>Copy</button>
        </div>
      ) : (
        <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => void show()}>Show signing secret</button>
      )}
      {problem && <p className="text-rose-700 dark:text-rose-400">{problem}</p>}
    </div>
  );
}

function Summary({ c, app, count, issues, upcoming, called, answered }: { c: Campaign; app: AppState; count: number; issues: string[]; upcoming: { contact: { id: string; name: string }; due: string }[]; called: number; answered: number }) {
  const lines = campaignSummary(c, app.flows, app.fieldDefs, count);
  const next = upcoming.slice(0, 5).map((u) => ({ contact: u.contact, due: new Date(u.due) }));
  return (
    <div className="card overflow-hidden">
      <div className="border-b border-line bg-subtle p-4">
        <div className="eyebrow mb-2">In plain words</div>
        <div className="space-y-1.5 text-sm leading-relaxed text-fg-2">{lines.map((l, i) => <p key={i}>{l}</p>)}</div>
      </div>
      {issues.length > 0 && (
        <ul className="space-y-1 border-b border-line px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          {issues.map((i) => <li key={i}>• {i}</li>)}
        </ul>
      )}
      <dl className="grid grid-cols-3 divide-x divide-line border-b border-line text-center">
        {[{ label: "People", value: count }, { label: "Called", value: called }, { label: "Answered", value: answered }].map((m) => (
          <div key={m.label} className="py-3">
            <dt className="metric-label text-2xs">{m.label}</dt>
            <dd className="mt-1 font-mono text-base tabular-nums">{m.value}</dd>
          </div>
        ))}
      </dl>
      {c.mode === "always" && c.trigger.kind === "date_field" && (
        <div className="p-4">
          <div className="mb-2 text-sm font-medium">Next calls</div>
          {next.length === 0 ? <p className="text-sm text-fg-3">No one due in the next 60 days.</p> : (
            <ul className="space-y-2">
              {next.map(({ contact, due }) => (
                <li key={contact.id} className="flex items-center gap-2.5 text-sm">
                  <Avatar name={contact.name} className="h-7 w-7" />
                  <span className="min-w-0 flex-1 truncate">{contact.name}</span>
                  <span className="font-mono text-2xs text-fg-3">{dayLabel(due)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** Each person's own time, or one time zone for everyone (`contactTimezone` off; the zone is `unknownZone`). */
function WhoseTime({ c, app, edit, zones }: { c: Campaign; app: AppState; edit: Edit; zones: CampaignCheck["zones"] }) {
  const one = c.contactTimezone === false;
  const workspaceZone = app.settings.timezone;
  return (
    <div className="w-full space-y-2.5">
      <Segmented<"each" | "one">
        value={one ? "one" : "each"}
        onChange={(v) =>
          edit((x) => ({
            ...x,
            contactTimezone: v === "each",
            // "Don't call them" only means something for people it can't place.
            ...(v === "one" && x.unknownZone === SKIP_UNKNOWN_ZONE ? { unknownZone: "" } : {}),
          }))
        }
        options={[
          { value: "each", label: "Each person's time" },
          { value: "one", label: "One time zone" },
        ]}
      />
      {one ? (
        <div className="space-y-1">
          <TimezoneSelect
            className="field h-9 w-full sm:w-[26rem]"
            label="Time zone"
            value={c.unknownZone && c.unknownZone !== SKIP_UNKNOWN_ZONE ? c.unknownZone : ""}
            onChange={(v) => edit((x) => ({ ...x, unknownZone: v }))}
            extra={[{ value: "", label: `Your workspace's time zone (${zoneName(workspaceZone)})` }]}
          />
          <p className="text-xs text-fg-3">Everyone is called in these days and hours on {zoneCity(c.unknownZone && c.unknownZone !== SKIP_UNKNOWN_ZONE ? c.unknownZone : workspaceZone)} time, wherever they are.</p>
        </div>
      ) : (
        <UnknownZone c={c} app={app} edit={edit} zones={zones} />
      )}
    </div>
  );
}

/**
 * Whose clock each person is called on (owner 2026-12-04): their own time zone, else their number's, else this
 * choice for people it can't place (the workspace's zone, a zone picked here, or skip them), with the count of each.
 */
function UnknownZone({ c, app, edit, zones }: { c: Campaign; app: AppState; edit: Edit; zones: CampaignCheck["zones"] }) {
  const workspaceZone = app.settings.timezone;
  const value = c.unknownZone ?? "";
  const unknownWords = value === SKIP_UNKNOWN_ZONE ? "not called" : `called on ${zoneName(value || workspaceZone)} hours`;
  // The picker matters only when someone can't be placed: always for "keep calling" (people join later).
  const showPicker = c.mode === "always" || !zones || zones.unknown > 0 || Boolean(value);
  return (
    <div className="w-full space-y-1.5">
      <p className="text-sm text-fg-2">We place each person by their number, else a time zone or place on their contact.</p>
      {zones && zones.counted > 0 && (
        <p className="text-xs text-fg-2" role="status">
          {[
            zones.number ? `${zones.number.toLocaleString()} placed by their number` : "",
            zones.contact ? `${zones.contact.toLocaleString()} by their contact` : "",
            zones.unknown ? `${zones.unknown.toLocaleString()} we can't place (${unknownWords})` : "",
          ].filter(Boolean).join(" · ")}
        </p>
      )}
      {showPicker && (
        <div className="space-y-1">
          <span className="block text-xs text-fg-3">If we can&rsquo;t tell where someone is</span>
          <TimezoneSelect
            className="field h-9 w-full sm:w-[26rem]"
            label="If we can't tell where someone is"
            value={value}
            onChange={(v) => edit((x) => ({ ...x, unknownZone: v }))}
            extra={[
              { value: "", label: `Your workspace's time zone (${zoneName(workspaceZone)})` },
              { value: DEFAULT_UNKNOWN_ZONE, label: "US Central (USA hours)" },
              { value: SKIP_UNKNOWN_ZONE, label: "Don't call them" },
            ]}
          />
        </div>
      )}
    </div>
  );
}
