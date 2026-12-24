import { describe, expect, it } from "vitest";
import { ASK_LIMIT, NOT_CLEAR, askedOut, besideTheirWords, countAsked, givesUp, goneOn, leftOut, leftOutLine, pastNote, questionsSection, toLeave } from "../src/asked";
import { nextStep } from "../src/workflow-run";
import type { Step } from "../src/types";

// A vet's desk: "species" is only saved; "wants_visit" is read by a decision.
const steps: Step[] = [
  { id: "a", kind: "ask", question: "What sort of animal is it?", field: "species", answerType: "choice", choices: ["Cat", "Dog"] },
  { id: "b", kind: "ask", question: "How old are they roughly?", field: "age", answerType: "text" },
  { id: "c", kind: "ask", question: "Would you like to bring them in for a visit?", field: "wants_visit", answerType: "yesno" },
  { id: "d", kind: "branch", condition: { field: "wants_visit", op: "is_yes" }, yes: [{ id: "e", kind: "ask", question: "Which morning suits you?", field: "morning", answerType: "text" }], no: [] },
  { id: "z", kind: "end", outcome: "other", text: "Bye." },
];
const at = (values: Record<string, string> = {}, done = new Set<string>()) => nextStep(steps, values, done);
const isAsk = (p: ReturnType<typeof at>) => p.next.kind === "ask";

describe("counting what was asked", () => {
  it("counts the question the reply put, in its own words, even when it isn't the one the workflow is on", () => {
    const one = countAsked({}, at(), steps, "Sure. And how old are they, roughly?");
    expect(one).toEqual({ b: 1 });
    expect(goneOn(one, steps, at().next.kind === "ask" ? (at().next as never as { step: never }).step : (null as never))).toBe(true);
  });
  it("a question of its own counts for the one the workflow is on; a reply that asks nothing counts for none", () => {
    expect(countAsked({}, at(), steps, "Sorry, do you mean a kitten?")).toEqual({ a: 1 });
    const same = { a: 1 };
    expect(countAsked(same, at(), steps, "No worries.")).toBe(same);
  });
});

describe("after two tries", () => {
  const asked = { a: ASK_LIMIT };
  it("the call goes on without it, and the question isn't asked again", () => {
    const leave = toLeave(asked, steps, at(), {}, new Set(), (id) => at({}, new Set([id])), isAsk);
    expect(leave).toEqual(["a"]);
    const next = at({}, new Set(leave));
    expect(next.next).toMatchObject({ kind: "ask", step: { field: "age" } });
    expect(leftOut(steps, new Set(leave), {})).toEqual(["species"]);
    expect(leftOut(steps, new Set(leave), { species: "Cat" })).toEqual([]); // said later after all
    expect(leftOutLine(["species"])).toContain("never ask it again");
    expect(leftOutLine([])).toBe("");
  });
  it("one a decision reads is never skipped: that would decide no for them. Only a noted \"not clear\" ends it", () => {
    const done = { species: "Cat", age: "2" };
    expect(toLeave({ c: 5 }, steps, at(done), done, new Set(), (id) => at(done, new Set([id])), isAsk)).toEqual([]);
    expect(givesUp({ c: 2 }, at(done), "wants_visit", "Not clear.")).toBe(true);
    expect(givesUp({ c: 1 }, at(done), "wants_visit", NOT_CLEAR)).toBe(false);
    expect(askedOut({ c: 1 }, { id: "c" })).toBe(false);
  });
  it("one with an ending right behind it isn't skipped by the code", () => {
    const last: Step[] = [steps[0], steps[4]];
    expect(toLeave(asked, last, nextStep(last, {}), {}, new Set(), (id) => nextStep(last, {}, new Set([id])), isAsk)).toEqual([]);
  });
});

describe("what the model sees", () => {
  it("an old note result gives no orders", () => {
    expect(pastNote('"Saved species = Cat. Then ask: \\"How old are they roughly?\\""')).toBe("Saved.");
    expect(pastNote('"\\"Species\\" must be one of: Cat, Dog."')).toBe("Not saved.");
    expect(pastNote("")).toBe("");
  });
  it("the note beside their words names what's closed and the next line, and is there only when something is", () => {
    const next = at({}, new Set(["a"]));
    expect(besideTheirWords({ asked: {}, leftOut: [] }, next, false)).toBe("");
    const note = besideTheirWords({ asked: {}, leftOut: ["species"] }, next, false);
    expect(note).toContain("species: asked 2 times");
    expect(note).toContain('Your next line: "How old are they roughly?"');
    expect(note).not.toContain("What sort of animal");
    expect(besideTheirWords({ leftOut: ["species"] }, next, true)).not.toContain("How old");
  });
  it("calls in are told what the workflow saves, without the questions' words; calls out aren't", () => {
    expect(questionsSection({ steps }, true)).toContain("species (Cat / Dog), age, wants_visit, morning");
    expect(questionsSection({ steps }, true)).not.toContain("animal");
    expect(questionsSection({ steps }, false)).toBe("");
  });
});
