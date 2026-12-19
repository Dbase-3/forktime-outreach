import { describe, expect, it } from "vitest";
import { afterAttempt, callBackLabel, callBackTime, canCallAt, localTime, nextCallTime, reachOf, realCallTime, scheduleRound, startInstant, startZone, wallClock, zoneOfNumber, zonedInstant, type CallRules } from "../src/dialing";

const weekdays9to6 = { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18 };
const rulesFor = (e164: string, window = weekdays9to6): CallRules => ({ window, zone: zoneOfNumber(e164, "Australia/Sydney") });

describe("where a number is", () => {
  it("reads one zone from a known area code or prefix, else the whole country", () => {
    expect(reachOf("+12125550123")).toEqual({ country: "US", zones: ["America/New_York"], exact: true });
    expect(reachOf("+14375633151")).toEqual({ country: "CA", zones: ["America/Toronto"], exact: true });
    expect(reachOf("+18085550123").zones).toEqual(["Pacific/Honolulu"]);
    expect(reachOf("+61291234567").zones).toEqual(["Australia/Sydney"]);
    // 08 is three zones, told apart by the next two digits (2026-12-18): Perth, Adelaide, Darwin, Broken Hill.
    expect(reachOf("+61891234567")).toMatchObject({ exact: true, zones: ["Australia/Perth"] });
    expect(reachOf("+61882001234").zones).toEqual(["Australia/Adelaide"]);
    expect(reachOf("+61889811234").zones).toEqual(["Australia/Darwin"]);
    expect(reachOf("+61879221234").zones).toEqual(["Australia/Darwin"]);
    expect(reachOf("+61880871234").zones).toEqual(["Australia/Broken_Hill"]);
    // Tweed Heads' exchange serves both sides of the NSW–Queensland border: can't tell.
    expect(reachOf("+61755361234")).toMatchObject({ exact: false, zones: ["Australia/Brisbane", "Australia/Sydney"] });
    expect(reachOf("+61755381234").zones).toEqual(["Australia/Brisbane"]);
    expect(reachOf("+61412345678")).toMatchObject({ country: "AU", exact: false });
    expect(reachOf("+61412345678").zones).toHaveLength(5);
    expect(reachOf("+923001234567")).toEqual({ country: "PK", zones: ["Asia/Karachi"], exact: true });
    expect(reachOf(null)).toEqual({ country: null, zones: [], exact: false });
  });
});

describe("local time", () => {
  it("turns a wall-clock time in a zone into the instant, across daylight saving", () => {
    expect(zonedInstant("2026-12-01T09:00", "Australia/Sydney")!.toISOString()).toBe("2026-11-30T22:00:00.000Z"); // AEDT +11
    expect(zonedInstant("2026-07-01T09:00", "Australia/Sydney")!.toISOString()).toBe("2026-06-30T23:00:00.000Z"); // AEST +10
    expect(zonedInstant("2026-03-08T12:00", "America/New_York")!.toISOString()).toBe("2026-03-08T16:00:00.000Z"); // the day clocks go forward
    expect(localTime(new Date("2026-11-30T22:00:00Z"), "Australia/Sydney")).toMatchObject({ date: "2026-12-01", weekday: 2, minutes: 540 });
  });
  it("reads a start time with its zone as is, and an older one without a zone in the workspace's", () => {
    expect(startInstant("2026-12-01T09:00:00.000Z", "Australia/Sydney")!.toISOString()).toBe("2026-12-01T09:00:00.000Z");
    expect(startInstant("2026-12-01T09:00", "Australia/Sydney")!.toISOString()).toBe("2026-11-30T22:00:00.000Z");
    expect(startInstant(null, "UTC")).toBeNull();
  });
});

