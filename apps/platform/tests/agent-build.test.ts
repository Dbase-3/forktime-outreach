import { describe, expect, it } from "vitest";
import { BUILD_STAGES, DOCUMENT_MAX_CHARS, type PracticeResult } from "@outreach/core/agent-build";
import { PRACTICE_ONLY, buildFinished, fileProblem, practiceRounds, stageRows, textProblem } from "@/lib/agent-build";

const states = (rows: ReturnType<typeof stageRows>) => rows?.map((r) => `${r.stage}:${r.state}`);

describe("the build's stage list", () => {
  it("marks earlier stages done, the current one running, later ones waiting", () => {
    expect(states(stageRows("building", null))).toEqual(["reading:done", "understanding:done", "building:running", "checking:waiting", "practising:waiting", "fixing:waiting"]);
    expect(states(stageRows("reading", null))?.[0]).toBe("reading:running");
  });

  it("is all done when done", () => {
    expect(stageRows("done", null)?.every((r) => r.state === "done")).toBe(true);
    expect(stageRows("done", null)).toHaveLength(BUILD_STAGES.length);
  });

  it("places a failure on the last stage seen running, or shows no list when that's unknown", () => {
    expect(states(stageRows("failed", "practising"))).toEqual(["reading:done", "understanding:done", "building:done", "checking:done", "practising:failed", "fixing:waiting"]);
    expect(stageRows("failed", null)).toBeNull();
  });

  it("lists only checking, practising and fixing for a practice run", () => {
    expect(states(stageRows("practising", null, PRACTICE_ONLY))).toEqual(["checking:done", "practising:running", "fixing:waiting"]);
    expect(states(stageRows("reading", null, PRACTICE_ONLY))).toEqual(["checking:running", "practising:waiting", "fixing:waiting"]);
  });

  it("knows when to stop polling", () => {
    expect(buildFinished("done")).toBe(true);
    expect(buildFinished("failed")).toBe(true);
    expect(buildFinished("fixing")).toBe(false);
  });
});

describe("what a document may be", () => {
  it("takes Word, PDF, text and Markdown", () => {
    for (const name of ["Script.docx", "a.PDF", "notes.txt", "README.md"]) expect(fileProblem({ name, size: 10 })).toBeNull();
  });

  it("says why it refuses one", () => {
    expect(fileProblem({ name: "old.doc", size: 10 })).toMatch(/\.docx/);
    expect(fileProblem({ name: "deck.pptx", size: 10 })).toMatch(/Word/);
    expect(fileProblem({ name: "a.pdf", size: 0 })).toMatch(/empty/);
    expect(fileProblem({ name: "a.pdf", size: 16 * 1024 * 1024 })).toMatch(/15 MB/);
  });

  it("holds pasted text to the document limit", () => {
    expect(textProblem("x".repeat(DOCUMENT_MAX_CHARS))).toBeNull();
    expect(textProblem("x".repeat(DOCUMENT_MAX_CHARS + 5))).toMatch(/^That's 5 characters over/);
  });
});

describe("practice results by round", () => {
  const r = (id: string, round: 1 | 2): PracticeResult => ({ id, title: id, caller: "", passed: true, round, problems: [], transcript: [], outcome: null });

  it("splits the first run from the calls run again after fixes", () => {
    const rounds = practiceRounds([r("a", 1), r("b", 2), r("c", 1)]);
    expect(rounds.map((g) => [g.title, g.results.map((x) => x.id)])).toEqual([["First run", ["a", "c"]], ["After fixes", ["b"]]]);
  });

  it("is one plain group when nothing was run again", () => {
    expect(practiceRounds([r("a", 1)]).map((g) => g.title)).toEqual(["Practice calls"]);
    expect(practiceRounds([])).toEqual([]);
  });
});
