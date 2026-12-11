import { describe, expect, it } from "vitest";
import { openSlots, cleanBookingHours, insideHours, defaultBookingHours } from "../src/booking-hours";
import { filledMessage, messageIssues, messageNow, messagesSection, textParts } from "../src/caller-messages";
import { callInstructions, type CallSetup } from "../src/call-instructions";
import { flowIssues } from "../src/flow-tree";
import { CallerMessageSchema } from "../src/schemas";
import { nextStep } from "../src/workflow-run";
import type { CallerMessage, Flow, Step } from "../src/types";

const directions: CallerMessage = { id: "m_dir", name: "Directions", channel: "text", when: "they ask where we are", body: "Hi {first_name|there}, we're at 12 King St, Newtown. Parking behind the shop. {business}" };
const quote: CallerMessage = { id: "m_quote", name: "Price list", channel: "email", when: "they ask for prices", subject: "Our prices, {first_name}", body: "Hi {first_name|there},\n\nHere are our prices." };

describe("caller messages", () => {
  it("fills the call's values in and leaves empty ones out", () => {
    expect(filledMessage(directions, { first_name: "Sam", business: "Joe's Plumbing" }).body).toBe("Hi Sam, we're at 12 King St, Newtown. Parking behind the shop. Joe's Plumbing");
    expect(filledMessage(directions, { business: "Joe's" }).body).toMatch(/^Hi there,/);
    expect(filledMessage(quote, {}).subject).toBe("Our prices");
  });

  it("counts text parts like the phone company", () => {
    expect(textParts("a".repeat(160))).toBe(1);
    expect(textParts("a".repeat(161))).toBe(2);
    expect(textParts("ä".repeat(160))).toBe(1); // ä is in the GSM alphabet
    expect(textParts("नमस्ते".repeat(20))).toBe(2); // 120 characters outside it: 70, then 67 a part
  });

  it("finds what keeps an agent from going live", () => {
    const steps: Step[] = [{ id: "t1", kind: "action", action: "text", detail: "", messageId: "gone" }];
    const issues = messageIssues({ steps, messages: [{ ...quote, subject: "" }, { ...directions, name: "", body: "x".repeat(500) }, { ...directions, when: "" }] }).map((i) => i.message);
    expect(issues).toEqual(
      expect.arrayContaining([
        'The email "Price list" needs a subject.',
        "Name every text and email the agent sends: Tools → Texts and emails.",
        "A text is too long: a text can be 459 characters at most.",
        'Say when the text "Directions" is sent.',
        "The message this step sent was removed. Pick what it sends.",
      ]),
    );
    expect(messageIssues({ steps: [], messages: [directions, quote] })).toEqual([]);
  });

  it("a Text step that sends a message needs no other details", () => {
    const flow = { greeting: "Hi", steps: [{ id: "t1", kind: "action", action: "text", detail: "", messageId: "m_dir" }, { id: "e", kind: "end", outcome: "done", text: "Bye" }] as Step[], messages: [directions] };
    expect(flowIssues(flow).filter((i) => i.stepId === "t1")).toEqual([]);
  });

  it("checks reply-to addresses and keeps them optional", () => {
    expect(CallerMessageSchema.safeParse({ ...quote, replyTo: "" }).success).toBe(true);
    expect(CallerMessageSchema.safeParse({ ...quote, replyTo: "not an email" }).success).toBe(false);
  });

  it("tells the call model what it can send, and at a Text step, to send it", () => {
    const section = messagesSection([directions, quote]);
    expect(section).toContain('Directions (message "m_dir", a text): they ask where we are.');
    expect(section).toContain('Price list (message "m_quote", an email)');
    expect(messagesSection([])).toBe("");
    expect(messageNow(quote)).toMatch(/ask for it and say it back first/);

    const steps: Step[] = [{ id: "t1", kind: "action", action: "text", detail: "", messageId: "m_dir" }, { id: "e", kind: "end", outcome: "done", text: "Bye" }];
    const flow = { name: "Desk", agent: { name: "Ava", voiceId: "el_eryn", personality: "friendly", language: "English", speed: 1 }, prompt: "", greeting: "Hi", steps, timezone: "Australia/Sydney", messages: [directions] } as unknown as Flow;
    const setup = { flow, values: { agent: "Ava", business: "Joe's" }, schema: [], knowledge: { inline: [], searchable: false }, business: "Joe's", direction: "inbound" } as unknown as CallSetup;
    const text = callInstructions(setup, nextStep(steps, {}));
    expect(text).toContain("# Texts and emails you can send");
    expect(text).toContain("Besides sending the texts and emails");
    expect(text).toMatch(/Right now: Send them the text "Directions" now/);
  });
});

