import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { Types, type Model } from "mongoose";
import request from "supertest";
import { signRuntime } from "../src/common/runtime-signature";
import { Mailer } from "../src/modules/auth/mailer";
import { SmsSender } from "../src/modules/sms/sms-sender";
import { CallerMessages } from "../src/modules/voice/caller-messages.service";
import { startApp, withWorkspace } from "./helpers";

// Texts and emails to the person on a call (owner 2026-12-11, AppSumo build step 5).

const KEY = "m".repeat(40);
let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => {
  process.env.AGENT_RUNTIME_KEY = KEY;
  process.env.LIVEKIT_URL = "";
  process.env.MINTI_MESSAGING_PROFILE_ID = "mp_test";
  process.env.TELNYX_API_KEY = "test-key";
  process.env.MOBILE_MESSAGE_API_USERNAME = "mm-user";
  process.env.MOBILE_MESSAGE_API_PASSWORD = "mm-pass";
  process.env.MINTI_SMS_SENDER_AU = "Minti";
  ({ app, stop } = await startApp());
});
afterAll(async () => {
  delete process.env.MINTI_MESSAGING_PROFILE_ID;
  delete process.env.TELNYX_API_KEY;
  delete process.env.MOBILE_MESSAGE_API_USERNAME;
  delete process.env.MOBILE_MESSAGE_API_PASSWORD;
  delete process.env.MINTI_SMS_SENDER_AU;
  await stop();
});

function signed(path: string, body: object) {
  const raw = JSON.stringify(body);
  return request(app.getHttpServer()).post(path).set("content-type", "application/json").set("x-runtime-signature", signRuntime(KEY, "POST", path, raw)).send(raw);
}

const directions = { id: "m_dir", name: "Directions", channel: "text", when: "they ask where we are", body: "Hi {first_name|there}, {business} is at 12 King St. Your booking: {booked_time|not booked yet}." };
const prices = { id: "m_prices", name: "Price list", channel: "email", when: "they ask for prices", subject: "Prices from {business}", body: "Hi {first_name|there},\n\nOur prices: https://example.com/prices" };

/** A live test call we placed (to an Australian mobile unless `to`), on an agent with the two messages and (unless `ownNumber: false`) its own number. */
let nextLine = 1000;
async function messageCall(o: { ownNumber?: boolean; to?: string; extra?: object[] } = {}) {
  const { agent, ws, id } = await withWorkspace(app, `msg${Math.random()}@example.com`, { sample: true, name: "Northside Motors" });
  const flows = (await agent.get(`${ws}/agents`)).body as { id: string }[];
  const calls = app.get(getModelToken("Call")) as Model<Record<string, unknown>>;
  const agents = app.get(getModelToken("Agent")) as Model<Record<string, unknown>>;
  const numbers = app.get(getModelToken("PhoneNumber")) as Model<Record<string, unknown>>;
  const a = (await agents.findById(flows[0].id).lean())!;
  let from: string | null = null;
  if (o.ownNumber !== false) {
    from = `+1437556${nextLine++}`; // numbers are unique across workspaces: a random one sometimes clashed
    const num = await numbers.create({ workspaceId: new Types.ObjectId(id), e164: from, display: "test", country: "CA", kind: "local", status: "active", provider: "telnyx" });
    await agents.updateOne({ _id: a._id }, { $set: { numberId: num._id } });
  }
  const config = { ...(a.draft as object), messages: [directions, prices, ...(o.extra ?? [])] };
  const call = await calls.create({ workspaceId: new Types.ObjectId(id), agentId: a._id, direction: "outbound", toNumber: o.to ?? "+61412000111", startedAt: new Date(), live: true, test: true, config, saved: { name: "Sam Lee", booked_time: "Tuesday at 10 am" } });
  return { callId: String(call._id), calls, ws, agent, from, wsId: id };
}

type Sent = { via: string } & Record<string, unknown>;
/** Swap both providers for fakes; `fail` makes one throw. Returns what was sent and a restore. */
function fakeProviders(fail: { mm?: string; telnyx?: string } = {}) {
  const sms = app.get(SmsSender);
  const real = { ...sms.transport };
  const sent: Sent[] = [];
  sms.transport.mobileMessage = async (o) => {
    if (fail.mm) throw new Error(fail.mm);
    sent.push({ via: "mm", ...o });
    return "mm_1";
  };
  sms.transport.telnyx = async (o) => {
    if (fail.telnyx) throw new Error(fail.telnyx);
    sent.push({ via: "telnyx", ...o });
    return "tx_1";
  };
  return { sent, restore: () => Object.assign(sms.transport, real) };
}

