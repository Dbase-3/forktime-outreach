import { describe, expect, it } from "vitest";
import { agentAdvice, factKeysUsed, unaskedDecisions } from "../src/agent-advice";
import { specBrief, guideText, notSupportedOf, insteadOf, campaignRulesOf, withFactKeys, type AgentSpecT } from "../src/agent-document";
import { fill, fillKnown, FACT_NOT_SET } from "../src/variables";
import type { Step } from "../src/types";

const steps: Step[] = [
  { id: "a1", kind: "ask", question: "Are you the homeowner?", field: "owner", answerType: "yesno" },
  { id: "e1", kind: "end", outcome: "booked", text: "Great, you're booked with an advisor. Our licence is {licence}." },
];
const base = { greeting: "Hi {first_name}, this is {agent}, an AI assistant. This call is recorded.", prompt: "You are {agent}.", steps, facts: [{ key: "licence", label: "Licence number", value: "" }] };

describe("agent advice (owner 2026-12-03: block only what breaks a call; the rest is advice)", () => {
  it("blocks only a business fact the agent says that nobody filled in", () => {
    const advice = agentAdvice(base, { connected: [], contactFields: [] });
    expect(advice.filter((a) => a.level === "block").map((a) => a.message)).toEqual(["Fill in Licence number: the agent says it on calls (Setup → Business facts)."]);
    const filled = agentAdvice({ ...base, facts: [{ key: "licence", label: "Licence number", value: "ROC 123" }] }, { connected: [], contactFields: [] });
    expect(filled.some((a) => a.level === "block")).toBe(false);
    // A fact nothing says isn't a blocker.
    expect(agentAdvice({ ...base, steps: [steps[0]], facts: [{ key: "spare", label: "Spare", value: "" }] }, { connected: [], contactFields: [] }).some((a) => a.level === "block")).toBe(false);
    expect([...factKeysUsed(base)]).toEqual(["licence"]);
  });

  it("suggests a fallback for a contact's name, shorter long lines, and never claiming a booking that can't happen", () => {
    const msgs = agentAdvice(base, { connected: [], contactFields: [] }).filter((a) => a.level === "suggest").map((a) => a.message);
    expect(msgs.some((m) => /\{first_name\} with nothing to say/.test(m))).toBe(true);
    expect(msgs.some((m) => /says they're booked, but there's no booking step/.test(m))).toBe(true);
    const long = agentAdvice({ ...base, greeting: `Hi {first_name|there}, ${"word ".repeat(80)}` }, { connected: [], contactFields: [] }).map((a) => a.message);
    expect(long.some((m) => /runs about \d+ seconds/.test(m))).toBe(true);
    expect(long.some((m) => /nothing to say when/.test(m))).toBe(false);
    // A booking step on a connected calendar: "you're booked" is fine.
    const booked: Step[] = [{ id: "b", kind: "action", action: "book", detail: "Book", integration: "calcom" }, steps[1]];
    expect(agentAdvice({ ...base, steps: booked }, { connected: ["calcom"], contactFields: [] }).some((a) => /says they're booked/.test(a.message))).toBe(false);
    expect(agentAdvice({ ...base, steps: booked }, { connected: [], contactFields: [] }).some((a) => /calendar its booking step uses isn't connected/.test(a.message))).toBe(true);
  });

  it("the welcome's AI and recording wording is a suggestion, never a blocker", () => {
    const plain = agentAdvice({ ...base, greeting: "Hello {first_name|there}, it's Riley from BrightRoof." }, { connected: [], contactFields: [] });
    const w = plain.find((a) => /welcome doesn't say/.test(a.message));
    expect(w?.level).toBe("suggest");
    expect(w?.message).toMatch(/it's an AI or that the call is recorded/);
  });

  // Said late (owner 2026-12-15, CEO's framework): on calls it makes, the closing lines may carry it instead.
  it("an AI note in the closing lines counts on calls it makes", () => {
    const late: Step[] = [steps[0], { id: "e1", kind: "end", outcome: "booked", text: "Thanks. Before I go, I'm {agent}, an AI assistant for {business}." }];
    const out = { ...base, steps: late, direction: "outbound" as const, greeting: "Hi {first_name|there}, it's {agent} from {business}. This call is recorded." };
    expect(agentAdvice(out, { connected: [], contactFields: [] }).some((a) => /AI/.test(a.message))).toBe(false);
    // Answering calls: the closing doesn't count, the caller hears the welcome first.
    expect(agentAdvice({ ...out, direction: "inbound" as const }, { connected: [], contactFields: [] }).some((a) => /welcome doesn't say it's an AI/.test(a.message))).toBe(true);
  });
});

describe("reading a document into an agent", () => {
  const spec: AgentSpecT = {
    name: "Solar appointment setter", summary: "Books home energy consultations.", direction: "outbound", company: "BrightRoof Solar", agentName: "Riley", language: "English",
    voice: { gender: "any", accent: "American" }, timezone: "America/Phoenix", goal: "Book a 20-minute consultation.", persona: "Warm, local.", opening: "Hi, is this {first_name}?",
    flow: [{ stage: "Opening", detail: "Confirm homeowner." }], objections: [{ when: "Too expensive", answer: "Tax credits and $0 down." }], rules: ["Never promise savings."],
    facts: [{ key: "licence_number", label: "Licence number", value: "", why: "when asked" }, { key: "phone", label: "Phone", value: "(480) 555-0100", why: "voicemail" }],
    contactFields: [{ key: "city", label: "City", example: "Mesa" }],
    fields: [{ key: "monthly_bill", label: "Monthly bill", type: "number", description: "Summer bill" }], outcomes: [{ tag: "booked", meaning: "Booked" }], voicemail: "Hi, it's Riley.",
    calling: { days: [1, 2, 3, 4, 5, 6], startHour: 10, endHour: 19, theirTime: true, attempts: 3, retryHours: 72, voicemail: "leave_message", notes: "" },
    qaChecks: [{ label: "AI disclosed", description: "Said it's an AI." }], toConfirm: ["Licence number"], needsTools: ["calendar_booking", "do_not_call_register", "send_text"],
  };
  it("behind a front desk, the guide leaves out what only staff say (the decider heard it as a first pitch)", () => {
    const s: AgentSpecT = { ...spec, objections: [
      { when: "What exactly do you do?", answer: "We help restaurants bring customers back.", who: "staff" },
      { when: "How much is it?", answer: "Free for the first month.", who: "decider" },
      { when: "Is this a sales call?", answer: "Yes, a short one.", who: "anyone" },
      { when: "Too expensive", answer: "Tax credits and $0 down." }, // read before the label existed: anyone
    ] };
    const desk = guideText(s, undefined, { frontDesk: true });
    expect(desk).not.toMatch(/What exactly do you do/);
    expect(desk).toMatch(/How much is it\?[\s\S]*Is this a sales call\?[\s\S]*Too expensive/);
    expect(guideText(s)).toMatch(/What exactly do you do/); // no front desk: whoever picks up may need it
  });

  it("the build pass sees the spec, not the raw document; objection answers go to the call guide", () => {
    const brief = specBrief(spec);
    expect(brief).toMatch(/\{licence_number\}: Licence number \(blank: the owner fills it in\)/);
    expect(brief).toMatch(/Objections \(these go in the Call guide, not the prompt\)\n- Too expensive/);
    expect(brief).not.toMatch(/Tax credits/);
    const guide = guideText(spec);
    expect(guide).toMatch(/When they say: Too expensive\nReply: Tax credits and \$0 down\./);
    expect(guide).toMatch(/Phone: \{phone\}/); // filled on each call from the agent's facts
    // Not the document's call flow: it held what calls can't do ("I'll put you through"), and agents said it.
    expect(guide).not.toMatch(/STAGE BY STAGE/);
    // …and it says what a call can't do, so a reply's "I can have that emailed to you" isn't promised.
    expect(guide).toMatch(/WHAT A CALL CAN'T DO YET: put the caller through to a person, send a text, or send an email/);
    expect(insteadOf(spec)).toEqual([{ asked: "Texts to the person (confirmations, reminders, links)", does: "The agent doesn't offer or promise texts. A calendar booking sends its own confirmation by email." }]);
    expect(campaignRulesOf(spec)).toEqual(["Wash your list against the national do-not-call register before importing it."]);
    expect(campaignRulesOf({ ...spec, calling: { ...spec.calling, notes: "- No Sundays.\n2. Rest a number for 90 days after 3 tries.\n\n" } })).toEqual(["Wash your list against the national do-not-call register before importing it.", "No Sundays.", "Rest a number for 90 days after 3 tries."]);
    expect(notSupportedOf(spec)).toHaveLength(2);
  });
});

describe("a Book step leaves booked (owner 2026-12-03: a skipped booking reached \"you're all set\")", () => {
  it("a decision on booked after a Book step is fine; before it, it isn't", async () => {
    const { flowIssues } = await import("../src/flow-tree");
    const after: Step[] = [
      { id: "b", kind: "action", action: "book", detail: "Book", integration: "calcom" },
      { id: "d", kind: "branch", condition: { field: "booked", op: "is_yes" }, yes: [{ id: "y", kind: "end", outcome: "booked", text: "You're all set." }], no: [{ id: "n", kind: "end", outcome: "not_booked", text: "No problem, thanks." }] },
    ];
    expect(flowIssues({ greeting: "Hi", steps: after }).map((i) => i.message)).toEqual([]);
    const before: Step[] = [after[1], after[0]];
    expect(flowIssues({ greeting: "Hi", steps: before }).some((i) => /"Booked" is never asked or known/.test(i.message))).toBe(true);
  });
});

describe("cleanSpec: the two reads, made exact", () => {
  it("unknown words become the safe default; numbers are clamped; the two parts merge", async () => {
    const { cleanSpec, SpecTalk, SpecData } = await import("../src/agent-document");
    expect(Object.keys(SpecTalk.shape).filter((k) => k in SpecData.shape)).toEqual([]);
    const talk = { name: "Setter", summary: "s", direction: "Outbound calls", company: "", agentName: "", language: "hindi", voice: { gender: "Woman", accent: "" }, timezone: "", goal: "g", persona: "p", opening: "o", flow: [], objections: [{ when: "a", answer: "b", who: " Staff " }, { when: "c", answer: "d", who: "the owner" }], rules: [], voicemail: "" };
    const data = { facts: [], contactFields: [], fields: [{ key: "bill", label: "Bill", type: "Number", description: "" }, { key: "x", label: "X", type: "currency", description: "" }], outcomes: [], calling: { days: [5, 1, 1, 9, -1], startHour: 30, endHour: 3, theirTime: true, attempts: 99, retryHours: 0, voicemail: "Leave_Message", notes: "" }, qaChecks: [], toConfirm: [], needsTools: ["Calendar_Booking", "fax"] };
    const s = cleanSpec({ ...talk, ...data });
    expect([s.direction, s.language, s.voice.gender]).toEqual(["outbound", "Hindi", "any"]);
    expect(s.fields.map((f) => f.type)).toEqual(["number", "text"]);
    expect(s.calling).toMatchObject({ days: [1, 5], startHour: 23, endHour: 24, attempts: 10, retryHours: 1, voicemail: "leave_message" });
    expect(s.needsTools).toEqual(["calendar_booking"]);
    expect(s.objections.map((o) => o.who)).toEqual(["staff", "anyone"]);
  });
});

describe("the progress bar (owner 2026-12-03: show the steps and a percentage while it works)", () => {
  it("moves with what has finished, never backwards: a creation by its stages, a rehearsal by its calls and rounds", async () => {
    const { buildPercent, agentShowable, buildRunning, goodToGo } = await import("../src/agent-build");
    expect(["reading", "understanding", "building", "done"].map((status) => buildPercent({ status: status as never, progress: null }))).toEqual([2, 10, 55, 100]);
    const seq: [string, string | null][] = [["practising", "Writing the callers"], ["practising", "Call 1 of 10"], ["practising", "Call 6 of 10"], ["practising", "Call 10 of 10"], ["fixing", "Round 1: improving what 3 calls found"], ["fixing", "Round 1: call 1 of 10"], ["fixing", "Round 1: call 10 of 10"], ["fixing", "Round 2: improving what 2 calls found"], ["fixing", "Round 2: call 5 of 10"], ["fixing", "Round 3: call 10 of 10"]];
    const got = seq.map(([status, progress]) => buildPercent({ kind: "practice", status: status as never, progress }));
    expect(got).toEqual([2, 2, 21, 36, 40, 44, 58, 59, 69, 96]);
    expect([...got].sort((a, b) => a - b)).toEqual(got);
    expect([goodToGo(8, 10), goodToGo(7, 10), goodToGo(4, 5), goodToGo(2, 2), goodToGo(0, 0)]).toEqual([true, false, true, true, false]);
    // An older "Check my fixes" run: just its few calls.
    expect([buildPercent({ check: true, status: "practising", progress: "Practice call 1 of 2" }), buildPercent({ check: true, status: "practising", progress: "Practice call 2 of 2" })]).toEqual([5, 50]);
    expect(buildPercent({ status: "failed", progress: null })).toBe(0);
    expect([agentShowable({ status: "building", agentId: "a" }), agentShowable({ status: "practising", agentId: "a" }), agentShowable({ status: "practising", agentId: null }), agentShowable({ status: "done", agentId: "a" })]).toEqual([false, true, false, false]);
    expect([buildRunning("fixing"), buildRunning("done"), buildRunning("failed")]).toEqual([true, false, false]);
  });
});

describe("from the first production build (2026-12-03)", () => {
  it("a fallback holding another variable is filled inside out, never read out as braces", () => {
    const welcome = "Hi, is that {first_name|the owner or manager of {business_name|the business}}?";
    expect(fill(welcome, {})).toBe("Hi, is that the owner or manager of the business?");
    expect(fill(welcome, { business_name: "Jess's Cafe" })).toBe("Hi, is that the owner or manager of Jess's Cafe?");
    expect(fill(welcome, { first_name: "Jess", business_name: "Jess's Cafe" })).toBe("Hi, is that Jess?");
    expect(fill("Hi {first_name}, welcome", {})).toBe("Hi, welcome");
  });

  it("an agent's knowledge can use its business facts; other braces are left alone", () => {
    const guide = "Reply: we send a {voucher_type} within a week. Call {{callback_number}}. JSON: {\"a\": 1} and {unknown}.";
    expect(fillKnown(guide, { voucher_type: "$30 eftpos gift card", callback_number: "" })).toBe(`Reply: we send a $30 eftpos gift card within a week. Call ${FACT_NOT_SET}. JSON: {"a": 1} and {unknown}.`);
    expect(fillKnown("on {callback_number|this number}", { callback_number: "" })).toBe("on this number");
  });

  it("a line that offers a text, a transfer or to email something is flagged; asking for an email to book is not", () => {
    const flow = (text: string) => ({ greeting: "Hi, I'm an AI assistant. This call is recorded.", prompt: "", steps: [{ id: "s1", kind: "ask", field: "x", question: text, answerType: "yesno" }] as Step[] });
    const flagged = (text: string) => agentAdvice(flow(text), { connected: [], contactFields: [] }).filter((a) => /a call can't do yet/.test(a.message)).map((a) => a.message.match(/offers to ([a-z ]+) \(/)![1]);
    expect(flagged("Is it OK if we text you a confirmation, and a reminder the day before?")).toEqual(["send a text"]);
    expect(flagged("I'm going to put you through to our on-call plumber now.")).toEqual(["put the caller through to a person"]);
    expect(flagged("I can have that emailed to you as well.")).toEqual(["send an email"]);
    expect(flagged("What's the best email for the confirmation?")).toEqual([]);
    expect(flagged("What's the context for your call today?")).toEqual([]);
  });

  it("every mention of a fact in a line becomes {key} in the agent's own key", () => {
    const doc = { name: "Setter", summary: "", company: "Acme", goal: "g", opening: "Hi", voicemail: "", flow: [], rules: [], needsTools: [], facts: [{ key: "Voucher Type", label: "Voucher type", value: "", why: "" }], objections: [{ when: "What do I get?", answer: "A {{Voucher Type}} within a week, or a [voucher type]." }] } as unknown as AgentSpecT;
    const s = withFactKeys(doc, (raw) => raw.trim().toLowerCase().replace(/\W+/g, "_"));
    expect(s.facts.map((f) => f.key)).toEqual(["voucher_type"]);
    expect(s.objections[0].answer).toBe("A {voucher_type} within a week, or a {voucher_type}.");
    expect([...factKeysUsed({ greeting: "Hi", prompt: "", steps: [], facts: [{ key: "voucher_type", label: "V", value: "" }] }, [guideText(s)])]).toEqual(["voucher_type"]);
  });
});

describe("from the owner's first test call on a built agent (2026-12-03)", () => {
  it("a decision on something no step asks is found (it can never fire)", () => {
    const steps = [
      { id: "b1", kind: "branch", condition: { field: "person_reached", op: "any_of", value: "Someone else does" }, yes: [{ id: "a1", kind: "ask", field: "contact_name", question: "Who looks after it?", answerType: "text" }], no: [] },
      { id: "a2", kind: "ask", field: "good_time", question: "Have you got thirty seconds?", answerType: "yesno" },
      { id: "b2", kind: "branch", condition: { field: "good_time", op: "is_no" }, yes: [], no: [] },
      { id: "k", kind: "action", action: "book", detail: "" },
      { id: "b3", kind: "branch", condition: { field: "booked", op: "is_yes" }, yes: [], no: [] },
      { id: "b4", kind: "branch", condition: { field: "city", op: "is", value: "Mesa" }, yes: [], no: [] },
    ] as unknown as Step[];
    expect(unaskedDecisions({ steps }, ["city"])).toEqual(["person_reached"]);
  });

  it("lines said back to back with no question between are flagged as one long speech", () => {
    const long = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
    const flow = (steps: Step[]) => ({ greeting: "Hi, I'm an AI assistant. This call is recorded.", prompt: "", steps });
    const run = [{ id: "s1", kind: "say", text: long(40) }, { id: "s2", kind: "say", text: long(40) }, { id: "q", kind: "ask", field: "x", question: "Who are you with?", answerType: "text" }] as unknown as Step[];
    const hits = agentAdvice(flow(run), { connected: [], contactFields: [] }).filter((a) => /one after another/.test(a.message));
    expect(hits.map((h) => [h.stepId, /3 lines/.test(h.message)])).toEqual([["s1", true]]);
    const fine = [{ id: "s1", kind: "say", text: long(30) }, { id: "q", kind: "ask", field: "x", question: "Who are you with?", answerType: "text" }, { id: "s2", kind: "say", text: long(40) }, { id: "q2", kind: "ask", field: "y", question: "OK?", answerType: "yesno" }] as unknown as Step[];
    expect(agentAdvice(flow(fine), { connected: [], contactFields: [] }).some((a) => /one after another/.test(a.message))).toBe(false);
  });
});
