import { describe, expect, it } from "vitest";
import { BUILD_STAGES, DOCUMENT_MAX_CHARS, type AgentBuildOut, type BuildReport, type PracticeResult } from "@outreach/core/agent-build";
import { FILL_INS_FIRST, FIX_ALL_MAX, FIX_ONE_MAX, PRACTICE_ONLY, STRIP_FRESH_MS, buildFinished, fileProblem, fillInTag, fillInsLeft, finalCalls, fixAllText, fixWithAiText, goLiveSteps, practiceRounds, practiceSoFar, sinceLastTime, stageRows, stripState, textProblem, verdictOf } from "@/lib/agent-build";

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

describe("the strip on top of the editor", () => {
  const NOW = Date.parse("2026-12-03T10:00:00.000Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const report = (practice: BuildReport["practice"]): BuildReport => ({ agentId: "a1", campaignId: null, knowledgeId: null, summary: "", fixed: [], fillIn: [], toConfirm: [], notSupported: [], practice });
  const build = (over: Partial<AgentBuildOut>): AgentBuildOut => ({ id: "b1", kind: "document", agentId: "a1", status: "done", progress: null, fileName: null, report: null, error: null, createdAt: ago(600_000), updatedAt: ago(60_000), ...over });
  const call = (id: string): PracticeResult => ({ id, title: id, caller: "", passed: true, round: 1, problems: [], transcript: [], outcome: null });

  it("shows nothing for an agent that was never built or practised", () => {
    expect(stripState(null, [], NOW)).toEqual({ kind: "none" });
    expect(stripState(undefined, [], NOW)).toEqual({ kind: "none" });
  });

  it("shows the stage, the finer progress line and a percentage while it runs", () => {
    const s = stripState(build({ status: "practising", progress: "Practice call 4 of 10" }), [], NOW);
    expect(s).toMatchObject({ kind: "running", buildId: "b1", label: "Practice calls with realistic callers", detail: "Practice call 4 of 10" });
    expect(s.kind === "running" && s.percent).toBe(49); // 40 + 3 of 10 calls finished of the 30 points to "fixing"
    expect(stripState(build({ status: "checking", progress: "  " }), [], NOW)).toMatchObject({ kind: "running", detail: null, percent: 25 });
  });

  it("can't be dismissed while it runs, however old the build", () => {
    expect(stripState(build({ status: "fixing", updatedAt: ago(3 * STRIP_FRESH_MS) }), ["b1"], NOW).kind).toBe("running");
  });

  it("says how the practice calls went once it's done", () => {
    const done = build({ report: report({ passed: 8, total: 10, results: [] }) });
    expect(stripState(done, [], NOW)).toEqual({ kind: "finished", buildId: "b1", practice: { passed: 8, total: 10 } });
    expect(stripState(build({ report: report(null) }), [], NOW)).toEqual({ kind: "finished", buildId: "b1", practice: null });
    expect(stripState(build({ report: report({ passed: 0, total: 0, results: [] }) }), [], NOW)).toMatchObject({ kind: "finished", practice: null });
  });

  it("goes away when that build is dismissed, and only that build", () => {
    const done = build({ report: report({ passed: 8, total: 10, results: [] }) });
    expect(stripState(done, ["b1"], NOW)).toEqual({ kind: "none" });
    expect(stripState(done, ["another"], NOW).kind).toBe("finished");
    expect(stripState(build({ status: "failed", error: "x" }), new Set(["b1"]), NOW)).toEqual({ kind: "none" });
  });

  it("doesn't nag about a build that finished more than a day ago", () => {
    expect(stripState(build({ updatedAt: ago(STRIP_FRESH_MS - 1000) }), [], NOW).kind).toBe("finished");
    expect(stripState(build({ updatedAt: ago(STRIP_FRESH_MS + 1000) }), [], NOW)).toEqual({ kind: "none" });
    expect(stripState(build({ status: "failed", updatedAt: ago(STRIP_FRESH_MS + 1000) }), [], NOW)).toEqual({ kind: "none" });
    expect(stripState(build({ updatedAt: "not a date" }), [], NOW)).toEqual({ kind: "none" });
  });

  it("gives a failed build's own words, or a plain line when it has none", () => {
    expect(stripState(build({ status: "failed", error: "The server restarted while it was building." }), [], NOW)).toEqual({ kind: "failed", buildId: "b1", error: "The server restarted while it was building." });
    expect(stripState(build({ status: "failed", error: null }), [], NOW)).toMatchObject({ kind: "failed", error: expect.stringMatching(/went wrong/) });
  });

  it("counts the practice calls finished so far only while the first run is going", () => {
    expect(practiceSoFar({ passed: 3, total: 4, results: [call("a"), call("b"), call("c"), call("d")], expected: 10 })).toBe("4 of 10 done");
    expect(practiceSoFar({ passed: 0, total: 0, results: [], expected: 10 })).toBe("0 of 10 done");
    expect(practiceSoFar({ passed: 8, total: 10, results: [] })).toBeNull();
    expect(practiceSoFar(null)).toBeNull();
  });
});

describe("the finished report", () => {
  const call = (id: string, over: Partial<PracticeResult> = {}): PracticeResult => ({ id, title: `Call ${id}`, caller: "", passed: true, round: 1, problems: [], transcript: [], outcome: null, ...over });
  const report = (over: Partial<BuildReport> = {}): BuildReport => ({ agentId: "a1", campaignId: null, knowledgeId: null, summary: "", fixed: [], fillIn: [], toConfirm: [], notSupported: [], practice: null, ...over });
  const fact = (key: string, value = "") => ({ key, label: key, value });

  it("gives a plain verdict, scaled to how many calls there were", () => {
    expect(verdictOf(8, 10)).toEqual({ level: "good", label: "Good to go" });
    expect(verdictOf(10, 10)?.level).toBe("good");
    expect(verdictOf(7, 10)).toEqual({ level: "nearly", label: "Nearly there" });
    expect(verdictOf(5, 10)?.level).toBe("nearly");
    expect(verdictOf(4, 10)).toEqual({ level: "needs", label: "Needs work before going live" });
    expect(verdictOf(4, 5)?.level).toBe("good");
    expect(verdictOf(3, 6)?.level).toBe("nearly");
    expect(verdictOf(2, 6)?.level).toBe("needs");
    expect(verdictOf(0, 0)).toBeNull();
  });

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

  it("counts a call run again after the fixes by its second run", () => {
    const results = [call("a", { passed: false }), call("b"), call("a", { round: 2 }), call("c", { passed: false }), call("b", { round: 2, passed: false })];
    const { failed, passed, firstRun } = finalCalls(results);
    expect(failed.map((r) => `${r.id}${r.round}`)).toEqual(["c1", "b2"]);
    expect(passed.map((r) => `${r.id}${r.round}`)).toEqual(["a2"]);
    expect(firstRun.map((r) => `${r.id}${r.round}`)).toEqual(["a1", "b1"]);
    expect(finalCalls([call("x", { round: 2 })])).toEqual({ failed: [], passed: [call("x", { round: 2 })], firstRun: [] }); // old builds keep only the re-runs
  });

  it("words one failed call as a request for Change with AI", () => {
    const text = fixWithAiText(call("a", { title: "Asks for a price", passed: false, problems: ["The agent made up a price of $99.", "It promised a text message"] }));
    expect(text).toBe('In a practice call ("Asks for a price") this went wrong: The agent made up a price of $99. It promised a text message. Fix it.');
    expect(fixWithAiText(call("a", { title: " ", passed: false }))).toBe('In a practice call ("Practice call") this went wrong: the call didn\'t go the way it should. Fix it.');
  });

  it("keeps a request under the limit by cutting the problems, never the ask", () => {
    const long = fixWithAiText(call("a", { title: "T".repeat(400), passed: false, problems: ["x".repeat(5000)] }));
    expect(long.length).toBeLessThanOrEqual(FIX_ONE_MAX);
    expect(long.endsWith("… Fix it.")).toBe(true);
    expect(long).toContain('("' + "T".repeat(119) + "…\")");
  });

  it("puts every failed call into one request, inside the limit", () => {
    const failed = Array.from({ length: 10 }, (_, i) => call(String(i), { title: `Caller ${i}`, passed: false, problems: ["p".repeat(3000)] }));
    const all = fixAllText([...failed, call("ok")]);
    expect(all.length).toBeLessThanOrEqual(FIX_ALL_MAX);
    expect(all.split("\n")).toHaveLength(11);
    expect(all.split("\n")[0]).toBe("These 10 practice calls went wrong. Fix each one, and keep what already works.");
    for (let i = 0; i < 10; i++) expect(all).toContain(`${i + 1}. "Caller ${i}": `);
    expect(all).not.toContain("Call ok");
    const one = call("a", { passed: false, problems: ["It hung up early"] });
    expect(fixAllText([one, call("b")])).toBe(fixWithAiText(one));
    expect(fixAllText([call("b")])).toBe("");
  });

  it("lists the steps to go live that apply, each done or to do", () => {
    const practice = { passed: 1, total: 2, results: [call("a"), call("b", { passed: false })] };
    const fillIn = [{ key: "abn", label: "ABN", why: "", when: "calls" as const }, { key: "fax", label: "Fax", why: "", when: "asked" as const }];
    const steps = goLiveSteps({ report: report({ fillIn, practice, campaignId: "c1" }), facts: [fact("abn"), fact("fax")], makesCalls: true, campaignStarted: false, live: false });
    expect(steps.map((s) => [s.id, s.done, s.detail])).toEqual([
      ["details", false, "2 left, 1 needed to go live"],
      ["practice", false, "1 to look at"],
      ["campaign", false, "Its calling hours, your contact list, then start it"],
      ["live", false, "Give it a phone number and put it live"],
    ]);
    const done = goLiveSteps({ report: report({ fillIn, practice: { passed: 1, total: 1, results: [call("a")] }, campaignId: "c1" }), facts: [fact("abn", "1"), fact("fax", "2")], makesCalls: true, campaignStarted: true, live: true });
    expect(done.every((s) => s.done)).toBe(true);
    expect(done.map((s) => s.detail)).toEqual(["All filled in", "All of them went well", "The campaign has started", "It's live"]);
  });

  it("asks to connect a tool the agent uses (the booking was skipped on the owner's test call: Cal.com wasn't connected)", () => {
    const steps = goLiveSteps({ report: report(), facts: [], makesCalls: false, campaignStarted: false, live: false, notConnected: ["Cal.com", "Cal.com"] });
    expect(steps.map((s) => [s.id, s.title, s.done])).toEqual([["connect", "Connect Cal.com", false], ["live", "Go live", false]]);
  });

  it("leaves out steps that don't apply (no blanks, no practice calls, an agent that only answers)", () => {
    expect(goLiveSteps({ report: report(), facts: [], makesCalls: false, campaignStarted: false, live: false }).map((s) => s.id)).toEqual(["live"]);
    expect(goLiveSteps({ report: report({ fillIn: [{ key: "abn", label: "ABN", why: "" }] }), facts: [fact("abn")], makesCalls: false, campaignStarted: false, live: false }).map((s) => [s.id, s.detail])).toEqual([["details", "1 left"], ["live", "Give it a phone number and put it live"]]);
  });
});

describe("a run that plays the same callers again", () => {
  it("says which calls were fixed and which broke since last time", () => {
    expect(sinceLastTime({ passed: true, previously: "failed" })).toBe("fixed");
    expect(sinceLastTime({ passed: false, previously: "passed" })).toBe("broke");
    expect(sinceLastTime({ passed: true, previously: "passed" })).toBeNull();
    expect(sinceLastTime({ passed: false, previously: "failed" })).toBeNull();
    expect(sinceLastTime({ passed: true })).toBeNull();
  });
});

describe("good to go is the finish line (owner 2026-12-03: chasing ten out of ten is \"a never ending loop\")", () => {
  const call = (id: string, passed = true): PracticeResult => ({ id, title: id, caller: "", passed, round: 1, problems: passed ? [] : ["x"], transcript: [], outcome: null });
  const report = (passed: number, total: number): BuildReport => ({ agentId: "a", campaignId: null, knowledgeId: null, summary: "", fixed: [], fillIn: [], toConfirm: [], notSupported: [], practice: { passed, total, results: Array.from({ length: total }, (_, i) => call(`p${i + 1}`, i < passed)) } });
  const practiceStep = (passed: number, total: number) => goLiveSteps({ report: report(passed, total), facts: [], makesCalls: false, campaignStarted: false, live: false }).find((s) => s.id === "practice")!;

  it("at 8 in 10 the practice step is done, though two calls went wrong", () => {
    expect([practiceStep(8, 10).done, practiceStep(8, 10).detail]).toEqual([true, "8 of 10 went well: good to go"]);
    expect([practiceStep(7, 10).done, practiceStep(7, 10).detail]).toEqual([false, "3 to look at"]);
    expect([practiceStep(10, 10).done, practiceStep(10, 10).detail]).toEqual([true, "All of them went well"]);
    expect(verdictOf(8, 10)?.label).toBe("Good to go");
  });
});
