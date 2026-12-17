import { describe, expect, it } from "vitest";
import { readTimezone } from "../src/timezones";
import { contactZone, DEFAULT_UNKNOWN_ZONE, SKIP_UNKNOWN_ZONE } from "../src/dialing";
import { analyzeCsv, planImport } from "../src/contacts-table";
import { defaultCampaign } from "../src/campaign";

describe("reading a time zone (owner 2026-12-04: contacts all over the world)", () => {
  it("takes zone names in any case and spelling, in their current form", () => {
    expect(readTimezone("Australia/Sydney")).toBe("Australia/Sydney");
    expect(readTimezone(" australia/sydney ")).toBe("Australia/Sydney");
    expect(readTimezone("America/New York")).toBe("America/New_York");
    // Old names seen in a real import (Walletly's export), read as today's zone.
    expect(readTimezone("Australia/South")).toBe("Australia/Adelaide");
    expect(readTimezone("Canada/Pacific")).toBe("America/Vancouver");
    expect(readTimezone("Antarctica/South_Pole")).toBe("Pacific/Auckland");
    expect(readTimezone("Europe/San_Marino")).toBe("Europe/San_Marino");
  });
  it("takes whole-hour UTC offsets as fixed zones, and UTC itself", () => {
    expect(readTimezone("GMT+10")).toBe("Etc/GMT-10");
    expect(readTimezone("UTC-5")).toBe("Etc/GMT+5");
    expect(readTimezone("+03:00")).toBe("Etc/GMT-3");
    expect(readTimezone("UTC")).toBe("UTC");
    expect(readTimezone("GMT+0")).toBe("UTC");
  });
  it("never guesses: abbreviations shared by several places, half-hour offsets and nonsense are not read", () => {
    for (const x of ["EST", "CST", "IST", "GMT+5:30", "Sydney", "Mars/Olympus", "", null, undefined]) expect(readTimezone(x as string)).toBeNull();
  });
});

describe("a person's clock: their time zone, else their number, else the campaign's choice", () => {
  it("the number wins over a time zone set on them (owner 2026-12-18); that only fills in for numbers with no place", () => {
    expect(contactZone({ timezone: "Australia/Sydney", phoneE164: "+14165550123" }, DEFAULT_UNKNOWN_ZONE)).toEqual({ zone: "America/Toronto", from: "number" });
    expect(contactZone({ timezone: "Australia/Perth", phoneE164: "+61412345678" }, DEFAULT_UNKNOWN_ZONE)).toEqual({ zone: "Australia/Perth", from: "contact" });
  });
  it("the number when it pins one zone", () => {
    expect(contactZone({ timezone: null, phoneE164: "+14165550123" }, DEFAULT_UNKNOWN_ZONE)).toEqual({ zone: "America/Toronto", from: "number" });
    expect(contactZone({ phoneE164: "+4532123456" }, DEFAULT_UNKNOWN_ZONE)).toEqual({ zone: "Europe/Copenhagen", from: "number" });
  });
  it("an Australian mobile (no state) with no time zone: the campaign's zone, or skipped", () => {
    expect(contactZone({ phoneE164: "+61412345678" }, DEFAULT_UNKNOWN_ZONE)).toEqual({ zone: "America/Chicago", from: "fallback" });
    expect(contactZone({ phoneE164: "+61412345678" }, SKIP_UNKNOWN_ZONE)).toEqual({ zone: null, from: null });
  });
  it("a time zone it can't read counts as none", () => {
    expect(contactZone({ timezone: "EST", phoneE164: "+61412345678" }, "Australia/Sydney")).toEqual({ zone: "Australia/Sydney", from: "fallback" });
  });
  it("a new campaign leaves it unset: people it can't place are called on the workspace's hours until it's chosen", () => {
    expect(defaultCampaign("a1").unknownZone).toBeUndefined();
  });
});

describe("importing a time zone column", () => {
  it("isn't picked by itself (owner 2026-12-18); picked, it reads time zones and places, and one it can't read is reported", () => {
    const csv = "Name,Phone,Timezone\nAnn,+61412345678,Australia/South\nBo,+61412345679,EST\nCy,+61412345670,\nDi,+61412345671,Perth WA\n";
    const { columns, rows } = analyzeCsv(csv, []);
    expect(columns.find((c) => c.name === "Timezone")?.target).toBe("field:timezone");
    const picked = columns.map((c) => (c.name === "Timezone" ? { ...c, target: "timezone" as const } : c));
    const plan = planImport(picked, rows, "List", [], "s1");
    expect(plan.contacts.map((c) => c.timezone ?? null)).toEqual(["Australia/Adelaide", null, null, "Australia/Perth"]);
    expect(plan.contacts[0].fields.timezone).toBeUndefined(); // the built-in, not a custom field
    expect(plan.problems).toEqual([{ row: 1, reason: "bad_timezone", column: "Timezone", value: "EST" }]);
  });
});
