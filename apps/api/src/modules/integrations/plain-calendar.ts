// What Google Calendar and Outlook share as booking calendars (owner 2026-12-11, AppSumo build step 5). Neither has
// Cal.com's availability or event types: free times are the owner's booking hours (core booking-hours.ts) minus
// anything already in the calendar, and every booking is marked as ours (the caller's number and email ride on it),
// so finding, moving and cancelling only ever touch bookings made from calls, matched on number or email.

import { type BookingHours, insideHours, openSlots } from "@outreach/core/booking-hours";
import { type Bookable, type CalendarClient, type ContactInfo, ProviderError, dayMs } from "./providers";

const DAY = 24 * 60 * 60_000;

export interface Span {
  start: number;
  end: number;
}

/** A booking made from a call, as the calendar holds it. */
export interface OurEvent extends Span {
  id: string;
  phone?: string;
  email?: string;
  /** Someone was invited (they get the cancellation). */
  invited: boolean;
}

/** What's written on a booking that marks it as ours. */
export interface Mark {
  phone?: string;
  email?: string;
  call?: string;
}

export interface NewEvent extends Span {
  title: string;
  details: string;
  name: string;
  email?: string;
  mark: Mark;
}

export abstract class PlainCalendar implements CalendarClient {
  constructor(
    protected readonly hours: BookingHours,
    protected readonly calendarId: string,
  ) {}

  abstract calendars(): Promise<Bookable[]>;
  /** Busy times in the calendar between two instants. */
  protected abstract busy(calendarId: string, from: number, to: number): Promise<Span[]>;
  protected abstract insert(calendarId: string, e: NewEvent): Promise<{ id: string; start: string }>;
  /** Our bookings in the calendar between two instants. */
  protected abstract ours(calendarId: string, from: number, to: number): Promise<OurEvent[]>;
  /** One of our bookings, or null when it's gone or isn't ours. */
  protected abstract one(id: string): Promise<OurEvent | null>;
  protected abstract move(id: string, to: Span): Promise<{ id: string; start: string }>;
  protected abstract remove(e: OurEvent, reason: string): Promise<void>;

  async slots(calendarId: string | number, from: string, to: string, timeZone: string): Promise<string[]> {
    const busy = await this.busy(String(calendarId), dayMs(from) - 2 * DAY, dayMs(to) + 3 * DAY);
    return openSlots({ hours: this.hours, busy, fromDate: from, toDate: to, timeZone, now: new Date() });
  }

  /** Refuses a time outside the booking hours, too soon, or no longer free (`own`: the booking being moved). */
  private async free(calendarId: string, at: Span, own?: Span): Promise<void> {
    if (Number.isNaN(at.start) || !insideHours(new Date(at.start), { ...this.hours, minutes: (at.end - at.start) / 60_000 }) || at.start < Date.now() + this.hours.noticeMinutes * 60_000) {
      throw new ProviderError("That time isn't one this calendar takes bookings at. Offer a time from check_times.", 409);
    }
    const busy = (await this.busy(calendarId, at.start, at.end)).filter((b) => !(own && b.start >= own.start && b.end <= own.end));
    if (busy.some((b) => b.start < at.end && b.end > at.start)) throw new ProviderError("That time was just taken. Offer another time from check_times.", 409);
  }

  async book(o: { calendarId: string | number; minutes: number; start: string; name: string; timeZone: string; email?: string; phone?: string; metadata?: Record<string, string> }): Promise<{ id: string; start: string }> {
    const start = Date.parse(o.start);
    const at = { start, end: start + o.minutes * 60_000 };
    await this.free(String(o.calendarId), at);
    const test = o.metadata?.test === "yes";
    const details = [
      test ? "A test call by the business: booked to try the agent out." : "Booked on a phone call by the AI assistant.",
      o.phone ? `Phone: ${o.phone}` : "",
      o.email ? `Email: ${o.email}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    return this.insert(String(o.calendarId), { ...at, title: `${test ? "Test: " : ""}${o.name} (booked by phone)`.slice(0, 200), details, name: o.name, email: o.email, mark: { phone: o.phone, email: o.email?.toLowerCase(), call: o.metadata?.mintiCallId } });
  }

  async upcoming(calendarId: string | number, who: ContactInfo): Promise<{ id: string; start: string }[]> {
    if (!who.phone && !who.email) return [];
    const email = who.email?.toLowerCase();
    const now = Date.now();
    return (await this.ours(String(calendarId), now, now + 120 * DAY))
      .filter((e) => (who.phone && e.phone === who.phone) || (email && e.email === email))
      .sort((a, b) => a.start - b.start)
      .map((e) => ({ id: e.id, start: new Date(e.start).toISOString() }));
  }

  async reschedule(id: string, start: string, minutes: number): Promise<{ id: string; start: string }> {
    const e = await this.one(id);
    if (!e) throw new ProviderError("That booking isn't in the calendar any more.", 404);
    const at = { start: Date.parse(start), end: Date.parse(start) + minutes * 60_000 };
    await this.free(this.calendarId, at, e);
    return this.move(id, at);
  }

  async cancel(id: string, reason: string): Promise<void> {
    const e = await this.one(id);
    if (!e) throw new ProviderError("That booking isn't in the calendar any more.", 404);
    await this.remove(e, reason || "Cancelled on a phone call");
  }
}
