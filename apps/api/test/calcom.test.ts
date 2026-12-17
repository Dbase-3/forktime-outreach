import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Types, type Model } from "mongoose";
import request from "supertest";
import { signRuntime } from "../src/common/runtime-signature";
import { startApp, withWorkspace } from "./helpers";

// A stand-in for Cal.com's API v2: checks the key and each endpoint's version
// header (as the real one falls back to old behaviour without it), and keeps
// what it was asked.
const seen: { slots: URLSearchParams[]; bookings: Record<string, unknown>[] } = { slots: [], bookings: [] };
const VERSIONS: Record<string, string | undefined> = { "/v2/me": undefined, "/v2/event-types": "2024-06-14", "/v2/slots": "2024-09-04", "/v2/bookings": "2024-08-13" };
const changes: { path: string; body: Record<string, unknown> }[] = [];
// The event type's booking questions (GET /v2/event-types/11); tests change them.
let questions: { slug: string; type?: string; label?: string; required: boolean; hidden?: boolean }[] = [];

function fakeCalCom(): Server {
  return createServer(async (req: IncomingMessage, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const send = (status: number, body: unknown) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(body)));
    if (req.headers.authorization !== "Bearer cal_live_good") return send(401, { status: "error", error: { message: "Invalid API key" } });
    if (VERSIONS[url.pathname] && req.headers["cal-api-version"] !== VERSIONS[url.pathname]) return send(400, { status: "error", error: { message: "wrong version" } });
    if (url.pathname === "/v2/me") return send(200, { status: "success", data: { id: 1, email: "owner@clinic.test", username: "clinic", timeZone: "Australia/Sydney" } });
    if (url.pathname === "/v2/event-types/11") {
      if (req.headers["cal-api-version"] !== "2024-06-14") return send(400, { status: "error", error: { message: "wrong version" } });
      return send(200, { status: "success", data: { id: 11, title: "Intro call", lengthInMinutes: 30, bookingFields: [{ slug: "name", required: true }, { slug: "email", required: true }, ...questions] } });
    }
    if (url.pathname === "/v2/event-types")
      return send(200, { status: "success", data: [{ id: 11, title: "Intro call", lengthInMinutes: 30, hidden: false }, { id: 12, title: "Secret", lengthInMinutes: 15, hidden: true }] });
    if (url.pathname === "/v2/slots") {
      seen.slots.push(url.searchParams);
      const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
      // Like Cal.com, only the days asked for (start and end are both days, end included).
      if (day < (url.searchParams.get("start") ?? "") || day > (url.searchParams.get("end") ?? "9999")) return send(200, { status: "success", data: {} });
      return send(200, { status: "success", data: { [day]: [{ start: `${day}T09:00:00.000+11:00` }, { start: `${day}T10:30:00.000+11:00` }] } });
    }
    if (url.pathname === "/v2/bookings" && req.method === "GET") {
      if (req.headers["cal-api-version"] !== "2024-08-13" || url.searchParams.get("status") !== "upcoming") return send(400, { status: "error", error: { message: "bad list" } });
      const soon = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
      return send(200, { status: "success", data: [
        { uid: "bk_mine", start: `${soon}T00:00:00.000Z`, attendees: [{ name: "Ann", phoneNumber: "+61400111222" }] },
        { uid: "bk_other", start: `${soon}T02:00:00.000Z`, attendees: [{ name: "Ann", phoneNumber: "+61499999999" }] },
      ] });
    }
    const change = url.pathname.match(/^\/v2\/bookings\/([^/]+)\/(reschedule|cancel)$/);
    if (change && req.method === "POST") {
      if (req.headers["cal-api-version"] !== "2024-08-13") return send(400, { status: "error", error: { message: "wrong version" } });
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw || "{}");
      changes.push({ path: url.pathname, body });
      return send(200, { status: "success", data: change[2] === "reschedule" ? { uid: "bk_moved", start: body.start } : { uid: change[1], status: "cancelled" } });
    }
    if (url.pathname === "/v2/bookings" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      seen.bookings.push(body);
      if (body.attendee.name === "Needs Email" && !body.attendee.email) return send(400, { status: "error", error: { message: "attendee email is required" } });
      // Cal.com's own answer when a required booking question is left blank (seen on a production call, 2026-12-04).
      for (const q of questions) if (q.required && !q.hidden && q.slug !== "rescheduleReason" && !body.bookingFieldsResponses?.[q.slug]) return send(400, { status: "error", error: { message: `responses - {${q.slug}}error_required_field, ` } });
      return send(201, { status: "success", data: { uid: "bk_1", start: body.start, status: "accepted" } });
    }
    send(404, { status: "error", error: { message: "not found" } });
  });
}

