"use client";

// A build from a document, live (owner 2026-12-03). The page is the build (/agents/build/<id>): it can be left and
// come back to. The stages walk BUILD_STAGES with a finer progress line ("Practice call 3 of 10"), checked every 2 s
// until done or failed. Done: the readiness report and "Open the agent"; failed: the error and "Try again".

import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowRight, Check, CheckCircle2, FileText, Loader2, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { AgentBuildOut, BuildStage } from "@outreach/core/agent-build";
import { relativeTime } from "@outreach/core/format";
import { buildFromDocument, documentOf, takeBuild } from "@/lib/actions";
import { PRACTICE_ONLY, buildFinished, stageRows } from "@/lib/agent-build";
import { ApiError, ws } from "@/lib/api";
import { useApp } from "@/lib/store";
import { BuildSkeleton } from "../skeleton";
import { EmptyState, PageHeader } from "../ui";
import { ReadinessReport } from "./readiness";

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
  const rows = stageRows(build.status, lastRunning, practiceOnly ? PRACTICE_ONLY : undefined);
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
  const title = data.status === "done" ? "Your agent is built" : data.status === "failed" ? "The build stopped" : "Building your agent";

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title={title}
        subtitle={`${source} · started ${relativeTime(data.createdAt)}`}
        actions={
          data.status === "done" && report?.agentId ? (
            <Link href={`/agents/${report.agentId}`} className={clsx("btn-primary", !taken && "pointer-events-none opacity-40")} aria-disabled={!taken}>
              {taken ? null : <Loader2 size={14} className="animate-spin" aria-hidden />} Open the agent <ArrowRight size={14} aria-hidden />
            </Link>
          ) : undefined
        }
      />

      {!buildFinished(data.status) && (
        <div className="card p-4 sm:p-5">
          <BuildStages build={data} lastRunning={build.lastRunning} />
          <p className="mt-4 border-t border-line pt-3 text-xs text-fg-3">
            Usually 5 to 8 minutes. You can leave this page: the build carries on, and this page&apos;s link brings you back to it.
          </p>
        </div>
      )}

      {data.status === "failed" && (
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
      )}

      {data.status === "done" && (
        <div className="space-y-6">
          {takeProblem && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{takeProblem}</p>}
          {report ? (
            <>
              <div className="flex items-start gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
                <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
                <p className="text-sm leading-relaxed text-fg">{report.summary || "The agent is built and practised."}</p>
              </div>
              <ReadinessReport report={report} flow={flow} hideSummary />
              {report.agentId && (
                <div className="flex justify-end border-t border-line pt-4">
                  <Link href={`/agents/${report.agentId}`} className={clsx("btn-primary", !taken && "pointer-events-none opacity-40")} aria-disabled={!taken}>
                    Open the agent <ArrowRight size={14} aria-hidden />
                  </Link>
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-fg-2">The build finished without a report. <Link href="/agents" className="font-medium text-fg underline">Find the agent in Agents</Link>.</p>
          )}
        </div>
      )}
    </div>
  );
}
