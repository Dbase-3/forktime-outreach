import { describe, expect, it } from "vitest";
import { DECIDER_COMING, DECIDER_NAME, DECIDER_TIME, atFrontDesk, deciderWords, frontDeskFields, frontDeskNow, frontDeskOf } from "../src/front-desk";
import { callInstructions, CHANGES_FROM, type CallSetup } from "../src/call-instructions";
import { dataSchema } from "../src/agent-data";
import { nextStep } from "../src/workflow-run";
import type { AgentMode, Flow, Step } from "../src/types";

const staff: AgentMode = { id: "m1", kind: "gatekeeper", name: "Staff", recognise: "Whoever picks up.", goal: "Ask for the owner." };
const owner: AgentMode = { id: "m2", kind: "decision_maker", name: "Owner", recognise: "They say they're the owner.", goal: "The offer." };
const steps: Step[] = [
  { id: "q1", kind: "ask", question: "Have you got thirty seconds?", field: "time_ok", answerType: "yesno" },
  { id: "e1", kind: "end", outcome: "done", text: "Thanks." },
];
const flow = {
  name: "Gift cards",
  agent: { name: "Ava", voiceId: "fish_sarah", personality: "friendly" as const, speed: 1, language: "English" },
  prompt: "SECRET-OFFER: free gift cards for 90 days, no lock-in, $49 after.",
  greeting: "Hi, it's {agent} from Fork Time. Are you guys looking to get more repeat customers?",
  steps,
  timezone: "Australia/Sydney",
  dataFields: [],
  askRequired: {},
  modes: [staff, owner],
} as unknown as Flow;
const setup = (values: Record<string, string>, over: Partial<CallSetup> = {}): CallSetup => ({
  flow,
  business: "Fork Time",
  direction: "outbound",
  values: { agent: "Ava", business: "Fork Time", ...values },
  schema: dataSchema(flow),
  knowledge: { inline: [{ name: "Pricing", text: "SECRET-PRICE $49 a month" }], searchable: false },
  test: false,
  callBackBy: "campaign",
  ...over,
});

describe("the front desk", () => {
  it("is for calls we place whose first person is staff, while still with them", () => {
    expect(frontDeskOf(flow)?.deciders.map((m) => m.name)).toEqual(["Owner"]);
    expect(frontDeskOf({ modes: [owner, staff] })).toBeNull();
    expect(frontDeskOf({ modes: [staff] })).toBeNull();
    expect(atFrontDesk(flow, { talking_to: "Staff" }, "outbound")).toBe(true);
    expect(atFrontDesk(flow, {}, "outbound")).toBe(true); // the call starts with the first person
    expect(atFrontDesk(flow, { talking_to: "Owner" }, "outbound")).toBe(false);
    expect(atFrontDesk(flow, { talking_to: "Staff" }, "inbound")).toBe(false);
    expect(deciderWords({ modes: [staff, owner, { ...owner, id: "m3", name: "Manager" }] })).toBe("the owner or the manager");
  });

  it("gives staff nothing but the welcome: no instructions, knowledge or workflow", () => {
    const s = setup({ talking_to: "Staff" });
    const out = callInstructions(s, nextStep(steps, s.values));
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("thirty seconds");
    expect(out).toContain('Your welcome, already said: "Hi, it\'s Ava from Fork Time. Are you guys looking to get more repeat customers?"');
    expect(out).toMatch(/even "tell me or I'll hang up"/);
    expect(out).toContain(`${CHANGES_FROM}\n- You called them.`);
    expect(out).toMatch(/Right now: Get the owner on the line/);
  });

  it("the decider gets the agent's own instructions once they're on", () => {
    const s = setup({ talking_to: "Owner" });
    const out = callInstructions(s, nextStep(steps, s.values));
    expect(out).toContain("SECRET-OFFER");
    expect(out).not.toContain("Your welcome, already said");
  });

  it("with Jev, never asks the model to note who's on the line; without, it does", () => {
    const withJev = callInstructions(setup({}, { whoByJev: true }), nextStep(steps, {}));
    expect(withJev).toMatch(/worked out for you from what they say: never note talking_to/);
    expect(callInstructions(setup({}), nextStep(steps, {}))).toMatch(/note talking_to as "Owner"/);
  });

  it("saves the decider's name and best time on staff-first agents only", () => {
    expect(frontDeskFields(flow).map((f) => f.key)).toEqual([DECIDER_NAME, DECIDER_TIME, DECIDER_COMING]);
    expect(dataSchema(flow).filter((f) => f.from === "listen").map((f) => f.key)).toEqual(expect.arrayContaining([DECIDER_NAME, DECIDER_TIME]));
    const ownerOnly = { ...flow, modes: [owner] } as Flow;
    expect(dataSchema(ownerOnly).map((f) => f.key)).not.toContain(DECIDER_NAME);
  });

  it("Right now follows what's been noted: hold, name, time, goodbye", () => {
    expect(frontDeskNow(flow, { [DECIDER_COMING]: "Yes" })).toMatch(/You're holding: say nothing until someone speaks/);
    expect(frontDeskNow(flow, { [DECIDER_NAME]: "Raj" })).toMatch(/Ask when's a good time to reach them/);
    expect(frontDeskNow(flow, { [DECIDER_NAME]: "Raj", [DECIDER_TIME]: "after 3" })).toMatch(/end_call with outcome call_back_later/);
  });
});
