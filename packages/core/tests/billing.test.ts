import { describe, expect, it } from "vitest";
import { FREE_PLAN, MINUTE_PACKS, PLAN, PLANS, autoRechargeDue, overflowSeconds, packOf, packPerMinute, callBlock, planOf, calendarMonth, currencyOf, currentPeriod, freeLimitBlock, freeTestSecondsLeft, goLiveBlock, stageOf, minutesAlertDue, minutesLeft, minutesOf, minutesState, money, subscribeBlock, type BillingInfo } from "../src/billing";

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

describe("the Minti plan", () => {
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
    expect(callBlock({ ...base, status: "none", active: false })).toMatch(/need a Minti subscription/);
    expect(callBlock({ ...base, status: "unpaid", active: false })).toMatch(/payment didn't go through/);
    expect(callBlock({ ...base, status: "canceled", active: false })).toMatch(/need a Minti subscription/);
  });

  it("stops phone calls when the month's minutes are used up, saying when they come back", () => {
    expect(callBlock({ ...base, usedSeconds: 250 * 60 - 1 })).toBeNull();
    expect(callBlock({ ...base, usedSeconds: 250 * 60 })).toBe("This month's 250 minutes are used up. Buy more minutes in Settings → Plan and usage, or calls start again on 2 January, when your subscription renews.");
    expect(subscribeBlock({ ...base, usedSeconds: 250 * 60 })).toBeNull(); // the rest of Minti still works
  });

  it("emails about minutes once at 80% used and once when used up, each period (owner 2026-12-02)", () => {
    const at = (min: number) => ({ ...base, usedSeconds: min * 60 });
    expect(minutesAlertDue(at(199), null)).toBeNull();
    expect(minutesAlertDue(at(200), null)).toBe("low");
    expect(minutesAlertDue(at(250), null)).toBe("out"); // a long call went past both: only the used-up one
    const sentLow = { periodStart: base.periodStart, level: "low" as const };
    expect(minutesAlertDue(at(230), sentLow)).toBeNull();
    expect(minutesAlertDue(at(250), sentLow)).toBe("out");
    expect(minutesAlertDue(at(260), { periodStart: base.periodStart, level: "out" })).toBeNull();
    // A new period starts afresh; nothing for workspaces that don't pay or aren't active.
    expect(minutesAlertDue(at(210), { periodStart: "2026-11-02T00:00:00.000Z", level: "out" })).toBe("low");
    expect(minutesAlertDue({ ...at(260), required: false }, null)).toBeNull();
    expect(minutesAlertDue({ ...at(260), active: false }, null)).toBeNull();
  });

  it("moves a period Stripe hasn't renewed for us yet on by whole months (review 2026-12-02)", () => {
    const start = new Date("2026-11-15T10:00:00Z");
    const end = new Date("2026-12-15T10:00:00Z");
    expect(currentPeriod(start, end, new Date("2026-12-01T00:00:00Z"))).toEqual({ start, end });
    const late = currentPeriod(start, end, new Date("2026-12-20T00:00:00Z"));
    expect([late.start.toISOString(), late.end.toISOString()]).toEqual(["2026-12-15T10:00:00.000Z", "2027-01-15T10:00:00.000Z"]);
    const jan31 = currentPeriod(new Date("2027-01-31T00:00:00Z"), new Date("2027-02-28T00:00:00Z"), new Date("2027-03-05T00:00:00Z"));
    expect([jan31.start.toISOString(), jan31.end.toISOString()]).toEqual(["2027-02-28T00:00:00.000Z", "2027-03-31T00:00:00.000Z"]);
  });

  it("the free plan: build and test up to an allowance, never live (owner 2026-12-03)", () => {
    const free = { ...base, status: "none" as const, active: false, stage: "free" as const, free: { agents: 0, testSecondsUsed: 0, aiUsed: 0 } };
    expect(goLiveBlock(free)).toMatch(/Going live needs the Minti plan/);
    expect(goLiveBlock({ ...free, stage: "ended", status: "canceled" })).toMatch(/plan has ended/);
    expect(goLiveBlock({ ...free, stage: "ended", status: "unpaid" })).toMatch(/payment didn't go through/);
    expect(goLiveBlock({ ...base, stage: "active" })).toBeNull();
    expect(goLiveBlock({ ...base, required: false, stage: "unlimited" })).toBeNull();
    expect(freeLimitBlock(free, "agent")).toBeNull();
    expect(freeLimitBlock({ ...free, free: { ...free.free, agents: 1 } }, "agent")).toMatch(/1 agent/);
    expect(freeLimitBlock({ ...free, free: { ...free.free, testSecondsUsed: 30 * 60 } }, "test_call")).toMatch(/30 minutes/);
    expect(freeLimitBlock({ ...free, free: { ...free.free, aiUsed: 25 } }, "ai")).toMatch(/25 AI builds/);
    expect(freeLimitBlock({ ...base, stage: "active", free: { agents: 9, testSecondsUsed: 1e6, aiUsed: 99 } }, "agent")).toBeNull();
    expect(freeTestSecondsLeft({ ...free, free: { ...free.free, testSecondsUsed: 25 * 60 } })).toBe(300);
    expect(freeTestSecondsLeft({ ...base, stage: "active" })).toBeNull();
    // Older answers without `stage`: read from required/active.
    expect(stageOf({ required: true, active: false })).toBe("free");
  });

  it("uses the calendar month when there's no subscription period", () => {
    const m = calendarMonth(new Date("2026-12-31T23:00:00Z"));
    expect([m.start.toISOString(), m.end.toISOString()]).toEqual(["2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"]);
  });
});

