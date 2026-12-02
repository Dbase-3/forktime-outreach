import { describe, expect, it } from "vitest";
import { agentAdvice, factKeysUsed } from "../src/agent-advice";
import { specBrief, guideText, notSupportedOf, type AgentSpecT } from "../src/agent-document";
import type { Step } from "../src/types";

const steps: Step[] = [
  { id: "a1", kind: "ask", question: "Are you the homeowner?", field: "owner", answerType: "yesno" },
  { id: "e1", kind: "end", outcome: "booked", text: "Great, you're booked with an advisor. Our licence is {licence}." },
];
const base = { greeting: "Hi {first_name}, this is {agent}, an AI assistant. This call is recorded.", prompt: "You are {agent}.", steps, facts: [{ key: "licence", label: "Licence number", value: "" }] };

describe("agent advice (owner 2026-12-03: block only what breaks a call; the rest is advice)", () => {
  it("blocks only a business fact the agent says that nobody filled in", () => {
    const advice = agentAdvice(base, { connected: [], contactFields: [] });
    expect(advice.filter((a) => a.level === "block").map((a) => a.message)).toEqual(["Fill in Licence number: the agent says it on calls (Config → Business facts)."]);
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
  it("the build pass sees the spec, not the raw document; objection answers go to the call guide", () => {
    const brief = specBrief(spec);
    expect(brief).toMatch(/\{licence_number\}: Licence number \(blank: the owner fills it in\)/);
    expect(brief).toMatch(/Objections \(these go in the Call guide, not the prompt\)\n- Too expensive/);
    expect(brief).not.toMatch(/Tax credits/);
    const guide = guideText(spec);
    expect(guide).toMatch(/When they say: Too expensive\nReply: Tax credits and \$0 down\./);
    expect(guide).toMatch(/Phone: \(480\) 555-0100/);
    // Not the document's call flow: it held what calls can't do ("I'll put you through"), and agents said it.
    expect(guide).not.toMatch(/STAGE BY STAGE/);
    // …and it says what a call can't do, so a reply's "I can have that emailed to you" isn't promised.
    expect(guide).toMatch(/WHAT A CALL CAN'T DO YET: put the caller through to a person, send a text, or send an email/);
    expect(notSupportedOf(spec)).toEqual(["Sending texts (confirmations, reminders): not available yet.", "Checking numbers against a national do-not-call register: wash your list before importing it."]);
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
    expect(flowIssues({ greeting: "Hi", steps: before }).some((i) => /"booked" is never asked or known/.test(i.message))).toBe(true);
  });
});

describe("cleanSpec: the two reads, made exact", () => {
  it("unknown words become the safe default; numbers are clamped; the two parts merge", async () => {
    const { cleanSpec, SpecTalk, SpecData } = await import("../src/agent-document");
    expect(Object.keys(SpecTalk.shape).filter((k) => k in SpecData.shape)).toEqual([]);
    const talk = { name: "Setter", summary: "s", direction: "Outbound calls", company: "", agentName: "", language: "hindi", voice: { gender: "Woman", accent: "" }, timezone: "", goal: "g", persona: "p", opening: "o", flow: [], objections: [], rules: [], voicemail: "" };
    const data = { facts: [], contactFields: [], fields: [{ key: "bill", label: "Bill", type: "Number", description: "" }, { key: "x", label: "X", type: "currency", description: "" }], outcomes: [], calling: { days: [5, 1, 1, 9, -1], startHour: 30, endHour: 3, theirTime: true, attempts: 99, retryHours: 0, voicemail: "Leave_Message", notes: "" }, qaChecks: [], toConfirm: [], needsTools: ["Calendar_Booking", "fax"] };
    const s = cleanSpec({ ...talk, ...data });
    expect([s.direction, s.language, s.voice.gender]).toEqual(["outbound", "Hindi", "any"]);
    expect(s.fields.map((f) => f.type)).toEqual(["number", "text"]);
    expect(s.calling).toMatchObject({ days: [1, 5], startHour: 23, endHour: 24, attempts: 10, retryHours: 1, voicemail: "leave_message" });
    expect(s.needsTools).toEqual(["calendar_booking"]);
  });
});
