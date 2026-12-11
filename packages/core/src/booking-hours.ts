// When a plain calendar (Google Calendar, Outlook) takes bookings (owner 2026-12-11, AppSumo build step 5). Cal.com
// and GoHighLevel have their own availability; a plain calendar only knows when its owner is busy, so the owner says
// which days and hours calls may book, and how long a booking is. Free times = those hours minus anything already
// in the calendar. Pure, so the API and tests share it.

import { addDays } from "./calendar";
import { localTime, zonedInstant } from "./dialing";
import { minutesOf } from "./transfer";

export interface BookingHours {
  /** How long a booking is. */
  minutes: number;
  /** Weekdays bookings can start on (0 = Sunday). */
  days: number[];
  /** "HH:MM" to "HH:MM" in `zone`: a booking starts and ends inside it. */
  from: string;
  to: string;
  /** The time zone the hours are in (the workspace's when it was connected). */
  zone: string;
  /** No booking sooner than this many minutes from now. */
  noticeMinutes: number;
}

export const BOOKING_LENGTHS = [15, 20, 30, 45, 60, 90] as const;

export function defaultBookingHours(zone: string): BookingHours {
  return { minutes: 30, days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00", zone, noticeMinutes: 120 };
}

/** The hours with anything out of range put back to something that works. */
export function cleanBookingHours(h: Partial<BookingHours> | null | undefined, zone: string): BookingHours {
  const d = defaultBookingHours(zone);
  if (!h) return d;
  const days = [...new Set((h.days ?? d.days).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort((a, b) => a - b);
  const from = minutesOf(h.from ?? "") === null ? d.from : h.from!;
  const to = minutesOf(h.to ?? "") === null ? d.to : h.to!;
  // Hours that end before they start go back to the default (bookings never run past midnight).
  const ok = minutesOf(to)! > minutesOf(from)!;
  return {
    minutes: Math.min(240, Math.max(10, Math.round(h.minutes ?? d.minutes))),
    days: days.length ? days : d.days,
    from: ok ? from : d.from,
    to: ok ? to : d.to,
    zone: h.zone || zone,
    noticeMinutes: Math.min(7 * 24 * 60, Math.max(0, Math.round(h.noticeMinutes ?? d.noticeMinutes))),
  };
}

/** Steps between offered start times: the booking's length up to half an hour, then every half hour. */
const stepOf = (minutes: number) => Math.min(minutes, 30);

/**
 * Free start times (UTC ISO) whose date in `timeZone` is between `fromDate` and `toDate` (YYYY-MM-DD, inclusive):
 * inside the booking hours, at least the notice away, and not overlapping anything busy.
 */
export function openSlots(o: { hours: BookingHours; busy: { start: number; end: number }[]; fromDate: string; toDate: string; timeZone: string; now: Date; max?: number }): string[] {
  const { hours } = o;
  const from = minutesOf(hours.from);
  const to = minutesOf(hours.to);
  if (from === null || to === null || to <= from) return [];
  const length = hours.minutes * 60_000;
  const step = stepOf(hours.minutes) * 60_000;
  const earliest = o.now.getTime() + hours.noticeMinutes * 60_000;
  const busy = [...o.busy].sort((a, b) => a.start - b.start);
  const out: string[] = [];
  // The booking zone's days around the asked dates (the two zones can be a day apart).
  for (let date = addDays(o.fromDate, -1); date <= addDays(o.toDate, 1); date = addDays(date, 1)) {
    const opens = zonedInstant(`${date}T${hours.from}`, hours.zone);
    const closes = zonedInstant(`${date}T${hours.to}`, hours.zone);
    if (!opens || !closes) continue;
    if (!hours.days.includes(localTime(opens, hours.zone).weekday)) continue;
    for (let t = opens.getTime(); t + length <= closes.getTime(); t += step) {
      if (t < earliest) continue;
      const day = localTime(new Date(t), o.timeZone).date;
      if (day < o.fromDate || day > o.toDate) continue;
      if (busy.some((b) => b.start < t + length && b.end > t)) continue;
      out.push(new Date(t).toISOString());
      if (out.length >= (o.max ?? 300)) return out;
    }
  }
  return out;
}

/** Is this start inside the booking hours (on an open day, ending by closing time)? */
export function insideHours(start: Date, hours: BookingHours): boolean {
  const l = localTime(start, hours.zone);
  const from = minutesOf(hours.from) ?? 0;
  const to = minutesOf(hours.to) ?? 0;
  return hours.days.includes(l.weekday) && l.minutes >= from && l.minutes + hours.minutes <= to;
}
