import { describe, expect, it } from "vitest";
import { NO_EMAIL_ASKS, emailAsks, withoutEmailAsks } from "../src/agent-data";
import { agentAdvice } from "../src/agent-advice";
import { DRAFT_SYSTEM } from "../src/agent-draft";
import { BUILDER_SYSTEM } from "../src/agent-builder";
import { DOCUMENT_BUILD_RULES, UNDERSTAND_SYSTEM } from "../src/agent-document";
import { BOOK_EMAIL } from "../src/call-instructions";
import { BOOKING_TEXT_ID, booksOnCalendar, bookingText, confirmsBookingsByText, messagesSection, MESSAGE_TOOL } from "../src/caller-messages";
import type { Step } from "../src/types";

const ask = (id: string, field: string, question: string): Step => ({ id, kind: "ask", field, question, answerType: "text" }) as Step;
const say = (id: string, text: string): Step => ({ id, kind: "say", text }) as Step;

describe("calls never ask for an email (owner 2026-12-16)", () => {
  const steps = [ask("a1", "name", "Who am I speaking with?"), ask("a2", "invite_email", "What's the best email for the invite?"), say("s1", "Lovely."), ask("a3", "contact", "Best way to reach you?")];
  const dataFields = [{ key: "contact", label: "Contact", type: "email" as const, description: "" }];

  it("finds email questions by the field (its type or its name), never by the question's words", () => {
    expect(emailAsks({ steps, dataFields: dataFields as never }).map((s) => s.id)).toEqual(["a2", "a3"]);
    expect(emailAsks({ steps: [ask("x", "notes", "Anything to email over?")], dataFields: [] })).toEqual([]);
  });

  it("the flow a call runs leaves them out and keeps everything else", () => {
    const flow = withoutEmailAsks({ steps, dataFields: dataFields as never });
    expect(flow.steps.map((s) => s.id)).toEqual(["a1", "s1"]);
    const none = { steps: [say("s", "Hi")], dataFields: [] };
    expect(withoutEmailAsks(none)).toBe(none);
  });

  it("the editor says calls skip it", () => {
    const advice = agentAdvice({ greeting: "Hi", prompt: "", steps, dataFields: dataFields as never }, { connected: [], contactFields: [] });
    expect(advice.filter((a) => /Calls skip this question/.test(a.message)).map((a) => a.stepId)).toEqual(["a2", "a3"]);
  });

  it("every builder is told, and nothing on a call asks for one", () => {
    for (const p of [DRAFT_SYSTEM, BUILDER_SYSTEM, DOCUMENT_BUILD_RULES, UNDERSTAND_SYSTEM]) expect(p).toContain(NO_EMAIL_ASKS);
    expect(BOOK_EMAIL).toMatch(/never ask/);
    const section = messagesSection([{ id: "m", name: "Details", channel: "email", body: "Here you go", when: "they ask", subject: "Hi" } as never]);
    expect(section).toMatch(/Never ask for their email/);
    expect(section).not.toMatch(/letter by letter/);
    expect(MESSAGE_TOOL.email).toMatch(/never one you asked for/);
  });
});

describe("a text confirms bookings (owner 2026-12-16: people forget to set it up)", () => {
  const book = { id: "b", kind: "action", action: "book", detail: "", integration: "calcom" } as Step;
  const base = { greeting: "Hi", prompt: "", dataFields: [] };
  const tip = (flow: Parameters<typeof agentAdvice>[0], texts?: boolean) => agentAdvice(flow, { connected: [], contactFields: [], texts }).find((a) => a.fix === "booking_text");

  it("an agent that books with no confirmation text gets a one-click suggestion; texts off says so", () => {
    expect(tip({ ...base, steps: [book] })?.message).toMatch(/written for you/);
    expect(tip({ ...base, steps: [book] }, false)?.message).toMatch(/aren't switched on for your account yet/);
    expect(tip({ ...base, steps: [say("s", "Hi")] })).toBeUndefined();
    expect(tip({ ...base, steps: [book], messages: [bookingText()] })).toBeUndefined();
    // An email after booking doesn't count: it only reaches people with an email on file.
    expect(tip({ ...base, steps: [book], messages: [{ ...bookingText(), channel: "email", subject: "Booked" }] })).toBeDefined();
  });

  it("the written text is short, fills the booked time and fits one text", () => {
    const m = bookingText();
    expect(m).toMatchObject({ id: BOOKING_TEXT_ID, channel: "text", afterBooking: true });
    expect(m.body).toContain("{booked_time}");
    expect(m.body.length).toBeLessThan(160);
    expect(booksOnCalendar({ steps: [{ id: "d", kind: "branch", yes: [book], no: [] } as unknown as Step] })).toBe(true);
    expect(confirmsBookingsByText({ messages: [m] })).toBe(true);
  });
});
