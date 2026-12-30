// A scripted line they've already heard isn't said again (owner's call to a gift card agent, 2026-12-30).
import { describe, expect, it } from "vitest";
import { HEARD_MIN, heardConversation, heardLines, heardQuestions, linesToCheck, saidInFull } from "../src/heard-line";
import type { Step } from "../src/types";
import { UNLESS_HEARD, describePosition, nextStep, sayAhead } from "../src/workflow-run";

const ask = (id: string, field: string, question: string, answerType = "text") => ({ id, kind: "ask", field, question, answerType }) as Step;
const say = (id: string, text: string) => ({ id, kind: "say", text }) as Step;
const steps: Step[] = [
  ask("a", "wants", "Want one?", "yesno"),
  { id: "b", kind: "branch", condition: { field: "wants", op: "is_no" }, yes: [say("no", "No worries, the offer stays open all month."), { id: "e", kind: "end", outcome: "no", text: "Bye!" }], no: [] } as unknown as Step,
  say("terms", "It covers every class, and it starts on a Monday."),
  ask("c", "name", "What name?"),
  say("thanks", "Thanks {name}."),
  ask("d", "day", "Which Monday?"),
];
const at = (values: Record<string, string> = {}, done: string[] = []) => ({ values, done: new Set(done), position: nextStep(steps, values, new Set(done)) });
const ids = (l: { id: string }[]) => l.map((x) => x.id);

describe("the lines that may come next", () => {
  it("are the ones an answer leads to before the next question, not the ones before a goodbye", () => {
    const { values, done, position } = at();
    expect(ids(sayAhead(steps, values, done, position))).toEqual(["terms"]);
  });

  it("include the ones waiting now, once", () => {
    const { values, done, position } = at({ wants: "Yes" });
    expect(ids(sayAhead(steps, values, done, position))).toEqual(["terms"]);
  });

  it("leave out one that depends on the answer, and one already said", () => {
    const { values, done, position } = at({ wants: "Yes" }, ["terms"]);
    expect(sayAhead(steps, values, done, position)).toEqual([]);
  });

  it("are none when the question is who's on the line: those lines are for someone else", () => {
    const people = [ask("w", "talking_to", "Who am I speaking with?"), say("hook", "We give you a free week."), ask("q", "ok", "Sound good?", "yesno")];
    expect(linesToCheck(people, {}, new Set(), nextStep(people, {}, new Set()))).toEqual([]);
    expect(linesToCheck(people, {}, new Set(), null)).toEqual([]);
  });
});

describe("what they've heard", () => {
  const lines = [{ id: "terms", text: "[warm] It covers every class, and it starts on a Monday." }];

  it("word for word needs no read, whatever the cues, case and punctuation; only the agent's words count", () => {
    expect(saidInFull(lines, [{ who: "agent", text: "Sure! It covers every class and it starts on a Monday. Sound good?" }])).toEqual(["terms"]);
    expect(saidInFull(lines, [{ who: "caller", text: "It covers every class and it starts on a Monday" }])).toEqual([]);
    expect(saidInFull(lines, [{ who: "agent", text: "It covers every class." }])).toEqual([]);
  });

  it("counts only a clear 'all of it': part, unsure or no read leaves the line in", () => {
    const read = (choice: string, all: number) => heardLines(lines, { line_0: { choice, probabilities: { all } } });
    expect(read("all", HEARD_MIN)).toEqual(["terms"]);
    expect(read("all", HEARD_MIN - 0.01)).toEqual([]);
    expect(read("part", 0.9)).toEqual([]);
    expect(heardLines(lines, null)).toEqual([]);
    expect(heardLines(lines, {})).toEqual([]);
  });

  it("asks once a line, with the conversation as said", () => {
    expect(Object.keys(heardQuestions([...lines, { id: "x", text: "Y." }]))).toEqual(["line_0", "line_1"]);
    expect(heardConversation([{ who: "agent", text: "Hi." }, { who: "action", text: "Saved" }, { who: "caller", text: "What is it?" }])).toBe("Assistant: Hi.\nCaller: What is it?");
  });
});

describe("a line they may have heard part of", () => {
  it("carries the rule beside it, now and in what comes after an answer", () => {
    expect(describePosition(at({ wants: "Yes" }).position)).toBe(`Say: "It covers every class, and it starts on a Monday." (${UNLESS_HEARD}). Then Ask: "What name?" Save the answer with note, field "name" (their answer in a few words).`);
    expect(describePosition(at({ wants: "Yes" }, ["terms"]).position)).not.toContain(UNLESS_HEARD);
  });
});
