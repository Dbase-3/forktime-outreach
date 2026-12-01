import { describe, expect, it } from "vitest";
import { ANY_TIME, whyNotNow, afterAttempt, auHolidays, canCallAt, localTime, nextCallTime, reachOf, scheduleRound, startInstant, zonedInstant, type CallRules } from "../src/dialing";

const weekdays9to6 = { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18 };
const rulesFor = (e164: string, window = weekdays9to6, fallbackZone = "Australia/Sydney"): CallRules => {
  const reach = reachOf(e164);
  return { window, windowZones: reach.zones, reach, fallbackZone };
};

describe("where a number is", () => {
  it("reads one zone from a known area code or prefix, else the whole country", () => {
    expect(reachOf("+12125550123")).toEqual({ country: "US", zones: ["America/New_York"], exact: true });
    expect(reachOf("+14375633151")).toEqual({ country: "CA", zones: ["America/Toronto"], exact: true });
    expect(reachOf("+18085550123").zones).toEqual(["Pacific/Honolulu"]);
    expect(reachOf("+61291234567").zones).toEqual(["Australia/Sydney"]);
    expect(reachOf("+61891234567")).toMatchObject({ exact: false, zones: ["Australia/Adelaide", "Australia/Darwin", "Australia/Perth"] });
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

  it("with an unknown zone, calls only when it's fine everywhere in the country", () => {
    const mobile = rulesFor("+61412345678");
    // 9:00 in Perth = 12:00 in Sydney (summer): the first moment all five zones are inside 9 to 6.
    expect(nextCallTime(new Date("2026-12-01T00:00:00Z"), mobile)!.toISOString()).toBe("2026-12-01T01:00:00.000Z");
    expect(canCallAt(new Date("2026-12-01T00:45:00Z"), mobile)).toBe(false); // 8:45 in Perth
  });

  it("follows the law even when the campaign allows more", () => {
    const allWeek = { days: [0, 1, 2, 3, 4, 5, 6], startHour: 7, endHour: 23 };
    const sydney = rulesFor("+61291234567", allWeek);
    expect(canCallAt(new Date("2026-12-06T01:00:00Z"), sydney)).toBe(false); // Sunday noon in Sydney
    expect(canCallAt(new Date("2026-12-05T06:30:00Z"), sydney)).toBe(false); // Saturday 5:30 pm
    expect(canCallAt(new Date("2026-12-04T09:30:00Z"), sydney)).toBe(false); // Friday 8:30 pm
    expect(canCallAt(new Date("2026-12-24T22:30:00Z"), sydney)).toBe(false); // Christmas Day 9:30 am
    expect(canCallAt(new Date("2026-12-03T21:00:00Z"), sydney)).toBe(false); // Friday 8 am
    expect(canCallAt(new Date("2026-12-03T23:00:00Z"), sydney)).toBe(true); // Friday 10 am
    const ny = rulesFor("+12125550123", allWeek);
    expect(canCallAt(new Date("2026-12-06T12:30:00Z"), ny)).toBe(false); // 7:30 am Sunday in New York
    expect(canCallAt(new Date("2026-12-06T13:30:00Z"), ny)).toBe(true); // 8:30 am Sunday: allowed in the US
    expect(canCallAt(new Date("2026-12-07T02:30:00Z"), ny)).toBe(false); // 9:30 pm
  });

  it("knows Australia's national holidays, Easter included", () => {
    expect([...auHolidays(2027)]).toEqual(["2027-01-01", "2027-01-26", "2027-03-26", "2027-03-29", "2027-04-25", "2027-12-25", "2027-12-26"]);
  });

  it("reads the hours in the workspace's zone when the campaign says so; the law still uses the person's", () => {
    const reach = reachOf("+12125550123");
    const rules: CallRules = { window: weekdays9to6, windowZones: ["Australia/Sydney"], reach, fallbackZone: "Australia/Sydney" };
    // Tue 10:00 Sydney = Mon 18:00 New York: inside the campaign's hours and the law.
    expect(canCallAt(new Date("2026-11-30T23:00:00Z"), rules)).toBe(true);
    // Tue 17:00 Sydney = Tue 1 am New York: the campaign allows it, the law doesn't.
    expect(canCallAt(new Date("2026-12-01T06:00:00Z"), rules)).toBe(false);
  });

  it("finds the next time: later today, Monday after a weekend, or never", () => {
    const ny = rulesFor("+12125550123");
    expect(nextCallTime(new Date("2026-12-01T12:07:00Z"), ny)!.toISOString()).toBe("2026-12-01T14:00:00.000Z");
    expect(nextCallTime(new Date("2026-12-04T23:30:00Z"), ny)!.toISOString()).toBe("2026-12-07T14:00:00.000Z");
    const now = new Date("2026-12-01T15:00:00Z");
    expect(nextCallTime(now, ny)).toBe(now);
    expect(nextCallTime(now, rulesFor("+61291234567", { days: [0], startHour: 9, endHour: 18 }))).toBeNull(); // Sundays only, in Australia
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

describe("hours: the law where there is one, the campaign's own everywhere else", () => {
  const at3amKarachi = new Date("2026-11-30T22:00:00Z"); // 3 am in Pakistan, 5 pm in New York, 9 am in Sydney
  it("Pakistan has no calling-hours law: an every-hour campaign rings at 3 am, a 9-to-6 one waits", () => {
    expect(canCallAt(at3amKarachi, rulesFor("+923001234567", { days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 }))).toBe(true);
    expect(whyNotNow(at3amKarachi, rulesFor("+923001234567", { days: [0, 1, 2, 3, 4, 5, 6], startHour: 9, endHour: 18 }))).toBe("campaign_hours");
  });
  it("'any time' still keeps US and Australian legal hours, and says that's why", () => {
    const ny = rulesFor("+12125550123", ANY_TIME);
    expect(whyNotNow(new Date("2026-12-01T07:00:00Z"), ny)).toBe("legal_hours"); // 2 am New York
    expect(whyNotNow(new Date("2026-12-01T15:00:00Z"), ny)).toBeNull();
    expect(whyNotNow(new Date("2026-12-06T01:00:00Z"), rulesFor("+61291234567", ANY_TIME))).toBe("legal_hours"); // Sunday noon in Sydney
  });
});

import { callBackLabel, callBackTime, zoneOfNumber } from "../src/dialing";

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
    expect(zoneOfNumber("+923001234567", "UTC")).toBe("Asia/Karachi");
    expect(zoneOfNumber("+14155550100", "UTC")).toBe("America/Los_Angeles");
    expect(zoneOfNumber(null, "Asia/Karachi")).toBe("Asia/Karachi");
  });
  it("says the time in words", () => {
    expect(callBackLabel(new Date("2026-12-01T20:15:00Z"), "America/New_York")).toBe("Tue 1 Dec, 3:15 pm");
  });
});
