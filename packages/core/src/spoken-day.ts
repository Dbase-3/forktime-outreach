// The day someone named, as `note` gets it ("next Tuesday", "last Monday", "7 January"), worked out here and never by the
// model: told "next Tuesday" on Saturday 2 January 2027, Haiku 4.5 saved the 7th, a Thursday, in 23 of 30 replays, with
// the right day in the list it was told to copy. No wording of the list helped, and told of the slip it made it again.
// Writing down the name they used it gets right. Pure.

import { addDays } from "./calendar";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty first", "twenty second", "twenty third", "twenty fourth", "twenty fifth", "twenty sixth", "twenty seventh", "twenty eighth", "twenty ninth", "thirtieth", "thirty first"];
const noon = (iso: string) => new Date(`${iso}T12:00:00Z`);

/** A real calendar date as YYYY-MM-DD, or "" (31 February). */
function dateOf(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month, day, 12));
  return d.getUTCMonth() === month && d.getUTCDate() === day ? d.toISOString().slice(0, 10) : "";
}

/** The year they left out: whichever puts the day nearest to today. */
function nearest(month: number, day: number, today: string): string {
  const year = Number(today.slice(0, 4));
  const away = (iso: string) => Math.abs(noon(iso).getTime() - noon(today).getTime());
  return [year - 1, year, year + 1].map((y) => dateOf(y, month, day)).filter(Boolean).sort((a, b) => away(a) - away(b))[0] ?? "";
}

/** "The ninth" with no month: the first one from today on, or with `been` the last one before today. */
function dayOfMonth(day: number, today: string, been: boolean): string {
  const [year, month] = today.split("-").map(Number);
  const dates = [-2, -1, 0, 1, 2].map((m) => new Date(Date.UTC(year, month - 1 + m, 1, 12))).map((d) => dateOf(d.getUTCFullYear(), d.getUTCMonth(), day)).filter(Boolean);
  return (been ? dates.filter((d) => d < today).pop() : dates.find((d) => d >= today)) ?? "";
}

/**
 * YYYY-MM-DD for a day in the forms `DATE_FORMAT` names, or "" when it can't be read or a weekday and a date don't agree
 * ("Tuesday 7 January" when that's a Thursday: which of the two they said only the conversation knows). `been` = it has
 * already happened, so a day without its month or year is the last one, not the next.
 */
export function noteDate(said: string, today: string, been = false): string {
  let text = said.toLowerCase().replace(/[.,]/g, " ").replace(/(twenty|thirty)-/g, "$1 ").replace(/\s+/g, " ").trim();
  // "the seventh" → "7th": the longest first, so "twenty first" isn't read as "first".
  for (let n = ORDINALS.length; n >= 1; n--) text = text.replace(new RegExp(`\\b${ORDINALS[n - 1]}\\b`), `${n}th`);
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  const name = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(text));
  const month = MONTHS.findIndex((m) => new RegExp(`\\b${m}\\b`).test(text));
  let date = "";
  if (iso) date = dateOf(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  else if (month >= 0) {
    const day = Number(/\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(text)?.[1]);
    const year = Number(/\b(\d{4})\b/.exec(text)?.[1]);
    if (!day || (!year && !today)) return "";
    date = year ? dateOf(year, month, day) : nearest(month, day, today);
  }
  // Already happened: "Monday" is the last one.
  if (been && !iso && month < 0 && (name >= 0 || /\d(st|nd|rd|th)$/.test(text))) text = `last ${text.replace(/^(this|next|last|on) /, "")}`;
  const bare = /^(last )?(?:\p{L}+ )?(?:the )?(\d{1,2})(?:st|nd|rd|th)$/u.exec(text);
  if (!iso && month < 0 && bare && today) date = dayOfMonth(Number(bare[2]), today, Boolean(bare[1]));
  if (iso || month >= 0 || date) return date && (name < 0 || noon(date).getUTCDay() === name) ? date : "";
  if (!today) return "";
  if (text === "today") return today;
  if (text === "tomorrow") return addDays(today, 1);
  if (/^(the )?day after tomorrow$/.test(text)) return addDays(today, 2);
  if (/^(the )?day before yesterday$/.test(text)) return addDays(today, -2);
  if (text === "yesterday") return addDays(today, -1);
  const form = /^(?:(this|next|last) )?(\p{L}+)( week)?$/u.exec(text.replace(/^(?:the )?(\p{L}+) after(?: (?:this|next)(?: coming)?(?: \p{L}+)?)?$/u, "$1 week"));
  if (!form || WEEKDAYS.indexOf(form[2]) !== name || name < 0) return "";
  const now = noon(today).getUTCDay();
  const first = (name - now + 7) % 7 || 7; // days to the first one after today
  if (form[1] === "last") return addDays(today, first - 7 || -7);
  // "Next Thursday" is next week's (weeks start on Monday): from a Saturday the first one coming, from a Monday the one after this week's.
  const weekLeft = (7 - now) % 7; // days to Sunday
  const ahead = form[1] === "next" && first <= weekLeft ? first + 7 : first;
  return addDays(today, ahead + (form[3] ? 7 : 0));
}

/** A call back's day and clock time ("next Tuesday 15:00", "15:00" = today, "2027-01-05 15:00") as "YYYY-MM-DD HH:MM", or "". */
export function dayAndTime(said: string, today: string): string {
  const m = /^(?:(.*?)[ T,]+)?(\d{1,2}):(\d{2})$/.exec(said.trim());
  if (!m || Number(m[2]) > 23 || Number(m[3]) > 59) return "";
  const day = m[1]?.trim() ? noteDate(m[1].replace(/ at$/i, ""), today) : today;
  return day ? `${day} ${m[2].padStart(2, "0")}:${m[3]}` : "";
}
