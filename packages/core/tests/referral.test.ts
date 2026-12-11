import { describe, expect, it } from "vitest";
import { historySection } from "../src/call-instructions";
import { referralLine, referralWords } from "../src/referral";

describe("referrals (the Jay number)", () => {
  it("words who gave the number, where and when", () => {
    expect(referralWords({ givenBy: "Jay, front of house", at: "Luigi's", when: "Sat 12 Dec" })).toBe("Jay, front of house at Luigi's gave this number on a call on Sat 12 Dec");
    expect(referralWords({ givenBy: "", at: "", when: "Sat 12 Dec" })).toBe("Someone gave this number on a call on Sat 12 Dec");
  });

  it("the call to them knows how we got the number, and says it only when asked", () => {
    const h = { callNumber: 1, lastCall: null, calls: [], known: [], purpose: "", referral: "Jay at Luigi's gave this number on a call on Sat 12 Dec" };
    const text = historySection(h);
    expect(text).toContain("You haven't spoken with them before.");
    expect(text).toContain("- How you got their number: Jay at Luigi's gave this number on a call on Sat 12 Dec. Say it only if they ask");
    expect(text).toContain("don't open with it");
    expect(historySection({ ...h, referral: "" })).toBe("");
    expect(referralLine("  ")).toBe("");
  });
});
