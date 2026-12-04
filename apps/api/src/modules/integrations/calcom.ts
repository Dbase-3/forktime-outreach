// Cal.com's API v2, the few calls a phone agent needs: who the key belongs to,
// its event types, free times, and booking. Paths and `cal-api-version` values
// are from Cal.com's own OpenAPI file (docs/api-reference/v2/openapi.json,
// checked 2026-11-28): each endpoint falls back to an older behaviour without
// its version header. A booking needs only a name and a time zone; email and
// phone are optional (CreateBookingAttendee).

import { type Bookable, type CalendarClient, ProviderError, providerFetch } from "./providers";

export { ProviderError as CalComError };

export interface CalEventType extends Bookable {
  id: number;
  hidden: boolean;
}

type Envelope<T> = { status?: string; data?: T; error?: { message?: string } | string; message?: string };
const said = (json: unknown) => {
  const j = json as Envelope<unknown> | null;
  if (!j || j.status !== "error") return j && !j.status && (j.error || j.message) ? String(typeof j.error === "string" ? j.error : j.error?.message || j.message) : undefined;
  return String(typeof j.error === "string" ? j.error : j.error?.message || j.message || "Cal.com said no.");
};

/** A booking question on an event type (EventTypeOutput_2024_06_14 `bookingFields`). */
interface Question {
  slug?: string;
  type?: string;
  label?: string;
  required?: boolean;
  hidden?: boolean;
}

// Questions the booking already answers (the attendee, Cal.com's own location and reschedule fields).
const ANSWERED = new Set(["name", "email", "attendeePhoneNumber", "location", "rescheduleReason", "guests"]);

/**
 * The event type can't take a booking from a call as it's set up (a required question a call can't answer): not a
 * busy slot, so trying other times won't help. `message` says what to change in Cal.com.
 */
export class CalendarSetupError extends ProviderError {
  constructor(message: string) {
    super(message, 422);
  }
}

/**
 * Answers for an event type's required booking questions (2026-12-04: the owner's "Fork Time" event made Cal.com's
 * "title" question required, and every booking from a call came back "responses - {title}error_required_field").
 * Title and notes are answered for them; any other required question a call can't answer is listed in `missing`. Pure.
 */
export function questionAnswers(questions: Question[], o: { eventName: string; name: string }): { responses: Record<string, string>; missing: string[] } {
  const responses: Record<string, string> = {};
  const missing: string[] = [];
  for (const q of questions) {
    const slug = q.slug ?? "";
    if (!q.required || q.hidden || !slug || ANSWERED.has(slug)) continue;
    if (slug === "title") responses.title = `${o.eventName} with ${o.name}`.slice(0, 200);
    else if (slug === "notes") responses.notes = "Booked on a phone call by the AI assistant.";
    else missing.push(q.label?.trim() || slug);
  }
  return { responses, missing };
}

export class CalCom implements CalendarClient {
  constructor(
    private readonly apiKey: string,
    private readonly base = "https://api.cal.com/v2",
  ) {}

  private async request<T>(method: "GET" | "POST", path: string, version: string | null, body?: unknown): Promise<T> {
    const json = await providerFetch<Envelope<T>>("Cal.com", `${this.base}${path}`, { method, headers: { Authorization: `Bearer ${this.apiKey}`, ...(version ? { "cal-api-version": version } : {}) }, body }, said);
    return json?.data as T;
  }

  async me(): Promise<{ email: string; username: string; timeZone: string }> {
    const d = await this.request<{ email: string; username: string; timeZone: string }>("GET", "/me", null);
    return { email: d.email, username: d.username, timeZone: d.timeZone };
  }

  async eventTypes(): Promise<CalEventType[]> {
    const d = await this.request<{ id: number; title: string; lengthInMinutes: number; hidden?: boolean }[]>("GET", "/event-types", "2024-06-14");
    return (Array.isArray(d) ? d : []).map((e) => ({ id: e.id, name: e.title, minutes: e.lengthInMinutes, hidden: Boolean(e.hidden) }));
  }

