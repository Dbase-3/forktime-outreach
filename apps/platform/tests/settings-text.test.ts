import { describe, expect, it } from "vitest";
import { addNumbers, dncEntries, removeNumber, searchEntries } from "../lib/do-not-call";
import { callingHoursLabel, endLabel, windowHours } from "../lib/settings-text";

describe("calling hours in words", () => {
  it("says the days, the window and the weekly hours", () => {
    expect(callingHoursLabel([1, 2, 3, 4, 5], 9, 19)).toBe("Weekdays, 9 am – 7 pm · 50 hours a week");
    expect(callingHoursLabel([0, 1, 2, 3, 4, 5, 6], 0, 24)).toBe("Every day, 12 am – midnight · 168 hours a week");
  });
  it("says what's wrong instead of a zero-hour week", () => {
    expect(callingHoursLabel([], 9, 17)).toMatch(/No calling days/);
    expect(callingHoursLabel([1], 17, 9)).toMatch(/end isn't after the start/);
    expect(windowHours(17, 9)).toBe(0);
  });
  it("calls hour 24 midnight, not 12 pm", () => {
    expect(endLabel(24)).toBe("midnight");
    expect(endLabel(12)).toBe("12 pm");
  });
});

describe("do-not-call list", () => {
  it("adds numbers in E.164 and reports duplicates and unreadable ones", () => {
    const out = addNumbers(["+61412345678"], "0412 345 678\n0498 765 432, nonsense; +1 415 555 0134\n\n", "AU");
    expect(out.list).toEqual(["+61412345678", "+61498765432", "+14155550134"]);
    expect(out.added).toBe(2);
    expect(out.already).toBe(1);
    expect(out.unreadable).toEqual(["nonsense"]);
  });
  it("finds a duplicate of an old entry written another way", () => {
    const out = addNumbers(["0412 345 678"], "+61 412 345 678", "AU");
    expect(out.added).toBe(0);
    expect(out.already).toBe(1);
  });
  it("shows entries one way and keeps ones it can't read", () => {
    const entries = dncEntries(["+61412345678", "call me maybe"], "AU");
    expect(entries[0].e164).toBe("+61412345678");
    expect(entries[1]).toMatchObject({ e164: null, label: "call me maybe" });
  });
  it("searches by digits in any spelling", () => {
    const entries = dncEntries(["+61412345678", "+14155550134"], "AU");
    expect(searchEntries(entries, "0412 345").map((e) => e.raw)).toEqual(["+61412345678"]);
    expect(searchEntries(entries, "")).toHaveLength(2);
  });
  it("removes exactly the stored entry", () => {
    expect(removeNumber(["a", "b"], "a")).toEqual(["b"]);
  });
});
