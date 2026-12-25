import { describe, expect, it } from "vitest";
import { BuildSetupSchema, setupBrief } from "../src/agent-setup";
import { alreadyKnown, answerSays, answerShown, answersBrief, businessKind, knownQuestions, ownerFacts, ownerQuestions, type BusinessKind } from "../src/owner-answers";

const KINDS: (BusinessKind | null)[] = ["trades", "clinic", "restaurant", "salon", "office", null];

describe("the builder's questions about the business", () => {
  it("only for an agent that answers calls; its own kind first, then the ones for everyone", () => {
    expect(ownerQuestions("outbound", "clinic")).toEqual([]);
    expect(ownerQuestions("inbound", null).map((q) => q.id)).toEqual(["public_holidays", "price_not_listed", "calls_people_back"]);
    expect(ownerQuestions("both", "trades").map((q) => q.id)).toEqual(["areas_covered", "call_out_fee", "after_hours_emergencies", "public_holidays", "price_not_listed", "calls_people_back"]);
  });
  it("reads the kind from the business picked", () => {
    expect(businessKind("other", "salon")).toBe("salon");
    expect(businessKind("other", "office")).toBe("office");
    expect(businessKind("agency", null)).toBe("office");
    expect(businessKind("trades", "trades")).toBe("trades");
    expect(businessKind("other", "fitness")).toBeNull();
    expect(businessKind("customers", "other")).toBeNull();
  });
  it("every question can be answered, and every tap says a whole sentence", () => {
    const ids = new Set<string>();
    for (const q of KINDS.flatMap((k) => ownerQuestions("inbound", k))) {
      ids.add(q.id);
      expect(q.id).toMatch(/^[a-z_]+$/); // a fact key
      expect(Boolean(q.choices?.length || q.text)).toBe(true);
      for (const c of q.choices ?? []) expect(answerSays({ id: q.id, pick: c.id })).toMatch(/\.$/);
    }
    expect(ids.size).toBe(14);
  });
  it("a skipped question adds nothing; a tap that needs a few words more takes them", () => {
    expect(ownerFacts([{ id: "public_holidays" }, { id: "areas_covered", text: "  " }, { id: "made_up", text: "x" }, { id: "public_holidays", pick: "maybe" }])).toEqual([]);
    expect(answerSays({ id: "public_holidays", pick: "some", text: "closed Christmas Day" })).toBe("Open on some public holidays only: closed Christmas Day");
    expect(answerSays({ id: "public_holidays", pick: "some" })).toMatch(/don't have the details/);
    expect(answerSays({ id: "call_out_fee", text: "$120" })).toBe("$120");
    expect(answerSays({ id: "public_holidays", text: "typed without a tap" })).toBe("");
    expect(answerShown({ id: "first_consultation", pick: "paid", text: "$250" })).toBe("Yes, paid: $250");
    expect(answerShown({ id: "public_holidays", pick: "no" })).toBe("No");
  });
  it("travels in the setup and is told to whatever writes the agent", () => {
    const setup = BuildSetupSchema.parse({ direction: "inbound", industry: "trades", answers: [{ id: "areas_covered", text: "Toronto" }] });
    expect(setupBrief(setup)).toContain("Areas covered: Toronto");
    expect(answersBrief([])).toBe("");
  });
  it("a question counts as answered by the script only when that's sure", () => {
    expect(Object.keys(knownQuestions(ownerQuestions("inbound", "clinic")))).toHaveLength(5);
    expect(alreadyKnown({ a: { choice: "says", probabilities: { says: 0.95 } }, b: { choice: "says", probabilities: { says: 0.55 } }, c: { choice: "missing", probabilities: { says: 0.1 } } })).toEqual(["a"]);
  });
});
