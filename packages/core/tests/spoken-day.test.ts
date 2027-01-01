import { describe, expect, it } from "vitest";
import { dayAndTime, noteDate } from "../src/spoken-day";

const SAT = "2027-01-02", MON = "2027-01-04";

describe("the day they named", () => {
  it.each([
    ["Tuesday", SAT, "2027-01-05"],
    ["next Tuesday", SAT, "2027-01-05"], // owner's supplier agent: was saved as the 7th
    ["this Wednesday", SAT, "2027-01-06"],
    ["Saturday", SAT, "2027-01-09"], // today's own name is the next one
    ["Tuesday week", SAT, "2027-01-12"],
    ["the Monday after", SAT, "2027-01-11"],
    ["the Monday after next Monday", SAT, "2027-01-11"],
    ["Monday after this one", SAT, "2027-01-11"],
    ["last Monday", SAT, "2026-12-28"],
    ["last Saturday", SAT, "2026-12-26"],
    ["Thursday", MON, "2027-01-07"],
    ["next Thursday", MON, "2027-01-14"],
    ["next Monday", MON, "2027-01-11"],
    ["next Tuesday", "2027-01-03", "2027-01-05"], // from a Sunday
    ["next Sunday", SAT, "2027-01-10"],
    ["tomorrow", SAT, "2027-01-03"],
    ["Today", SAT, SAT],
    ["7 January", SAT, "2027-01-07"],
    ["January 7th", SAT, "2027-01-07"],
    ["28 December", SAT, "2026-12-28"], // the year nearest to today
    ["3 February", "2026-12-20", "2027-02-03"],
    ["the seventh", SAT, "2027-01-07"],
    ["the 2nd", SAT, SAT],
    ["the first", SAT, "2027-02-01"],
    ["the twenty-first", SAT, "2027-01-21"],
    ["the 31st", "2027-02-10", "2027-03-31"],
    ["last 28th", SAT, "2026-12-28"],
    ["Thursday the seventh", SAT, "2027-01-07"],
    ["third of February", SAT, "2027-02-03"],
    ["day after tomorrow", SAT, "2027-01-04"],
    ["2 April 1990", SAT, "1990-04-02"],
    ["2026-12-04", SAT, "2026-12-04"],
    ["2026-12-04", "", "2026-12-04"],
    ["Thursday, 7 January", SAT, "2027-01-07"],
    ["Tuesday 2027-01-05", SAT, "2027-01-05"],
  ])("%s (on %s) is %s", (said, today, iso) => expect(noteDate(said, today)).toBe(iso));

  it.each(["Tuesday 7 January", "Tuesday 2027-01-07", "31 February", "January", "soon", "next week", "Tuesday the seventh", "7", "Monday or Tuesday", ""])("%s isn't one day", (said) => expect(noteDate(said, SAT)).toBe(""));
  it.each([["Monday", "2026-12-28"], ["last Monday", "2026-12-28"], ["the 28th", "2026-12-28"], ["Thursday the 31st", "2026-12-31"], ["Saturday", "2026-12-26"], ["yesterday", "2027-01-01"], ["28 December", "2026-12-28"]])("%s, already been, is %s", (said, iso) => expect(noteDate(said, SAT, true)).toBe(iso));
  it("needs today for a day by name", () => expect(noteDate("Tuesday", "")).toBe(""));
});

describe("a call back's day and time", () => {
  it.each([
    ["next Tuesday 15:00", "2027-01-05 15:00"],
    ["Wednesday at 9:30", "2027-01-06 09:30"],
    ["tomorrow, 14:30", "2027-01-03 14:30"],
    ["today 16:00", "2027-01-02 16:00"],
    ["16:00", "2027-01-02 16:00"],
    ["2026-12-02 15:30", "2026-12-02 15:30"],
    ["2026-12-02T15:30", "2026-12-02 15:30"],
  ])("%s", (said, at) => expect(dayAndTime(said, SAT)).toBe(at));
  it.each(["tomorrow", "next Tuesday", "soon 15:00", "Tuesday 7 January 15:00", "tomorrow 25:00", ""])("%s can't be read", (said) => expect(dayAndTime(said, SAT)).toBe(""));
});
