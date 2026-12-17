import { describe, expect, it } from "vitest";
import { FRUSTRATION, addRead, frustrationAlert, frustrationSummary, frustrationTarget, isArmed, newFrustration, parseScore, vetoAllows, vetoed } from "../src/frustration";

const reads = (...scores: (number | null)[]) => scores.reduce((s, x) => addRead(s, x), newFrustration());

describe("frustration (Forktime's rules, owner 2026-12-12)", () => {
  it("arms on 3 of the last 6 reads at 0.5+, only once there are 6 reads", () => {
    expect(isArmed(reads(0.9, 0.9, 0.9), 0)).toBe(false); // too few reads
    expect(isArmed(reads(0, 0, 0, 0.6, 0.7, 0.5), 0)).toBe(true);
    expect(isArmed(reads(0.9, 0.9, 0.9, 0, 0, 0, 0, 0.6, 0.6), 0)).toBe(false); // the old ones fell out of the window
    expect(isArmed(reads(0, null, 0, 0.6, null, 0.7, 0.5), 0)).toBe(false); // nulls are ignored: 5 reads
  });

  it("a veto holds it off for the cooldown, and it acts once a call", () => {
    const s = reads(0, 0, 0, 0.6, 0.7, 0.5);
    const held = vetoed(s, 1000);
    expect(isArmed(held, 1000 + FRUSTRATION.cooldownMs - 1)).toBe(false);
    expect(isArmed(held, 1000 + FRUSTRATION.cooldownMs)).toBe(true);
    expect(isArmed({ ...s, acted: "call_back" }, 0)).toBe(false);
    expect(frustrationSummary({ ...held, acted: "transfer", turns: 7 })).toEqual({ reads: 6, peak: 0.7, mean: 0.3, turns: 7, armed: true, vetoes: 1, acted: "transfer" });
  });

  it("reads the model's replies, and an unreadable second look goes ahead", () => {
    expect(parseScore("0.7")).toBe(0.7);
    expect(parseScore("Score: 1")).toBe(1);
    expect(parseScore("no idea")).toBeNull();
    expect(vetoAllows("upset=0.2 human=0.1")).toBe(false);
    expect(vetoAllows("upset=0.2 human=0.8")).toBe(true);
    expect(vetoAllows("upset: 0.6, human: 0")).toBe(true);
    expect(vetoAllows("")).toBe(true);
  });

  it("puts them through to someone taking calls now, else offers a call back", () => {
    const always = { id: "t1", name: "Sam", phone: "+61400000000", when: "x", hours: null };
    const never = { id: "t0", name: "Night", phone: "+61400000001", when: "x", hours: { days: [], from: "09:00", to: "17:00" } };
    expect(frustrationTarget([never, always], "Australia/Sydney")?.id).toBe("t1");
    expect(frustrationTarget([never], "Australia/Sydney")).toBeNull();
    expect(frustrationAlert(always)).toMatch(/transfer_call with to "t1"/);
    expect(frustrationAlert(null)).toMatch(/call_back_later/);
  });
});

// Owner's local test 2026-12-17: staff pushing back on a call we placed armed it, and the second look went ahead when
// the owner came to the phone. Both reads are told who phoned whom on calls we place; calls to us read as before.
describe("frustration reads on calls we place", () => {
  const lines = [{ who: "agent", text: "Can I speak to the owner?" }, { who: "caller", text: "Why do you want them?" }];
  it("says the assistant phoned them, and that its own asks aren't theirs", async () => {
    const { frustrationPrompt, vetoPrompt } = await import("../src/frustration");
    expect(frustrationPrompt(lines, "outbound")).toMatch(/The assistant phoned them[\s\S]*never theirs\./);
    expect(vetoPrompt(lines, "I'll fetch him.", "outbound")).toMatch(/The assistant phoned them/);
    expect(frustrationPrompt(lines)).not.toMatch(/phoned them/);
    expect(vetoPrompt(lines, "x")).not.toMatch(/phoned them/);
  });
});
