import { describe, expect, it } from "vitest";
import { riskyDestination } from "../src/phone-risk";

describe("numbers Lisna won't dial (review 2026-12-02: toll fraud)", () => {
  it("refuses premium-rate and international network numbers, calls ordinary ones", () => {
    expect(riskyDestination("+19005550100")).toMatch(/premium-rate/);
    expect(riskyDestination("+448712345678")).toMatch(/premium-rate/);
    expect(riskyDestination("+882123456789")).toMatch(/satellite/);
    expect(riskyDestination("+61412345678")).toBeNull();
    expect(riskyDestination("+12125550100")).toBeNull();
    expect(riskyDestination("+923001234567")).toBeNull();
  });
});
