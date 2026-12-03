// "Start from a document" on screen (owner 2026-12-03: a client with a long call script builds the best agent on the
// first try, alone). The contract is @outreach/core/agent-build; this is what the screens decide from it: which
// stages show as done / running / waiting, what a document may be, how practice results are grouped. Pure, tested in
// tests/agent-build.test.ts. The requests themselves are in lib/actions.ts.

import { goodToGo, BUILD_STAGES, DOCUMENT_MAX_CHARS, buildPercent, buildRunning, type AgentBuildOut, type BuildReport, type BuildStage, type FillIn, type PracticeResult } from "@outreach/core/agent-build";
import type { AgentFact } from "@outreach/core/types";
import { findFact } from "./facts";

export type StageRow = { stage: BuildStage; label: string; state: "done" | "running" | "waiting" | "failed" };

/** A practice run on an existing agent walks only these (POST …/practice). */
export const PRACTICE_ONLY: BuildStage[] = ["checking", "practising", "fixing"];
/** "Check my fixes" only plays calls. */
export const CHECK_ONLY: BuildStage[] = ["practising"];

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

/** Why this pasted text can't be sent, or null (blank is not a problem: the button just waits). */
export function textProblem(text: string): string | null {
  if (text.length > DOCUMENT_MAX_CHARS) return `That's ${(text.length - DOCUMENT_MAX_CHARS).toLocaleString("en")} characters over the ${DOCUMENT_MAX_CHARS.toLocaleString("en")} a document can hold. Leave out parts the agent doesn't need, like the cover page or contents.`;
  return null;
}

/** Long enough to build from (shorter belongs in "What should this agent do?"). */
export const DOCUMENT_MIN_CHARS = 200;

/** Practice results by round: the first run, then the calls run again after the fixes. */
export function practiceRounds(results: PracticeResult[]): { round: 1 | 2; title: string; results: PracticeResult[] }[] {
  const out: { round: 1 | 2; title: string; results: PracticeResult[] }[] = [];
  const first = results.filter((r) => r.round !== 2);
  const second = results.filter((r) => r.round === 2);
  if (first.length) out.push({ round: 1, title: second.length ? "First run" : "Practice calls", results: first });
  if (second.length) out.push({ round: 2, title: "After fixes", results: second });
  return out;
}

// ---- The strip across the top of the editor (owner 2026-12-03: "they will get bored" on the build page, so the
// agent opens as soon as it exists, locked, with the build's progress on top) ----

/** A finished build keeps its strip this long, so an agent built last week isn't nagged about it. */
export const STRIP_FRESH_MS = 24 * 60 * 60_000;

export type StripState =
  | { kind: "none" }
  | { kind: "running"; buildId: string; label: string; detail: string | null; percent: number }
  /** `practice` is null when the run made no practice calls. */
  | { kind: "finished"; buildId: string; practice: { passed: number; total: number } | null }
  | { kind: "failed"; buildId: string; error: string };

/**
 * What the editor's strip shows for an agent's latest build: its progress while it runs; for a day after, how the
 * practice calls went (or why it stopped) until dismissed; otherwise nothing.
 */
export function stripState(latest: AgentBuildOut | null | undefined, dismissed: Iterable<string>, now: number): StripState {
  if (!latest) return { kind: "none" };
  if (buildRunning(latest.status)) {
    const label = BUILD_STAGES.find((s) => s.stage === latest.status)?.label ?? "Building your agent";
    return { kind: "running", buildId: latest.id, label, detail: latest.progress?.trim() || null, percent: buildPercent(latest) };
  }
  if (new Set(dismissed).has(latest.id)) return { kind: "none" };
  const finishedAt = Date.parse(latest.updatedAt);
  if (!Number.isFinite(finishedAt) || now - finishedAt > STRIP_FRESH_MS) return { kind: "none" };
  if (latest.status === "failed") return { kind: "failed", buildId: latest.id, error: latest.error?.trim() || "Something went wrong before it could finish." };
  const practice = latest.report?.practice;
  return { kind: "finished", buildId: latest.id, practice: practice && practice.total > 0 ? { passed: practice.passed, total: practice.total } : null };
}

/** "4 of 10 done" while the first practice run is still going (`expected` is set only then), else null. */
export function practiceSoFar(practice: BuildReport["practice"] | undefined): string | null {
  if (!practice || practice.expected === undefined) return null;
  return `${Math.min(practice.results.length, practice.expected)} of ${practice.expected} done`;
}