describe("when a person may be rung", () => {
  it("keeps to the campaign's hours in their zone", () => {
    const ny = rulesFor("+12125550123");
    expect(canCallAt(new Date("2026-12-01T14:30:00Z"), ny)).toBe(true); // Tue 9:30 New York
    expect(canCallAt(new Date("2026-12-01T13:30:00Z"), ny)).toBe(false); // 8:30
    expect(canCallAt(new Date("2026-12-01T23:00:00Z"), ny)).toBe(false); // 6 pm, the end is not included
    expect(canCallAt(new Date("2026-12-05T15:00:00Z"), ny)).toBe(false); // Saturday
  });

  it("uses the workspace zone when a number has no single known zone", () => {
    const mobile = rulesFor("+61412345678", { days: [0], startHour: 9, endHour: 10 });
    expect(nextCallTime(new Date("2026-12-05T21:45:00Z"), mobile)?.toISOString()).toBe("2026-12-05T22:00:00.000Z"); // Sunday 9 am Sydney
    expect(canCallAt(new Date("2026-12-05T22:15:00Z"), mobile)).toBe(true);
  });

  it("allows hours and holidays selected by the campaign", () => {
    const allWeek = { days: [0, 1, 2, 3, 4, 5, 6], startHour: 7, endHour: 23 };
    const sydney = rulesFor("+61291234567", allWeek);
    expect(canCallAt(new Date("2026-12-06T01:00:00Z"), sydney)).toBe(true); // Sunday noon in Sydney
    expect(canCallAt(new Date("2026-12-24T22:30:00Z"), sydney)).toBe(true); // Christmas Day 9:30 am
    expect(canCallAt(new Date("2026-12-06T12:30:00Z"), rulesFor("+12125550123", allWeek))).toBe(true); // 7:30 am Sunday in New York
    expect(canCallAt(new Date("2026-12-07T02:30:00Z"), rulesFor("+14375633151", allWeek))).toBe(true); // 9:30 pm Sunday in Toronto
  });

  it("reads the hours in the selected zone", () => {
    const rules: CallRules = { window: weekdays9to6, zone: "Australia/Sydney" };
    expect(canCallAt(new Date("2026-11-30T23:00:00Z"), rules)).toBe(true);
    expect(canCallAt(new Date("2026-12-01T06:00:00Z"), rules)).toBe(true); // Tue 5 pm in Sydney
    expect(canCallAt(new Date("2026-12-01T07:00:00Z"), rules)).toBe(false); // Tue 6 pm in Sydney
  });

  it("finds the next time: later today, Monday after a weekend, or never", () => {
    const ny = rulesFor("+12125550123");
    expect(nextCallTime(new Date("2026-12-01T12:07:00Z"), ny)!.toISOString()).toBe("2026-12-01T14:00:00.000Z");
    expect(nextCallTime(new Date("2026-12-04T23:30:00Z"), ny)!.toISOString()).toBe("2026-12-07T14:00:00.000Z");
    const now = new Date("2026-12-01T15:00:00Z");
    expect(nextCallTime(now, ny)).toBe(now);
    expect(nextCallTime(now, rulesFor("+61291234567", { days: [], startHour: 9, endHour: 18 }))).toBeNull();
  });
});

describe("after a try", () => {
  const base = { outcome: "", attempts: 3, retryHours: 4, now: new Date("2026-12-01T00:00:00Z") };
  it("tries again later when nobody was reached and tries are left; otherwise it's done", () => {
    expect(afterAttempt({ ...base, endReason: "no_answer", attempt: 1 })).toEqual({ state: "waiting", nextAttemptAt: new Date("2026-12-01T04:00:00Z") });
    expect(afterAttempt({ ...base, endReason: "busy", attempt: 3 })).toEqual({ state: "done", result: "busy" });
    expect(afterAttempt({ ...base, endReason: "caller_hung_up", outcome: "booked", attempt: 1 })).toEqual({ state: "done", result: "booked" });
  });
});

describe("schedule rounds", () => {
  it("names the day, week (from Monday) or month, and when its calls start", () => {
    const now = new Date("2026-12-03T05:00:00Z"); // Thu 4 pm Sydney
    expect(scheduleRound("day", "10:00", now, "Australia/Sydney")).toEqual({ key: "2026-12-03", startsAt: new Date("2026-12-02T23:00:00Z") });
    expect(scheduleRound("week", "10:00", now, "Australia/Sydney").key).toBe("2026-11-30");
    expect(scheduleRound("month", "10:00", now, "Australia/Sydney")).toEqual({ key: "2026-12", startsAt: new Date("2026-11-30T23:00:00Z") });
  });
});

describe("call-backs (owner 2026-12-01)", () => {
  const now = new Date("2026-12-01T01:00:00Z"); // 8 pm Mon 30 Nov in New York
  it("'in an hour' is an hour from now", () => {
    expect(callBackTime({ inMinutes: 60 }, "America/New_York", now)?.toISOString()).toBe("2026-12-01T02:00:00.000Z");
  });
  it("a clock time is read in their zone", () => {
    expect(callBackTime({ at: "2026-12-01 10:30" }, "America/New_York", now)?.toISOString()).toBe("2026-12-01T15:30:00.000Z");
    expect(callBackTime({ at: "2026-12-02T09:05" }, "Australia/Sydney", now)?.toISOString()).toBe("2026-12-01T22:05:00.000Z");
  });
  it("too soon moves to five minutes; past or far off gives no time", () => {
    expect(callBackTime({ inMinutes: 1 }, "UTC", now)?.toISOString()).toBe("2026-12-01T01:05:00.000Z");
    expect(callBackTime({ at: "2026-11-30 09:00" }, "America/New_York", now)).toBeNull();
    expect(callBackTime({ inMinutes: 60 * 24 * 40 }, "UTC", now)).toBeNull();
    expect(callBackTime({ at: "tomorrow" }, "UTC", now)).toBeNull();
    expect(callBackTime(null, "UTC", now)).toBeNull();
  });
  it("the zone comes from their number when it has one", () => {
    expect(zoneOfNumber("+12125550147", "Asia/Karachi")).toBe("America/New_York");
    // Codes the table missed before (review 2026-12-02): Oklahoma City, Wichita, Omaha, Indianapolis, Louisville, Grand Rapids.
    expect(["+14055550100", "+13165550100", "+14025550100"].map((n) => zoneOfNumber(n, "Asia/Karachi"))).toEqual(["America/Chicago", "America/Chicago", "America/Chicago"]);
    expect(["+13175550100", "+15025550100", "+16165550100"].map((n) => zoneOfNumber(n, "Asia/Karachi"))).toEqual(["America/New_York", "America/New_York", "America/New_York"]);
    expect(zoneOfNumber("+923001234567", "UTC")).toBe("Asia/Karachi");
    expect(zoneOfNumber("+14155550100", "UTC")).toBe("America/Los_Angeles");
    expect(zoneOfNumber(null, "Asia/Karachi")).toBe("Asia/Karachi");
  });
  it("says the time in words", () => {
    expect(callBackLabel(new Date("2026-12-01T20:15:00Z"), "America/New_York")).toBe("Tue 1 Dec, 3:15 pm");
  });
});

