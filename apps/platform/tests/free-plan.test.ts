import { describe, expect, it } from "vitest";
import { freeLimitBlock, type BillingInfo } from "@outreach/core/billing";
import { withAgentCount } from "../lib/free-plan";

const free = (agents: number) => ({ required: true, active: false, stage: "free", free: { agents, testSecondsUsed: 0, aiUsed: 0 } }) as unknown as BillingInfo;

describe("the free plan's agent count follows the agents on screen", () => {
  it("after the one agent is deleted, New agent is allowed at once (not after the next billing fetch)", () => {
    const fetched = free(1); // fetched while the agent still existed
    expect(freeLimitBlock(fetched, "agent")).toMatch(/free plan has 1 agent/);
    expect(freeLimitBlock(withAgentCount(fetched, 0), "agent")).toBeNull();
    // …and after one is made, the limit shows at once too.
    expect(freeLimitBlock(withAgentCount(free(0), 1), "agent")).toMatch(/free plan has 1 agent/);
  });

  it("leaves billing alone when nothing differs, and for workspaces that aren't on the free plan", () => {
    const same = free(1);
    expect(withAgentCount(same, 1)).toBe(same);
    const paying = { required: true, active: true, stage: "active", free: null } as unknown as BillingInfo;
    expect(withAgentCount(paying, 3)).toBe(paying);
  });
});