// ---- The finished report (owner 2026-12-03, after the first production build: "4 of 10 calls passed: what can the
// end user do with this?"). Everything on it is something to act on; these are the decisions behind it. ----

export type Verdict = { level: "good" | "nearly" | "needs"; label: string };

/** How the practice calls went, in plain words: 8 in 10 or better is good, half or better is nearly, at any total. */
export function verdictOf(passed: number, total: number): Verdict | null {
  if (total <= 0) return null;
  if (goodToGo(passed, total)) return { level: "good", label: "Good to go" };
  if (passed * 2 >= total) return { level: "nearly", label: "Nearly there" };
  return { level: "needs", label: "Needs work before going live" };
}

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

/**
 * The practice calls as they ended up: a call run again after the fixes counts by its second run. `failed` are the
 * ones to look at (in the order they ran), `passed` went well, `firstRun` is how the re-run calls went the first time.
 */
export function finalCalls(results: PracticeResult[]): { failed: PracticeResult[]; passed: PracticeResult[]; firstRun: PracticeResult[] } {
  const again = new Set(results.filter((r) => r.round === 2).map((r) => r.id));
  const final = results.filter((r) => r.round === 2 || !again.has(r.id));
  return { failed: final.filter((r) => !r.passed), passed: final.filter((r) => r.passed), firstRun: results.filter((r) => r.round !== 2 && again.has(r.id)) };
}

/** What "Fix with AI" hands to Change with AI (its box takes 8,000 characters). */
export const FIX_ONE_MAX = 1500;
export const FIX_ALL_MAX = 7000;

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`);
const wentWrong = (r: PracticeResult) => {
  const problems = r.problems.map((p) => p.trim().replace(/[.\s]+$/, "")).filter(Boolean);
  return problems.length ? `${problems.join(". ")}.` : "the call didn't go the way it should.";
};
const callName = (r: PracticeResult) => clip(r.title.trim() || "Practice call", 120);

/** One failed practice call as a request for Change with AI. The problems are cut, never the "Fix it." */
export function fixWithAiText(result: PracticeResult): string {
  const head = `In a practice call ("${callName(result)}") this went wrong: `;
  const tail = " Fix it.";
  return `${head}${clip(wentWrong(result), FIX_ONE_MAX - head.length - tail.length)}${tail}`;
}

/** Every failed call in one request, each given the same share of the room. */
export function fixAllText(results: PracticeResult[]): string {
  const failed = results.filter((r) => !r.passed);
  if (failed.length === 0) return "";
  if (failed.length === 1) return fixWithAiText(failed[0]);
  const head = `These ${failed.length} practice calls went wrong. Fix each one, and keep what already works.`;
  const each = Math.floor((FIX_ALL_MAX - head.length) / failed.length) - 1; // minus the line break
  return [head, ...failed.map((r, i) => clip(`${i + 1}. "${callName(r)}": ${wentWrong(r)}`, each))].join("\n");
}

export type GoLiveStep = { id: "details" | "connect" | "practice" | "campaign" | "live"; title: string; detail: string; done: boolean };

/**
 * "Steps to go live": what's left between this report and a live agent. A step that doesn't apply isn't listed
 * (no blanks, no practice calls, an agent that only answers calls).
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
  if (report.practice && report.practice.total > 0) {
    const failed = finalCalls(report.practice.results).failed.length;
    // Good to go is the finish line (owner 2026-12-03: chasing ten out of ten is "a never ending loop"): the step is
    // done, and what went wrong for a caller or two is something to know, not something left to do.
    const good = goodToGo(report.practice.passed, report.practice.total);
    steps.push({ id: "practice", title: "Look at the practice calls", detail: !failed ? "All of them went well" : good ? `${report.practice.passed} of ${report.practice.total} went well: good to go` : `${failed} to look at`, done: failed === 0 || good });
  }
  if (input.makesCalls) steps.push({ id: "campaign", title: "Check the campaign and your list", detail: input.campaignStarted ? "The campaign has started" : "Its calling hours, your contact list, then start it", done: input.campaignStarted });
  steps.push({ id: "live", title: "Go live", detail: input.live ? "It's live" : "Give it a phone number and put it live", done: input.live });
  return steps;
}

/** How a replayed call compares with the same caller's call in the report before: "fixed" (failed then, passes
 * now), "broke" (passed then, fails now), or nothing to say. */
export function sinceLastTime(result: Pick<PracticeResult, "passed" | "previously">): "fixed" | "broke" | null {
  if (!result.previously) return null;
  if (result.passed && result.previously === "failed") return "fixed";
  if (!result.passed && result.previously === "passed") return "broke";
  return null;
}

