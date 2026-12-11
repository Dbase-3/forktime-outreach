// Google Calendar API v3, the calls a booking calendar needs (owner 2026-12-11): the calendars the account can write
// to, free/busy, and events it makes (marked with private extended properties, so only those are ever found, moved or
// cancelled). The caller is invited when they gave an email (sendUpdates=all), so Google sends them the invite.

import type { BookingHours } from "@outreach/core/booking-hours";
import type { OAuthToken } from "./oauth";
import { type NewEvent, type OurEvent, PlainCalendar, type Span } from "./plain-calendar";
import { type Bookable, ProviderError, providerFetch } from "./providers";

const BASE = "https://www.googleapis.com/calendar/v3";
const said = (json: unknown) => {
  const e = (json as { error?: { message?: string } | string } | null)?.error;
  return e ? String(typeof e === "string" ? e : e.message || "Google Calendar said no.") : undefined;
};

interface GEvent {
  id: string;
  status?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: { email?: string }[];
  extendedProperties?: { private?: Record<string, string> };
}

const at = (t: { dateTime?: string; date?: string } | undefined) => Date.parse(t?.dateTime ?? `${t?.date}T00:00:00Z`);

function ourEvent(e: GEvent): OurEvent | null {
  const p = e.extendedProperties?.private ?? {};
  if (p.minti !== "yes" || e.status === "cancelled") return null;
  return { id: e.id, start: at(e.start), end: at(e.end), phone: p.mintiPhone || undefined, email: p.mintiEmail || undefined, invited: Boolean(e.attendees?.length) };
}

export class GoogleCalendar extends PlainCalendar {
  constructor(
    private readonly token: OAuthToken,
    hours: BookingHours,
    calendarId: string,
  ) {
    super(hours, calendarId);
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    return providerFetch<T>("Google Calendar", `${BASE}${path}`, { method, headers: { Authorization: `Bearer ${await this.token.get()}` }, body }, said);
  }

  private path(calendarId: string, rest = "") {
    return `/calendars/${encodeURIComponent(calendarId)}/events${rest}`;
  }

  async calendars(): Promise<Bookable[]> {
    const d = await this.req<{ items?: { id: string; summary?: string; summaryOverride?: string; primary?: boolean }[] }>("GET", "/users/me/calendarList?minAccessRole=writer&maxResults=100");
    return (d?.items ?? [])
      .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)))
      .map((c) => ({ id: c.id, name: c.summaryOverride || c.summary || c.id, minutes: this.hours.minutes }));
  }

  protected async busy(calendarId: string, from: number, to: number): Promise<Span[]> {
    const d = await this.req<{ calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: { reason?: string }[] }> }>("POST", "/freeBusy", { timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), items: [{ id: calendarId }] });
    const c = d?.calendars?.[calendarId];
    if (!c || c.errors?.length) throw new ProviderError(`Google Calendar couldn't show when this calendar is busy (${c?.errors?.[0]?.reason ?? "not found"}). Pick the calendar again on Integrations.`, 502);
    return (c.busy ?? []).map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }));
  }

  protected async insert(calendarId: string, e: NewEvent): Promise<{ id: string; start: string }> {
    const d = await this.req<GEvent>("POST", this.path(calendarId, "?sendUpdates=all"), {
      summary: e.title,
      description: e.details,
      start: { dateTime: new Date(e.start).toISOString() },
      end: { dateTime: new Date(e.end).toISOString() },
      ...(e.email ? { attendees: [{ email: e.email, displayName: e.name }] } : {}),
      extendedProperties: { private: { minti: "yes", mintiPhone: e.mark.phone ?? "", mintiEmail: e.mark.email ?? "", mintiCall: e.mark.call ?? "" } },
    });
    return { id: d.id, start: new Date(at(d.start)).toISOString() };
  }

  protected async ours(calendarId: string, from: number, to: number): Promise<OurEvent[]> {
    const q = new URLSearchParams({ privateExtendedProperty: "minti=yes", timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: "true", maxResults: "250" });
    const d = await this.req<{ items?: GEvent[] }>("GET", this.path(calendarId, `?${q}`));
    return (d?.items ?? []).map(ourEvent).filter((e): e is OurEvent => Boolean(e));
  }

  protected async one(id: string): Promise<OurEvent | null> {
    try {
      return ourEvent(await this.req<GEvent>("GET", this.path(this.calendarId, `/${encodeURIComponent(id)}`)));
    } catch (err) {
      if (err instanceof ProviderError && (err.status === 404 || err.status === 410)) return null;
      throw err;
    }
  }

  protected async move(id: string, to: Span): Promise<{ id: string; start: string }> {
    const d = await this.req<GEvent>("PATCH", this.path(this.calendarId, `/${encodeURIComponent(id)}?sendUpdates=all`), { start: { dateTime: new Date(to.start).toISOString() }, end: { dateTime: new Date(to.end).toISOString() } });
    return { id: d.id, start: new Date(at(d.start)).toISOString() };
  }

  protected async remove(e: OurEvent): Promise<void> {
    await this.req("DELETE", this.path(this.calendarId, `/${encodeURIComponent(e.id)}?sendUpdates=all`));
  }
}