  async calendars(): Promise<Bookable[]> {
    return (await this.eventTypes()).filter((t) => !t.hidden).map(({ id, name, minutes }) => ({ id, name, minutes }));
  }

  async slots(eventTypeId: string | number, from: string, to: string, timeZone: string): Promise<string[]> {
    const q = new URLSearchParams({ eventTypeId: String(eventTypeId), start: from, end: to, timeZone });
    const d = await this.request<Record<string, ({ start: string } | string)[]>>("GET", `/slots?${q}`, "2024-09-04");
    return Object.values(d ?? {})
      .flat()
      .map((s) => (typeof s === "string" ? s : s.start))
      .filter(Boolean);
  }

  /** The event type's name and booking questions (GET /event-types/{id}). */
  async questions(eventTypeId: string | number): Promise<{ name: string; questions: Question[] }> {
    const d = await this.request<{ title?: string; bookingFields?: Question[] }>("GET", `/event-types/${encodeURIComponent(String(eventTypeId))}`, "2024-06-14");
    return { name: d?.title ?? "Meeting", questions: Array.isArray(d?.bookingFields) ? d.bookingFields : [] };
  }

  async book(o: { calendarId: string | number; start: string; name: string; timeZone: string; email?: string; phone?: string; metadata?: Record<string, string> }): Promise<{ id: string; start: string }> {
    // Answer the event type's required questions; one a call can't answer is a setup problem, said as such.
    const { name: eventName, questions } = await this.questions(o.calendarId).catch(() => ({ name: "Meeting", questions: [] as Question[] }));
    const { responses, missing } = questionAnswers(questions, { eventName, name: o.name });
    if (missing.length) throw new CalendarSetupError(`Cal.com's "${eventName}" asks for ${missing.map((m) => `"${m}"`).join(", ")} before it books, which a call can't fill in. Make ${missing.length === 1 ? "that question" : "those questions"} optional in Cal.com.`);
    const d = await this.request<{ uid: string; start: string }>("POST", "/bookings", "2024-08-13", {
      start: new Date(o.start).toISOString(),
      eventTypeId: Number(o.calendarId),
      attendee: { name: o.name, timeZone: o.timeZone, ...(o.email ? { email: o.email } : {}), ...(o.phone ? { phoneNumber: o.phone } : {}) },
      ...(Object.keys(responses).length ? { bookingFieldsResponses: responses } : {}),
      ...(o.metadata ? { metadata: o.metadata } : {}),
    });
    return { id: d.uid, start: d.start };
  }

  async upcoming(eventTypeId: string | number, who: { phone?: string; email?: string }): Promise<{ id: string; start: string }[]> {
    if (!who.phone && !who.email) return [];
    const q = new URLSearchParams({ status: "upcoming", eventTypeId: String(eventTypeId), take: "100", sortStart: "asc", ...(who.email && !who.phone ? { attendeeEmail: who.email } : {}) });
    const d = await this.request<{ uid: string; start: string; attendees?: { email?: string; phoneNumber?: string }[] }[]>("GET", `/bookings?${q}`, "2024-08-13");
    const email = who.email?.toLowerCase();
    return (Array.isArray(d) ? d : [])
      .filter((b) => (b.attendees ?? []).some((a) => (who.phone && a.phoneNumber?.replace(/[^\d+]/g, "") === who.phone) || (email && a.email?.toLowerCase() === email)))
      .map((b) => ({ id: b.uid, start: b.start }));
  }

  async reschedule(uid: string, start: string): Promise<{ id: string; start: string }> {
    const d = await this.request<{ uid: string; start: string }>("POST", `/bookings/${encodeURIComponent(uid)}/reschedule`, "2024-08-13", { start: new Date(start).toISOString(), reschedulingReason: "Changed on a phone call" });
    return { id: d.uid, start: d.start };
  }

  async cancel(uid: string, reason: string): Promise<void> {
    await this.request("POST", `/bookings/${encodeURIComponent(uid)}/cancel`, "2024-08-13", { cancellationReason: reason.slice(0, 300) || "Cancelled on a phone call" });
  }
}
