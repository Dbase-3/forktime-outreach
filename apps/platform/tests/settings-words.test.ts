import { describe, expect, it } from "vitest";
import { countryName, currencyName, endAfterStart, untilHours } from "../lib/settings-words";

describe("calling hours: Until is always after From", () => {
  it("offers only hours later than From", () => {
    expect(untilHours(9, 19)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(untilHours(23, 24)).toEqual([24]);
    expect(untilHours(0, 24)).toHaveLength(24);
  });
  it("keeps an end that was already saved before From, so the box shows what's set", () => {
    expect(untilHours(17, 9)).toEqual([9, 18, 19, 20, 21, 22, 23, 24]);
  });
  it("moves Until to an hour after From when From passes it", () => {
    expect(endAfterStart(9, 19)).toBe(19);
    expect(endAfterStart(19, 19)).toBe(20);
    expect(endAfterStart(21, 17)).toBe(22);
    expect(endAfterStart(23, 12)).toBe(24);
  });
});

describe("country and currency as names", () => {
  it("names them instead of showing codes", () => {
    expect(countryName("AU", "en")).toBe("Australia");
    expect(countryName("US", "en")).toBe("United States");
    expect(currencyName("aud", "en")).toBe("Australian dollars");
    expect(currencyName("usd", "en")).toBe("US dollars");
    expect(currencyName("cad", "en")).toBe("Canadian dollars");
  });
  it("falls back to the code when it can't be named", () => {
    expect(countryName("not a country", "en")).toBe("not a country");
    expect(currencyName("nope!", "en")).toBe("NOPE!");
  });
});
