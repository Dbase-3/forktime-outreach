// "Start from a document" on screen (owner 2026-12-03: a client with a long call script builds the best agent on the
// first try, alone). The contract is @outreach/core/agent-build; this is what the screens decide from it: which
// stages show as done / running / waiting, what a document may be, how practice results are grouped. Pure, tested in
// tests/agent-build.test.ts. The requests themselves are in lib/actions.ts.

import { BUILD_STAGES, DOCUMENT_MAX_CHARS, type BuildStage, type PracticeResult } from "@outreach/core/agent-build";

export type StageRow = { stage: BuildStage; label: string; state: "done" | "running" | "waiting" | "failed" };

/** A practice run on an existing agent walks only these (POST …/practice). */
export const PRACTICE_ONLY: BuildStage[] = ["checking", "practising", "fixing"];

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