import { allCountries, canCall, extraNumbers, nextNumberIs } from "../src/numbers";
import { agentProblem } from "../src/campaign";
import { TEMPLATES, flowFromTemplate } from "../src/templates";

describe("real numbers (owner 2026-12-02)", () => {
  it("includes one number, charges the rest, and only real or shared numbers can call", () => {
    expect([nextNumberIs(0), nextNumberIs(1), nextNumberIs(4)]).toEqual(["included", "extra", "extra"]);
    expect([extraNumbers(0), extraNumbers(1), extraNumbers(3)]).toEqual([0, 0, 2]);
    expect([canCall({ shared: true }), canCall({ real: true }), canCall({})]).toEqual([true, true, false]);
  });

  it("lets a campaign run on the agent's own bought number", () => {
    const outbound = TEMPLATES.find((t) => flowFromTemplate(t).direction !== "inbound")!;
    const agent = { ...flowFromTemplate(outbound), status: "live" as const, numberId: "n1" };
    expect(agentProblem(agent, [], "The agent", [{ id: "n1", real: true }]) ?? "").not.toMatch(/sample number/);
    expect(agentProblem(agent, [], "The agent", [{ id: "n1" }])).toMatch(/sample number/);
  });

  it("lists every country by name for the search", () => {
    const all = allCountries();
    expect(all.length).toBeGreaterThan(200);
    expect(all.find((c) => c.code === "AU")?.label).toBe("Australia");
  });
});

describe("minutesState", () => {
  const at = (usedMin: number) => minutesState({ usedSeconds: usedMin * 60, includedSeconds: 250 * 60 });
  it("plenty above a quarter left, low at a quarter or less, out under a minute", () => {
    expect(at(0)).toBe("plenty");
    expect(at(187)).toBe("plenty"); // 63 left
    expect(at(188)).toBe("low"); // 62 left, under a quarter
    expect(at(249)).toBe("low"); // 1 left
    expect(at(249.5)).toBe("out"); // 30 s left: no whole minute
    expect(at(300)).toBe("out");
  });
});

