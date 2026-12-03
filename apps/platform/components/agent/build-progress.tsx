"use client";

// A build from a document, live (owner 2026-12-03). The page is the build (/agents/build/<id>): it can be left and
// come back to. The stages walk BUILD_STAGES with a finer progress line ("Practice call 3 of 10"), checked every 2 s
// until done or failed. Done: the readiness report (readiness.tsx: the practice score, the steps to go live, and a
// section to act on for each) with "Open the agent" and "Talk to it"; failed: the error and "Try again".
// Nobody waits here for the whole build (owner 2026-12-03, "they will get bored"): as soon as the agent exists and
// can be shown (agentShowable: checking, practising, fixing), the page hands over to the agent's editor, which shows
// it locked with the progress on top (build-strip.tsx). A finished or failed build never hands over: it stays the report.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowRight, Check, FileText, Loader2, Phone, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BUILD_STAGES, agentShowable, buildPercent, type AgentBuildOut, type BuildStage } from "@outreach/core/agent-build";
import { relativeTime } from "@outreach/core/format";
import { buildFromDocument, documentOf, practiseAgent, takeBuild } from "@/lib/actions";
import { CHECK_ONLY, PRACTICE_ONLY, buildFinished, stageRows } from "@/lib/agent-build";
import { ApiError, ws } from "@/lib/api";
import { askToFix } from "@/lib/fix-with-ai";
import { flush, getState, loadWorkspace, useApp } from "@/lib/store";
import { agentBuildsKey } from "@/lib/use-agent-build";
import { BuildSkeleton } from "../skeleton";
import { EmptyState, PageHeader } from "../ui";
import { ReadinessReport } from "./readiness";
import { ScoreRing } from "./report-parts";

const notFound = (err: unknown) => err instanceof ApiError && err.status === 404;

/** One build, checked every 2 s until it's done or failed. Also says which stage was last seen running, and the first. */
export function useAgentBuild(id: string | null) {
  const app = useApp();
  const last = useRef<{ id: string | null; first: BuildStage | null; running: BuildStage | null }>({ id: null, first: null, running: null });
  const q = useQuery({
    queryKey: ["agent-build", app.workspace.id, id],
    queryFn: () => ws<AgentBuildOut>(`/agent-builds/${id}`),
    enabled: Boolean(id && app.workspace.id),
    retry: (n, err) => !notFound(err) && n < 3,
    refetchInterval: (query) => ((query.state.data && buildFinished(query.state.data.status)) || notFound(query.state.error) ? false : 2000),
    refetchIntervalInBackground: true,
  });
  if (last.current.id !== id) last.current = { id, first: null, running: null };
  if (q.data && !buildFinished(q.data.status)) {
    last.current.running = q.data.status;
    last.current.first ??= q.data.status;
  }
  return { ...q, lastRunning: last.current.running, firstSeen: last.current.first };
}