describe("texts to the caller", () => {
  it("an Australian mobile goes through Mobile Message with Minti's sender, filled in, once", async () => {
    const { callId, calls } = await messageCall();
    const { sent, restore } = fakeProviders();
    const res = await signed(`/runtime/calls/${callId}/message`, { message: "m_dir", email: "" }).expect(200);
    expect(res.body).toMatchObject({ sent: true, line: 'Sent the text "Directions" to +61412000111' });
    expect(res.body.text).toMatch(/on its way/);
    expect(sent).toEqual([{ via: "mm", to: "+61412000111", sender: "Minti", ref: callId, text: "Hi Sam, Northside Motors is at 12 King St. Your booking: Tuesday at 10 am." }]);
    expect((await calls.findById(callId).lean())!.messages).toEqual([expect.objectContaining({ id: "m_dir", channel: "text", to: "+61412000111", ref: "mm_1" })]);
    // Each message once a call.
    const again = await signed(`/runtime/calls/${callId}/message`, { message: "m_dir", email: "" }).expect(200);
    expect(again.body).toMatchObject({ sent: false, line: null });
    expect(again.body.text).toMatch(/already sent/);
    expect(sent).toHaveLength(1);
    restore();
  });

  it("an Australian mobile still goes without a number of the agent's own", async () => {
    const { callId } = await messageCall({ ownNumber: false });
    const { sent, restore } = fakeProviders();
    expect((await signed(`/runtime/calls/${callId}/message`, { message: "m_dir", email: "" }).expect(200)).body).toMatchObject({ sent: true });
    expect(sent).toEqual([expect.objectContaining({ via: "mm" })]);
    restore();
  });

  it("anywhere else goes through Telnyx from the agent's own number", async () => {
    const { callId, from } = await messageCall({ to: "+14165550123" });
    const { sent, restore } = fakeProviders();
    expect((await signed(`/runtime/calls/${callId}/message`, { message: "m_dir", email: "" }).expect(200)).body).toMatchObject({ sent: true, line: 'Sent the text "Directions" to +14165550123' });
    expect(sent).toEqual([expect.objectContaining({ via: "telnyx", from, to: "+14165550123", profileId: "mp_test" })]);
    restore();
  });

  it("Australia is held while Minti has no Australian sender, even with Telnyx set up; other countries still go", async () => {
    const sms = app.get(SmsSender);
    const env = (sms as unknown as { env: Record<string, unknown> }).env;
    const sender = env.MINTI_SMS_SENDER_AU;
    env.MINTI_SMS_SENDER_AU = undefined;
    const { sent, restore } = fakeProviders();
    const au = await messageCall();
    expect((await signed(`/runtime/calls/${au.callId}/message`, { message: "m_dir", email: "" }).expect(200)).body).toMatchObject({ sent: false, line: `Not sent: the text "Directions" (texts aren't set up yet)` });
    const ca = await messageCall({ to: "+14165550123" });
    expect((await signed(`/runtime/calls/${ca.callId}/message`, { message: "m_dir", email: "" }).expect(200)).body).toMatchObject({ sent: true });
    expect(sent).toEqual([expect.objectContaining({ via: "telnyx", to: "+14165550123" })]);
    expect(sms.ready).toEqual({ australia: false, everywhere: true });
    env.MINTI_SMS_SENDER_AU = sender;
    restore();
  });

  it("Australia is Mobile Message only: when it fails, nothing goes another way (owner 2026-12-12)", async () => {
    const { callId } = await messageCall();
    const { sent, restore } = fakeProviders({ mm: "Mobile Message 500" });
    expect((await signed(`/runtime/calls/${callId}/message`, { message: "m_dir", email: "" }).expect(200)).body).toMatchObject({ sent: false, line: 'Not sent: the text "Directions" (the phone company refused it)' });
    expect(sent).toEqual([]);
    restore();
  });

  it("isn't sent without a number of the agent's own (outside Australia), or when the phone company refuses it", async () => {
    const { restore } = fakeProviders({ mm: "down", telnyx: "10DLC not registered" });
    const none = await messageCall({ ownNumber: false, to: "+14165550123" });
    expect((await signed(`/runtime/calls/${none.callId}/message`, { message: "m_dir", email: "" }).expect(200)).body).toMatchObject({ sent: false, line: 'Not sent: the text "Directions" (the agent has no number of its own)' });
    const refused = await messageCall();
    const res = await signed(`/runtime/calls/${refused.callId}/message`, { message: "m_dir", email: "" }).expect(200);
    expect(res.body).toMatchObject({ sent: false, line: 'Not sent: the text "Directions" (the phone company refused it)' });
    restore();
  });

  it("US numbers are held (no 10DLC yet); Canada isn't (owner 2026-12-12)", async () => {
    const { sent, restore } = fakeProviders();
    const us = await messageCall({ to: "+12125550123" });
    expect((await signed(`/runtime/calls/${us.callId}/message`, { message: "m_dir", email: "" }).expect(200)).body).toMatchObject({ sent: false, line: `Not sent: the text "Directions" (texts to that country aren't switched on yet)` });
    const ca = await messageCall({ to: "+14165550124" });
    expect((await signed(`/runtime/calls/${ca.callId}/message`, { message: "m_dir", email: "" }).expect(200)).body).toMatchObject({ sent: true });
    expect(sent.map((x) => x.to)).toEqual(["+14165550124"]);
    restore();
  });

  it("a STOP reply on Telnyx reads as opted out", async () => {
    const { restore } = fakeProviders({ telnyx: "Telnyx 40300: blocked due to STOP message" });
    const { callId } = await messageCall({ to: "+14165550123" });
    const res = await signed(`/runtime/calls/${callId}/message`, { message: "m_dir", email: "" }).expect(200);
    expect(res.body).toMatchObject({ sent: false, line: `Not sent: the text "Directions" (they've asked not to be contacted)` });
    restore();
  });

  it("stops at the day's limit for the workspace", async () => {
    const { callId, wsId } = await messageCall();
    const workspaces = app.get(getModelToken("Workspace")) as Model<Record<string, unknown>>;
    const w = (await workspaces.findById(wsId).lean())! as unknown as { settings: { timezone: string } };
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: w.settings.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    await workspaces.updateOne({ _id: wsId }, { $set: { callerMessagesSent: { day, texts: 200, emails: 0 } } });
    const res = await signed(`/runtime/calls/${callId}/message`, { message: "m_dir", email: "" }).expect(200);
    expect(res.body).toMatchObject({ sent: false, line: `Not sent: the text "Directions" (today's limit for texts)` });
  });
});