describe("every plan's limits in one place (owner 2026-12-11)", () => {
  it("free and ended workspaces get the free plan, paying and uncharged ones the Minti plan", () => {
    expect(planOf({ required: true, active: false, stage: "free" }).id).toBe("free");
    expect(planOf({ required: true, active: false, stage: "ended" }).id).toBe("free");
    expect(planOf({ required: true, active: true }).id).toBe("minti");
    expect(planOf({ required: false, active: true }).id).toBe("minti");
  });

  it("the old names read the same table", () => {
    expect(PLAN).toBe(PLANS.minti);
    expect(FREE_PLAN).toEqual({ agents: PLANS.free.agents, testMinutes: PLANS.free.testMinutes, aiUses: PLANS.free.aiUses });
    expect(PLANS.free.goLive).toBe(false);
    expect(PLANS.minti.goLive).toBe(true);
  });

  it("the minutes-used-up message says the period's own minutes", () => {
    const b = { required: true, active: true, status: "active", stage: "active", usedSeconds: 400 * 60, includedSeconds: 400 * 60, cancelAtPeriodEnd: false, periodEnd: "2027-01-02T00:00:00Z" } as unknown as Parameters<typeof callBlock>[0];
    expect(callBlock(b)).toMatch(/^This month's 400 minutes are used up/);
  });
});

describe("minute packs (owner 2026-12-11)", () => {
  const plan = { required: true, active: true, status: "active", stage: "active", usedSeconds: 0, includedSeconds: 250 * 60, cancelAtPeriodEnd: false, periodStart: "2026-12-02T00:00:00Z", periodEnd: "2027-01-02T00:00:00Z" } as unknown as BillingInfo;

  it("sells three packs, cheaper per minute as they grow, starting at Dialora's $0.15", () => {
    expect(MINUTE_PACKS.map((p) => [p.price, p.minutes])).toEqual([[20, 140], [50, 360], [100, 770]]);
    const per = MINUTE_PACKS.map(packPerMinute);
    expect(per[0]).toBeLessThanOrEqual(0.15);
    expect([...per].sort((a, b) => b - a)).toEqual(per);
    expect(packOf("p50")?.minutes).toBe(360);
    expect(packOf("nope")).toBeNull();
  });

  it("bought minutes are used after the plan's and keep calls going", () => {
    const out = { ...plan, usedSeconds: 250 * 60 };
    expect(callBlock(out)).toMatch(/used up/);
    expect(callBlock({ ...out, topupSeconds: 140 * 60 })).toBeNull();
    expect(minutesLeft({ ...plan, usedSeconds: 100 * 60, topupSeconds: 140 * 60 })).toBe(290);
    expect(minutesLeft({ ...plan, usedSeconds: 300 * 60, topupSeconds: 90 * 60 })).toBe(90); // the overflow was already taken off the balance
    expect(minutesState({ ...out, topupSeconds: 140 * 60 })).toBe("plenty");
    expect(minutesAlertDue({ ...out, topupSeconds: 140 * 60 }, null)).toBeNull();
    expect(overflowSeconds(260 * 60, 250 * 60)).toBe(600);
    expect(overflowSeconds(100, 250 * 60)).toBe(0);
  });

  it("auto top-up is due only when it's on and fewer than 25 minutes are left", () => {
    expect(autoRechargeDue({ ...plan, usedSeconds: 240 * 60, autoRecharge: "p20" })).toBe(true);
    expect(autoRechargeDue({ ...plan, usedSeconds: 240 * 60, autoRecharge: null })).toBe(false);
    expect(autoRechargeDue({ ...plan, usedSeconds: 240 * 60, topupSeconds: 30 * 60, autoRecharge: "p20" })).toBe(false);
    expect(autoRechargeDue({ ...plan, usedSeconds: 240 * 60, autoRecharge: "p20", active: false })).toBe(false);
  });
});

import { CUSTOM_TOPUP_MAX, CUSTOM_TOPUP_MIN, customTopup, topupOf } from "../src/billing";

describe("another top-up amount (owner 2026-12-11)", () => {
  it("prices whole dollars at the biggest pack reached, never cheaper than the packs", () => {
    expect(customTopup(35)).toEqual({ id: "c35", price: 35, minutes: 245 });
    expect(customTopup(10)).toEqual({ id: "c10", price: 10, minutes: 70 });
    expect(customTopup(150)).toEqual({ id: "c150", price: 150, minutes: 1155 });
    expect(customTopup(100)!.minutes).toBe(770);
    for (let d = CUSTOM_TOPUP_MIN; d <= CUSTOM_TOPUP_MAX; d += 7) {
      const c = customTopup(d)!;
      expect(c.price / c.minutes).toBeGreaterThanOrEqual(100 / 770 - 1e-9);
    }
  });
  it("refuses amounts outside the range or not whole", () => {
    for (const d of [0, 9, 1001, 12.5, NaN, -20]) expect(customTopup(d)).toBeNull();
  });
  it("reads packs and other amounts from their ids, and nothing else", () => {
    expect(topupOf("p50")?.minutes).toBe(360);
    expect(topupOf("c35")?.minutes).toBe(245);
    for (const id of ["c5", "c2000", "x35", "c35.5", "", null, undefined]) expect(topupOf(id)).toBeNull();
    expect(packOf("c35")).toBeNull();
  });
});
