"use client";

// The readiness report (owner 2026-12-03: "give them the best agent on their first attempt"), redesigned the same day
// after the first production build ("looks shrunk… a linear page", "4 of 10 calls passed: what can the end user do
// with this?"): a report to act on. The practice score with a plain verdict, a numbered "Steps to go live", then one
// section per step: the blanks still to fill in (a few at a time), the calls that went wrong with "Fix with AI", the
// campaign with the rules that stay the owner's, what the agent does instead of what a call can't do, the knowledge
// document, and the document's open questions. The build page lays it out in two columns (what was built in a
// sticky right rail); the editor's Readiness panel shows the same sections in one column and can run the practice
// calls again. The decisions are pure functions in lib/agent-build.ts (tested).

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck, Loader2, Play } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BUILDING_MESSAGE, type BuildReport } from "@outreach/core/agent-build";
import { missingIntegrations } from "@outreach/core/connections";
import type { Flow } from "@outreach/core/types";
import { useRouter } from "next/navigation";
import { practiseAgent, refreshAgent } from "@/lib/actions";
import { buildFinished, finalCalls, goLiveSteps, type GoLiveStep } from "@/lib/agent-build";
import { ApiError } from "@/lib/api";
import { agentBuildsKey, fetchAgentBuilds } from "@/lib/use-agent-build";
import { useApp } from "@/lib/store";
import { DocSheet } from "../knowledge/doc-sheet";
import { Skeleton } from "../skeleton";
import { Badge, Sheet } from "../ui";
import { FillInSection } from "./build-fill-in";
import { BuildStages, useAgentBuild } from "./build-progress";
import { PracticeSection } from "./report-practice";
import { BuiltRail, CampaignSection, FixedList, GoLiveSteps, InsteadSection, MadeSection, OpenQuestions, ReportHero } from "./report-sections";

