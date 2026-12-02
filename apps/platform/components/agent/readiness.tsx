"use client";

// The readiness report (owner 2026-12-03: "give them the best agent on their first attempt"): what was built, how the
// practice calls went (each one with its transcript; calls run again after the fixes are marked), what was fixed,
// the blanks to fill in before going live (bound to the agent's business facts, saved like any edit), what the
// document leaves open, and what Lisna can't do yet. Shown on the build page and, for any agent, in the editor's
// Readiness sheet, which can run the practice calls again.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { BookOpen, Check, CheckCircle2, ChevronDown, CircleHelp, ClipboardCheck, Loader2, Megaphone, MinusCircle, Play, Wrench, XCircle, Columns3, Info } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AgentBuildOut, BuildReport, FillIn, PracticeResult } from "@outreach/core/agent-build";
import { humanize } from "@outreach/core/format";
import type { Flow } from "@outreach/core/types";
import { practiseAgent, refreshAgent } from "@/lib/actions";
import { buildFinished, practiceRounds } from "@/lib/agent-build";
import { ApiError, ws } from "@/lib/api";
import { findFact, setFactValue } from "@/lib/facts";
import { nowIso, update, useApp } from "@/lib/store";
import { DocSheet } from "../knowledge/doc-sheet";
import { Skeleton } from "../skeleton";
import { Badge, Sheet } from "../ui";
import { BuildStages, useAgentBuild } from "./build-progress";

export function ReadinessReport({ report, flow, hideSummary }: { report: BuildReport; flow: Flow | undefined; hideSummary?: boolean }) {
  const app = useApp();
  const [docOpen, setDocOpen] = useState(false);
  const doc = report.knowledgeId ? app.knowledge.find((d) => d.id === report.knowledgeId) : undefined;
  const campaign = report.campaignId ? app.campaigns.find((c) => c.id === report.campaignId) : undefined;

  return (
    <div className="space-y-7">
      {!hideSummary && report.summary && <p className="text-sm leading-relaxed text-fg-2">{report.summary}</p>}

      {(report.knowledgeId || report.campaignId) && (
        <div className="grid gap-2 sm:grid-cols-2">
          {report.knowledgeId &&
            (doc ? (
              <MadeLink icon={<BookOpen size={15} />} title={doc.name} sub="Knowledge: the offer, objection answers and rules" onClick={() => setDocOpen(true)} />
            ) : (
              <MadeLink icon={<BookOpen size={15} />} title="Knowledge document" sub="The offer, objection answers and rules" href="/knowledge" />
            ))}
          {report.campaignId && <MadeLink icon={<Megaphone size={15} />} title={campaign?.name ?? "Draft campaign"} sub="Calling hours, tries and voicemail from the document" href={`/campaigns/${report.campaignId}`} />}
        </div>
      )}

      {report.fillIn.length > 0 && <FillInList items={report.fillIn} flow={flow} />}

      {report.practice && report.practice.total > 0 && <Practice practice={report.practice} />}

      <List title="Fixed automatically" items={report.fixed} icon={<Wrench size={14} className="text-emerald-700 dark:text-emerald-400" />} sub="Changed after the checks and practice calls." />
      {(report.contactColumns?.length ?? 0) > 0 && (
        <List
          title="Columns your contact list needs"
          items={report.contactColumns!.map((c) => `${c.label} ({${c.key}}), e.g. ${c.example}`)}
          icon={<Columns3 size={14} className="text-fg-3" />}
          sub="The agent uses each person's own details. Include these columns when you import your list; a contact without one gets a general wording."
        />
      )}
      <List title="To confirm" items={report.toConfirm} icon={<CircleHelp size={14} className="text-amber-700 dark:text-amber-400" />} sub="The document leaves these open. Check them, then change the agent if needed." />
      <List title="Not available in Lisna yet" items={report.notSupported} icon={<MinusCircle size={14} className="text-fg-3" />} sub="The document asks for these, but the agent can't do them yet. Handle them another way for now." />

      <DocSheet docId={docOpen && doc ? doc.id : null} onClose={() => setDocOpen(false)} />
    </div>
  );
}

