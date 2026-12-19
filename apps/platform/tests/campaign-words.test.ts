import { describe, expect, it } from "vitest";
import { concernsAgent, paceSummary, scheduledStart, startAtWords, startWords } from "../lib/campaign-words";

const base = { agentName: "Ava", mode: "once" as const, count: 248, from: "the Minti line (+1 437 563 3151)", anyTime: false, days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18 };

describe("what Start will do, in a sentence", () => {
  it("call any time: says so and never names days or hours", () => {
    const words = startWords({ ...base, anyTime: true });
    expect(words).toContain("at any time, any day");
    expect(words).not.toMatch(/weekdays|9 am|6 pm|time zone/);
  });
  it("set hours: names the days and the hours", () => {
    expect(startWords(base)).toBe("Ava will ring 248 people from the Minti line (+1 437 563 3151), only on weekdays, 9 am to 6 pm in each person's time zone. These are real calls. You can pause any time.");
    expect(startWords({ ...base, days: [1, 3, 5], endHour: 24 })).toContain("only on Mon, Wed, Fri, 9 am to midnight in each person's time zone.");
    expect(startWords({ ...base, days: [0, 1, 2, 3, 4, 5, 6] })).toContain(", every day, 9 am to 6 pm in each person's time zone.");
    // One time zone for everyone (owner 2026-12-18).
    expect(startWords({ ...base, oneZone: "Brisbane" })).toContain("only on weekdays, 9 am to 6 pm on Brisbane time for everyone.");
  });
  it("once: counts the people, one person or many", () => {
    expect(startWords({ ...base, count: 1 })).toContain("will ring 1 person from");
    expect(startWords({ ...base, count: 2 })).toContain("will ring 2 people from");
  });
  it("keep calling: no count, people are rung as they become due", () => {
    const words = startWords({ ...base, mode: "always" });
    expect(words).toContain("Ava will ring people as they become due, from the Minti line");
    expect(words).not.toContain("248");
  });
  it("a set start time is named, on a campaign that calls everyone once", () => {
    const startAt = new Date(2026, 11, 22, 9, 30).toISOString();
    expect(startWords({ ...base, startAt })).toContain(`, starting ${startAtWords(startAt)}, only on weekdays`);
    expect(startWords({ ...base, mode: "always", startAt })).not.toContain("starting");
    // Said in the zone the start box uses, and named (2026-12-21: 10 am typed in Pakistan was 4 pm in Sydney).
    expect(startAtWords("2026-12-21T00:00:00.000Z", "en-GB", "Australia/Brisbane")).toBe("Mon 21 Dec, 10:00 Brisbane time");
    expect(startWords({ ...base, startAt: "2026-12-21T00:00:00.000Z", startZone: "Australia/Brisbane" })).toContain("Brisbane time");
    const said = startAtWords(startAt, "en-GB");
    for (const part of ["Tue", "22", "Dec", "9:30"]) expect(said).toContain(part);
  });
  it("an agent with no name is still a sentence", () => {
    expect(startWords({ ...base, agentName: " " })).toMatch(/^The agent will ring/);
  });
});

describe("a start that waits for its set time", () => {
  const now = new Date("2026-12-16T00:00:00Z");
  it("is a draft that calls everyone once, with a time still ahead", () => {
    expect(scheduledStart({ status: "draft", mode: "once", startAt: "2026-12-17T00:00:00Z" }, now)).toBe("2026-12-17T00:00:00Z");
  });
  it("isn't one when the time has passed, there's none, it keeps calling, or it has already started", () => {
    expect(scheduledStart({ status: "draft", mode: "once", startAt: "2026-12-15T00:00:00Z" }, now)).toBeNull();
    expect(scheduledStart({ status: "draft", mode: "once", startAt: null }, now)).toBeNull();
    expect(scheduledStart({ status: "draft", mode: "always", startAt: "2026-12-17T00:00:00Z" }, now)).toBeNull();
    expect(scheduledStart({ status: "paused", mode: "once", startAt: "2026-12-17T00:00:00Z" }, now)).toBeNull();
  });
});

describe("retries, voicemail and pace in a few words", () => {
  it("says what's set", () => {
    expect(paceSummary({ attempts: 2, voicemail: "leave_message", concurrent: 1 })).toBe("1 retry · leaves a voicemail · 1 call at a time");
    expect(paceSummary({ attempts: 1, voicemail: "hang_up", concurrent: 5 })).toBe("No retries · hangs up on voicemail · 5 calls at a time");
    expect(paceSummary({ attempts: 4, voicemail: "leave_message", concurrent: 2 })).toBe("3 retries · leaves a voicemail · 2 calls at a time");
  });
});

describe("a blocker about the campaign's own agent", () => {
  it("is one the start checks word as 'The agent (name) …'", () => {
    expect(concernsAgent("The agent (Ava) has no phone number to call from.")).toBe(true);
    expect(concernsAgent("The agent (Ava) has problems to fix first.")).toBe(true);
  });
  it("isn't a deleted agent, a follow-up's agent, or anything else", () => {
    expect(concernsAgent("The agent has been deleted. Pick another.")).toBe(false);
    expect(concernsAgent("The follow-up agent (Max) is a draft. Put it live first.")).toBe(false);
    expect(concernsAgent("Pick at least one day to call.")).toBe(false);
  });
});