describe("booking hours", () => {
  const SYD = "Australia/Sydney"; // UTC+11 in December
  const hours = { ...defaultBookingHours(SYD), noticeMinutes: 60 };
  const now = new Date("2026-12-13T22:00:00Z"); // Mon 14 Dec, 9 am Sydney

  it("offers the hours minus what's busy, from the notice on", () => {
    const busy = [{ start: Date.parse("2026-12-14T01:00:00Z"), end: Date.parse("2026-12-14T02:00:00Z") }]; // 12–1 pm
    const slots = openSlots({ hours, busy, fromDate: "2026-12-14", toDate: "2026-12-14", timeZone: SYD, now });
    expect(slots[0]).toBe("2026-12-13T23:00:00.000Z"); // 10 am: an hour's notice
    expect(slots).not.toContain("2026-12-14T01:00:00.000Z");
    expect(slots).toContain("2026-12-14T00:30:00.000Z"); // 11:30 ends as 12 starts
    expect(slots).not.toContain("2026-12-14T01:30:00.000Z"); // 12:30 is inside
    expect(slots).toContain("2026-12-14T02:00:00.000Z"); // 1 pm
    expect(slots[slots.length - 1]).toBe("2026-12-14T05:30:00.000Z"); // 4:30 pm, ends at 5
  });

  it("skips closed days and reads dates in the caller's zone", () => {
    const sat = openSlots({ hours, busy: [], fromDate: "2026-12-19", toDate: "2026-12-19", timeZone: SYD, now });
    expect(sat).toEqual([]);
    // A Toronto caller (UTC-5) asking for Monday 14th: Sydney's Tuesday morning is their Monday evening.
    const toronto = openSlots({ hours, busy: [], fromDate: "2026-12-14", toDate: "2026-12-14", timeZone: "America/Toronto", now });
    expect(toronto).toContain("2026-12-14T22:00:00.000Z"); // Tue 9 am Sydney = Mon 5 pm Toronto
  });

  it("puts broken hours back to something that works", () => {
    const h = cleanBookingHours({ minutes: 1000, days: [9], from: "17:00", to: "09:00" }, SYD);
    expect(h).toMatchObject({ minutes: 240, days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00", zone: SYD });
    expect(insideHours(new Date("2026-12-14T05:30:00Z"), hours)).toBe(true); // 4:30 pm for 30 min
    expect(insideHours(new Date("2026-12-14T05:45:00Z"), hours)).toBe(false);
  });
});

describe("a text after every booking (owner 2026-12-12)", () => {
  const confirm: CallerMessage = { id: "m_conf", name: "Booking confirmation", channel: "text", when: "", body: "You're booked for {booked_time}. See you then! {business}", afterBooking: true };

  it("needs no 'when', and only one per channel", () => {
    expect(messageIssues({ steps: [], messages: [confirm] })).toEqual([]);
    expect(messageIssues({ steps: [], messages: [confirm, { ...confirm, id: "m_2", name: "Another" }] }).map((x) => x.message)).toEqual(["Only one text can go after every booking. Untick the others."]);
  });

  it("isn't offered to the model to send; it's told the text goes by itself", () => {
    const s = messagesSection([directions, confirm]);
    expect(s).toContain('message "m_dir"');
    expect(s).not.toContain('message "m_conf"');
    expect(s).toMatch(/When a booking goes through, the text "Booking confirmation" goes to them by itself/);
    expect(messagesSection([confirm])).toMatch(/^# Texts and emails you can send\n- When a booking goes through/);
  });
});

describe("campaign follow-up texts (owner 2026-12-12)", () => {
  it("are checked for words and length; 'never picked up' fits any agent", async () => {
    const { campaignIssues, defaultCampaign, NEVER_ANSWERED, FOLLOW_UP_TEXT_MAX, campaignSummary } = await import("../src/campaign");
    const base = { ...defaultCampaign("a1"), audience: { list: null, filter: { match: "all" as const, rules: [] } } };
    const issuesOf = (text: string, outcome = NEVER_ANSWERED) => campaignIssues({ ...base, followUps: [{ id: "f", outcome, action: "text", afterDays: 1, text }] }, { flows: [], defs: [], numbers: [], audienceCount: 1 } as never).filter((x) => /follow-up/i.test(x));
    expect(issuesOf("Sorry we missed you")).toEqual([]);
    expect(issuesOf("  ")).toEqual(["A follow-up text is empty. Write what it says, or remove it."]);
    expect(issuesOf("x".repeat(FOLLOW_UP_TEXT_MAX + 1))[0]).toMatch(/too long/);
    expect(campaignSummary({ ...base, followUps: [{ id: "f", outcome: NEVER_ANSWERED, action: "text", afterDays: 1, text: "Hi" }] }, [], [], 1).join(" ")).toMatch(/If they never pick up, send a text after 1 day/);
  });
});
