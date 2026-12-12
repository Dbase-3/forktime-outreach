import { describe, expect, it } from "vitest";
import { agentAdvice } from "../src/agent-advice";
import { cantDoLine, CANT_DO_YET } from "../src/agent-document";
import { APPROACH_SYSTEM, PLAYBOOKS, applySetup, approachOut, cantDoWith, setupBrief, setupOf, setupRules, startingPeople, type BuildSetup, exampleBriefs, INDUSTRIES, simplestPeople } from "../src/agent-setup";
import { MODE_FIELD } from "../src/modes";
import type { Flow, Step } from "../src/types";

const setup = (over: Partial<BuildSetup> = {}): BuildSetup =>
  setupOf({ direction: "outbound", industry: "restaurant", modes: startingPeople("restaurant", "outbound"), ...over }) as BuildSetup;

describe("the step-by-step setup (owner 2026-12-12)", () => {
  it("reads a setup sent as a JSON string, and refuses anything else", () => {
    expect(setupOf(JSON.stringify({ direction: "inbound", industry: "clinic" }))?.industry).toBe("clinic");
    expect(setupOf("{nope")).toBeNull();
    expect(setupOf({ direction: "sideways", industry: "clinic" })).toBeNull();
    expect(setupOf(undefined)).toBeNull();
  });

  it("starts each industry with its own people, staff first on calls out", () => {
    expect(startingPeople("clinic", "outbound").map((m) => [m.kind, m.name])).toEqual([["gatekeeper", "Reception"], ["decision_maker", "Practice manager"]]);
    expect(startingPeople("agency", "inbound").map((m) => m.name)).toEqual(["New enquiry", "Existing client", "Sales call"]);
    for (const p of Object.values(PLAYBOOKS)) for (const m of [...p.people.outbound, ...p.people.inbound]) expect(m.name.trim()).not.toBe("");
    // Calling people, not businesses (owner 2026-12-12): the customer first, someone else may pick up; no staff.
    expect(startingPeople("customers", "outbound").map((m) => [m.kind, m.name])).toEqual([["custom", "Someone else"], ["customer", "Customer"]]);
    // New agents start with the simple one (owner 2026-12-12): the owner on calls out, the customer on calls in.
    expect(simplestPeople("clinic", "outbound").map((m) => m.name)).toEqual(["Practice manager"]);
    expect(simplestPeople("customers", "outbound").map((m) => m.name)).toEqual(["Customer"]);
    expect(simplestPeople("agency", "inbound").map((m) => m.name)).toEqual(["New enquiry"]);
    expect(setupOf({ direction: "outbound", industry: "customers" })?.industry).toBe("customers");
  });

  it("hand-written gatekeeper moves are honest: none of them pretends", () => {
    const all = Object.values(PLAYBOOKS).flatMap((p) => [...p.gatekeeper, ...p.hooks].map((x) => x.text.toLowerCase()));
    for (const t of all.filter((x) => !x.includes("never pretend"))) expect(t).not.toMatch(/returning (your|a) call|personal matter|it'?s urgent|i'?m a customer|friend of/);
    expect(APPROACH_SYSTEM).toMatch(/Never suggest a pretext/);
  });

  it("tells the build who it may be talking to, and to start on a decision on talking_to with any_of", () => {
    const s = setup({ hooks: [{ id: "h", label: "Rush", text: "I'll keep this to thirty seconds." }] });
    expect(setupBrief(s)).toContain("Staff: how to tell");
    expect(setupBrief(s)).toContain("I'll keep this to thirty seconds.");
    expect(setupBrief(s)).toContain("Best times to call");
    expect(setupRules(s)).toContain(`decision on ${MODE_FIELD} (op any_of, value "Staff")`);
    expect(setupRules(setup({ modes: [] }))).toBe("");
  });

  it("puts the owner's people and messages on the agent and links the steps that name them", () => {
    const t = { id: "t_sales", name: "Sales", phone: "+61400000000", when: "they want to buy" };
    const m = { id: "m_conf", name: "Confirmation", channel: "text" as const, when: "they book", body: "See you soon" };
    const steps: Step[] = [
      { id: "a", kind: "action", action: "transfer", detail: "Put them through to Sales" },
      { id: "b", kind: "branch", condition: { field: "x", op: "is_yes" }, yes: [{ id: "c", kind: "action", action: "text", detail: "send the confirmation" }], no: [] },
    ];
    const flow: Pick<Flow, "steps" | "modes" | "transfers" | "messages"> = { steps };
    const out = applySetup(flow, setup({ transfers: [t], messages: [m] }));
    expect(out.modes?.map((x) => x.name)).toEqual(["Staff", "Owner or manager"]);
    expect(out.transfers).toEqual([t]);
    expect((out.steps[0] as Extract<Step, { kind: "action" }>).transferId).toBe("t_sales");
    const inner = (out.steps[1] as Extract<Step, { kind: "branch" }>).yes[0] as Extract<Step, { kind: "action" }>;
    expect(inner.messageId).toBe("m_conf");
    expect(setupRules(setup({ transfers: [t] }))).toContain("It CAN put calls through to: Sales");
  });

  it("the call guide and the advice only say 'can't' about what's still missing", () => {
    expect(cantDoLine()).toBe(CANT_DO_YET);
    const missing = cantDoWith({ transfers: [{ id: "t", name: "Sales", phone: "+61400000000", when: "x" }], messages: [] });
    expect(cantDoLine(missing)).not.toMatch(/put the caller through/);
    expect(cantDoLine({ transfer: false, text: false, email: false })).toBe("");
    const flow = { greeting: "", prompt: "", steps: [{ id: "s", kind: "say", text: "Let me put you through to Sales." } as Step] };
    expect(agentAdvice(flow, { connected: [], contactFields: [] }).some((a) => a.message.includes("put the caller through"))).toBe(true);
    expect(agentAdvice({ ...flow, transfers: [{ id: "t", name: "Sales", phone: "+61400000000", when: "x" }] }, { connected: [], contactFields: [] }).some((a) => a.message.includes("put the caller through"))).toBe(false);
  });

  it("AI suggestions keep the honest base moves first", () => {
    const out = approachOut({ hooks: [{ label: "Hi", text: "Quick one." }, { label: "", text: " " }], gatekeeper: [{ label: "Ask", text: "Ask for the manager." }], bestTimes: " mornings " });
    expect(out.hooks).toHaveLength(1);
    expect(out.gatekeeper[0].id).toBe("why");
    expect(out.bestTimes).toBe("mornings");
  });

  // "See examples" (owner 2026-12-12): the business's own example first, then ones that name tools that work today.
  it("examples follow the business and direction, and name only tools that work", () => {
    const out = exampleBriefs("restaurant", "outbound");
    expect(out[0]).toEqual({ label: "A good start", text: PLAYBOOKS.restaurant.example.outbound });
    expect(out.some((x) => x.text.includes("Cal.com"))).toBe(true);
    expect(exampleBriefs("other", "outbound", "real estate agents")[0].text).toContain("real estate agents");
    expect(exampleBriefs("clinic", "inbound")[0].text).toBe(PLAYBOOKS.clinic.example.inbound);
    for (const i of INDUSTRIES) for (const d of ["inbound", "outbound", "both"] as const) for (const x of exampleBriefs(i, d)) expect(x.text).not.toMatch(/Google Calendar|Outlook|HubSpot|Salesforce|undefined/);
  });
});
