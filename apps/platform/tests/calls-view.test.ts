import { describe, expect, it } from "vitest";
import { exactWhen, ordinal, otherSideLabel, tryLabel, whoOnCall } from "../lib/calls-view";

describe("which try a call was", () => {
  it("counts in words people use", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th"]);
  });

  it("is only said from the second try", () => {
    expect(tryLabel(undefined)).toBeNull();
    expect(tryLabel(0)).toBeNull();
    expect(tryLabel(1)).toBeNull();
    expect(tryLabel(2)).toBe("2nd try");
    expect(tryLabel(3)).toBe("3rd try");
  });
});

describe("the name over the other side's transcript lines", () => {
  it("is Caller on a call to us, whoever they are", () => {
    expect(otherSideLabel("inbound", "Maya Chen")).toBe("Caller");
    expect(otherSideLabel("inbound")).toBe("Caller");
  });

  it("is their first name on a call we placed, else They", () => {
    expect(otherSideLabel("outbound", "Maya Chen")).toBe("Maya");
    expect(otherSideLabel("outbound", "  Raj  ")).toBe("Raj");
    expect(otherSideLabel("outbound", "")).toBe("They");
    expect(otherSideLabel("outbound", null)).toBe("They");
    expect(otherSideLabel("outbound")).toBe("They");
  });
});

describe("the exact time after a relative one", () => {
  const now = new Date(2026, 11, 16, 12, 0); // Wed 16 Dec 2026, midday, this machine's time

  it("isn't shown for the last 24 hours", () => {
    expect(exactWhen(new Date(2026, 11, 16, 9, 30).toISOString(), now, "en-AU")).toBeNull();
    expect(exactWhen(new Date(2026, 11, 15, 12, 1).toISOString(), now, "en-AU")).toBeNull();
  });

  it("is the weekday, date and time for the last week", () => {
    const shown = exactWhen(new Date(2026, 11, 13, 15, 15).toISOString(), now, "en-AU");
    expect(shown).toMatch(/Sun/);
    expect(shown).toMatch(/13 Dec/);
    expect(shown).toMatch(/3:15/);
  });

  it("is only the time once the list shows the date itself, with the year when it's another one", () => {
    const earlier = exactWhen(new Date(2026, 10, 2, 9, 5).toISOString(), now, "en-AU");
    expect(earlier).toMatch(/^9:05/);
    expect(earlier).not.toMatch(/Nov|2026/);
    expect(exactWhen(new Date(2025, 10, 2, 9, 5).toISOString(), now, "en-AU")).toMatch(/^2025, 9:05/);
  });

  it("says nothing for a date it can't read", () => {
    expect(exactWhen("not a date", now)).toBeNull();
  });
});

describe("whoOnCall", () => {
  const show = (n: string) => `shown ${n}`;
  it("uses the contact's name first", () => {
    expect(whoOnCall({ direction: "inbound", theirNumber: "+61412555019" }, "Mia Chen", show)).toBe("Mia Chen");
  });
  it("shows their number when they aren't a contact", () => {
    expect(whoOnCall({ direction: "inbound", theirNumber: "+61412555019" }, null, show)).toBe("shown +61412555019");
    expect(whoOnCall({ direction: "outbound", theirNumber: "+14375550100" }, "  ", show)).toBe("shown +14375550100");
  });
  it("shows the digits of a number that couldn't be read", () => {
    expect(whoOnCall({ direction: "inbound", theirNumberRaw: "20425924" }, null, show)).toBe("Unclear number: 20425924");
    expect(whoOnCall({ direction: "inbound", theirNumberRaw: "20425924" }, "Mia Chen", show)).toBe("Mia Chen");
  });
  it("says why there's no number", () => {
    expect(whoOnCall({ direction: "outbound", test: true }, null, show)).toBe("Test in the browser");
    expect(whoOnCall({ direction: "inbound" }, undefined, show)).toBe("Hidden number");
    expect(whoOnCall({ direction: "outbound" }, undefined, show)).toBe("Unknown number");
  });
});