const KEY = "k".repeat(40);
let app: INestApplication;
let stop: () => Promise<void>;
let cal: Server;
beforeAll(async () => {
  cal = fakeCalCom();
  await new Promise<void>((r) => cal.listen(0, "127.0.0.1", r));
  process.env.CALCOM_API_URL = `http://127.0.0.1:${(cal.address() as AddressInfo).port}/v2`;
  process.env.INTEGRATIONS_KEY = "ab".repeat(32);
  process.env.AGENT_RUNTIME_KEY = KEY;
  process.env.LIVEKIT_URL = "";
  ({ app, stop } = await startApp());
});
afterAll(async () => {
  await stop();
  cal.close();
});

const signedPost = (path: string, body: object) => {
  const raw = JSON.stringify(body);
  return request(app.getHttpServer()).post(path).set("content-type", "application/json").set("x-runtime-signature", signRuntime(KEY, "POST", path, raw)).send(raw);
};

/** A workspace whose first agent has a Book step on Cal.com, and a live call on it. */
/** An outbound test call to a contact (their own time zone set), on the same Sydney agent. */
async function outboundBookingCall(contactZone: string | null) {
  const made = await bookingCall(true);
  const calls: Model<{ workspaceId: Types.ObjectId }> = app.get(getModelToken("Call"));
  const call = (await calls.findById(made.callId).lean())!;
  const contacts: Model<unknown> = app.get(getModelToken("Contact"));
  const contact = (await contacts.create({ workspaceId: call.workspaceId, name: "Tom Hill", phone: "+61400111333", phoneE164: "+61400111333", groups: [], fields: {}, timezone: contactZone })) as unknown as { _id: Types.ObjectId };
  await calls.updateOne({ _id: new Types.ObjectId(made.callId) }, { $set: { direction: "outbound", toNumber: "+61400111333", contactId: contact._id }, $unset: { fromNumber: 1 } });
  return made;
}

async function bookingCall(connect: boolean, fromNumber: string | null = "+61400111222") {
  const { agent, ws, id } = await withWorkspace(app, `cal${Math.random()}@example.com`, { sample: true, name: "Bright Smile" });
  if (connect) await agent.put(`${ws}/integrations/calcom`).send({ apiKey: "cal_live_good" }).expect(200);
  const agents: Model<{ draft: { steps: unknown[]; timezone: string } }> = app.get(getModelToken("Agent"));
  const flowId = (await agent.get(`${ws}/agents`)).body[0].id;
  const a = (await agents.findById(flowId).lean())!;
  const draft = { ...a.draft, timezone: "Australia/Sydney", steps: [{ id: "bk", kind: "action", action: "book", detail: "Intro call", integration: "calcom" }, { id: "e1", kind: "end", outcome: "booked", text: "See you then." }] };
  const calls: Model<unknown> = app.get(getModelToken("Call"));
  const call = (await calls.create({ workspaceId: new Types.ObjectId(id), agentId: new Types.ObjectId(flowId), direction: "inbound", startedAt: new Date(), live: true, test: true, ...(fromNumber ? { fromNumber } : {}), config: draft })) as unknown as { _id: Types.ObjectId };
  return { agent, ws, callId: String(call._id) };
}

