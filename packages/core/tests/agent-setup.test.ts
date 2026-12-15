import { describe, expect, it } from "vitest";
import { agentAdvice } from "../src/agent-advice";
import { cantDoLine, CANT_DO_YET, DOCUMENT_BUILD_RULES } from "../src/agent-document";
import { GOALS, HOOKS_SYSTEM, OWN_BUSINESSES, industriesFor, PLAYBOOKS, applySetup, goalsFor, hookIdeas, hookIdeasOut, hooksMessage, cantDoWith, setupBrief, setupOf, setupRules, startingPeople, type BuildSetup, exampleBriefs, INDUSTRIES, simplestPeople } from "../src/agent-setup";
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

  it("hand-written hook ideas are honest: none of them pretends", () => {
    const all = INDUSTRIES.flatMap((i) => goalsFor("outbound", i).flatMap((g) => hookIdeas(i, "outbound", g))).map((x) => x.text.toLowerCase());
    expect(all.length).toBeGreaterThan(10);
    for (const t of all) expect(t).not.toMatch(/returning (your|a) call|personal matter|it'?s urgent|i'?m a customer|friend of|!|\[/);
    expect(HOOKS_SYSTEM).toMatch(/Never a pretext/);
  });

  // The goal and the hook (owner 2026-12-12, CEO notes: "every call has a purpose", "what is your hook").
  it("offers goals by direction and who's called, and hooks only where there's something to offer", () => {
    expect(goalsFor("inbound", "clinic")).toEqual(["bookings", "questions", "messages", "qualify"]);
    expect(goalsFor("outbound", "customers")).toContain("remind");
    expect(goalsFor("both", "restaurant")).toEqual(["meeting", "sell", "follow_up", "win_back"]);
    expect(hookIdeas("restaurant", "inbound", "bookings")).toEqual([]);
    expect(hookIdeas("customers", "outbound", "remind")).toEqual([]);
    expect(hookIdeas("other", "outbound", "sell")).toEqual([]); // AI suggests these
    expect(hookIdeas("restaurant", "outbound", "sell").map((h) => h.label)).toContain("Free gift cards");
    expect(hookIdeas("agency", "outbound", "win_back")[0].id).toBe("back"); // the goal's own idea first
    for (const g of Object.keys(GOALS)) expect(setupOf({ direction: "outbound", industry: "restaurant", goal: g })?.goal).toBe(g);
    expect(setupOf({ direction: "outbound", industry: "restaurant", goal: "world_peace" })).toBeNull();
  });

  // The first screen (owner 2026-12-12): businesses or people.
  it("B2B never offers Customers; B2C says whose customers they are", () => {
    for (const d of ["inbound", "outbound", "both"] as const) expect(industriesFor(d)).not.toContain("customers");
    for (const b of OWN_BUSINESSES) expect(INDUSTRIES).toContain(b.industry);
    const s = setup({ audience: "b2c", industry: "customers", business: "a salon or spa", modes: simplestPeople("customers", "outbound") });
    expect(setupBrief(s)).toContain("The business making the calls: a salon or spa; the people called are its customers.");
    expect(setupBrief({ ...s, direction: "inbound" })).not.toContain("making the calls");
  });

  // Two layers (CEO's gatekeeper framework, owner 2026-12-15): staff hear a short question about the result, the
  // person who decides hears the hook. "As written; never add" made the agent repeat it or dodge "what do you do?".
  it("tells the build the goal, the hook for the person who decides, and a welcome that asks staff a question first", () => {
    const s = setup({ goal: "meeting", hook: "We'll set you up to sell gift cards, at no cost to you." });
    const brief = setupBrief(s);
    expect(brief).toContain("The goal of every call: book a meeting or demo.");
    expect(brief).toMatch(/^The hook \(/m); // the line writer looks for this
    expect(brief).toContain("We'll set you up to sell gift cards, at no cost to you.");
    expect(brief).not.toContain("never add to it");
    expect(brief).toContain("one short sentence of your own");
    expect(brief).toContain("one short question about the result the hook offers");
    expect(brief).toContain("Can I speak to Owner or manager about that?");
    expect(brief).toContain("ask \"Have you got thirty seconds?\", then say the hook");
    const noHook = setupBrief(setup({ goal: "meeting" }));
    expect(noHook).toContain("then asks for Owner or manager, not for their time");
    expect(setupBrief(setup({ modes: simplestPeople("restaurant", "outbound") }))).not.toContain("picks up first");
  });

  // The CEO's campaign sheet (owner 2026-12-15): primary outcome, pricing, proof to name.
  it("tells the build the result they want, the owner's price answer and the proof to name", () => {
    const s = setup({ goal: "meeting", hook: "Free gift cards and automated follow-ups.", result: "more repeat customers", price: "No separate charge for gift cards, no lock-in.", proof: "CHOW in Darwin uses it." });
    const brief = setupBrief(s);
    expect(brief).toContain("The result the people called want");
    expect(brief).toContain("one short question about the result they want (more repeat customers)");
    expect(brief).toContain("What to say about price, when they ask");
    expect(brief).toContain("No separate charge for gift cards, no lock-in.");
    expect(brief).toContain("Proof the owner approved");
    expect(brief).toContain("CHOW in Darwin uses it.");
    // With an answer for price, the hook no longer tells it to say it doesn't have one.
    expect(brief).not.toContain("(a price, how long");
    expect(setupBrief(setup({ goal: "meeting", hook: "Free gift cards." }))).toContain("(a price, how long");
    expect(setupOf(JSON.stringify(s))?.proof).toBe("CHOW in Darwin uses it.");
  });

  it("asks AI for new hook ideas with everything set up so far", () => {
    const msg = hooksMessage({ who: "restaurants", direction: "outbound", goal: "sell", brief: "Sell our booking system.", people: ["Staff", "Owner"], business: "Tovo", have: ["Free gift cards"] });
    expect(msg).toContain("The goal of the calls: sell on the call.");
    expect(msg).toContain("Who picks up: Staff, then Owner.");
    expect(msg).toContain("- Free gift cards");
    expect(hookIdeasOut({ hooks: [{ label: "Free", text: "First month free." }, { label: "", text: " " }] }, 2)).toEqual([{ id: "ai2_0", label: "Free", text: "First month free." }]);
  });

  it("tells the build who it may be talking to, and to start on a decision on talking_to with any_of", () => {
    const s = setup({ hooks: [{ id: "h", label: "Rush", text: "I'll keep this to thirty seconds." }] });
    expect(setupBrief(s)).toContain("Staff: how to tell");
    expect(setupBrief(s)).toContain("I'll keep this to thirty seconds.");
    expect(setupBrief(s)).toContain("Best times to call");
    expect(setupRules(s)).toContain(`decision on ${MODE_FIELD} (op any_of, value "Staff")`);
    expect(setupRules(setup({ modes: [] }))).toBe("");
    // The hold step (owner's test call 2026-12-15: a Yes/No "came_back" was noted No and the call hung up mid-question).
    expect(setupRules(s)).toMatch(/"Sure, thanks, I'll hold\." \(a Text field e\.g\. while_holding, never Yes\/No/);
    expect(setupRules(s)).toMatch(/No decision on it: .*then an End with outcome call_back_later/);
    // Only call_back_later books the call back ("owner_callback" was built and "in 3 hours" was never rung).
    expect(DOCUMENT_BUILD_RULES).toMatch(/after asking when to ring back .* always has outcome call_back_later, never a new name for it/);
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

  // "See examples" (owner 2026-12-12): the business's own example first, then ones that name tools that work today.
  it("examples follow the business and direction, and name only tools that work", () => {
    const out = exampleBriefs("restaurant", "outbound");
    expect(out[0]).toEqual({ label: "A good start", text: PLAYBOOKS.restaurant.example.outbound });
    expect(out.some((x) => x.text.includes("Cal.com"))).toBe(true);
    expect(exampleBriefs("other", "outbound", "real estate agents")[0].text).toContain("real estate agents");
    expect(exampleBriefs("clinic", "inbound")[0].text).toBe(PLAYBOOKS.clinic.example.inbound);
    for (const i of INDUSTRIES) for (const d of ["inbound", "outbound", "both"] as const) for (const g of [null, ...goalsFor(d, i)]) for (const x of exampleBriefs(i, d, "", g)) expect(x.text).not.toMatch(/Google Calendar|Outlook|HubSpot|Salesforce|undefined/);
    // The goal's own example comes first (it's also the box's placeholder).
    expect(exampleBriefs("trades", "outbound", "", "win_back")[0]).toEqual({ label: "For your goal", text: expect.stringContaining("used to work with us") });
  });
});
