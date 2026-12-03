"use client";

// An agent's builds, for its editor (owner 2026-12-03: the editor opens while the document build is still running,
// locked, with the progress on top). The list is the one Readiness reads (same cache key), checked every 2.5 s while
// the latest build runs and once otherwise. `locked` = the latest is running: the API refuses edits then (409
// "building"), so the store drops them (setFlowLocked) and the editor shows the agent read-only.
// When a run finishes its fixes are in the draft on the server: the workspace is loaded again BEFORE the lock lifts,
// so the first edit after it is made on the new draft (and is never "stale").

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { buildPercent, buildRunning, type AgentBuildOut, type BuildStage } from "@outreach/core/agent-build";
import { refreshAgent } from "./actions";
import { ws } from "./api";
import { flush, loadWorkspace, onBuildingRefused, setFlowLocked, useApp } from "./store";

export const agentBuildsKey = (workspaceId: string, agentId: string) => ["agent-builds", workspaceId, agentId];
export const fetchAgentBuilds = (agentId: string) => ws<AgentBuildOut[]>(`/agent-builds?agentId=${encodeURIComponent(agentId)}`);

export function useAgentBuilds(agentId: string, opts: { onReloaded?: () => void } = {}) {
  const app = useApp();
  const queries = useQueryClient();
  const workspaceId = app.workspace.id;
  const q = useQuery({
    queryKey: agentBuildsKey(workspaceId, agentId),
    queryFn: () => fetchAgentBuilds(agentId),
    enabled: Boolean(workspaceId && agentId),
    refetchInterval: (query) => (query.state.data?.[0] && buildRunning(query.state.data[0].status) ? 2500 : false),
    refetchIntervalInBackground: true,
  });
  const latest = q.data?.[0] ?? null;
  const running = Boolean(latest && buildRunning(latest.status));

  // What was seen running here: the build (to know a finish from a build that was already over when the page
  // opened), and its last running stage (to place a failure in the stage list).
  const seen = useRef<{ agentId: string; buildId: string | null; stage: BuildStage | null }>({ agentId, buildId: null, stage: null });
  if (seen.current.agentId !== agentId) seen.current = { agentId, buildId: null, stage: null };
  if (latest && running) seen.current = { agentId, buildId: latest.id, stage: latest.status };
  const lastRunning = latest && seen.current.buildId === latest.id ? seen.current.stage : null;

  // Seen running, now over: locked a moment longer, until the agent has been loaded again.
  const [settled, setSettled] = useState<string | null>(null);
  const finishing = Boolean(latest && !running && seen.current.buildId === latest.id && settled !== latest.id);
  const locked = running || finishing;

  const onReloaded = useRef(opts.onReloaded);
  onReloaded.current = opts.onReloaded;
  const reloading = useRef<string | null>(null);
  const finishedId = finishing && latest ? latest.id : null;
  useEffect(() => {
    if (!finishedId || reloading.current === finishedId) return;
    reloading.current = finishedId;
    void (async () => {
      try {
        await flush();
        await loadWorkspace(workspaceId);
      } catch {
        // Offline or the like: the old draft stays on screen; its next save comes back "stale" with the new one.
      }
      void queries.invalidateQueries({ queryKey: ["billing"] }); // the free plan counts the agent and the AI builds
      onReloaded.current?.();
      setSettled(finishedId);
    })();
  }, [finishedId, workspaceId, queries]);

  // Between stages the build has changed the draft (the checks' fixes, then the practice fixes): show the newer one.
  const stage = running && latest ? `${latest.id}:${latest.status}` : null;
  const shownStage = useRef<string | null>(null);
  useEffect(() => {
    if (!stage) return;
    const first = shownStage.current === null;
    const changed = shownStage.current !== stage;
    shownStage.current = stage;
    if (first || !changed) return;
    void refreshAgent(agentId)
      .then(() => onReloaded.current?.())
      .catch(() => undefined);
  }, [stage, agentId]);

  // The store drops edits to a locked agent; leaving the page forgets the lock (nothing here would lift it later).
  useEffect(() => {
    setFlowLocked(agentId, locked);
    return () => setFlowLocked(agentId, false);
  }, [agentId, locked]);

  // A save refused as "building": a run was started somewhere else, so look again now.
  const refetch = q.refetch;
  useEffect(() => onBuildingRefused((id) => void (id === agentId && refetch())), [agentId, refetch]);

  return { builds: q.data, latest, locked, running, percent: latest ? buildPercent(latest) : 0, lastRunning, isLoading: q.isLoading };
}