describe("connecting Cal.com with an API key", () => {
  it("refuses a key Cal.com doesn't accept, and keeps nothing", async () => {
    const { agent, ws } = await withWorkspace(app, "calbad@example.com");
    const res = await agent.put(`${ws}/integrations/calcom`).send({ apiKey: "cal_live_wrong" }).expect(422);
    expect(res.body.error.message).toMatch(/didn't accept that key/);
    expect((await agent.get(`${ws}/integrations`)).body).toEqual([]);
  });

  it("checks the key, names the account, picks the first visible event type, and stores the key sealed", async () => {
    const { agent, ws, id } = await withWorkspace(app, "calgood@example.com");
    const res = await agent.put(`${ws}/integrations/calcom`).send({ apiKey: "cal_live_good" }).expect(200);
    expect(res.body).toMatchObject({ id: "calcom", connected: true, account: "owner@clinic.test", eventType: { id: 11, name: "Intro call", minutes: 30 } });
    expect(JSON.stringify(res.body)).not.toContain("cal_live_good");
    expect(JSON.stringify((await agent.get(`${ws}/integrations`)).body)).not.toContain("cal_live_good");
    const integrations: Model<{ secret?: string }> = app.get(getModelToken("Integration"));
    const doc = await integrations.findOne({ workspaceId: new Types.ObjectId(id), providerId: "calcom" }).select("+secret").lean();
    expect(doc?.secret).toMatch(/^v1:/);
    expect(doc?.secret).not.toContain("cal_live_good");
  });

  it("lists only visible event types and books into the one picked", async () => {
    const { agent, ws } = await withWorkspace(app, "calpick@example.com");
    await agent.put(`${ws}/integrations/calcom`).send({ apiKey: "cal_live_good" }).expect(200);
    expect((await agent.get(`${ws}/integrations/calcom/event-types`).expect(200)).body).toEqual([{ id: 11, name: "Intro call", minutes: 30 }]);
    await agent.put(`${ws}/integrations/calcom/event-type`).send({ id: 12 }).expect(422);
    expect((await agent.put(`${ws}/integrations/calcom/event-type`).send({ id: 11 }).expect(200)).body.eventType.id).toBe(11);
  });

  it("a Cal.com saved by name only (before keys) doesn't count as connected", async () => {
    const { agent, ws, id } = await withWorkspace(app, "calold@example.com");
    const integrations: Model<unknown> = app.get(getModelToken("Integration"));
    await integrations.create({ workspaceId: new Types.ObjectId(id), providerId: "calcom", connected: true, account: "old" });
    expect((await agent.get(`${ws}/integrations`)).body[0].connected).toBe(false);
  });
});

describe("booking during a call", () => {
  it("the call's setup names the calendar it books into", async () => {
    const { callId } = await bookingCall(true);
    const path = `/runtime/calls/${callId}`;
    const cfg = (await request(app.getHttpServer()).get(path).set("x-runtime-signature", signRuntime(KEY, "GET", path, "")).expect(200)).body;
    expect(cfg.calendar).toEqual({ provider: "calcom", name: "Cal.com", eventType: "Intro call" });
  });

  it("gives free times in the agent's time zone with the exact values to book", async () => {
    const { callId } = await bookingCall(true);
    const res = await signedPost(`/runtime/calls/${callId}/calendar/times`, {}).expect(200);
    expect(res.body.text).toMatch(/30 minutes each/);
    expect(res.body.text).toMatch(/9 am \[\d{4}-\d{2}-\d{2}T09:00:00\+11:00\], 10:30 am \[/); // the zone's own clock time (core localIso)
    const q = seen.slots.at(-1)!;
    expect(q.get("eventTypeId")).toBe("11");
    expect(q.get("timeZone")).toBe("Australia/Sydney");
  });

  it("a day they asked for with nothing free looks two more weeks ahead and says so, never \"for a few weeks\" unchecked (Hannah, 2026-12-17)", async () => {
    const { callId } = await bookingCall(true);
    const dayAfter = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    // The only free day is in two days: asking for tomorrow alone finds it in the next look, named as later.
    const later = await signedPost(`/runtime/calls/${callId}/calendar/times`, { from: dayAfter(1), days: 1 }).expect(200);
    expect(later.body.text).toMatch(/^Nothing is free from \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\. The next free times are later:/);
    expect(later.body.text).toMatch(/9 am \[/);
    // Asking from after it: nothing in either look, and the answer names the days that were checked.
    const none = await signedPost(`/runtime/calls/${callId}/calendar/times`, { from: dayAfter(3), days: 7 }).expect(200);
    expect(none.body.text).toMatch(/^No free times from \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\./);
    expect(none.body.text).not.toMatch(/few weeks/);
  });

  it("books in the caller's name with the call's number, and says when", async () => {
    const { callId } = await bookingCall(true);
    const start = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10) + "T09:00:00.000+11:00";
    const res = await signedPost(`/runtime/calls/${callId}/calendar/book`, { start, name: "Ann Lee" }).expect(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(res.body.when).toMatch(/ at 9 am$/);
    expect(seen.bookings.at(-1)).toMatchObject({ eventTypeId: 11, start: new Date(start).toISOString(), attendee: { name: "Ann Lee", timeZone: "Australia/Sydney", phoneNumber: "+61400111222" }, metadata: { mintiCallId: callId, test: "yes" } });
  });

  it("never asks for an email (owner 2026-12-16): no number and no email = no times, nothing sent; a browser test call books under the tester's email", async () => {
    const { callId } = await bookingCall(true, null);
    const times = await signedPost(`/runtime/calls/${callId}/calendar/times`, {}).expect(200);
    expect(times.body.text).toMatch(/no number or email for them.*team will confirm/);
    expect(times.body.text).toMatch(/Don't offer times or ask for their email/);
    const before = seen.bookings.length;
    const start = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10) + "T09:00:00.000+11:00";
    const res = await signedPost(`/runtime/calls/${callId}/calendar/book`, { start, name: "Ann Lee" }).expect(200);
    expect(res.body).toMatchObject({ ok: false, text: expect.stringMatching(/Don't offer times or ask for their email/) });
    expect(seen.bookings.length).toBe(before);
    // The tester of a browser call: the booking goes out on their own sign-in email.
    await app.get(getModelToken("Call")).updateOne({ _id: new Types.ObjectId(callId) }, { $set: { testerEmail: "owner@example.com" } });
    expect((await signedPost(`/runtime/calls/${callId}/calendar/times`, {}).expect(200)).body.text).toMatch(/30 minutes each/);
    expect((await signedPost(`/runtime/calls/${callId}/calendar/book`, { start, name: "Ann Lee" }).expect(200)).body.ok).toBe(true);
    expect(seen.bookings.at(-1)).toMatchObject({ attendee: { name: "Ann Lee", email: "owner@example.com" } });
    // With the number on the call, nothing is said about it.
    const withNumber = await bookingCall(true);
    expect((await signedPost(`/runtime/calls/${withNumber.callId}/calendar/times`, {}).expect(200)).body.text).not.toMatch(/no number or email/);
  });

  it("answers the event type's required title and notes questions (a required title refused every booking from a call)", async () => {
    questions = [{ slug: "title", required: true }, { slug: "notes", required: true }, { slug: "rescheduleReason", required: true }];
    const { callId } = await bookingCall(true);
    const start = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10) + "T09:00:00.000+11:00";
    const res = await signedPost(`/runtime/calls/${callId}/calendar/book`, { start, name: "Ann Lee" }).expect(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(seen.bookings.at(-1)).toMatchObject({ bookingFieldsResponses: { title: "Intro call with Ann Lee", notes: expect.any(String) } });
    questions = [];
  });

  it("a required question a call can't answer is a setup problem: no other times offered, and it's on the transcript", async () => {
    questions = [{ slug: "company-size", type: "text", label: "Company size", required: true }];
    const { callId } = await bookingCall(true);
    const before = seen.bookings.length;
    const res = await signedPost(`/runtime/calls/${callId}/calendar/book`, { start: new Date(Date.now() + 2 * 86_400_000).toISOString(), name: "Ann Lee" }).expect(200);
    expect(res.body.ok).toBe(false);
    // Final (owner's call 2026-12-18): the agent ends the booking step as not booked; no reason is given to the caller.
    expect(res.body).toMatchObject({ ok: false, final: true });
    expect(res.body.text).toMatch(/don't call book_time again or offer other times/);
    expect(res.body.text).toMatch(/Never say it's booked/);
    expect(seen.bookings.length).toBe(before); // never sent: Cal.com would only refuse it
    const call = await app.get(getModelToken("Call")).findById(callId).lean();
    expect(call.transcript.at(-1)).toMatchObject({ who: "action", text: expect.stringMatching(/^Not booked: Cal\.com's "Intro call" asks for "Company size"/) });
    questions = [];
  });

  it("on a call we place, free times and the booking are in the person's own time zone (owner 2026-12-04)", async () => {
    const { callId } = await outboundBookingCall("America/Toronto");
    const times = await signedPost(`/runtime/calls/${callId}/calendar/times`, {}).expect(200);
    expect(seen.slots.at(-1)!.get("timeZone")).toBe("America/Toronto");
    expect(times.body.text).toMatch(/^Free times in their own time zone \(Toronto\).*"your time"/);
    expect(times.body.text).not.toMatch(/say the times are/);
    const start = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10) + "T09:00:00.000+11:00";
    const booked = await signedPost(`/runtime/calls/${callId}/calendar/book`, { start, name: "Tom Hill" }).expect(200);
    expect(booked.body.ok).toBe(true);
    expect(seen.bookings.at(-1)).toMatchObject({ attendee: { name: "Tom Hill", timeZone: "America/Toronto" } });
    // 9 am Sydney (+11) = 5 pm the day before in Toronto (-5): said as their time, and both clocks on the transcript (2026-12-18).
    expect(booked.body.when).toMatch(/ at 5 pm your time$/);
    expect(booked.body.line).toMatch(/ at 5 pm Toronto time \(\w+ \d+ \w+ at 9 am Sydney\)$/);
  });

  it("with no time zone and a number that doesn't pin one, or on a call to the business, it stays on the agent's clock", async () => {
    const { callId } = await outboundBookingCall(null); // an Australian mobile: no single zone
    const times = await signedPost(`/runtime/calls/${callId}/calendar/times`, {}).expect(200);
    expect(seen.slots.at(-1)!.get("timeZone")).toBe("Australia/Sydney");
    expect(times.body.text).toMatch(/^Free times in Sydney time/);
    const inbound = await bookingCall(true);
    await signedPost(`/runtime/calls/${inbound.callId}/calendar/times`, {}).expect(200);
    expect(seen.slots.at(-1)!.get("timeZone")).toBe("Australia/Sydney");
  });

  it("a calendar that demands an email (Cal.com\'s \"{email}error_required_field\") is never answered by asking: the team confirms", async () => {
    questions = [{ slug: "email", required: true }];
    const { callId } = await bookingCall(true);
    const res = await signedPost(`/runtime/calls/${callId}/calendar/book`, { start: new Date(Date.now() + 2 * 86_400_000).toISOString(), name: "Bo Lee" }).expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.text).toMatch(/team will confirm/);
    expect(res.body.final).toBe(true);
    expect(res.body.text).toMatch(/don't mention the calendar, the system or an email/);
    questions = [];
  });

  it("when the event type needs an email, the model isn't told to ask for one", async () => {
    const { callId } = await bookingCall(true);
    const res = await signedPost(`/runtime/calls/${callId}/calendar/book`, { start: new Date(Date.now() + 86_400_000).toISOString(), name: "Needs Email" }).expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.text).not.toMatch(/Ask for their email/);
    expect(res.body.text).toMatch(/team will confirm/);
  });

  it("without a connection, the model hears the team will confirm (no error)", async () => {
    const { callId } = await bookingCall(false);
    const res = await signedPost(`/runtime/calls/${callId}/calendar/times`, {}).expect(200);
    expect(res.body.text).toMatch(/isn't connected/);
  });
});

describe("changing a booking the caller already has", () => {
  it("finds only bookings with this caller's number, and moves or cancels only those", async () => {
    const { callId } = await bookingCall(true);
    const found = (await signedPost(`/runtime/calls/${callId}/calendar/mine`, {}).expect(200)).body.text;
    expect(found).toMatch(/Sydney time/);
    expect(found).toContain("[bk_mine]");
    expect(found).not.toContain("bk_other");
    // Someone else's booking can't be touched, even with its id.
    expect((await signedPost(`/runtime/calls/${callId}/calendar/change`, { change: "cancel", id: "bk_other" }).expect(200)).body).toMatchObject({ ok: false });
    const start = new Date(Date.now() + 4 * 86_400_000).toISOString();
    const moved = (await signedPost(`/runtime/calls/${callId}/calendar/change`, { change: "move", id: "bk_mine", start }).expect(200)).body;
    expect(moved).toMatchObject({ ok: true });
    expect(changes.at(-1)).toMatchObject({ path: "/v2/bookings/bk_mine/reschedule", body: { start } });
    // The moved booking (a new uid on Cal.com) can be cancelled on the same call.
    expect((await signedPost(`/runtime/calls/${callId}/calendar/change`, { change: "cancel", id: "bk_moved", reason: "can't make it" }).expect(200)).body).toMatchObject({ ok: true, text: "Cancelled." });
    expect(changes.at(-1)).toEqual({ path: "/v2/bookings/bk_moved/cancel", body: { cancellationReason: "can't make it" } });
  });

  it("won't look up bookings by an email the caller just says (someone else's bookings stay private, review 2026-12-02)", async () => {
    const { callId } = await bookingCall(true);
    const res = (await signedPost(`/runtime/calls/${callId}/calendar/mine`, { email: "someone.else@example.com" }).expect(200)).body.text;
    expect(res).toMatch(/only be found by the number they're calling from or the email already on file/);
    expect(res).not.toContain("bk_");
    // Nothing found that way can be changed either.
    expect((await signedPost(`/runtime/calls/${callId}/calendar/change`, { change: "cancel", id: "bk_other" }).expect(200)).body).toMatchObject({ ok: false });
  });
});
