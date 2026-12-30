// A text that may go to another number they give (owner 2026-12-30): a shop's own line often can't get texts.
import { describe, expect, it } from "vitest";
import { MESSAGE_SENT, messageNow, messagesSection, textsAnyNumber } from "../src/caller-messages";
import { knownDetailsCheck } from "../src/call-instructions";
import { flowIssues } from "../src/flow-tree";
import { cantGetTexts, readTextNumber } from "../src/phone-risk";
import type { CallerMessage, Step } from "../src/types";

const card: CallerMessage = { id: "m1", name: "Voucher", channel: "text", when: "they say yes", body: "Your voucher: ABC", anyNumber: true };
const map: CallerMessage = { id: "m2", name: "Directions", channel: "text", when: "they ask", body: "12 King St" };

describe("what the agent is told", () => {
  it("an agent whose texts stay on the call's number is told exactly what it was before", () => {
    expect(messagesSection([map])).toContain("- A text goes only to the number of this call. If they want it on another number, say you can only text the number they're on.");
    expect(messageNow(map)).not.toMatch(/number/);
    expect(textsAnyNumber([map])).toBe(false);
  });
  it("one that can go elsewhere is read back first, and other texts still aren't", () => {
    const s = messagesSection([card, map]);
    expect(s).toMatch(/The text "Voucher" goes to the number of this call, or to another number/);
    expect(s).toMatch(/Any other text goes only to the number of this call/);
    expect(s).toMatch(/wait for their yes before you send/);
    expect(messageNow(card)).toMatch(/put that in number/);
    expect(textsAnyNumber([card])).toBe(true);
    expect(textsAnyNumber([{ ...card, channel: "email" }, { ...card, afterBooking: true }])).toBe(false);
  });
});

describe("the number they give", () => {
  it("is read in the call's country, however it's said", () => {
    for (const raw of ["204 555 0199", "(204) 555-0199", "1 204 555 0199", "+12045550199"]) expect(readTextNumber(raw, ["CA"])).toEqual({ e164: "+12045550199" });
    expect(readTextNumber("0412 555 019", ["CA", "AU"])).toEqual({ e164: "+61412555019" });
  });
  it("the shop's own number said without its area code is that number; another one gets the area code offered", () => {
    expect(readTextNumber("555-0142", ["CA"], "+12045550142")).toEqual({ e164: "+12045550142" });
    expect(readTextNumber("555-0173", ["CA"], "+12045550142")).toMatchObject({ tell: expect.stringContaining("(204) 555-0173") });
    expect(readTextNumber("555 01", ["CA"], "+12045550142")).toMatchObject({ tell: expect.stringMatching(/missing or wrong/) });
    expect(readTextNumber("9374 4000", ["AU"], "+61293744000")).toMatchObject({ tell: expect.stringMatching(/landline/) });
  });
  it("a missing digit, another country, a landline or toll-free number is turned down with what to ask", () => {
    expect(readTextNumber("204 555 019", ["CA"])).toMatchObject({ tell: expect.stringMatching(/say it again/) });
    expect(readTextNumber("+44 7400 123456", ["CA"])).toMatchObject({ tell: expect.stringMatching(/another country/) });
    expect(readTextNumber("02 9374 4000", ["AU"])).toMatchObject({ tell: expect.stringMatching(/landline/) });
    expect(readTextNumber("800 555 0199", ["CA"])).toHaveProperty("tell");
    expect(cantGetTexts("+12045550199")).toBe(false);
    expect(cantGetTexts("+61293744000")).toBe(true);
  });
});

describe("a question about where to send it", () => {
  const values = { phone: "+12045550142" };
  it("is asked as written, and a number they gave stands; other agents are told what they were before", () => {
    expect(knownDetailsCheck(values, false, [card])).toMatch(/If they've already given a number for the text, that's the one/);
    expect(knownDetailsCheck(values, false, [map])).toBe(knownDetailsCheck(values));
  });
});

describe("the ending after it", () => {
  const send: Step = { id: "t", kind: "action", action: "text", detail: "", messageId: "m1" };
  const split: Step = { id: "b", kind: "branch", condition: { field: MESSAGE_SENT, op: "is_yes" } as never, yes: [{ id: "e1", kind: "end", outcome: "sent", text: "On its way!" }], no: [{ id: "e2", kind: "end", outcome: "not_sent", text: "Sorry about that." }] };
  const about = (steps: Step[]) => flowIssues({ steps, greeting: "Hi", messages: [card] }).filter((i) => /never asked/.test(i.message));
  it("can depend on whether the text went, but only after a step that sends one", () => {
    expect(about([send, split])).toEqual([]);
    expect(about([split])).toHaveLength(1);
  });
});
