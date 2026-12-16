import { describe, expect, it } from "vitest";
import { whoByJev, whoConversation, whoHandover, whoOf, whoQuestion } from "../src/who-on-line";
import { modesSection } from "../src/modes";

const modes = [
  { id: "m1", kind: "gatekeeper" as const, name: "Staff", recognise: "Whoever picks up.", goal: "Ask for the owner." },
  { id: "m2", kind: "decision_maker" as const, name: "Owner or manager", recognise: "They say they're the owner.", goal: "The offer." },
];
const flow = { modes };

describe("who is on the line, read by Jev", () => {
  it("only on calls we place with two or more people", () => {
    expect(whoByJev(flow, "outbound")).toBe(true);
    expect(whoByJev(flow, "inbound")).toBe(false);
    expect(whoByJev({ modes: [modes[1]] }, "outbound")).toBe(false);
  });

  it("asks only while the call is with whoever picked up", () => {
    const q = whoQuestion(flow, { talking_to: "Staff" });
    expect(q?.instructions).toMatch(/asked to speak to "Owner or manager"\. Whoever picks up may be staff/);
    expect(Object.keys(q!.criteria)).toEqual(["first", "same_0", "new_0", "go_ahead"]);
    expect(q!.criteria.same_0).toMatch(/said they are Owner or manager themselves.*How to tell: They say they're the owner\./);
    expect(whoQuestion(flow, { talking_to: "Owner or manager" })).toBeNull();
  });

  it("reads the answer: confident picks act, torn 'it's them / go ahead' asks, anything else waits", () => {
    expect(whoOf(flow, { choice: "same_0", probabilities: { same_0: 0.93 } })).toEqual({ kind: "same", mode: "Owner or manager" });
    expect(whoOf(flow, { choice: "new_0", probabilities: { new_0: 0.55 } })).toEqual({ kind: "new", mode: "Owner or manager" });
    expect(whoOf(flow, { choice: "go_ahead", probabilities: { go_ahead: 0.8 } })).toEqual({ kind: "go_ahead" });
    expect(whoOf(flow, { choice: "same_0", probabilities: { same_0: 0.46, go_ahead: 0.44, first: 0.1 } })).toEqual({ kind: "go_ahead" });
    expect(whoOf(flow, { choice: "new_0", probabilities: { new_0: 0.45, first: 0.45 } })).toBeNull();
    expect(whoOf(flow, { choice: "first", probabilities: { first: 0.99 } })).toBeNull();
    expect(whoOf(flow, null)).toBeNull();
  });

  it("the conversation ends with what was just said", () => {
    const text = whoConversation([{ who: "agent", text: "Can I speak to the owner?" }, { who: "action", text: "x" }], "Speaking.");
    expect(text).toBe("Assistant: Can I speak to the owner?\nCaller: Speaking.");
  });

  it("the handover says who has heard the welcome", () => {
    expect(whoHandover({ kind: "same", mode: "Owner" }, flow)).toMatch(/no hello and don't say who you are again/);
    expect(whoHandover({ kind: "new", mode: "Owner" }, flow)).toMatch(/hasn't heard you yet: greet them, say your name/);
    expect(whoHandover(null, flow)).toBe("");
  });

  it("the call's instructions say never to note talking_to when Jev decides", () => {
    expect(modesSection(flow, true)).toMatch(/worked out for you.*never note talking_to/);
    expect(modesSection(flow, false)).toMatch(/note talking_to with their name from this list/);
  });
});
