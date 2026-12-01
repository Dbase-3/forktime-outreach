import { describe, expect, it } from "vitest";
import { callBlock, calendarMonth, currencyOf, minutesLeft, minutesOf, money, subscribeBlock, type BillingInfo } from "../src/billing";

const base: BillingInfo = {
  required: true,
  exempt: false,
  status: "active",
  active: true,
  currency: "usd",
  periodStart: "2026-12-02T00:00:00.000Z",
  periodEnd: "2027-01-02T00:00:00.000Z",
  cancelAtPeriodEnd: false,
  usedSeconds: 0,
  includedSeconds: 250 * 60,
  numbers: { included: 1, extra: 0 },
  canManage: true,
};

describe("the Lisna plan", () => {
  it("charges in the workspace's dollars: AUD in Australia, CAD in Canada, USD elsewhere", () => {
    expect([currencyOf("AU"), currencyOf("CA"), currencyOf("US"), currencyOf("GB"), currencyOf(null)]).toEqual(["aud", "cad", "usd", "usd", "usd"]);
    expect(money(200, "aud")).toBe("$200 AUD");
  });

  it("counts minutes rounded up and never shows negative minutes left", () => {
    expect(minutesOf(61)).toBe(2);
    expect(minutesLeft({ usedSeconds: 249 * 60 + 30, includedSeconds: 250 * 60 })).toBe(0);
    expect(minutesLeft({ usedSeconds: 300 * 60, includedSeconds: 250 * 60 })).toBe(0);
    expect(minutesLeft({ usedSeconds: 60, includedSeconds: 250 * 60 })).toBe(249);
  });

  it("blocks nothing when billing isn't required (no Stripe here, or an exempt workspace)", () => {
    const free = { ...base, required: false, active: true, status: "none" as const, usedSeconds: 10_000 * 60 };
    expect(subscribeBlock(free)).toBeNull();
    expect(callBlock(free)).toBeNull();
  });

  it("asks to subscribe when there's no subscription, and to fix the card when a payment failed for good", () => {
    expect(callBlock({ ...base, status: "none", active: false })).toMatch(/need a Lisna subscription/);
    expect(callBlock({ ...base, status: "unpaid", active: false })).toMatch(/payment didn't go through/);
    expect(callBlock({ ...base, status: "canceled", active: false })).toMatch(/need a Lisna subscription/);
  });

  it("stops phone calls when the month's minutes are used up, saying when they come back", () => {
    expect(callBlock({ ...base, usedSeconds: 250 * 60 - 1 })).toBeNull();
    expect(callBlock({ ...base, usedSeconds: 250 * 60 })).toBe("This month's 250 minutes are used up. Calls start again on 2 January, when your subscription renews.");
    expect(subscribeBlock({ ...base, usedSeconds: 250 * 60 })).toBeNull(); // the rest of Lisna still works
  });

  it("uses the calendar month when there's no subscription period", () => {
    const m = calendarMonth(new Date("2026-12-31T23:00:00Z"));
    expect([m.start.toISOString(), m.end.toISOString()]).toEqual(["2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"]);
  });
});
