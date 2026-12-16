import { describe, expect, it } from "vitest";
import { acceptSaidAs, lineFingerprint, mergeSaidAs, saidAsFor, saidAsLines, staleSaidAs, withSaidAs } from "../src/said-as";
import type { Flow, Step } from "../src/types";

const steps: Step[] = [
  { id: "s1", kind: "say", text: "Free gift cards for your restaurant, plus follow-ups." },
  { id: "a1", kind: "ask", question: "Could I show you in a quick 15 minute demo?", field: "demo", answerType: "yesno" },
  {
    id: "b1",
    kind: "branch",
    condition: { field: "demo", op: "is", value: "Yes" },
    yes: [{ id: "s2", kind: "say", text: "Great, {first_name}." }, { id: "e1", kind: "end", outcome: "booked", text: "Thanks, bye." }],
    no: [{ id: "e2", kind: "end", outcome: "not_interested", text: "No worries." }],
  },
];
const flow = (saidAs?: Flow["saidAs"]) => ({ greeting: "Hi, it's Ava.", steps, saidAs });

describe("said as: the spoken version of a workflow line", () => {
  // Rules 2 (2026-12-16): the spoken version drops a line's stock opener. The rules' version is in every fingerprint, so a
  // version made under older rules is out of date (said as typed) until the server's sweep checks it again.
  it("a version made under older rules is out of date", () => {
    let h = 5381;
    for (const ch of (steps[0].kind === "say" ? steps[0].text : "").trim()) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0; // the rules-1 fingerprint
    const old = flow({ s1: { from: h.toString(36), text: "We help you sell gift cards." } });
    expect(saidAsFor(old, "s1")).toBeNull();
    expect(staleSaidAs(old).map((l) => l.key)).toContain("s1");
    expect(withSaidAs(old).steps[0]).toEqual(steps[0]);
  });

  it("covers Say and Ask lines only, never the welcome or an End line", () => {
    expect(saidAsLines(flow()).map((l) => l.key)).toEqual(["s1", "a1", "s2"]);
  });

  it("a version is used only while the owner's line is the one it was made from", () => {
    const f = flow({ s1: { from: lineFingerprint(steps[0].kind === "say" ? steps[0].text : ""), text: "You can sell gift cards from your own page at no extra charge." } });
    expect(saidAsFor(f, "s1")).toBe("You can sell gift cards from your own page at no extra charge.");
    const edited = { ...f, steps: [{ id: "s1", kind: "say" as const, text: "Something else." }, ...steps.slice(1)] };
    expect(saidAsFor(edited, "s1")).toBeNull();
    expect(staleSaidAs(edited).map((l) => l.key)).toEqual(["s1", "a1", "s2"]);
  });

  it("a line checked and kept as it is shows nothing and isn't asked again", () => {
    const f = flow({ s2: { from: lineFingerprint("Great, {first_name}."), text: "Great, {first_name}." } });
    expect(saidAsFor(f, "s2")).toBeNull();
    expect(staleSaidAs(f).map((l) => l.key)).toEqual(["s1", "a1"]);
  });

  it("calls get the spoken versions in place of fresh lines, the rest as written", () => {
    const f = flow({
      s1: { from: lineFingerprint("Free gift cards for your restaurant, plus follow-ups."), text: "We help you sell gift cards, and we follow up." },
      a1: { from: "old", text: "Shall we do a demo?" },
    });
    const out = withSaidAs(f);
    expect(out.steps[0]).toMatchObject({ text: "We help you sell gift cards, and we follow up." });
    expect(out.steps[1]).toMatchObject({ question: "Could I show you in a quick 15 minute demo?" });
    expect(out.greeting).toBe("Hi, it's Ava.");
    expect(withSaidAs(flow())).toEqual(flow());
  });

  it("refuses a rewrite that changes a {variable}, a number or a delivery cue, or runs long", () => {
    expect(acceptSaidAs("Great, {first_name}.", "Great to hear.")).toBe("Great, {first_name}.");
    expect(acceptSaidAs("A quick 15 minute demo?", "A quick fifteen minute demo?")).toBe("A quick 15 minute demo?");
    expect(acceptSaidAs("[upbeat] We launched.", "We launched.")).toBe("[upbeat] We launched.");
    expect(acceptSaidAs("Free audit.", "x".repeat(200))).toBe("Free audit.");
    expect(acceptSaidAs("20% off the next visit, the next visit.", "We'd like to give you 20% off your next visit.")).toBe("We'd like to give you 20% off your next visit.");
    expect(acceptSaidAs("Free audit.", "  ")).toBe("Free audit.");
    expect(acceptSaidAs("Free audit.", "A free audit, worth 500 dollars.")).toBe("Free audit.");
  });

  it("merging keeps fresh versions, adds new ones, drops lines that are gone", () => {
    const before = flow({ s1: { from: lineFingerprint("Free gift cards for your restaurant, plus follow-ups."), text: "Kept." }, gone: { from: "x", text: "y" } });
    const merged = mergeSaidAs(before, [{ key: "a1", text: "Could I show you how it works in a quick 15 minute demo?" }, { key: "nope", text: "z" }]);
    expect(Object.keys(merged).sort()).toEqual(["a1", "s1"]);
    expect(merged.a1).toEqual({ from: lineFingerprint("Could I show you in a quick 15 minute demo?"), text: "Could I show you how it works in a quick 15 minute demo?" });
  });
});