export function ReadinessReport({ report, flow, layout, locked, onFix, onGoLive, hero, built, changed, onPractise, onCheck, practising, buildId }: {
  report: BuildReport;
  /** The build this report is of ("Fix sent" is remembered per build). */
  buildId?: string;
  /** The agent was changed after this report's practice calls; `onPractise` runs them again. */
  changed?: boolean;
  onPractise?: () => void;
  /** "Check my fixes": only the calls that went wrong are played again. */
  onCheck?: () => void;
  practising?: boolean;
  flow: Flow | undefined;
  /** "page": two columns with what was built in a right rail. "panel": one column (the editor's Readiness). */
  layout: "page" | "panel";
  /** The agent is being built or practised: nothing but the blanks can be changed. */
  locked?: boolean;
  /** Hands a "Fix with AI" request to Change with AI (the build page opens the agent with it; the editor fills its box). */
  onFix?: (text: string) => void;
  /** The checklist's last step. */
  onGoLive: () => void;
  /** The build page's own hero: the agent's name, when it was built, its buttons. */
  hero?: { name: string; eyebrow: string; actions: ReactNode };
  built?: { fileName: string | null; at: string };
}) {
  const app = useApp();
  const [docOpen, setDocOpen] = useState(false);
  const doc = report.knowledgeId ? app.knowledge.find((d) => d.id === report.knowledgeId) : undefined;
  const campaign = report.campaignId ? app.campaigns.find((c) => c.id === report.campaignId) : undefined;
  const makesCalls = Boolean(report.campaignId || report.campaign); // the build makes a campaign for agents that make calls
  const notConnected = flow ? missingIntegrations(flow, app.integrations.filter((i) => i.connected).map((i) => i.id)).map((m) => m.name) : [];
  const steps = goLiveSteps({ report, facts: flow?.facts, makesCalls, campaignStarted: Boolean(campaign && campaign.status !== "draft"), live: flow?.status === "live", notConnected });
  const router = useRouter();
  const onStep = (id: GoLiveStep["id"]) => {
    if (id === "live") return onGoLive();
    if (id === "connect") return router.push("/integrations");
    document.getElementById(`report-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const main = (
    <>
      <GoLiveSteps steps={steps} onStep={onStep} />
      {report.fillIn.length > 0 && <FillInSection items={report.fillIn} flow={flow} locked={locked} wide={layout === "page"} />}
      {report.practice && report.practice.total > 0 && <PracticeSection practice={report.practice} onFix={onFix} fixBlocked={locked ? BUILDING_MESSAGE : null} changed={changed} onPractise={onPractise} onCheck={onCheck} practising={practising} buildId={buildId} />}
      <CampaignSection report={report} campaign={campaign} />
      <InsteadSection report={report} />
      {report.knowledgeId && <MadeSection doc={doc} onOpenDoc={() => setDocOpen(true)} />}
      <OpenQuestions items={report.toConfirm} />
    </>
  );
  const docSheet = <DocSheet docId={docOpen && doc ? doc.id : null} onClose={() => setDocOpen(false)} />;

  if (layout === "panel") {
    return (
      <div className="space-y-7">
        <ReportHero report={report} agentName={flow?.name} compact />
        {main}
        <FixedList items={report.fixed} />
        {docSheet}
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <ReportHero report={report} name={hero?.name} eyebrow={hero?.eyebrow} actions={hero?.actions} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start lg:gap-8">
        <div className="min-w-0 space-y-8">{main}</div>
        <aside className="space-y-3 lg:sticky lg:top-20">
          <BuiltRail flow={flow} doc={doc} campaign={campaign} report={report} fileName={built?.fileName} builtAt={built?.at} onOpenDoc={() => setDocOpen(true)} />
          <FixedList items={report.fixed} />
        </aside>
      </div>
      {docSheet}
    </div>
  );
}

/**
 * The editor's Readiness sheet: the latest report for this agent, live progress while practice calls run, and
 * "Run practice calls again" (POST …/practice). When a run finishes, its fixes are in the agent's draft on the
 * server, so the agent is loaded again.
 */
export function ReadinessSheet({ flow, open, onClose, onFix }: { flow: Flow; open: boolean; onClose: () => void; onFix?: (text: string) => void }) {
  const app = useApp();
  const queries = useQueryClient();
  // The same list the editor's strip follows (lib/use-agent-build.ts), so a run started here locks the editor at once.
  const listKey = agentBuildsKey(app.workspace.id, flow.id);
  const builds = useQuery({ queryKey: listKey, queryFn: () => fetchAgentBuilds(flow.id), enabled: open && Boolean(app.workspace.id) });
  const [started, setStarted] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = builds.data?.[0];
  const runningId = started ?? (latest && !buildFinished(latest.status) ? latest.id : null);
  const live = useAgentBuild(open ? runningId : null);
  const running = Boolean(runningId) && !(live.data && buildFinished(live.data.status));
  const lastDone = builds.data?.find((b) => b.status === "done" && b.report) ?? null;
  const lastReport = lastDone?.report ?? null;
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


  const run = async (o: { fresh?: boolean; check?: boolean } = {}) => {
    setStarting(true);
    setProblem(null);
    try {
      const id = await practiseAgent(flow.id, o);
      setStarted(id);
      void queries.invalidateQueries({ queryKey: listKey }); // the editor's strip and lock follow this list
      void queries.invalidateQueries({ queryKey: ["billing"] });
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "upgrade")) setProblem(err instanceof Error ? err.message : "Couldn't start the practice calls.");
    } finally {
      setStarting(false);
    }
  };

  const hasRun = Boolean(lastReport?.practice);
  const wrong = lastReport?.practice ? finalCalls(lastReport.practice.results).failed.length : 0;
  const changedSince = Boolean(lastDone?.agentChanged);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Readiness"
      size="lg"
      titleExtra={lastReport?.practice ? <Badge tone={lastReport.practice.passed === lastReport.practice.total ? "green" : "amber"}>{lastReport.practice.passed}/{lastReport.practice.total} passed</Badge> : undefined}
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 text-xs text-fg-3">
            {running
              ? "Running. The agent is locked until it finishes."
              : !hasRun
                ? "Practice callers from its instructions and knowledge, then fixes. About 3 to 5 minutes."
                : wrong === 0
                  ? "Plays the same callers again. About 3 to 5 minutes."
                  : changedSince
                    ? `Plays the ${wrong === 1 ? "call" : `${wrong} calls`} that went wrong again. About a minute.`
                    : "Change the agent first (Fix with AI on a call above), then check your fixes here."}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {hasRun && !running && (
              <button type="button" className="btn-ghost" disabled={starting || builds.isLoading} title="A full run with ten new callers: about 3 to 5 minutes, a few a day" onClick={() => void run({ fresh: true })}>
                New callers
              </button>
            )}
            <button type="button" className="btn-primary" disabled={running || starting || builds.isLoading || (hasRun && wrong > 0 && !changedSince)} title={hasRun && wrong > 0 && !changedSince ? "Nothing has changed since these calls were run" : undefined} onClick={() => void run(hasRun && wrong > 0 ? { check: true } : {})}>
              {running || starting ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Play size={14} aria-hidden />}
              {running ? "Practising…" : !hasRun ? "Run practice calls" : wrong > 0 ? "Check my fixes" : "Run practice calls again"}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-6">
        {problem && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}

        {running && (
          <div className="card p-4">
            {live.data ? <BuildStages build={live.data} lastRunning={live.lastRunning} practiceOnly={live.data.kind ? live.data.kind === "practice" : Boolean(started) || ["checking", "practising", "fixing"].includes(live.firstSeen ?? "")} /> : <Skeleton className="h-24 w-full" />}
            <p className="mt-3 border-t border-line pt-3 text-xs text-fg-3">The agent can&apos;t be changed while this runs, and its fixes are saved to it when it finishes. You can still talk to it in Preview, and close this and come back.</p>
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
          <ReadinessReport report={lastReport} buildId={lastDone?.id} flow={flow} layout="panel" locked={running} onFix={onFix} onGoLive={onClose} changed={!running && Boolean(lastDone?.agentChanged)} onPractise={() => void run()} onCheck={() => void run({ check: true })} practising={starting} />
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