describe("a text to another number they give (owner 2026-12-30)", () => {
  const card = { id: "m_card", name: "Voucher", channel: "text", when: "they say yes", body: "Your voucher: ABC", anyNumber: true };
  const post = async (callId: string, body: object) => (await signed(`/runtime/calls/${callId}/message`, body).expect(200)).body;

  it("goes there from the agent's own number, and again to a corrected one, never twice to the same", async () => {
    const { callId, from, calls } = await messageCall({ to: "+14165550123", extra: [card] });
    const { sent, restore } = fakeProviders();
    const first = await post(callId, { message: "m_card", number: "204 555 0199" });
    expect(first).toMatchObject({ sent: true, line: 'Sent the text "Voucher" to +12045550199' });
    expect(first.text).toContain("(204) 555-0199");
    expect(await post(callId, { message: "m_card", number: "(204) 555-0199" })).toMatchObject({ sent: false, line: null });
    expect(await post(callId, { message: "m_card", number: "204 555 0198" })).toMatchObject({ sent: true });
    expect(sent).toEqual([expect.objectContaining({ via: "telnyx", from, to: "+12045550199" }), expect.objectContaining({ to: "+12045550198" })]);
    expect((await calls.findById(callId).lean())!.messages).toHaveLength(2);
    restore();
  });

  it("no number given: the one they're on", async () => {
    const { callId } = await messageCall({ to: "+14165550123", extra: [card] });
    const { sent, restore } = fakeProviders();
    expect(await post(callId, { message: "m_card", number: "" })).toMatchObject({ sent: true });
    expect(sent.map((x) => x.to)).toEqual(["+14165550123"]);
    restore();
  });

  it("a text that isn't allowed to ignores the number", async () => {
    const { callId } = await messageCall({ to: "+14165550123", extra: [card] });
    const { sent, restore } = fakeProviders();
    expect(await post(callId, { message: "m_dir", number: "204 555 0199" })).toMatchObject({ sent: true });
    expect(sent.map((x) => x.to)).toEqual(["+14165550123"]);
    restore();
  });

  it("sends nothing to half a number, another country or someone who asked not to be contacted; the call can ask again", async () => {
    const { callId, wsId } = await messageCall({ to: "+14165550123", extra: [card] });
    const { sent, restore } = fakeProviders();
    expect(await post(callId, { message: "m_card", number: "204 555" })).toMatchObject({ sent: false, line: null, text: expect.stringMatching(/say it again/) });
    expect(await post(callId, { message: "m_card", number: "+44 7400 123456" })).toMatchObject({ sent: false, line: null, text: expect.stringMatching(/another country/) });
    const workspaces = app.get(getModelToken("Workspace")) as Model<Record<string, unknown>>;
    await workspaces.updateOne({ _id: wsId }, { $set: { "settings.doNotCall": ["+12045550199"] } });
    expect(await post(callId, { message: "m_card", number: "204 555 0199" })).toMatchObject({ sent: false, line: `Not sent: the text "Voucher" (they've asked not to be contacted)` });
    expect(sent).toEqual([]);
    restore();
  });

  it("a landline or a hidden number is asked for a cell instead", async () => {
    const land = await messageCall({ to: "+61293744000", extra: [card] });
    const { sent, restore } = fakeProviders();
    expect(await post(land.callId, { message: "m_card" })).toMatchObject({ sent: false, line: null, text: expect.stringMatching(/landline/) });
    expect(sent).toEqual([]);
    restore();
  });
});

