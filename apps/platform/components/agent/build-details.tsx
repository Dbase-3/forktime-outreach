"use client";

// "Details" on the editor's build strip (owner 2026-12-03): what the build is doing and what there is to do
// meanwhile. The stage list (the same one the build page shows); "While you wait: fill these in" (the blanks the
// document left, saved on their own route: the one edit allowed during a build); and the practice calls as they
// finish, each with pass or fail and its transcript ("4 of 10 done" while the first run is going).

import type { AgentBuildOut, BuildStage } from "@outreach/core/agent-build";
import { buildRunning } from "@outreach/core/agent-build";
import type { Flow } from "@outreach/core/types";
import { practiceSoFar, stageRows } from "@/lib/agent-build";
import { Badge, Sheet, useLastPresent } from "../ui";
import { FillInSection } from "./build-fill-in";
import { BuildStages } from "./build-progress";
import { Heading } from "./report-parts";
import { PracticeCalls } from "./report-practice";

export function BuildDetailsSheet({ open, onClose, build: current, flow, lastRunning, percent, onReport }: {
  open: boolean;
  onClose: () => void;
  build: AgentBuildOut | null;
  flow: Flow;
  lastRunning: BuildStage | null;
  percent: number;
  onReport: () => void;
}) {
  const build = useLastPresent(current);
  if (!build) return null;
  const running = buildRunning(build.status);
  const practiceRun = build.kind === "practice";
  const report = build.report;
  const practice = report?.practice ?? null;
  const soFar = practiceSoFar(practice);
  const title = running ? (practiceRun ? "Practising your agent" : "Building your agent") : build.status === "failed" ? (practiceRun ? "The practice calls stopped" : "The build stopped") : practiceRun ? "Practice calls finished" : "Your agent is built";

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      size="lg"
      titleExtra={running ? <Badge>{percent}%</Badge> : undefined}
      footer={
        build.status === "done" ? (
          <div className="flex justify-end">
            <button type="button" className="btn-primary" onClick={onReport}>See the report</button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-7">
        {running && (
          <p className="text-sm leading-relaxed text-fg-2">
            {practiceRun ? "About 3 to 5 minutes." : "Usually 5 to 8 minutes in all."} You can talk to the agent in Preview while this runs. It can&apos;t be changed until the practice calls finish, so the fixes land on the agent you see.
          </p>
        )}

        {build.status === "failed" && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3.5 text-sm" role="alert">
            <span className="font-medium text-rose-700 dark:text-rose-400">It couldn&apos;t finish. </span>
            <span className="text-fg-2">{build.error || "Something went wrong."}</span>
          </div>
        )}

        {stageRows(build.status, lastRunning) && (
          <div className="card p-4">
            <BuildStages build={build} lastRunning={lastRunning} practiceOnly={practiceRun} />
          </div>
        )}

        {build.status !== "failed" && (report?.fillIn.length ?? 0) > 0 && (
          <FillInSection items={report!.fillIn} flow={flow} locked={running} title={running ? "While you wait: fill these in" : "Fill in your details"} />
        )}

        {build.status !== "failed" && (
          <section>
            <Heading
              title={!running && practice && practice.total > 0 ? `${practice.passed} of ${practice.total} practice calls passed` : "Practice calls"}
              sub={running ? "Realistic callers, each call judged. One shows up here when it finishes: open it to read the call." : undefined}
              aside={soFar ? <Badge>{soFar}</Badge> : undefined}
            />
            {practice && practice.results.length > 0 ? (
              <PracticeCalls results={practice.results} />
            ) : (
              <p className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-fg-3">
                {!running ? "No practice calls were run." : build.status === "practising" || build.status === "fixing" ? "The first calls are under way. Each one shows up here when it finishes." : "Practice calls start once the checks are done."}
              </p>
            )}
          </section>
        )}
      </div>
    </Sheet>
  );
}
