import { describe, expect, it } from "vitest";
import { ASKS_LEAVE, ASKS_WHAT, PERMISSION_MIN, permissionAsk, permissionHandover, permissionQuestions, permissionYes } from "../src/permission-yes";
import type { AgentMode, Step } from "../src/types";

const mode = (id: string, name: string, kind: AgentMode["kind"]): AgentMode => ({ id, name, kind, recognise: "", instructions: "" }) as AgentMode;
const desk = { modes: [mode("m1", "Staff", "gatekeeper"), mode("m2", "Owner", "decision_maker")] };
const ask = (field: string, answerType: string, question = "Have you got 30 seconds?") =>
  ({ kind: "ask", step: { id: "s1", kind: "ask", field, answerType, question } as unknown as Step, question });

describe("permissionAsk", () => {
  it("takes a pending yes/no question for the person who decides on a call we place", () => {
    expect(permissionAsk(desk, { talking_to: "Owner" }, ask("has_30_seconds", "yesno"), "outbound")).toEqual({ field: "has_30_seconds", question: "Have you got 30 seconds?" });
  });
  it("leaves the front desk alone: staff asking what it's about isn't a yes to the owner", () => {
    expect(permissionAsk(desk, {}, ask("owner_available", "yesno", "Can I speak to the owner?"), "outbound")).toBeNull();
    expect(permissionAsk(desk, { talking_to: "Staff" }, ask("owner_available", "yesno"), "outbound")).toBeNull();
  });
  it("works with no people set (one person on every call)", () => {
    expect(permissionAsk({}, {}, ask("got_a_minute", "yesno"), "outbound")?.field).toBe("got_a_minute");
  });
  it("skips calls to us, other kinds of questions, answered ones and non-ask steps", () => {
    expect(permissionAsk({}, {}, ask("got_a_minute", "yesno"), "inbound")).toBeNull();
    expect(permissionAsk({}, {}, ask("interest", "choice"), "outbound")).toBeNull();
    expect(permissionAsk({}, { got_a_minute: "No" }, ask("got_a_minute", "yesno"), "outbound")).toBeNull();
    expect(permissionAsk({}, {}, { kind: "end" }, "outbound")).toBeNull();
    expect(permissionAsk({}, {}, null, "outbound")).toBeNull();
  });
});

describe("permissionYes", () => {
  const p = (choice: string, v: number) => ({ choice, probabilities: { [choice]: v } });
  it("needs both reads, each sure enough", () => {
    expect(permissionYes({ leave: p(ASKS_LEAVE, 0.9), reply: p(ASKS_WHAT, 0.8) })).toBe(true);
    expect(permissionYes({ leave: p(ASKS_LEAVE, 0.9), reply: p("other", 0.8) })).toBe(false);
    expect(permissionYes({ leave: p("other", 0.9), reply: p(ASKS_WHAT, 0.9) })).toBe(false);
    expect(permissionYes({ leave: p(ASKS_LEAVE, 0.9), reply: p(ASKS_WHAT, PERMISSION_MIN - 0.01) })).toBe(false);
    expect(permissionYes({ leave: p(ASKS_LEAVE, 0.9) })).toBe(false);
    expect(permissionYes(null)).toBe(false);
  });
});

describe("permissionQuestions / permissionHandover", () => {
  it("names the pending question for Jev and for the reply", () => {
    const q = permissionQuestions("Have you got 30 seconds?");
    expect(q.leave.instructions).toContain('"Have you got 30 seconds?"');
    expect(Object.keys(q.leave.criteria)).toEqual([ASKS_LEAVE, "other"]);
    expect(Object.keys(q.reply.criteria)).toEqual([ASKS_WHAT, "other"]);
    expect(permissionHandover("Have you got 30 seconds?")).toMatch(/don't ask it again/);
  });
});
