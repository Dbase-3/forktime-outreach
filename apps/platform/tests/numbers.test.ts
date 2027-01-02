import { describe, expect, it } from "vitest";
import { COUNTRIES, agentsOn, answererOf, availableNumbers, namesOf, randomAgentName } from "@outreach/core/numbers";
import { seedState } from "@/lib/seed";

describe("agents share a number (owner 2027-01-02)", () => {
  const flows = [
    { id: "f1", name: "Front desk", numberId: "n1" },
    { id: "f2", name: "Chaser", numberId: "n1" },
    { id: "f3", name: "Sales", numberId: undefined },
  ];

  it("knows the agents on a number, leaving out the one being edited", () => {
    expect(agentsOn(flows, "n1").map((f) => f.id)).toEqual(["f1", "f2"]);
    expect(agentsOn(flows, "n1", "f1").map((f) => f.id)).toEqual(["f2"]);
    expect([agentsOn(flows, "n2"), agentsOn(flows, undefined)]).toEqual([[], []]);
  });

  it("one of them answers it: the one picked, nobody when that was picked, its one agent when nothing was", () => {
    expect(answererOf({ id: "n1", answeredBy: "f2" }, flows)?.name).toBe("Chaser");
    expect(answererOf({ id: "n1", answeredBy: null }, flows)).toBeUndefined();
    expect(answererOf({ id: "n1" }, flows)?.name).toBe("Front desk");
    expect(answererOf({ id: "n1", answeredBy: "f3" }, flows)).toBeUndefined(); // it isn't on this number any more
  });

  it("names them in a sentence", () => {
    expect([namesOf(flows.slice(0, 1)), namesOf(flows.slice(0, 2)), namesOf(flows)]).toEqual(["Front desk", "Front desk and Chaser", "Front desk, Chaser and Sales"]);
  });

  it("the sample gives each agent its own number and leaves one spare", () => {
    const state = seedState(new Date(2026, 10, 26));
    expect(state.numbers.map((n) => agentsOn(state.flows, n.id).length).sort()).toEqual([0, ...state.flows.filter((f) => f.numberId).map(() => 1)]);
  });
});

describe("getting another number", () => {
  it("offers fresh numbers in every country, type and area, never one we have", () => {
    for (const c of COUNTRIES) {
      for (const kind of c.kinds) {
        const offers = availableNumbers(c.code, kind, c.areas[0].id, []);
        expect(offers).toHaveLength(5);
        expect(new Set(offers.map((o) => o.e164)).size).toBe(5);
        expect(offers.every((o) => o.e164.startsWith("+"))).toBe(true);
      }
    }
    const first = availableNumbers("AU", "local", "2", []);
    const again = availableNumbers("AU", "local", "2", [first[0].e164]);
    expect(again.map((o) => o.e164)).not.toContain(first[0].e164);
  });

  it("starter names are friendly and not already taken", () => {
    const seq = [0, 0, 0, 0, 0.5, 0.5];
    let i = 0;
    const rand = () => seq[i++ % seq.length];
    expect(randomAgentName(["Bright Falcon"], rand)).not.toBe("Bright Falcon");
    expect(randomAgentName([])).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
  });
});
