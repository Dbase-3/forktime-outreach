// Outlook / Microsoft 365 calendars through Microsoft Graph v1.0 (owner 2026-12-11): the calendars the account can
// edit, what's in one (calendarView: anything not shown as free is busy), and events it makes, marked with a
// single-value extended property (MINTI_PROP) so only those are ever found, moved or cancelled. Times are asked for
// and given in UTC (Prefer: outlook.timezone). An invited caller gets Outlook's own invite and cancellation.

import type { BookingHours } from "@outreach/core/booking-hours";
import type { OAuthToken } from "./oauth";
import { type NewEvent, type OurEvent, PlainCalendar, type Span } from "./plain-calendar";
import { type Bookable, ProviderError, providerFetch } from "./providers";

const BASE = "https://graph.microsoft.com/v1.0";
/** Our mark on a booking: a named property in our own property set (the GUID is Minti's, fixed forever). */
export const MINTI_PROP = "String {6f1c2a8e-4b7d-4e3a-9c5f-2d8b1e7a0c93} Name minti";
const EXPAND = `singleValueExtendedProperties($filter=id eq '${MINTI_PROP}')`;

const said = (json: unknown) => {
  const e = (json as { error?: { message?: string; code?: string } } | null)?.error;
  return e ? String(e.message || e.code || "Outlook said no.") : undefined;
};

interface MEvent {
  id: string;
  isCancelled?: boolean;
  showAs?: string;
  start?: { dateTime: string };
  end?: { dateTime: string };
  attendees?: unknown[];
  singleValueExtendedProperties?: { id: string; value: string }[];
}

/** Graph's UTC "2026-12-14T09:00:00.0000000" → ms. */
const utc = (t: { dateTime: string } | undefined) => Date.parse(/Z|[+-]\d\d:\d\d$/.test(t?.dateTime ?? "") ? t!.dateTime : `${t?.dateTime}Z`);
const graphTime = (ms: number) => ({ dateTime: new Date(ms).toISOString().replace("Z", ""), timeZone: "UTC" });

function ourEvent(e: MEvent): OurEvent | null {
  const mark = e.singleValueExtendedProperties?.find((p) => p.id.toLowerCase() === MINTI_PROP.toLowerCase());
  if (!mark || e.isCancelled) return null;
  let m: { phone?: string; email?: string } = {};
  try {
    m = JSON.parse(mark.value) as typeof m;
  } catch {
    m = {};
  }
  return { id: e.id, start: utc(e.start), end: utc(e.end), phone: m.phone || undefined, email: m.email || undefined, invited: Boolean(e.attendees?.length) };
}

export class Outlook extends PlainCalendar {
  constructor(
    private readonly token: OAuthToken,
    hours: BookingHours,
    calendarId: string,
  ) {
    super(hours, calendarId);
  }

  private async req<T>(method: string, pathOrUrl: string, body?: unknown): Promise<T> {
    const url = pathOrUrl.startsWith("https://") ? pathOrUrl : `${BASE}${pathOrUrl}`;
    return providerFetch<T>("Outlook", url, { method, headers: { Authorization: `Bearer ${await this.token.get()}`, Prefer: 'outlook.timezone="UTC"' }, body }, said);
  }

  /** Everything in a calendar between two instants (all pages, up to 2,500 events). */
  private async view(calendarId: string, from: number, to: number, extra: Record<string, string>): Promise<MEvent[]> {
    const q = new URLSearchParams({ startDateTime: new Date(from).toISOString(), endDateTime: new Date(to).toISOString(), $top: "500", ...extra });
    let next: string | undefined = `/me/calendars/${encodeURIComponent(calendarId)}/calendarView?${q}`;
    const out: MEvent[] = [];
    for (let page = 0; next && page < 5; page++) {
      const d: { value?: MEvent[]; "@odata.nextLink"?: string } = await this.req("GET", next);
      out.push(...(d?.value ?? []));
      next = d?.["@odata.nextLink"];
    }
    return out;
  }

  async calendars(): Promise<Bookable[]> {
    const d = await this.req<{ value?: { id: string; name?: string; canEdit?: boolean; isDefaultCalendar?: boolean }[] }>("GET", "/me/calendars?$select=id,name,canEdit,isDefaultCalendar&$top=100");
    return (d?.value ?? [])
      .filter((c) => c.canEdit !== false)
      .sort((a, b) => Number(Boolean(b.isDefaultCalendar)) - Number(Boolean(a.isDefaultCalendar)))
      .map((c) => ({ id: c.id, name: c.name || "Calendar", minutes: this.hours.minutes }));
  }

  protected async busy(calendarId: string, from: number, to: number): Promise<Span[]> {
    const events = await this.view(calendarId, from, to, { $select: "start,end,showAs,isCancelled" });
    return events.filter((e) => !e.isCancelled && e.showAs !== "free").map((e) => ({ start: utc(e.start), end: utc(e.end) }));
  }

  protected async insert(calendarId: string, e: NewEvent): Promise<{ id: string; start: string }> {
    const d = await this.req<MEvent>("POST", `/me/calendars/${encodeURIComponent(calendarId)}/events`, {
      subject: e.title,
      body: { contentType: "text", content: e.details },
      start: graphTime(e.start),
      end: graphTime(e.end),
      ...(e.email ? { attendees: [{ emailAddress: { address: e.email, name: e.name }, type: "required" }] } : {}),
      singleValueExtendedProperties: [{ id: MINTI_PROP, value: JSON.stringify({ phone: e.mark.phone ?? "", email: e.mark.email ?? "", call: e.mark.call ?? "" }) }],
    });
    return { id: d.id, start: new Date(utc(d.start)).toISOString() };
  }

  protected async ours(calendarId: string, from: number, to: number): Promise<OurEvent[]> {
    const events = await this.view(calendarId, from, to, { $select: "start,end,attendees,isCancelled", $expand: EXPAND });
    return events.map(ourEvent).filter((e): e is OurEvent => Boolean(e));
  }

  protected async one(id: string): Promise<OurEvent | null> {
    try {
      return ourEvent(await this.req<MEvent>("GET", `/me/events/${encodeURIComponent(id)}?$select=start,end,attendees,isCancelled&$expand=${encodeURIComponent(EXPAND)}`));
    } catch (err) {
      if (err instanceof ProviderError && err.status === 404) return null;
      throw err;
    }
  }

  protected async move(id: string, to: Span): Promise<{ id: string; start: string }> {
    const d = await this.req<MEvent>("PATCH", `/me/events/${encodeURIComponent(id)}`, { start: graphTime(to.start), end: graphTime(to.end) });
    return { id: d.id || id, start: new Date(utc(d.start) || to.start).toISOString() };
  }

  /** An invited caller gets a cancellation (only a meeting with attendees can be "cancelled"); otherwise it's deleted. */
  protected async remove(e: OurEvent, reason: string): Promise<void> {
    if (e.invited) await this.req("POST", `/me/events/${encodeURIComponent(e.id)}/cancel`, { comment: reason.slice(0, 300) });
    else await this.req("DELETE", `/me/events/${encodeURIComponent(e.id)}`);
  }
}
