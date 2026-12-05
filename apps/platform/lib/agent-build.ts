// Creating and rehearsing agents on screen (owner 2026-12-03; one creation path and Rehearsal 2026-12-05). The
// contract is @outreach/core/agent-build; this is what the screens decide from it: which stages show as done / running
// / waiting, what a document may be, what the editor's strip says, the steps to go live. Pure, tested in
// tests/agent-build.test.ts. The requests themselves are in lib/actions.ts.

import { BUILD_STAGES, DOCUMENT_MAX_CHARS, buildPercent, buildRunning, type AgentBuildOut, type BuildReport, type BuildStage, type FillIn } from "@outreach/core/agent-build";
import type { AgentFact } from "@outreach/core/types";
import { findFact } from "./facts";

export type StageRow = { stage: BuildStage; label: string; state: "done" | "running" | "waiting" | "failed" };

export const buildFinished = (status: BuildStage) => status === "done" || status === "failed";

/**
 * The stage list for a build. `lastRunning` is the last stage seen running (to place a failure; unknown when the page
 * opened on a failed build, then null comes back and the screen shows only the error). `only` limits the list
 * (practice runs).
 */
export function stageRows(status: BuildStage, lastRunning: BuildStage | null, only?: BuildStage[]): StageRow[] | null {
  const stages = BUILD_STAGES.filter((s) => !only || only.includes(s.stage));
  const at = (stage: BuildStage | null) => stages.findIndex((s) => s.stage === stage);
  if (status === "done") return stages.map((s) => ({ ...s, state: "done" }));
  if (status === "failed") {
    const i = at(lastRunning);
    if (i < 0) return null;
    return stages.map((s, j) => ({ ...s, state: j < i ? "done" : j === i ? "failed" : "waiting" }));
  }
  // A stage outside the list (a practice run's list asked for a document stage): everything before is waiting.
  const i = Math.max(0, at(status));
  return stages.map((s, j) => ({ ...s, state: j < i ? "done" : j === i ? "running" : "waiting" }));
}

/** The files Lisna reads. */
export const DOCUMENT_TYPES = [".docx", ".pdf", ".txt", ".md"] as const;
/** The same ceiling as knowledge uploads. */
export const DOCUMENT_MAX_BYTES = 15 * 1024 * 1024;

/** Why this file can't be sent, or null. */
export function fileProblem(file: { name: string; size: number }): string | null {
  const name = file.name.toLowerCase();
  if (!DOCUMENT_TYPES.some((t) => name.endsWith(t))) return name.endsWith(".doc") ? "Older Word files (.doc) can't be read. Save it as .docx and try again." : "Lisna reads Word (.docx), PDF, text (.txt) and Markdown (.md) files.";
  if (file.size === 0) return "That file is empty.";
  if (file.size > DOCUMENT_MAX_BYTES) return "That file is over 15 MB. Save it without pictures, or paste its text instead.";
  return null;
}

/** Why this text can't be sent, or null (blank is not a problem: the button just waits). */
export function textProblem(text: string): string | null {
  if (text.length > DOCUMENT_MAX_CHARS) return `That's ${(text.length - DOCUMENT_MAX_CHARS).toLocaleString("en")} characters over the ${DOCUMENT_MAX_CHARS.toLocaleString("en")} Lisna can read. Leave out parts the agent doesn't need, like the cover page or contents, or attach the file instead.`;
  return null;
}

// ---- The strip across the top of the editor: a rehearsal running (the agent is locked), how it went, the agent just
// built, or an invitation to rehearse one that never was. Each finished state can be dismissed. ----

/** A finished build or rehearsal keeps its strip this long, so last week's isn't shown again. */
export const STRIP_FRESH_MS = 24 * 60 * 60_000;

export type StripState =
  | { kind: "none" }
  | { kind: "running"; buildId: string; label: string; detail: string | null; percent: number }
  | { kind: "rehearsed"; buildId: string; before: number; after: number; good: boolean }
  | { kind: "built"; buildId: string }
  /** Never rehearsed: "Rehearse it before real calls" (dismissed per agent, as `invite:<agentId>`). */
  | { kind: "invite"; key: string }
  | { kind: "failed"; buildId: string; error: string };

/**
 * What the editor's strip shows, from the agent's builds (latest first): the running one; for a day after, how its
 * rehearsal went, or that it was just built (with Rehearse); an agent with a workflow that was never rehearsed gets
 * the invitation; otherwise nothing. `dismissed` holds build ids and `invite:<agentId>`.
 */
