import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { Types, type Model } from "mongoose";
import request from "supertest";
import { signRuntime } from "../src/common/runtime-signature";
import { Mailer } from "../src/modules/auth/mailer";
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
  ({ app, stop } = await startApp());
});
afterAll(async () => {
  delete process.env.MINTI_MESSAGING_PROFILE_ID;
  delete process.env.TELNYX_API_KEY;
  await stop();
});

function signed(path: string, body: object) {
  const raw = JSON.stringify(body);
  return request(app.getHttpServer()).post(path).set("content-type", "application/json").set("x-runtime-signature", signRuntime(KEY, "POST", path, raw)).send(raw);
}

const directions = { id: "m_dir", name: "Directions", channel: "text", when: "they ask where we are", body: "Hi {first_name|there}, {business} is at 12 King St. Your booking: {booked_time|not booked yet}." };
const prices = { id: "m_prices", name: "Price list", channel: "email", when: "they ask for prices", subject: "Prices from {business}", body: "Hi {first_name|there},\n\nOur prices: https://example.com/prices" };

/** A live test call we placed to +61 412 000 111, on an agent with the two messages and (unless `shared`) its own number. */
async function messageCall(o: { ownNumber?: boolean } = {}) {
  const { agent, ws, id } = await withWorkspace(app, `msg${Math.random()}@example.com`, { sample: true, name: "Northside Motors" });
  const flows = (await agent.get(`${ws}/agents`)).body as { id: string }[];
  const calls = app.get(getModelToken("Call")) as Model<Record<string, unknown>>;
  const agents = app.get(getModelToken("Agent")) as Model<Record<string, unknown>>;
  const numbers = app.get(getModelToken("PhoneNumber")) as Model<Record<string, unknown>>;
  const a = (await agents.findById(flows[0].id).lean())!;
  let from: string | null = null;
  if (o.ownNumber !== false) {
    from = `+1437556${String(Math.floor(Math.random() * 9000) + 1000)}`;
    const num = await numbers.create({ workspaceId: new Types.ObjectId(id), e164: from, display: "test", country: "CA", kind: "local", status: "active", provider: "telnyx" });
    await agents.updateOne({ _id: a._id }, { $set: { numberId: num._id } });
  }
  const config = { ...(a.draft as object), messages: [directions, prices] };
  const call = await calls.create({ workspaceId: new Types.ObjectId(id), agentId: a._id, direction: "outbound", toNumber: "+61412000111", startedAt: new Date(), live: true, test: true, config, saved: { name: "Sam Lee", booked_time: "Tuesday at 10 am" } });
  return { callId: String(call._id), calls, ws, agent, from, wsId: id };
}

describe("texts to the caller", () => {
  it("goes from the agent's own number to the number of this call, filled in, once", async () => {
    const { callId, calls, from } = await messageCall();
    const svc = app.get(CallerMessages);
    const sent: unknown[] = [];
    const real = svc.sendText;
    svc.sendText = async (o) => (sent.push(o), "tx_1");
    const res = await signed(`/runtime/calls/${callId}/message`, { message: "m_dir", email: "" }).expect(200);
    expect(res.body).toMatchObject({ sent: true, line: 'Sent the text "Directions" to +61412000111' });
    expect(res.body.text).toMatch(/on its way/);
    expect(sent).toEqual([expect.objectContaining({ from, to: "+61412000111", profileId: "mp_test", text: "Hi Sam, Northside Motors is at 12 King St. Your booking: Tuesday at 10 am." })]);
    expect((await calls.findById(callId).lean())!.messages).toEqual([expect.objectContaining({ id: "m_dir", channel: "text", to: "+61412000111", ref: "tx_1" })]);
    // Each message once a call.
    const again = await signed(`/runtime/calls/${callId}/message`, { message: "m_dir", email: "" }).expect(200);
    expect(again.body).toMatchObject({ sent: false, line: null });
    expect(again.body.text).toMatch(/already sent/);
    expect(sent).toHaveLength(1);
    svc.sendText = real;
  });

  it("isn't sent without a number of the agent's own, or when the phone company refuses it", async () => {
    const svc = app.get(CallerMessages);
    const real = svc.sendText;
    svc.sendText = async () => {
      throw new Error("10DLC not registered");
    };
    const none = await messageCall({ ownNumber: false });
    expect((await signed(`/runtime/calls/${none.callId}/message`, { message: "m_dir", email: "" }).expect(200)).body).toMatchObject({ sent: false, line: 'Not sent: the text "Directions" (the agent has no number of its own)' });
    const refused = await messageCall();
    const res = await signed(`/runtime/calls/${refused.callId}/message`, { message: "m_dir", email: "" }).expect(200);
    expect(res.body).toMatchObject({ sent: false, line: 'Not sent: the text "Directions" (the phone company refused it)' });
    svc.sendText = real;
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

describe("emails to the caller", () => {
  it("asks for an address first, then sends from the business with replies to its owner", async () => {
    const { callId, ws } = await messageCall();
    const mailer = app.get(Mailer);
    const send = jest.spyOn(mailer, "sendCallerMessage").mockResolvedValue(null);
    const ask = await signed(`/runtime/calls/${callId}/message`, { message: "m_prices", email: "" }).expect(200);
    expect(ask.body).toMatchObject({ sent: false, line: null });
    expect(ask.body.text).toMatch(/No email address for them yet/);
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
    expect((await agent.get(`${ws}/caller-messages`).expect(200)).body).toEqual({ texts: true, emails: false });
  });
});
