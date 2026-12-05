import { describe, expect, it } from "vitest";
import { BUILD_STAGES, CREATION_STAGES, DOCUMENT_MAX_CHARS, type AgentBuildOut, type BuildReport } from "@outreach/core/agent-build";
import { FILL_INS_FIRST, STRIP_FRESH_MS, buildFinished, creationOf, fileProblem, fillInTag, fillInsLeft, goLiveSteps, rehearsalOf, stageRows, stripState, textProblem } from "@/lib/agent-build";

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

  it("lists only reading, understanding and building for a new agent (one path for typed text and documents)", () => {
    expect(states(stageRows("understanding", null, CREATION_STAGES))).toEqual(["reading:done", "understanding:running", "building:waiting"]);
    expect(states(stageRows("done", null, CREATION_STAGES))).toEqual(["reading:done", "understanding:done", "building:done"]);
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

  it("holds typed or pasted text to the limit", () => {
    expect(textProblem("x".repeat(DOCUMENT_MAX_CHARS))).toBeNull();
    expect(textProblem("x".repeat(DOCUMENT_MAX_CHARS + 5))).toMatch(/^That's 5 characters over/);
  });
});

describe("the strip on top of the editor (owner 2026-12-05: Rehearsal, not practice reports)", () => {
  const NOW = Date.parse("2026-12-05T10:00:00.000Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const report = (rehearsal?: BuildReport["rehearsal"]): BuildReport => ({ agentId: "a1", campaignId: null, knowledgeId: null, summary: "", fixed: [], fillIn: [], toConfirm: [], notSupported: [], practice: null, ...(rehearsal ? { rehearsal } : {}) });
  const build = (over: Partial<AgentBuildOut>): AgentBuildOut => ({ id: "b1", kind: "practice", agentId: "a1", status: "done", progress: null, fileName: null, report: null, error: null, createdAt: ago(600_000), updatedAt: ago(60_000), ...over });
  const agent = { id: "a1", hasSteps: true };
  const strip = (builds: AgentBuildOut[] | null | undefined, dismissed: Iterable<string> = [], a = agent) => stripState(builds, a, dismissed, NOW);

  it("invites an agent with a workflow that was never rehearsed, once; nothing for an empty one", () => {
    expect(strip(null)).toEqual({ kind: "invite", key: "invite:a1" });
    expect(strip([], ["invite:a1"])).toEqual({ kind: "none" });
    expect(strip(undefined, [], { id: "a1", hasSteps: false })).toEqual({ kind: "none" });
  });

  it("shows what a rehearsal is doing and a percentage while it runs, however old, never dismissed", () => {
    const s = strip([build({ status: "practising", progress: "Call 4 of 10" })]);
    expect(s).toMatchObject({ kind: "running", buildId: "b1", label: "Rehearsing", detail: "Call 4 of 10", percent: 13 });
    expect(strip([build({ status: "fixing", progress: "  ", updatedAt: ago(3 * STRIP_FRESH_MS) })], ["b1"]).kind).toBe("running");
  });

  it("says before and after once it's done, until dismissed or a day old; then nothing (it was rehearsed)", () => {
    const done = build({ report: report({ before: 60, after: 90, good: true, rounds: 2 }) });
    expect(strip([done])).toEqual({ kind: "rehearsed", buildId: "b1", before: 60, after: 90, good: true });
    expect(strip([done], ["b1"])).toEqual({ kind: "none" });
    expect(strip([build({ ...done, updatedAt: ago(STRIP_FRESH_MS + 1000) })])).toEqual({ kind: "none" });
    expect(strip([build({ ...done, updatedAt: "not a date" })])).toEqual({ kind: "none" });
  });

  it("an agent just built: what was built and Rehearse; dismissing it is dismissing the build", () => {
    const built = build({ kind: "document", report: report() });
    expect(strip([built])).toEqual({ kind: "built", buildId: "b1" });
    expect(strip([built], ["b1"])).toEqual({ kind: "invite", key: "invite:a1" });
    expect(strip([built], ["b1", "invite:a1"])).toEqual({ kind: "none" });
  });

  it("gives a failed run's own words, or a plain line when it has none", () => {
    expect(strip([build({ status: "failed", error: "It stopped partway." })])).toEqual({ kind: "failed", buildId: "b1", error: "It stopped partway." });
    expect(strip([build({ status: "failed", error: null })])).toMatchObject({ kind: "failed", error: expect.stringMatching(/went wrong/) });
  });

  it("knows whether this version was rehearsed (once per version), and what was built", () => {
    const done = build({ report: report({ before: 60, after: 90, good: true, rounds: 1 }), agentChanged: false });
    const created = build({ id: "c1", kind: "document", report: report() });
    expect(rehearsalOf([done, created])).toEqual({ last: done, running: null, current: true });
    expect(rehearsalOf([{ ...done, agentChanged: true }]).current).toBe(false);
    expect(rehearsalOf([build({ report: report({ before: 60, after: 90, good: true, rounds: 1, undone: true }), agentChanged: false })]).current).toBe(false);
    const running = build({ id: "r2", status: "practising" });
    expect(rehearsalOf([running, done])).toMatchObject({ running, last: done });
    expect(creationOf([done, created])?.id).toBe("c1");
    expect(creationOf([done])).toBeNull();
  });
});

describe("what was built", () => {
  const report = (over: Partial<BuildReport> = {}): BuildReport => ({ agentId: "a1", campaignId: null, knowledgeId: null, summary: "", fixed: [], fillIn: [], toConfirm: [], notSupported: [], practice: null, ...over });
  const fact = (key: string, value = "") => ({ key, label: key, value });

  it("lists only the blanks still empty on the agent, the ones said on calls first", () => {
    const items = [
      { key: "abn", label: "ABN", why: "", when: "asked" as const },
      { key: "callback", label: "Call-back number", why: "", when: "calls" as const },
      { key: "licence", label: "Licence", why: "", when: "calls" as const },
      { key: "email", label: "Email", why: "" },
    ];
    const left = fillInsLeft(items, [fact("abn"), fact("callback", "1300 555 010"), fact("licence", "  "), fact("email")]);
    expect(left.map((i) => i.key)).toEqual(["licence", "email", "abn"]);
    expect(fillInsLeft(items, undefined).map((i) => i.key)).toEqual(["callback", "licence", "email", "abn"]); // the agent isn't loaded yet
    expect(fillInsLeft(items, [fact("abn", "1"), fact("callback", "2"), fact("licence", "3"), fact("email", "4")])).toEqual([]);
    expect(FILL_INS_FIRST).toBe(4);
  });

  it("tags a blank by when the agent says it, and leaves older builds untagged", () => {
    expect(fillInTag({ key: "a", label: "A", why: "", when: "calls" })).toBe("Needed to go live");
    expect(fillInTag({ key: "a", label: "A", why: "", when: "asked" })).toBe("Said only when asked");
    expect(fillInTag({ key: "a", label: "A", why: "" })).toBeNull();
  });

  it("lists the steps to go live that apply, each done or to do", () => {
    const fillIn = [{ key: "abn", label: "ABN", why: "", when: "calls" as const }, { key: "fax", label: "Fax", why: "", when: "asked" as const }];
    const steps = goLiveSteps({ report: report({ fillIn, campaignId: "c1" }), facts: [fact("abn"), fact("fax")], makesCalls: true, campaignStarted: false, live: false });
    expect(steps.map((s) => [s.id, s.done, s.detail])).toEqual([
      ["details", false, "2 left, 1 needed to go live"],
      ["campaign", false, "Its calling hours, your contact list, then start it"],
      ["live", false, "Give it a phone number and put it live"],
    ]);
    const done = goLiveSteps({ report: report({ fillIn, campaignId: "c1" }), facts: [fact("abn", "1"), fact("fax", "2")], makesCalls: true, campaignStarted: true, live: true });
    expect(done.every((s) => s.done)).toBe(true);
    expect(done.map((s) => s.detail)).toEqual(["All filled in", "The campaign has started", "It's live"]);
  });

  it("asks to connect a tool the agent uses (the booking was skipped on the owner's test call: Cal.com wasn't connected)", () => {
    const steps = goLiveSteps({ report: report(), facts: [], makesCalls: false, campaignStarted: false, live: false, notConnected: ["Cal.com", "Cal.com"] });
    expect(steps.map((s) => [s.id, s.title, s.done])).toEqual([["connect", "Connect Cal.com", false], ["live", "Go live", false]]);
  });

  it("leaves out steps that don't apply (no blanks, nothing to connect, an agent that only answers)", () => {
    expect(goLiveSteps({ report: report(), facts: [], makesCalls: false, campaignStarted: false, live: false }).map((s) => s.id)).toEqual(["live"]);
    expect(goLiveSteps({ report: report({ fillIn: [{ key: "abn", label: "ABN", why: "" }] }), facts: [fact("abn")], makesCalls: false, campaignStarted: false, live: false }).map((s) => [s.id, s.detail])).toEqual([["details", "1 left"], ["live", "Give it a phone number and put it live"]]);
  });
});