export function stripState(builds: AgentBuildOut[] | null | undefined, agent: { id: string; hasSteps: boolean }, dismissed: Iterable<string>, now: number): StripState {
  const gone = new Set(dismissed);
  const latest = builds?.[0];
  if (latest && buildRunning(latest.status)) {
    const label = latest.kind === "practice" ? "Rehearsing" : (BUILD_STAGES.find((s) => s.stage === latest.status)?.label ?? "Building your agent");
    return { kind: "running", buildId: latest.id, label, detail: latest.progress?.trim() || null, percent: buildPercent(latest) };
  }
  const rehearsed = (builds ?? []).some((b) => b.kind === "practice" && b.status === "done");
  const invite: StripState = !rehearsed && agent.hasSteps && !gone.has(`invite:${agent.id}`) ? { kind: "invite", key: `invite:${agent.id}` } : { kind: "none" };
  if (!latest || gone.has(latest.id)) return invite;
  const finishedAt = Date.parse(latest.updatedAt);
  if (!Number.isFinite(finishedAt) || now - finishedAt > STRIP_FRESH_MS) return invite;
  if (latest.status === "failed") return { kind: "failed", buildId: latest.id, error: latest.error?.trim() || "Something went wrong before it could finish." };
  const r = latest.report?.rehearsal;
  if (latest.kind === "practice" && r && !r.undone) return { kind: "rehearsed", buildId: latest.id, before: r.before, after: r.after, good: r.good };
  if (latest.kind === "document") return { kind: "built", buildId: latest.id };
  return invite;
}

/** The latest finished rehearsal, and whether the agent as it is now has been rehearsed (once per version). */
export function rehearsalOf(builds: AgentBuildOut[] | null | undefined): { last: AgentBuildOut | null; running: AgentBuildOut | null; current: boolean } {
  const list = (builds ?? []).filter((b) => b.kind === "practice");
  const running = list[0] && buildRunning(list[0].status) ? list[0] : null;
  const last = list.find((b) => b.status === "done" && b.report?.rehearsal) ?? null;
  return { last, running, current: Boolean(last && last.agentChanged === false && !last.report?.rehearsal?.undone) };
}

/** The latest creation build with its report (what was built, the blanks it left), if the agent was built by Lisna. */
export const creationOf = (builds: AgentBuildOut[] | null | undefined): AgentBuildOut | null => (builds ?? []).find((b) => b.kind === "document" && b.status === "done" && b.report) ?? null;

/** The blanks still empty on the agent: the ones it says on calls first (going live needs those), then the ones
 * it says only when asked. A fill-in whose fact already has a value is done. */
export function fillInsLeft(items: FillIn[], facts: AgentFact[] | undefined): FillIn[] {
  const left = items.filter((i) => !findFact(facts, i)?.value.trim());
  return [...left.filter((i) => i.when !== "asked"), ...left.filter((i) => i.when === "asked")];
}

/** How many blanks show before "Show all N" (15 at once was too much). */
export const FILL_INS_FIRST = 4;

/** What a blank's tag says. Older builds don't say when a blank is used: no tag. */
export const fillInTag = (item: FillIn): string | null => (item.when === "calls" ? "Needed to go live" : item.when === "asked" ? "Said only when asked" : null);

export type GoLiveStep = { id: "details" | "connect" | "campaign" | "live"; title: string; detail: string; done: boolean };

/**
 * "Steps to go live": what's left between what was built and a live agent. A step that doesn't apply isn't listed
 * (no blanks, nothing to connect, an agent that only answers calls).
 */
export function goLiveSteps(input: { report: BuildReport; facts: AgentFact[] | undefined; makesCalls: boolean; campaignStarted: boolean; live: boolean; notConnected?: string[] }): GoLiveStep[] {
  const { report } = input;
  const steps: GoLiveStep[] = [];
  if (report.fillIn.length > 0) {
    const left = fillInsLeft(report.fillIn, input.facts);
    const needed = left.filter((i) => i.when === "calls").length;
    const detail = left.length === 0 ? "All filled in" : needed > 0 && needed < left.length ? `${left.length} left, ${needed} needed to go live` : `${left.length} left`;
    steps.push({ id: "details", title: "Fill in your details", detail, done: left.length === 0 });
  }
  // A tool the agent uses that isn't connected (a calendar for its booking step): until it is, calls skip that part.
  const tools = [...new Set(input.notConnected ?? [])];
  if (tools.length) steps.push({ id: "connect", title: `Connect ${tools.join(" and ")}`, detail: "The agent uses it on calls. Until it's connected, calls skip that part (a booking isn't made).", done: false });
  if (input.makesCalls) steps.push({ id: "campaign", title: "Check the campaign and your list", detail: input.campaignStarted ? "The campaign has started" : "Its calling hours, your contact list, then start it", done: input.campaignStarted });
  steps.push({ id: "live", title: "Go live", detail: input.live ? "It's live" : "Give it a phone number and put it live", done: input.live });
  return steps;
}