function MadeLink({ icon, title, sub, href, onClick }: { icon: ReactNode; title: string; sub: string; href?: string; onClick?: () => void }) {
  const inner = (
    <>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-2">{icon}</span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span className="block text-xs text-fg-3">{sub}</span>
      </span>
    </>
  );
  const cls = "flex items-center gap-3 rounded-xl border border-line p-3 text-left transition-colors hover:border-line-strong hover:bg-subtle";
  return href ? <Link href={href} className={cls}>{inner}</Link> : <button type="button" className={cls} onClick={onClick}>{inner}</button>;
}

function Heading({ title, aside, sub }: { title: string; aside?: ReactNode; sub?: string }) {
  return (
    <div className="mb-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold text-fg">{title}</h3>
        {aside}
      </div>
      {sub && <p className="mt-0.5 text-xs text-fg-3">{sub}</p>}
    </div>
  );
}

/** "Fill these in before going live": each blank is the agent's business fact with that key (made if missing). */
function FillInList({ items, flow }: { items: FillIn[]; flow: Flow | undefined }) {
  const app = useApp();
  const left = items.filter((i) => !findFact(flow?.facts, i)?.value.trim()).length;
  const set = (item: FillIn, value: string) => {
    if (!flow) return;
    const taken = app.fieldDefs.map((d) => d.key);
    update((s) => ({ ...s, flows: s.flows.map((f) => (f.id === flow.id ? { ...f, facts: setFactValue(f.facts ?? [], item, value, taken), updatedAt: nowIso() } : f)) }));
  };
  return (
    <section>
      <Heading
        title="Fill these in before going live"
        sub="The document left these blank. The agent says them on calls, and they're kept under Config → Business facts."
        aside={left ? <Badge tone="amber">{left} left</Badge> : <Badge tone="green"><Check size={11} aria-hidden /> All filled in</Badge>}
      />
      <ul className="space-y-2">
        {items.map((item) => {
          const fact = findFact(flow?.facts, item);
          const value = fact?.value ?? "";
          return (
            <li key={item.key} className="rounded-xl border border-line p-3">
              <label className="block">
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-fg">{item.label}</span>
                  {value.trim() && <Check size={15} className="shrink-0 text-emerald-700 dark:text-emerald-400" aria-label="Filled in" />}
                </span>
                {item.why && <span className="mt-0.5 block text-xs text-fg-3">{item.why.replace(/^./, (c) => c.toUpperCase())}</span>}
                <input className="field mt-2" value={value} maxLength={2000} disabled={!flow} placeholder={item.example ? `e.g. ${item.example}` : undefined} onChange={(e) => set(item, e.target.value)} />
              </label>
              <code className="mt-1.5 block font-mono text-xs text-fg-3">{`{${fact?.key ?? item.key}}`}</code>
            </li>
          );
        })}
      </ul>
      {!flow && <p className="mt-2 text-xs text-fg-3">Loading the agent…</p>}
    </section>
  );
}

