import { describe, expect, it } from "vitest";
import { noRealCalls, pointsLabel, ratedLabel, unfiltered } from "../lib/analytics-view";

const counted = (now: number, was: number) => ({ now: { summary: { calls: now } }, was: { summary: { calls: was } } });

describe("Analytics wording", () => {
  it("says a rate's change in points, one point for one", () => {
    expect(pointsLabel(4)).toBe("4 points");
    expect(pointsLabel(-4)).toBe("4 points");
    expect(pointsLabel(1)).toBe("1 point");
    expect(pointsLabel(-1)).toBe("1 point");
  });

  it("counts rated calls", () => {
    expect(ratedLabel(12)).toBe("12 calls rated");
    expect(ratedLabel(1)).toBe("1 call rated");
    expect(ratedLabel(0)).toBe("0 calls rated");
  });
});

describe("\"No real calls yet\" on Analytics", () => {
  it("only when nothing narrows the calls", () => {
    expect(unfiltered({ agentId: "", direction: "all", language: "" })).toBe(true);
    expect(unfiltered({ agentId: "a1", direction: "all", language: "" })).toBe(false);
    expect(unfiltered({ agentId: "", direction: "inbound", language: "" })).toBe(false);
    expect(unfiltered({ agentId: "", direction: "all", language: "Hindi" })).toBe(false);
  });

  it("only when the widest look back is empty too, and never while that is still loading", () => {
    expect(noRealCalls(undefined)).toBe(false);
    expect(noRealCalls(counted(0, 0))).toBe(true);
    expect(noRealCalls(counted(0, 3))).toBe(false); // calls two months ago: "Try a longer range" is the right message
    expect(noRealCalls(counted(2, 0))).toBe(false);
  });
});
