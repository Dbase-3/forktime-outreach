// Booking into a connected calendar during a call (Cal.com first, owner
// 2026-11-28). The agent checks free times, offers a few, and books the one the
// caller picks; a workflow "Book" step on that calendar waits until it's booked
// or they decline. Pure: the API, the agent and tests share these rules.

import type { Flow, Step } from "./types";

/** Calendars an agent can book into during a call. */
export const BOOKING_CALENDARS = ["calcom", "gohighlevel", "google_calendar", "outlook"] as const;

/** Calendars that connect by signing in (OAuth) and book inside hours the owner sets (booking-hours.ts). */
export const PLAIN_CALENDARS = ["google_calendar", "outlook"] as const;
export const isPlainCalendar = (id: string | undefined): boolean => PLAIN_CALENDARS.includes(id as (typeof PLAIN_CALENDARS)[number]);

/** CRMs a call saves its contact and a note to. */
export const CRMS = ["gohighlevel", "twenty"] as const;
export type BookingCalendar = (typeof BOOKING_CALENDARS)[number];

export const isBookingCalendar = (id: string | undefined): id is BookingCalendar => BOOKING_CALENDARS.includes(id as BookingCalendar);

/** A "Book" step that books for real into a calendar the workspace has connected. */
export function isLiveBooking(step: Step, calendar: string | undefined): boolean {
  return Boolean(calendar && step.kind === "action" && step.action === "book" && step.integration === calendar);
}

/** The calendar this agent books into, if any: a Book step or a tool on a booking calendar the workspace has connected. */
export function bookingCalendarOf(flow: Pick<Flow, "steps"> & Partial<Pick<Flow, "tools">>, connected: string[]): BookingCalendar | null {
  const used = new Set<string>();
  const walk = (steps: Step[]) =>
    steps.forEach((s) => {
      if (s.kind === "action" && s.action === "book" && s.integration) used.add(s.integration);
      if (s.kind === "branch") (walk(s.yes), walk(s.no));
    });
  walk(flow.steps);
  for (const t of flow.tools ?? []) if (t.kind === "integration" && t.integration) used.add(t.integration);
  return BOOKING_CALENDARS.find((c) => used.has(c) && connected.includes(c)) ?? null;
}

/** Whether the workflow has a Book step on this calendar (then the agent can also decline it). */
/**
 * A Book step with no connected calendar to book into (owner's rehearsal, 2026-12-05: every caller who agreed a time
 * got the "not booked" goodbye, because nothing could book). Steps that name a calendar that isn't connected are
 * reported by missingIntegrations instead.
 */
export function bookingWithoutCalendar(flow: Pick<Flow, "steps"> & Partial<Pick<Flow, "tools">>, connected: string[]): boolean {
  const bare = (steps: Step[]): boolean => steps.some((s) => (s.kind === "action" && s.action === "book" && !s.integration) || (s.kind === "branch" && (bare(s.yes) || bare(s.no))));
  return bare(flow.steps) && !bookingCalendarOf(flow, connected);
}

export function hasLiveBookingStep(steps: Step[], calendar: string): boolean {
  return steps.some((s) => isLiveBooking(s, calendar) || (s.kind === "branch" && (hasLiveBookingStep(s.yes, calendar) || hasLiveBookingStep(s.no, calendar))));
}

/** "Tuesday 2 December" in a time zone. */
export function dayLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone, weekday: "long", day: "numeric", month: "long" }).format(new Date(iso)).replace(",", "");
}

/** "9 am", "2:30 pm" in a time zone: the way people say it. */
export function timeLabel(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const minute = get("minute");
  return `${get("hour")}${minute && minute !== "00" ? `:${minute}` : ""} ${get("dayPeriod").toLowerCase()}`;
}

/** "Tuesday 2 December at 9 am". */
export const whenLabel = (iso: string, timeZone: string) => `${dayLabel(iso, timeZone)} at ${timeLabel(iso, timeZone)}`;

/** "New York" for America/New_York; a zone that isn't a place (UTC, Etc/GMT-10) as itself. */
export const zoneCity = (zone: string) => (zone.includes("/") && !zone.startsWith("Etc/") ? (zone.split("/").pop() ?? zone).replace(/_/g, " ") : zone);

/**
 * A booked time in words, naming whose clock (owner 2026-12-18: a booking said as "Friday at 7:30 pm" to someone in
 * New York showed as Saturday morning in Brisbane, and looked wrong). `said` is for the person (and {booked_time}):
 * their own clock, "your time" when it isn't the business's. `line` is for the transcript: both clocks, by name.
 */
export function bookedWords(iso: string, theirZone: string, ownZone: string): { said: string; line: string } {
  const theirs = whenLabel(iso, theirZone);
  if (theirZone === ownZone) return { said: theirs, line: theirs };
  return { said: `${theirs} your time`, line: `${theirs} ${zoneCity(theirZone)} time (${whenLabel(iso, ownZone)} ${zoneCity(ownZone)})` };
}

/**
 * Free times in words for the model: a few days, a few times each, every time
 * followed by the exact value to book it with. Days come in order; a day with
 * many times is thinned out evenly so the model sees the spread, not just the morning.
 */
/**
 * An instant as the zone's own clock time with its offset: "2026-12-04T09:00:00+10:00". This is the value the model
 * books with, so its date and hour must read the same as the words beside it. A UTC value for 9 am Friday in Brisbane
 * says "12-03T23:00", and the call model then booked the slot whose value said "12-04" (Saturday 9 am): a practice
 * call on the first production agent, 2026-12-03. Any calendar's values go through here.
 */
export function localIso(start: string, timeZone: string): string {
  const at = Date.parse(start);
  if (Number.isNaN(at)) return start;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const local = Date.UTC(Number(get("year")), Number(get("month")) - 1, Number(get("day")), Number(get("hour")) % 24, Number(get("minute")), Number(get("second")));
  const offset = Math.round((local - Math.floor(at / 1000) * 1000) / 60_000);
  const sign = offset < 0 ? "-" : "+";
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
  return `${get("year")}-${get("month")}-${get("day")}T${pad(Number(get("hour")) % 24)}:${get("minute")}:${get("second")}${sign}${pad(Math.trunc(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

export function describeSlots(starts: string[], timeZone: string, o: { days?: number; perDay?: number } = {}): string {
  const days = o.days ?? 3;
  const perDay = o.perDay ?? 6;
  const byDay = new Map<string, string[]>();
  for (const s of [...starts].sort((a, b) => Date.parse(a) - Date.parse(b))) {
    const d = dayLabel(s, timeZone);
    byDay.set(d, [...(byDay.get(d) ?? []), s]);
  }
  if (!byDay.size) return "";
  const lines = [...byDay.entries()].slice(0, days).map(([day, all]) => {
    // Round times first (owner's test call 2026-12-15: a 10-minute event, spread evenly, offered "8:40" and "10:50").
    const round = all.filter((s) => Number(localIso(s, timeZone).slice(14, 16)) % 30 === 0);
    const list = round.length >= Math.min(perDay, all.length, 3) ? round : all;
    const pick = list.length <= perDay ? list : Array.from({ length: perDay }, (_, i) => list[Math.round((i * (list.length - 1)) / (perDay - 1))]);
    return `${day}: ${[...new Set(pick)].map((s) => `${timeLabel(s, timeZone)} [${localIso(s, timeZone)}]`).join(", ")}`;
  });
  return lines.join("\n");
}

/** A YYYY-MM-DD date plus n days (calendar days, no time zone involved). */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Today's date (YYYY-MM-DD) in a time zone. */
export function dateIn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