function Practice({ practice }: { practice: NonNullable<BuildReport["practice"]> }) {
  const pct = Math.round((practice.passed / Math.max(1, practice.total)) * 100);
  const rounds = practiceRounds(practice.results);
  return (
    <section>
      <Heading title={`${practice.passed} of ${practice.total} practice calls passed`} sub={`Practice callers played from the document, each call judged. Open one to read it.${practice.before !== undefined ? ` Before the fixes, ${practice.before} of ${practice.total} passed.` : ""}`} />
      <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${pct}% passed`}>
        <div className={clsx("h-full rounded-full", practice.passed >= practice.total ? "bg-emerald-500" : "bg-amber-500")} style={{ width: `${pct}%` }} />
      </div>
      <div className="space-y-4">
        {rounds.map((group) => (
          <div key={group.round}>
            {rounds.length > 1 && <div className="metric-label mb-1.5">{group.title}</div>}
            <ul className="space-y-1.5">
              {group.results.map((r) => (
                <PracticeCall key={`${r.round}-${r.id}`} result={r} />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

function PracticeCall({ result }: { result: PracticeResult }) {
  return (
    <li>
      <details className="group rounded-xl border border-line">
        <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-xl px-3 py-2.5 transition-colors hover:bg-subtle [&::-webkit-details-marker]:hidden">
          {result.passed ? <CheckCircle2 size={16} className="shrink-0 text-emerald-700 dark:text-emerald-400" aria-label="Passed" /> : <XCircle size={16} className="shrink-0 text-rose-700 dark:text-rose-400" aria-label="Didn't pass" />}
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-fg">{result.title}</span>
            {!result.passed && result.problems[0] && <span className="block truncate text-xs text-fg-3">{result.problems[0]}</span>}
          </span>
          {result.round === 2 && <Badge tone="blue">After fixes</Badge>}
          <ChevronDown size={15} className="shrink-0 text-fg-4 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="space-y-3 border-t border-line px-3 py-3">
          <p className="text-sm text-fg-2"><span className="font-medium text-fg">Caller: </span>{result.caller}</p>
          {result.problems.length > 0 && (
            <ul className="space-y-1">
              {result.problems.map((p, i) => (
                <li key={i} className="flex gap-2 text-sm text-rose-700 dark:text-rose-400">
                  <XCircle size={14} className="mt-[3px] shrink-0" aria-hidden /> {p}
                </li>
              ))}
            </ul>
          )}
          {(result.notes?.length ?? 0) > 0 && (
            <ul className="space-y-1">
              {result.notes!.map((n, i) => (
                <li key={i} className="flex gap-2 text-sm text-fg-2">
                  <Info size={14} className="mt-[3px] shrink-0 text-fg-3" aria-hidden /> {n}
                </li>
              ))}
            </ul>
          )}
          {result.outcome && <p className="text-xs text-fg-3">Filed as <span className="font-medium text-fg-2">{humanize(result.outcome)}</span></p>}
          {result.transcript.length > 0 && (
            <ol className="space-y-2 rounded-lg bg-subtle/60 p-3" aria-label="Transcript">
              {result.transcript.map((line, i) =>
                line.who === "action" ? (
                  <li key={i} className="pl-16"><span className="chip h-auto bg-muted py-0.5 text-xs text-fg-2">{line.text}</span></li>
                ) : (
                  <li key={i} className="flex gap-3">
                    <span className="metric-label w-[3.25rem] shrink-0 pt-[3px]">{line.who === "agent" ? "Agent" : "Caller"}</span>
                    <span className={clsx("min-w-0 text-sm leading-relaxed", line.who === "agent" ? "text-fg" : "text-fg-2")}>{line.text}</span>
                  </li>
                ),
              )}
            </ol>
          )}
        </div>
      </details>
    </li>
  );
}

function List({ title, items, icon, sub }: { title: string; items: string[]; icon: ReactNode; sub: string }) {
  if (!items.length) return null;
  return (
    <section>
      <Heading title={title} sub={sub} />
      <ul className="space-y-1.5">
        {items.map((item, i) => (
          <li key={i} className="flex gap-2.5 text-sm text-fg-2">
            <span className="mt-[3px] shrink-0" aria-hidden>{icon}</span>
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The editor's Readiness sheet: the latest report for this agent, live progress while practice calls run, and
 * "Run practice calls again" (POST …/practice). When a run finishes, its fixes are in the agent's draft on the
 * server, so the agent is loaded again.
 */
export function ReadinessSheet({ flow, open, onClose }: { flow: Flow; open: boolean; onClose: () => void }) {
  const app = useApp();
  const queries = useQueryClient();
  const listKey = ["agent-builds", app.workspace.id, flow.id];
  const builds = useQuery({ queryKey: listKey, queryFn: () => ws<AgentBuildOut[]>(`/agent-builds?agentId=${encodeURIComponent(flow.id)}`), enabled: open && Boolean(app.workspace.id) });
  const [started, setStarted] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = builds.data?.[0];
  const runningId = started ?? (latest && !buildFinished(latest.status) ? latest.id : null);
  const live = useAgentBuild(open ? runningId : null);
  const running = Boolean(runningId) && !(live.data && buildFinished(live.data.status));
  const lastReport = builds.data?.find((b) => b.status === "done" && b.report)?.report ?? null;
  const lastFailed = latest?.status === "failed" ? latest : live.data?.status === "failed" ? live.data : null;

  // A run that finished: its fixes are on the server, so take the agent again, then the list (the new report).
  const handled = useRef(new Set<string>());
  useEffect(() => {
    const b = live.data;
    if (!b || !buildFinished(b.status) || handled.current.has(b.id)) return;
    handled.current.add(b.id);
    const after = b.status === "done" ? refreshAgent(flow.id).catch(() => undefined) : Promise.resolve();
    void after.then(() => queries.invalidateQueries({ queryKey: ["agent-builds", app.workspace.id, flow.id] })).then(() => setStarted(null));
  }, [live.data, flow.id, app.workspace.id, queries]);


  const run = async () => {
    setStarting(true);
    setProblem(null);
    try {
      const id = await practiseAgent(flow.id);
      setStarted(id);
      void queries.invalidateQueries({ queryKey: ["billing"] });
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "upgrade")) setProblem(err instanceof Error ? err.message : "Couldn't start the practice calls.");
    } finally {
      setStarting(false);
    }
  };

  const hasRun = Boolean(lastReport?.practice);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Readiness"
      size="lg"
      titleExtra={lastReport?.practice ? <Badge tone={lastReport.practice.passed === lastReport.practice.total ? "green" : "amber"}>{lastReport.practice.passed}/{lastReport.practice.total} passed</Badge> : undefined}
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 text-xs text-fg-3">{running ? "Running: about 3 to 5 minutes." : "Practice callers from its instructions and knowledge, then fixes. About 3 to 5 minutes."}</span>
          <button type="button" className="btn-primary shrink-0" disabled={running || starting || builds.isLoading} onClick={() => void run()}>
            {running || starting ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Play size={14} aria-hidden />}
            {running ? "Practising…" : hasRun ? "Run practice calls again" : "Run practice calls"}
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {problem && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}

        {running && (
          <div className="card p-4">
            {live.data ? <BuildStages build={live.data} lastRunning={live.lastRunning} practiceOnly={Boolean(started) || ["checking", "practising", "fixing"].includes(live.firstSeen ?? "")} /> : <Skeleton className="h-24 w-full" />}
            <p className="mt-3 border-t border-line pt-3 text-xs text-fg-3">Its fixes are saved to this agent when it finishes, so hold off on edits until then. You can close this and come back.</p>
          </div>
        )}

        {!running && lastFailed && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3.5 text-sm" role="alert">
            <span className="font-medium text-rose-700 dark:text-rose-400">The last run stopped. </span>
            <span className="text-fg-2">{lastFailed.error || "Something went wrong. Run it again."}</span>
          </div>
        )}

        {builds.isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-4 w-56" />
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
          </div>
        ) : builds.isError ? (
          <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{builds.error instanceof Error ? builds.error.message : "Couldn't load the reports."}</p>
        ) : lastReport ? (
          <ReadinessReport report={lastReport} flow={flow} />
        ) : (
          !running && (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-line-strong px-6 py-10 text-center">
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-surface text-fg-3"><ClipboardCheck size={18} /></div>
              <h3 className="text-base font-medium">No practice calls yet</h3>
              <p className="mt-1 max-w-sm text-sm text-fg-3">Lisna plays realistic callers against this agent, judges each call, and fixes what goes wrong. You get a report of every call and what changed.</p>
            </div>
          )
        )}
      </div>
    </Sheet>
  );
}