describe("a text after every booking (owner 2026-12-12)", () => {
  const confirm = { id: "m_conf", name: "Booking confirmation", channel: "text", when: "", body: "You're booked for {booked_time}. {business}", afterBooking: true };
  const confirmEmail = { id: "m_conf_mail", name: "Booking email", channel: "email", when: "", subject: "Booked", body: "See you {booked_time}", afterBooking: true };

  it("goes the moment a booking goes through, with the booked time, on the transcript; the email waits for an address it never asks for", async () => {
    const { callId, calls } = await messageCall({ extra: [confirm, confirmEmail] });
    const { sent, restore } = fakeProviders();
    const note = await app.get(CallerMessages).afterBooking(new Types.ObjectId(callId), "Tuesday 15 December at 10 am");
    expect(note).toBe('The text "Booking confirmation" confirming it went to them.');
    expect(sent).toEqual([expect.objectContaining({ via: "mm", to: "+61412000111", text: "You're booked for Tuesday 15 December at 10 am. Northside Motors" })]);
    const call = (await calls.findById(callId).lean())!;
    expect(call.transcript).toEqual(expect.arrayContaining([expect.objectContaining({ who: "action", text: 'Sent the text "Booking confirmation" to +61412000111' })]));
    // A second booking on the same call (moved): not sent twice.
    expect(await app.get(CallerMessages).afterBooking(new Types.ObjectId(callId), "Wednesday")).toBe("");
    expect(sent).toHaveLength(1);
    restore();
  });

  it("does nothing for an agent without one", async () => {
    const { callId } = await messageCall();
    expect(await app.get(CallerMessages).afterBooking(new Types.ObjectId(callId), "Tuesday")).toBe("");
  });
});

describe("emails to the caller", () => {
  it("never asks for an address (owner 2026-12-16): none on file says so; one they gave goes, from the business with replies to its owner", async () => {
    const { callId, ws } = await messageCall();
    const mailer = app.get(Mailer);
    const send = jest.spyOn(mailer, "sendCallerMessage").mockResolvedValue(null);
    const ask = await signed(`/runtime/calls/${callId}/message`, { message: "m_prices", email: "" }).expect(200);
    expect(ask.body).toMatchObject({ sent: false, line: null });
    expect(ask.body.text).toMatch(/no email on file for them/);
    expect(ask.body.text).toMatch(/never ask for their email/);
    expect(ask.body.text).not.toMatch(/letter by letter/);
    expect((await signed(`/runtime/calls/${callId}/message`, { message: "m_prices", email: "sam@example" }).expect(200)).body.text).toMatch(/isn't a whole email address/);
    const res = await signed(`/runtime/calls/${callId}/message`, { message: "m_prices", email: "Sam@Example.com" }).expect(200);
    expect(res.body).toMatchObject({ sent: true, line: 'Sent the email "Price list" to sam@example.com' });
    // Replies go to the workspace's owner (whoever made it).
    expect(send).toHaveBeenCalledWith({ to: "sam@example.com", business: "Northside Motors", replyTo: expect.stringMatching(/^msg[\d.]+@example\.com$/), subject: "Prices from Northside Motors", body: "Hi Sam,\n\nOur prices: https://example.com/prices" });
    expect(ws).toBeTruthy();
    send.mockRestore();
  });

  it("an unknown message or skip sends nothing", async () => {
    const { callId } = await messageCall();
    const res = await signed(`/runtime/calls/${callId}/message`, { message: "m_nope", email: "" }).expect(200);
    expect(res.body).toMatchObject({ sent: false, line: null });
  });
});

describe("what this server can send", () => {
  it("tells the editor texts and emails are set up (or not)", async () => {
    const { agent, ws } = await withWorkspace(app, "msg-ready@example.com", { sample: true });
    expect((await agent.get(`${ws}/caller-messages`).expect(200)).body).toEqual({ texts: true, textsAustralia: true, emails: false });
  });
});
