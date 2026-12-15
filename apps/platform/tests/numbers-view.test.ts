import { describe, expect, it } from "vitest";
import { agentsWithoutNumber, canGive } from "../lib/numbers-view";

const flows = [
  { id: "a", name: "Front desk", numberId: "n1" },
  { id: "b", name: "Sales", numberId: undefined },
  { id: "c", name: "Reminders", numberId: "gone" },
];
const numbers = [{ id: "n1" }, { id: "n2" }];

describe("giving a number to an agent from the Numbers page", () => {
  it("offers only agents with no number (one left pointing at a released number counts as none)", () => {
    expect(agentsWithoutNumber(flows, numbers).map((f) => f.id)).toEqual(["b", "c"]);
  });

  it("offers nobody when every agent has a number", () => {
    expect(agentsWithoutNumber([flows[0]], numbers)).toEqual([]);
  });

  it("a number can be given when no agent uses it and it can call", () => {
    expect(canGive({ id: "n2" }, flows)).toBe(true);
    expect(canGive({ id: "n1" }, flows)).toBe(false); // Front desk has it
    expect(canGive({ id: "n3", sample: true }, flows)).toBe(false); // a sample can't call
  });
});
