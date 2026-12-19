"use client";

// Creating an agent, live (owner 2026-12-03; one creation path 2026-12-05). The page is the build (/agents/build/<id>):
// it can be left and come back to. It walks the creation stages (reading, understanding, building) with a ring,
// checked every 2 s; when it's done the new agent, its campaign and knowledge are loaded and the page says it's ready
// to test (owner 2026-12-19, the CEO's mock-up): Start test call opens the editor with a voice test already started
// (`?talk=1`), Edit agent opens it as before. A rehearsal link still opens the editor on Rehearsal at once. Failed: the
// error and "Try again".

import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, FileText, Loader2, Phone, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BUILD_STAGES, CREATION_STAGES, buildPercent, type AgentBuildOut, type BuildStage } from "@outreach/core/agent-build";
import { relativeTime } from "@outreach/core/format";
import { buildAgent, inputOf, takeBuild } from "@/lib/actions";
import { buildFinished, stageRows } from "@/lib/agent-build";
import { ApiError, ws } from "@/lib/api";
import { useApp } from "@/lib/store";
import { BuildSkeleton } from "../skeleton";
import { EmptyState, Notice, PageHeader } from "../ui";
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
export function BuildStages({ build, lastRunning }: { build: AgentBuildOut; lastRunning: BuildStage | null }) {
  const rows = stageRows(build.status, lastRunning, CREATION_STAGES);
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
  const router = useRouter();
  const build = useAgentBuild(id);
  const data = build.data;
  const [problem, setProblem] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryProblem, setRetryProblem] = useState<string | null>(null);

  // Done: the new agent, its campaign and knowledge into the workspace (the editor reads them from there), then the
  // editor. A rehearsal's link opens the agent on Rehearsal.
  const took = useRef(false);
  const app = useApp();
  /** The new agent, loaded into the workspace and ready to test. */
  const [ready, setReady] = useState<string | null>(null);
  const report = data?.status === "done" ? data.report : null;
  useEffect(() => {
    if (!data || !report?.agentId || took.current) return;
    took.current = true;
    const agentId = report.agentId;
    takeBuild(data.kind === "practice" ? { agentId, campaignId: null, knowledgeId: null } : report)
      .then(() => (data.kind === "practice" ? router.replace(`/agents/${agentId}?rehearsal=1`) : setReady(agentId)))
      .catch((err) => setProblem(err instanceof Error ? err.message : "Couldn't load the new agent. Reload the page."));
  }, [data, report, router]);

  const retry = async () => {
    const input = inputOf(id);
    if (!input) return router.push("/agents?new=document"); // sent from another tab or before a reload: give it again
    setRetrying(true);
    setRetryProblem(null);
    try {
      router.replace(`/agents/build/${await buildAgent(input)}`);
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "upgrade")) setRetryProblem(err instanceof Error ? err.message : "Couldn't start it again.");
    } finally {
      setRetrying(false);
    }
  };

  if (build.isError && notFound(build.error)) {
    return <EmptyState icon={<FileText size={20} />} title="This build isn't here" body="It may have been in another workspace. Start a new one from Agents." action={<Link href="/agents?new=1" className="btn-primary">Create an agent</Link>} />;
  }
  if (!data) return <BuildSkeleton />;
  const source = data.fileName ?? "What you described";

  if (data.status === "failed") {
    return (
      <div className="max-w-3xl">
        <PageHeader title="The build stopped" subtitle={`${source} · started ${relativeTime(data.createdAt)}`} />
        <div className="space-y-4">
          <Notice
            tone="danger"
            role="alert"
            title="It couldn't finish."
            action={
              <>
                <button type="button" className="btn-primary h-8 px-3" disabled={retrying} onClick={() => void retry()}>
                  {retrying ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <RotateCcw size={14} aria-hidden />} Try again
                </button>
                <Link href="/agents" className="btn-ghost h-8 px-3">Back to agents</Link>
              </>
            }
          >
            {data.error || "Something went wrong while building."}
            {retryProblem && <span className="block text-rose-700 dark:text-rose-400">{retryProblem}</span>}
          </Notice>
          {stageRows(data.status, build.lastRunning, CREATION_STAGES) && (
            <div className="card p-4 sm:p-5">
              <BuildStages build={data} lastRunning={build.lastRunning} />
            </div>
          )}
        </div>
      </div>
    );
  }

  if (ready) {
    const name = app.flows.find((f) => f.id === ready)?.name ?? "Your agent";
    return (
      <div className="mx-auto max-w-xl">
        <section className="card wizard-fwd p-6 text-center sm:p-8">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-fg text-background" aria-hidden>
            <Check size={26} strokeWidth={2.5} />
          </span>
          <h1 className="mt-5 text-xl font-semibold tracking-[-0.02em] text-fg">{name} is ready to test</h1>
          <p className="mx-auto mt-2 max-w-sm text-sm text-fg-2">It&apos;s a draft, so it won&apos;t make or take real calls until you put it live. Talk to it now and hear how it sounds.</p>
          <div className="mt-6 flex flex-col-reverse items-stretch justify-center gap-2 sm:flex-row sm:items-center">
            <button type="button" className="btn-secondary" onClick={() => router.replace(`/agents/${ready}`)}>
              Edit agent
            </button>
            <button type="button" className="btn-primary" onClick={() => router.replace(`/agents/${ready}?talk=1`)}>
              <Phone size={15} aria-hidden /> Start test call
            </button>
          </div>
          <p className="mt-4 text-xs text-fg-3">The test call uses your microphone.</p>
        </section>
      </div>
    );
  }

  // Building, or built and getting the agent ready.
  const percent = buildPercent(data);
  const done = data.status === "done";
  return (
    <div className="mx-auto grid max-w-4xl gap-6 lg:grid-cols-[minmax(0,1fr)_280px] lg:items-start lg:gap-8">
      <section className="card p-5 sm:p-6">
        <div className="mb-4 flex items-center gap-4 border-b border-line pb-5 sm:gap-5">
          <ScoreRing share={percent / 100} size={88} label={`${percent}% built`}>
            <span className="text-xl font-semibold tabular-nums tracking-[-0.03em] text-fg">{percent}<span className="text-sm text-fg-3">%</span></span>
          </ScoreRing>
          <div className="min-w-0">
            <div className="eyebrow">{source} · started {relativeTime(data.createdAt)}</div>
            <h1 className="mt-1 text-xl font-semibold tracking-[-0.02em] text-fg">{done ? "Your agent is built" : "Building your agent"}</h1>
            <p className="mt-1 text-sm text-fg-2" role="status">{done ? "Getting it ready…" : `${BUILD_STAGES.find((s) => s.stage === data.status)?.label ?? "Getting started"}${data.progress ? ` · ${data.progress}` : ""}`}</p>
          </div>
        </div>
        <BuildStages build={data} lastRunning={build.lastRunning} />
        {problem && <p className="mt-3 text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
      </section>
      <aside className="card space-y-3 p-4 text-sm text-fg-2">
        <h2 className="eyebrow">While it builds</h2>
        <p><span className="font-medium text-fg">Usually about a minute.</span> Minti reads what you gave it, then writes the agent: its welcome, instructions and workflow, a knowledge document with its answers, and a draft campaign if it makes calls.</p>
        <p>Then you can talk to it straight away. Rehearsal is there too: AI callers ring it and Minti improves what goes wrong.</p>
      </aside>
    </div>
  );
}
