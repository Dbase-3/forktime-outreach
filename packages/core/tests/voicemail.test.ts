import { describe, expect, it } from "vitest";
import { voicemailPrompt, voicemailWords } from "../src/voicemail";
import type { Step } from "../src/types";

const steps = [
  { id: "a", kind: "ask", question: "Have you got 30 seconds?", field: "ok", answerType: "yesno" },
  { id: "b", kind: "branch", condition: { field: "ok", op: "is_yes" }, yes: [{ id: "s", kind: "say", text: "[upbeat] Your {thing} is <emphasis>free</emphasis>." }], no: [{ id: "n", kind: "say", text: "No worries at all." }] },
] as unknown as Step[];
const cfg = (values: Record<string, string> = {}, flow = {}) => ({
  flow: { steps, greeting: "Hi", agent: { name: "Mia", language: "English" }, ...flow } as never,
  business: "Northside",
  greeting: "[warm] Hi Sam, it's Mia. Have you got 30 seconds?",
  values: { thing: "rooftop check", ...values },
});

describe("the voicemail message", () => {
  it("gets the welcome and the reason for the call, filled in and without cues; not the lines for a no", () => {
    const p = voicemailPrompt(cfg({ first_name: "Sam" }));
    expect(p).toMatch(/- Hi Sam, it's Mia\. Have you got 30 seconds\?\n- Your rooftop check is free\./);
    expect(p).not.toMatch(/No worries|upbeat|emphasis/);
    expect(p).toMatch(/Greets Sam by name/);
  });
  it("a number in the name's place isn't a name", () => {
    expect(voicemailPrompt(cfg({ first_name: "+61404000000" }))).toMatch(/Greets them without a name/);
    expect(voicemailPrompt(cfg())).toMatch(/Greets them without a name/);
  });
  it("in the agent's language", () => {
    expect(voicemailPrompt(cfg({}, { agent: { name: "Mia", language: "Danish" } }))).toMatch(/Speak only Danish/);
  });
  it("only a message that can be said as it is", () => {
    expect(voicemailWords('"Hi Sam, it\'s Mia. I\'ll try again."')).toBe("Hi Sam, it's Mia. I'll try again.");
    for (const bad of ["", "Hi [name], it's Mia.", "Hi. <call>end_call</call>", "word ".repeat(120)]) expect(voicemailWords(bad)).toBeNull();
  });
});
