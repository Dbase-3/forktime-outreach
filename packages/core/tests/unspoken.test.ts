import { describe, expect, it } from "vitest";
import { spokenPart, unspokenFilter } from "../src/unspoken";

const inPieces = (text: string, size: number) => {
  const f = unspokenFilter();
  let out = "";
  for (let i = 0; i < text.length; i += size) out += f.push(text.slice(i, i + size));
  return { out: out + f.end(), dropped: f.dropped };
};

describe("what the model writes but must never say", () => {
  it("a tool call written out after the words (Fuwa Fuwa's voicemail, 2026-12-23)", () => {
    expect(spokenPart("I'll try you again soon.  <call>end_call</call> <params>outcome: voicemail</params>")).toBe("I'll try you again soon.");
  });
  it("its thinking, closed or not, with attributes or in capitals", () => {
    expect(spokenPart("<thinking>They want Tuesday.</thinking>Tuesday works.")).toBe("Tuesday works.");
    expect(spokenPart("<thinking> The user is asking about a booking")).toBe("");
    expect(spokenPart('Sure. <invoke name="note"><parameter name="field">x</parameter></invoke>')).toBe("Sure.");
    expect(spokenPart("<Thinking>hm</thinking>Hi.")).toBe("Hi.");
    expect(spokenPart("One<br/> two")).toBe("One two");
  });
  it("delivery cues, plain signs and ordinary words stay exactly as they are", () => {
    for (const t of ["[upbeat] It's <emphasis>free for life</emphasis>, really.", "Under <5 minutes, and 3 < 4.", "Hello  there.", "I <", ""]) {
      expect(spokenPart(t)).toBe(t);
      for (const n of [1, 2, 3, 7]) expect(inPieces(t, n)).toEqual({ out: t, dropped: false });
    }
  });
  it("the same however the reply is cut up", () => {
    const t = "Right. <thinking>a <b>bold</b> plan</thinking>[warm] <soft>Tuesday</soft> it is. <call>x</call>";
    for (let n = 1; n < 12; n++) expect(inPieces(t, n)).toEqual({ out: "Right. [warm] <soft>Tuesday</soft> it is. ", dropped: true });
  });
  it("words are passed on at once: only a possible tag waits", () => {
    const f = unspokenFilter();
    expect(f.push("Hi there, ")).toBe("Hi there, ");
    expect(f.push("it's <em")).toBe("it's ");
    expect(f.push("phasis>free")).toBe("<emphasis>free");
  });
});
