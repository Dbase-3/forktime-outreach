import { describe, expect, it } from "vitest";
import { setupSteps, type SetupInput } from "../lib/setup-steps";

const base: SetupInput = { agents: [], anyCall: false, realCalls: 0, contacts: 0, campaigns: [], free: true };
const ids = (input: SetupInput) => setupSteps(input).steps.map((s) => s.id);
const done = (input: SetupInput) => setupSteps(input).steps.filter((s) => s.done).map((s) => s.id);

describe("Home's setup steps: the order a new workspace gets going in", () => {
  it("a brand-new workspace sees build, talk, go live, and the first is next", () => {
    const { steps, next, allDone } = setupSteps(base);
    expect(steps.map((s) => s.id)).toEqual(["agent", "try", "live"]);
    expect(next?.id).toBe("agent");
    expect(next?.href).toBe("/agents?new=1");
    expect(allDone).toBe(false);
  });

  it("an agent that makes calls adds contacts and a campaign; talking to it opens its Preview", () => {
    const input = { ...base, agents: [{ id: "a1", status: "draft" as const, direction: "outbound" as const }] };
    expect(ids(input)).toEqual(["agent", "try", "live", "contacts", "campaign"]);
    const { next } = setupSteps(input);
    expect(next?.id).toBe("try");
    expect(next?.href).toBe("/agents/a1?preview=1");
  });

  it("an agent that only answers ends with its first real call, not a campaign", () => {
    const input = { ...base, agents: [{ id: "a1", status: "draft" as const, direction: "inbound" as const }] };
    expect(ids(input)).toEqual(["agent", "try", "live", "first_call"]);
  });

  it("a test call ticks 'talk to it'; so does being live (someone who skipped the test isn't sent back)", () => {
    const agent = { id: "a1", status: "draft" as const, direction: "outbound" as const };
    expect(done({ ...base, agents: [agent], anyCall: true })).toEqual(["agent", "try"]);
    expect(done({ ...base, agents: [{ ...agent, status: "live" }] })).toEqual(["agent", "try", "live"]);
  });

  it("going live points at the draft agent, and says what it takes on the free plan", () => {
    const input = { ...base, agents: [{ id: "a1", status: "draft" as const, direction: "both" as const }], anyCall: true };
    const live = setupSteps(input).next!;
    expect(live.id).toBe("live");
    expect(live.href).toBe("/agents/a1");
    expect(live.detail).toMatch(/Minti plan/);
    expect(setupSteps({ ...input, free: false }).next!.detail).not.toMatch(/Minti plan/);
  });

  it("a campaign counts once it has been started, not while it's a draft", () => {
    const agents = [{ id: "a1", status: "live" as const, direction: "outbound" as const }];
    expect(done({ ...base, agents, contacts: 12, campaigns: [{ status: "draft" }] })).toEqual(["agent", "try", "live", "contacts"]);
    const all = setupSteps({ ...base, agents, contacts: 12, campaigns: [{ status: "running" }] });
    expect(all.allDone).toBe(true);
    expect(all.next).toBeNull();
  });

  it("an answering agent is done after its first real call (test calls don't count)", () => {
    const agents = [{ id: "a1", status: "live" as const, direction: "inbound" as const }];
    expect(setupSteps({ ...base, agents, anyCall: true }).allDone).toBe(false);
    expect(setupSteps({ ...base, agents, anyCall: true, realCalls: 1 }).allDone).toBe(true);
  });

  it("a done step says what's true about it: the agent's name, how many people, how many live", () => {
    const input: SetupInput = {
      ...base,
      agents: [{ id: "a1", name: " Gift Card Demos ", status: "live", direction: "outbound" }],
      anyCall: true,
      contacts: 1480,
      campaigns: [{ status: "running" }, { status: "draft" }],
    };
    const by = Object.fromEntries(setupSteps(input).steps.map((s) => [s.id, s.summary]));
    expect(by.agent).toBe("Gift Card Demos");
    expect(by.live).toBe("1 live");
    expect(by.contacts).toBe("1,480 people");
    expect(by.campaign).toBe("1 started");
  });

  it("several agents are counted, and a step that isn't done says nothing", () => {
    const input: SetupInput = { ...base, agents: [{ id: "a1", name: "A", status: "draft", direction: "inbound" }, { id: "a2", name: "", status: "draft", direction: "inbound" }] };
    const by = Object.fromEntries(setupSteps(input).steps.map((s) => [s.id, s.summary]));
    expect(by.agent).toBe("2 agents");
    expect(by.try).toBeUndefined();
    expect(by.live).toBeUndefined();
  });
});