/** The stages as a vertical list: done ✓, running (spinner and the progress line), waiting. */
export function BuildStages({ build, lastRunning, practiceOnly }: { build: AgentBuildOut; lastRunning: BuildStage | null; practiceOnly?: boolean }) {
  const rows = stageRows(build.status, lastRunning, build.check ? CHECK_ONLY : practiceOnly ? PRACTICE_ONLY : undefined);
  if (!rows) return null;
  return (
    <ol className="space-y-0.5" aria-label="Build stages">
      {rows.map((row, i) => (
        <li key={row.stage} className="relative flex gap-3 py-2" aria-current={row.state === "running" ? "step" : undefined}>
          {/* the line joining the dots */}
          {i < rows.length - 1 && <span className={clsx("absolute left-[11px] top-[30px] h-[calc(100%-22px)] w-px", row.state === "done" ? "bg-emerald-500/50" : "bg-line")} aria-hidden />}
          <span
            className={clsx(
              "relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border",
              row.state === "done" && "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
              row.state === "running" && "border-fg-3 bg-surface text-fg",
              row.state === "waiting" && "border-line bg-surface text-fg-4",
              row.state === "failed" && "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-400",
            )}
          >
            {row.state === "done" ? <Check size={13} aria-hidden /> : row.state === "running" ? <Loader2 size={13} className="animate-spin" aria-hidden /> : row.state === "failed" ? <X size={13} aria-hidden /> : <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />}
          </span>
          <span className="min-w-0 pt-0.5">
            <span className={clsx("block text-sm", row.state === "waiting" ? "text-fg-3" : "font-medium text-fg")}>
              {row.label}
              <span className="sr-only">{row.state === "done" ? " (done)" : row.state === "running" ? " (running)" : row.state === "failed" ? " (stopped here)" : " (waiting)"}</span>
            </span>
            {row.state === "running" && build.progress && <span className="mt-0.5 block text-sm text-fg-2" role="status">{build.progress}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function BuildPage({ id }: { id: string }) {
  const app = useApp();
  const router = useRouter();
  const queries = useQueryClient();
  const build = useAgentBuild(id);
  const data = build.data;
  const [taken, setTaken] = useState(false);
  const [takeProblem, setTakeProblem] = useState<string | null>(null);
  const [practising, setPractising] = useState(false);
  /** Practice again from the report page: the run shows in the agent's editor (the progress strip), locked until it ends. */
  const again = (o: { check?: boolean } = {}) => {
    const agent = build.data?.report?.agentId;
    if (!agent) return;
    setPractising(true);
    setTakeProblem(null);
    practiseAgent(agent, o)
      .then(() => router.push(`/agents/${agent}`))
      .catch((err: unknown) => { if (!(err instanceof ApiError && err.code === "upgrade")) setTakeProblem(err instanceof Error ? err.message : "Couldn't start the practice calls."); })
      .finally(() => setPractising(false));
  };
  const [retrying, setRetrying] = useState(false);
  const [retryProblem, setRetryProblem] = useState<string | null>(null);
  const took = useRef(false);

  // Done: the new agent, its campaign and knowledge into the workspace (the editor and links read them from there).
  const report = data?.status === "done" ? data.report : null;
  useEffect(() => {
    if (!report || took.current) return;
    took.current = true;
    void queries.invalidateQueries({ queryKey: ["billing"] }); // the free plan counts the agent and the AI builds
    takeBuild(report)
      .then(() => setTaken(true))
      .catch((err) => setTakeProblem(err instanceof Error ? err.message : "Couldn't load the new agent. Reload the page."));
  }, [report, queries]);

  // The agent exists and the rest of the build is checks and practice: open it in the editor. The workspace is
  // loaded first (the agent, its knowledge, campaign and new contact fields were made on the server), so the editor
  // never opens on "This agent isn't here"; the build goes into the editor's cache, so it opens already locked.
  const handing = useRef(0);
  const showAgent = data && agentShowable(data) ? data.agentId : null;
  useEffect(() => {
    if (!showAgent || !data || handing.current < 0 || handing.current >= 3) return;
    const tries = ++handing.current;
    handing.current = -1; // one at a time
    const workspaceId = app.workspace.id;
    void (async () => {
      try {
        await flush();
        await loadWorkspace(workspaceId);
        if (!getState()?.flows.some((f) => f.id === showAgent)) throw new Error("not loaded yet");
        queries.setQueryData(agentBuildsKey(workspaceId, showAgent), [data]);
        router.replace(`/agents/${showAgent}`);
      } catch {
        handing.current = tries; // try again at the next check (three times at most), else this page just carries on
      }
    })();
    // `data` changes with every check while the build runs, which is what retries a failed hand-over.
  }, [showAgent, data, app.workspace.id, queries, router]);

  const retry = async () => {
    const input = documentOf(id);
    if (!input) return router.push("/agents?new=document"); // sent from another tab or before a reload: pick it again
    setRetrying(true);
    setRetryProblem(null);
    try {
      router.replace(`/agents/build/${await buildFromDocument(input)}`);
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "upgrade")) setRetryProblem(err instanceof Error ? err.message : "Couldn't start it again.");
    } finally {
      setRetrying(false);
    }
  };

  if (build.isError && notFound(build.error)) {
    return <EmptyState icon={<FileText size={20} />} title="This build isn't here" body="It may have been in another workspace. Start a new one from Agents." action={<Link href="/agents?new=document" className="btn-primary">Start from a document</Link>} />;
  }
  if (!data) return <BuildSkeleton />;

  const source = data.fileName ?? "Pasted text";
  const flow = report?.agentId ? app.flows.find((f) => f.id === report.agentId) : undefined;

  // Still building (before the hand-over to the editor): the stages with how far along it is.
  if (!buildFinished(data.status)) {
    const percent = buildPercent(data);
    return (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start lg:gap-8">
        <section className="card p-5 sm:p-6">
          <div className="mb-4 flex items-center gap-4 border-b border-line pb-5 sm:gap-5">
            <ScoreRing share={percent / 100} size={88} label={`${percent}% built`}>
              <span className="text-xl font-semibold tabular-nums tracking-[-0.03em] text-fg">{percent}<span className="text-sm text-fg-3">%</span></span>
            </ScoreRing>
            <div className="min-w-0">
              <div className="eyebrow">{source} · started {relativeTime(data.createdAt)}</div>
              <h1 className="mt-1 text-xl font-semibold tracking-[-0.02em] text-fg">Building your agent</h1>
              <p className="mt-1 text-sm text-fg-2" role="status">{BUILD_STAGES.find((s) => s.stage === data.status)?.label ?? "Getting started"}{data.progress ? ` · ${data.progress}` : ""}</p>
            </div>
          </div>
          <BuildStages build={data} lastRunning={build.lastRunning} />
        </section>
        <aside className="card space-y-3 p-4 text-sm text-fg-2">
          <h2 className="eyebrow">While it builds</h2>
          <p><span className="font-medium text-fg">Usually 5 to 8 minutes.</span> Lisna reads the document, builds the agent, then phones it with practice callers and fixes what goes wrong.</p>
          <p>As soon as the agent exists this page opens it for you, so you can read it and talk to it while the practice calls run.</p>
          <p>You can leave: the build carries on, and this page&apos;s link brings you back to it.</p>
        </aside>
      </div>
    );
  }

  if (data.status === "failed") {
    return (
      <div className="max-w-3xl">
        <PageHeader title="The build stopped" subtitle={`${source} · started ${relativeTime(data.createdAt)}`} />
        <div className="space-y-4">
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-4" role="alert">
            <div className="text-sm font-medium text-rose-700 dark:text-rose-400">It couldn&apos;t finish</div>
            <p className="mt-1 text-sm text-fg-2">{data.error || "Something went wrong while building."}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="btn-primary" disabled={retrying} onClick={() => void retry()}>
                {retrying ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <RotateCcw size={14} aria-hidden />} Try again
              </button>
              <Link href="/agents" className="btn-ghost">Back to agents</Link>
            </div>
            {retryProblem && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400">{retryProblem}</p>}
          </div>
          {stageRows(data.status, build.lastRunning) && (
            <div className="card p-4 sm:p-5">
              <BuildStages build={data} lastRunning={build.lastRunning} />
            </div>
          )}
        </div>
      </div>
    );
  }

  // Done: the report. The buttons wait for the agent to be in the workspace (the editor reads it from there).
  if (!report) {
    return (
      <div className="max-w-3xl">
        <PageHeader title="Your agent is built" subtitle={`${source} · started ${relativeTime(data.createdAt)}`} />
        <p className="text-sm text-fg-2">The build finished without a report. <Link href="/agents" className="font-medium text-fg underline">Find the agent in Agents</Link>.</p>
      </div>
    );
  }
  const agentId = report.agentId;
  const waiting = !taken && "pointer-events-none opacity-40";
  return (
    <div>
      {takeProblem && <p className="mb-4 text-sm text-rose-700 dark:text-rose-400" role="alert">{takeProblem}</p>}
      <ReadinessReport
        report={report}
        flow={flow}
        layout="page"
        buildId={data.id}
        changed={Boolean(data.agentChanged)}
        practising={practising}
        onCheck={agentId ? () => again({ check: true }) : undefined}
        onPractise={agentId ? () => again() : undefined}
        hero={{
          name: flow?.name ?? "Your agent is built",
          eyebrow: `Your agent is built · ${source} · ${relativeTime(data.updatedAt)}`,
          actions: agentId ? (
            <>
              <Link href={`/agents/${agentId}`} className={clsx("btn-primary", waiting)} aria-disabled={!taken}>
                {taken ? null : <Loader2 size={14} className="animate-spin" aria-hidden />} Open the agent <ArrowRight size={14} aria-hidden />
              </Link>
              <Link href={`/agents/${agentId}?preview=1`} className={clsx("btn-secondary", waiting)} aria-disabled={!taken}>
                <Phone size={14} aria-hidden /> Talk to it
              </Link>
            </>
          ) : null,
        }}
        built={{ fileName: data.fileName, at: data.updatedAt }}
        onGoLive={() => agentId && router.push(`/agents/${agentId}`)}
        onFix={
          agentId
            ? (text) => {
                askToFix(agentId, text);
                router.push(`/agents/${agentId}`);
              }
            : undefined
        }
      />
    </div>
  );
}
