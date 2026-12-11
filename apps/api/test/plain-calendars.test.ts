import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { defaultBookingHours } from "@outreach/core/booking-hours";
import type { Model } from "mongoose";
import { GoogleCalendar } from "../src/modules/integrations/google-calendar";
import { OAuthToken, readState, signState } from "../src/modules/integrations/oauth";
import { MINTI_PROP, Outlook } from "../src/modules/integrations/outlook";
import { ProviderError } from "../src/modules/integrations/providers";
import { startApp, withWorkspace } from "./helpers";

// Google Calendar and Outlook, connected by signing in (owner 2026-12-11, AppSumo build step 5). The providers are
// faked at fetch: what's checked is what we ask them and what we do with the answers.

type Seen = { method: string; url: string; body: unknown; headers: Record<string, string> };
const realFetch = global.fetch;
let seen: Seen[] = [];
let answer: (s: Seen) => { status?: number; json?: unknown } = () => ({ json: {} });

beforeEach(() => {
  seen = [];
  global.fetch = (async (url: string | URL, init?: RequestInit) => {
    const raw = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    let body: unknown = raw;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = Object.fromEntries(new URLSearchParams(raw));
    }
    const s = { method: init?.method ?? "GET", url: String(url), body, headers: (init?.headers ?? {}) as Record<string, string> };
    seen.push(s);
    const a = String(url).includes("/token") ? { json: { access_token: "at_1", expires_in: 3600 } } : answer(s);
    return new Response(a.json === undefined ? "" : JSON.stringify(a.json), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});
afterAll(() => {
  global.fetch = realFetch;
});

const SYD = "Australia/Sydney"; // UTC+11 in December
const hours = { ...defaultBookingHours(SYD), noticeMinutes: 0 };
const app = { clientId: "id", clientSecret: "secret" };
// A date well ahead, so "now" is never inside it: Monday 14 December next year.
const MON = "2027-12-13";
const at = (local: string) => new Date(`${local}+11:00`).toISOString();

describe("the sign-in state", () => {
  const key = Buffer.alloc(32, 7);
  it("is ours, names the workspace and who started it, and runs out", () => {
    const raw = signState(key, { ws: "w1", provider: "outlook", user: "u1" }, 1_000);
    expect(readState(key, raw, 2_000)).toMatchObject({ ws: "w1", provider: "outlook", user: "u1" });
    expect(readState(key, raw, 1_000 + 16 * 60_000)).toBeNull();
    expect(readState(Buffer.alloc(32, 8), raw, 2_000)).toBeNull();
    expect(readState(key, raw.replace(/^./, "x"), 2_000)).toBeNull();
  });
});

describe("Google Calendar", () => {
  const cal = () => new GoogleCalendar(new OAuthToken("google_calendar", app, `rt_${Math.random()}`), hours, "primary");

  it("offers the booking hours minus what's busy", async () => {
    answer = (s) => (s.url.endsWith("/freeBusy") ? { json: { calendars: { primary: { busy: [{ start: at(`${MON}T12:00:00`), end: at(`${MON}T13:00:00`) }] } } } } : { json: {} });
    const slots = await cal().slots("primary", MON, MON, SYD);
    expect(slots[0]).toBe(at(`${MON}T09:00:00`));
    expect(slots).not.toContain(at(`${MON}T12:00:00`));
    expect(slots).toContain(at(`${MON}T13:00:00`));
    expect(seen.find((s) => s.url.endsWith("/freeBusy"))!.headers.Authorization).toBe("Bearer at_1");
  });

  it("books a free time, invites the caller, and marks it ours; a taken or closed time is refused", async () => {
    answer = (s) => (s.url.endsWith("/freeBusy") ? { json: { calendars: { primary: { busy: [{ start: at(`${MON}T12:00:00`), end: at(`${MON}T13:00:00`) }] } } } } : s.method === "POST" ? { json: { id: "ev1", start: { dateTime: at(`${MON}T10:00:00`) } } } : { json: {} });
    const c = cal();
    const booked = await c.book({ calendarId: "primary", minutes: 30, start: at(`${MON}T10:00:00`), name: "Sam Lee", timeZone: SYD, email: "Sam@Example.com", phone: "+61412000111", metadata: { mintiCallId: "c1" } });
    expect(booked).toEqual({ id: "ev1", start: at(`${MON}T10:00:00`) });
    const insert = seen.find((s) => s.method === "POST" && s.url.includes("/events"))!;
    expect(insert.url).toContain("/calendars/primary/events?sendUpdates=all");
    expect(insert.body).toMatchObject({ summary: "Sam Lee (booked by phone)", attendees: [{ email: "Sam@Example.com", displayName: "Sam Lee" }], extendedProperties: { private: { minti: "yes", mintiPhone: "+61412000111", mintiEmail: "sam@example.com", mintiCall: "c1" } } });
    await expect(c.book({ calendarId: "primary", minutes: 30, start: at(`${MON}T12:30:00`), name: "Sam", timeZone: SYD })).rejects.toThrow(/just taken/);
    await expect(c.book({ calendarId: "primary", minutes: 30, start: at(`${MON}T18:00:00`), name: "Sam", timeZone: SYD })).rejects.toThrow(/isn't one this calendar takes bookings at/);
  });

  it("finds only our bookings for this caller's number or email, and won't touch anyone else's", async () => {
    const mine = { id: "ev1", start: { dateTime: at(`${MON}T10:00:00`) }, end: { dateTime: at(`${MON}T10:30:00`) }, extendedProperties: { private: { minti: "yes", mintiPhone: "+61412000111" } } };
    const other = { id: "ev2", start: { dateTime: at(`${MON}T11:00:00`) }, end: { dateTime: at(`${MON}T11:30:00`) }, extendedProperties: { private: { minti: "yes", mintiPhone: "+61499999999" } } };
    answer = (s) => (s.url.includes("privateExtendedProperty=minti%3Dyes") ? { json: { items: [mine, other] } } : s.url.includes("/events/ev3") ? { json: { id: "ev3", start: mine.start, end: mine.end } } : { json: {} });
    expect(await cal().upcoming("primary", { phone: "+61412000111" })).toEqual([{ id: "ev1", start: at(`${MON}T10:00:00`) }]);
    expect(await cal().upcoming("primary", {})).toEqual([]);
    // ev3 has no mark: not ours, never cancelled.
    await expect(cal().cancel("ev3", "x")).rejects.toThrow(/isn't in the calendar/);
    expect(seen.some((s) => s.method === "DELETE")).toBe(false);
  });

  it("says plainly when the sign-in was withdrawn", async () => {
    global.fetch = (async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })) as typeof fetch;
    await expect(cal().calendars()).rejects.toThrow(new ProviderError("Google Calendar's sign-in has run out or was withdrawn. Connect it again on Integrations.", 401));
  });
});

describe("Outlook", () => {
  const cal = () => new Outlook(new OAuthToken("outlook", app, `rt_${Math.random()}`), hours, "cal1");
  const utc = (iso: string) => ({ dateTime: iso.replace("Z", "").replace(/\.\d+$/, ".0000000"), timeZone: "UTC" });

  it("reads busy times across pages, ignoring free and cancelled ones, in UTC", async () => {
    answer = (s) =>
      s.url.includes("page2")
        ? { json: { value: [{ start: utc(at(`${MON}T15:00:00`)), end: utc(at(`${MON}T16:00:00`)), showAs: "busy" }] } }
        : s.url.includes("/calendarView")
          ? { json: { value: [{ start: utc(at(`${MON}T09:00:00`)), end: utc(at(`${MON}T10:00:00`)), showAs: "free" }, { start: utc(at(`${MON}T11:00:00`)), end: utc(at(`${MON}T12:00:00`)), isCancelled: true }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/page2" } }
          : { json: {} };
    const slots = await cal().slots("cal1", MON, MON, SYD);
    expect(slots).toContain(at(`${MON}T09:00:00`));
    expect(slots).toContain(at(`${MON}T11:00:00`));
    expect(slots).not.toContain(at(`${MON}T15:00:00`));
    expect(seen[1].headers.Prefer).toBe('outlook.timezone="UTC"');
  });

  it("books with our mark and cancels an invited booking (a plain one is deleted)", async () => {
    answer = (s) =>
      s.url.includes("/calendarView")
        ? { json: { value: [] } }
        : s.method === "POST" && s.url.endsWith("/events")
          ? { json: { id: "m1", start: utc(at(`${MON}T10:00:00`)) } }
          : s.url.includes("/me/events/m1?")
            ? { json: { id: "m1", start: utc(at(`${MON}T10:00:00`)), end: utc(at(`${MON}T10:30:00`)), attendees: [{}], singleValueExtendedProperties: [{ id: MINTI_PROP, value: '{"phone":"+61412000111"}' }] } }
            : { json: {} };
    const c = cal();
    expect(await c.book({ calendarId: "cal1", minutes: 30, start: at(`${MON}T10:00:00`), name: "Sam", timeZone: SYD, email: "sam@example.com" })).toEqual({ id: "m1", start: at(`${MON}T10:00:00`) });
    const insert = seen.find((s) => s.method === "POST" && s.url.endsWith("/me/calendars/cal1/events"))!;
    expect(insert.body).toMatchObject({ subject: "Sam (booked by phone)", start: { timeZone: "UTC" }, attendees: [{ emailAddress: { address: "sam@example.com", name: "Sam" }, type: "required" }], singleValueExtendedProperties: [{ id: MINTI_PROP }] });
    await c.cancel("m1", "They can't make it");
    expect(seen.find((s) => s.url.endsWith("/me/events/m1/cancel"))?.body).toEqual({ comment: "They can't make it" });
  });
});

describe("connecting by signing in", () => {
  let nest: INestApplication;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    process.env.INTEGRATIONS_KEY = "ab".repeat(32);
    process.env.GOOGLE_CLIENT_ID = "gid";
    process.env.GOOGLE_CLIENT_SECRET = "gsecret";
    global.fetch = realFetch; // the test database starts with the real one
    ({ app: nest, stop } = await startApp());
  });
  afterAll(async () => {
    for (const k of ["INTEGRATIONS_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) delete process.env[k];
    await stop();
  });

  it("offers only the calendars this server has keys for, signs in, and keeps the sign-in sealed", async () => {
    const { agent, ws, id } = await withWorkspace(nest, "gcal@example.com", { sample: true });
    expect((await agent.get(`${ws}/integrations/sign-in`).expect(200)).body).toEqual({ providers: ["google_calendar"] });
    await agent.post(`${ws}/integrations/outlook/sign-in`).expect(422);
    const { url } = (await agent.post(`${ws}/integrations/google_calendar/sign-in`).expect(201)).body as { url: string };
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("redirect_uri")).toBe("http://localhost:3200/api/v1/integrations/oauth/callback");
    expect(u.searchParams.get("access_type")).toBe("offline");

    const idToken = `x.${Buffer.from(JSON.stringify({ email: "owner@gmail.com" })).toString("base64url")}.y`;
    const fake = global.fetch;
    global.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) return new Response(JSON.stringify({ access_token: "at_9", refresh_token: "rt_9", expires_in: 3600, id_token: idToken }));
      if (url.includes("/calendarList")) return new Response(JSON.stringify({ items: [{ id: "team@group.calendar.google.com", summary: "Team" }, { id: "owner@gmail.com", summary: "owner@gmail.com", primary: true }] }));
      return fake(input, init);
    }) as typeof fetch;
    const back = await agent.get(`/integrations/oauth/callback?code=c0de&state=${encodeURIComponent(u.searchParams.get("state")!)}`).expect(302);
    global.fetch = fake;
    expect(back.headers.location).toBe("http://localhost:3200/integrations?connected=google_calendar");

    const list = (await agent.get(`${ws}/integrations`).expect(200)).body as { id: string; connected: boolean; account?: string; eventType?: unknown; booking?: { zone: string } }[];
    const g = list.find((i) => i.id === "google_calendar")!;
    expect(g).toMatchObject({ connected: true, account: "owner@gmail.com", eventType: { id: "owner@gmail.com", minutes: 30 }, booking: { minutes: 30, days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" } });
    const stored = await (nest.get(getModelToken("Integration")) as Model<{ secret?: string }>).findOne({ providerId: "google_calendar" }).select("+secret").lean();
    expect(stored!.secret).toMatch(/^v1:/);
    expect(stored!.secret).not.toContain("rt_9");

    // Hours: an hour-long booking, Tuesdays and Thursdays, 10 to 2.
    const set = await agent.put(`${ws}/integrations/google_calendar/booking`).send({ minutes: 60, days: [2, 4], from: "10:00", to: "14:00", noticeMinutes: 60 }).expect(200);
    expect(set.body).toMatchObject({ booking: { minutes: 60, days: [2, 4], from: "10:00", to: "14:00" }, eventType: { minutes: 60 } });
    await agent.put(`${ws}/integrations/google_calendar/booking`).send({ minutes: 60, days: [2], from: "14:00", to: "10:00", noticeMinutes: 0 }).expect(422);
    expect(id).toBeTruthy();
  });

  it("a stale or forged sign-in ends on Integrations with the reason", async () => {
    const back = await (await withWorkspace(nest, "gcal2@example.com", { sample: true })).agent.get("/integrations/oauth/callback?code=c&state=forged.sig").expect(302);
    expect(back.headers.location).toMatch(/^http:\/\/localhost:3200\/integrations\?signin_error=That%20sign-in%20link%20ran%20out/);
    const cancelled = await (await withWorkspace(nest, "gcal3@example.com", { sample: true })).agent.get("/integrations/oauth/callback?error=access_denied").expect(302);
    expect(cancelled.headers.location).toBe("http://localhost:3200/integrations?signin=cancelled");
  });
});