describe("whose time a campaign calls on (owner 2026-12-18: each person's own, or one time zone)", () => {
  it("each person's own: their number, else their contact, else the campaign's fallback, else the workspace's", async () => {
    const { campaignZone } = await import("../src/dialing");
    expect(campaignZone({ contactTimezone: true }, { phoneE164: "+61892000000" }, "Asia/Karachi")).toBe("Australia/Perth");
    expect(campaignZone({ contactTimezone: true }, { phoneE164: "+61412345678", timezone: "Australia/Sydney" }, "Asia/Karachi")).toBe("Australia/Sydney");
    // Walletly: Australian mobiles with nothing on the contact fall back to the campaign's Brisbane, not Karachi.
    expect(campaignZone({ contactTimezone: true, unknownZone: "Australia/Brisbane" }, { phoneE164: "+61412345678" }, "Asia/Karachi")).toBe("Australia/Brisbane");
    expect(campaignZone({}, { phoneE164: "+61412345678" }, "Asia/Karachi")).toBe("Asia/Karachi");
    expect(campaignZone({ unknownZone: "skip" }, { phoneE164: "+61412345678" }, "Asia/Karachi")).toBeNull();
  });
  it("one time zone: everyone on it, whatever their number says", async () => {
    const { campaignZone } = await import("../src/dialing");
    expect(campaignZone({ contactTimezone: false, unknownZone: "America/Chicago" }, { phoneE164: "+61892000000" }, "Asia/Karachi")).toBe("America/Chicago");
    expect(campaignZone({ contactTimezone: false }, { phoneE164: "+61892000000" }, "Asia/Karachi")).toBe("Asia/Karachi");
    expect(campaignZone({ contactTimezone: false, unknownZone: "skip" }, {}, "Asia/Karachi")).toBe("Asia/Karachi");
  });
});

describe("a campaign's start time and when people are really rung (2026-12-21)", () => {
  it("types and shows the start time in the campaign's zone", () => {
    expect(startZone({ unknownZone: "Australia/Brisbane" }, "Asia/Karachi")).toBe("Australia/Brisbane");
    expect(startZone({ unknownZone: "skip" }, "Asia/Karachi")).toBe("Asia/Karachi");
    expect(startZone({}, "Asia/Karachi")).toBe("Asia/Karachi");
    const at = zonedInstant("2026-12-21T10:00", "Australia/Brisbane")!;
    expect(at.toISOString()).toBe("2026-12-21T00:00:00.000Z");
    expect(wallClock(at, "Australia/Brisbane")).toBe("2026-12-21T10:00");
    expect(wallClock(at, "Australia/Sydney")).toBe("2026-12-21T11:00"); // summer time
  });

  it("moves a start past the day's hours to the next day and hour that fit, in their zone", () => {
    const window = { days: [1], startHour: 10, endHour: 13 };
    const now = new Date("2026-12-19T00:00:00Z");
    // 10 am Monday in Karachi = 4 pm in Sydney: the next Monday, 10 am Sydney.
    const at = zonedInstant("2026-12-21T10:00", "Asia/Karachi")!;
    expect(wallClock(realCallTime({ at, now, anyTime: false, window, zone: "Australia/Sydney" })!, "Australia/Sydney")).toBe("2026-12-28T10:00");
    // Midnight Monday in Brisbane: 10 am that Monday, wherever they are.
    const early = zonedInstant("2026-12-21T00:00", "Australia/Brisbane")!;
    expect(wallClock(realCallTime({ at: early, now, anyTime: false, window, zone: "Australia/Sydney" })!, "Australia/Sydney")).toBe("2026-12-21T10:00");
    expect(wallClock(realCallTime({ at: early, now, anyTime: false, window, zone: "Australia/Perth" })!, "Australia/Perth")).toBe("2026-12-21T10:00");
    // Call any time or Call now: the due time itself; already due: now.
    expect(realCallTime({ at, now, anyTime: true, window, zone: "Australia/Sydney" })).toEqual(at);
    expect(realCallTime({ at, now, anyTime: false, callNow: true, window, zone: "Australia/Sydney" })).toEqual(at);
    expect(realCallTime({ at: new Date("2026-12-01T00:00:00Z"), now, anyTime: true, window, zone: "Australia/Sydney" })).toEqual(now);
    expect(realCallTime({ at, now, anyTime: false, window: { days: [], startHour: 10, endHour: 13 }, zone: "Australia/Sydney" })).toBeNull();
  });
});
