import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { Types, type Model } from "mongoose";
import request from "supertest";
import { signRuntime } from "../src/common/runtime-signature";
import { startApp, withWorkspace } from "./helpers";
import { VoiceService } from "../src/modules/voice/voice.service";
import { LiveKitService } from "../src/modules/voice/livekit.service";
import { SonioxAlert } from "../src/modules/voice/soniox-alert";
import { Mailer } from "../src/modules/auth/mailer";
import { SharedLine } from "../src/modules/numbers/shared-line.service";

const KEY = "k".repeat(40);
let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => {
  process.env.AGENT_RUNTIME_KEY = KEY;
  process.env.LIVEKIT_URL = "";
  process.env.MINTI_TEAM_EMAILS = "costs-team@example.com";
  ({ app, stop } = await startApp());
});
afterAll(async () => {
  delete process.env.MINTI_TEAM_EMAILS;
  await stop();
});

/** A request signed the way the agent signs it. */
function signed(method: "GET" | "POST", path: string, body?: object, key = KEY) {
  const raw = body ? JSON.stringify(body) : "";
  const sig = signRuntime(key, method, path, raw);
  const r = method === "GET" ? request(app.getHttpServer()).get(path) : request(app.getHttpServer()).post(path).set("content-type", "application/json").send(raw);
  return { req: r.set("x-runtime-signature", sig), sig, raw };
}

/** A live test call on the sample workspace's first agent, as startTest files it (without LiveKit). */
/** A live test call on a sample agent: the first one, or (withKnowledge) the one with documents attached. */
async function liveCall(o: { withKnowledge?: boolean } = {}) {
  const { agent, ws, id } = await withWorkspace(app, `v${Math.random()}@example.com`, { sample: true, name: "Northside Motors" });
  const all = (await agent.get(`${ws}/agents`)).body as { id: string; knowledgeIds?: string[] }[];
  // The sample's agents are saved together, so their order isn't fixed: pick the one the test needs.
  const flows = o.withKnowledge ? [all.find((f) => f.knowledgeIds?.length) ?? all[0]] : all;
  const calls: Model<unknown> = app.get(getModelToken("Call"));
  const agents: Model<{ draft: unknown }> = app.get(getModelToken("Agent"));
  const a = await agents.findById(flows[0].id).lean();
  const contact = (await agent.post(`${ws}/contacts/query`).send({ pageSize: 1 })).body.rows[0];
  const call = (await calls.create({ workspaceId: new Types.ObjectId(id), agentId: new Types.ObjectId(flows[0].id), contactId: new Types.ObjectId(contact.id), direction: "outbound", startedAt: new Date(), live: true, test: true, config: a!.draft })) as unknown as { _id: Types.ObjectId };
  return { agent, ws, callId: String(call._id), contact };
}

describe("test calls", () => {
  it("says voice isn't set up when LiveKit isn't configured, and doesn't leave the call live", async () => {
    const { agent, ws } = await withWorkspace(app, "novoice@example.com", { sample: true });
    const flowId = (await agent.get(`${ws}/agents`)).body[0].id;
    const before = (await agent.get(`${ws}/calls/live`)).body.live;
    const res = await agent.post(`${ws}/agents/${flowId}/test-call`).send({}).expect(503);
    expect(res.body.error.code).toBe("voice_off");
    expect((await agent.get(`${ws}/calls/live`)).body.live).toBe(before);
  });
});

describe("the agent's door (/runtime)", () => {
  it("refuses requests that aren't signed, are signed with another key, or are sent twice", async () => {
    const { callId } = await liveCall();
    const path = `/runtime/calls/${callId}`;
    await request(app.getHttpServer()).get(path).expect(401);
    await signed("GET", path, undefined, "x".repeat(40)).req.expect(401);
    const { sig } = signed("GET", path);
    await request(app.getHttpServer()).get(path).set("x-runtime-signature", sig).expect(200);
    await request(app.getHttpServer()).get(path).set("x-runtime-signature", sig).expect(401); // replayed
    // A body changed after signing fails.
    const ev = signed("POST", `${path}/events`, { events: [{ type: "answered" }] });
    await request(app.getHttpServer()).post(`${path}/events`).set("content-type", "application/json").set("x-runtime-signature", ev.sig).send(JSON.stringify({ events: [{ type: "answered" }, { type: "answered" }] })).expect(401);
  });

  it("emails the team when Soniox stops, once per reason however many calls report it", async () => {
    const note = jest.spyOn(app.get(Mailer), "sendTeamNote").mockResolvedValue(undefined);
    // What the agent really sends, trimmed by its own fitEvent.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { fitEvent } = require("../../platform-agent/src/api.js") as { fitEvent: (e: object) => object };
    const report = async (status: number | undefined, why: string) => {
      const { callId } = await liveCall();
      await signed("POST", `/runtime/calls/${callId}/events`, { events: [fitEvent({ type: "backup_hearing", status, why }), { type: "answered" }] }).req.expect(200);
    };
    await Promise.all([report(402, "Organization balance exhausted."), report(402, "Organization balance exhausted.")]);
    await report(-1, "x".repeat(900));
    await new Promise((r) => setTimeout(r, 200));
    expect(note.mock.calls.map(([subject]) => subject)).toEqual(["Minti: Soniox is out of credit, ElevenLabs is hearing calls", "Minti: Soniox stopped, ElevenLabs is hearing calls"]);
    expect(note.mock.calls[0][1]).toMatch(/top up Soniox[\s\S]*balance exhausted/);
    // Still down 6 hours later: said again.
    await app.get(SonioxAlert).stopped({ status: 402, why: "" }, Date.now() + 6 * 60 * 60_000 + 60_000);
    expect(note).toHaveBeenCalledTimes(3);
    note.mockRestore();
  });

  it("accepts the signature the voice agent makes (apps/platform-agent/src/api.js)", async () => {
    const { callId } = await liveCall();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { sign } = require("../../platform-agent/src/api.js") as { sign: (k: string, m: string, p: string, b: string) => string };
    const path = `/runtime/calls/${callId}/events`;
    const body = JSON.stringify({ events: [{ type: "answered" }] });
    await request(app.getHttpServer()).post(path).set("content-type", "application/json").set("x-runtime-signature", sign(KEY, "POST", path, body)).send(body).expect(200);
  });

  it("gives the agent the call's setup: greeting filled in, the contact, outcomes, the data schema", async () => {
    const { callId, contact } = await liveCall();
    const cfg = (await signed("GET", `/runtime/calls/${callId}`).req.expect(200)).body;
    expect(cfg.test).toBe(true);
    expect(cfg.business).toBe("Northside Motors");
    expect(cfg.values.first_name).toBe(contact.name.split(" ")[0]);
    expect(cfg.values.today).toMatch(/\d{4}$/);
    expect(cfg.greeting).not.toMatch(/\{/);
    expect(cfg.greeting).toMatch(/AI assistant/);
    expect(cfg.outcomes).toContain("do_not_call");
    expect(cfg.schema.length).toBeGreaterThan(0);
    expect(cfg.knowledge.inline.length + (cfg.knowledge.searchable ? 1 : 0)).toBeGreaterThan(0);
  });

  it("files the call from the agent's reports, then refuses more", async () => {
    const { agent, ws, callId } = await liveCall();
    const path = `/runtime/calls/${callId}/events`;
    const cfg = (await signed("GET", `/runtime/calls/${callId}`).req).body;
    const field = cfg.schema[0].key as string;
    await signed("POST", path, {
      events: [
        { type: "answered" },
        { type: "line", line: { who: "agent", text: cfg.greeting, at: 0 } },
        { type: "line", line: { who: "caller", text: "Yeah, all good.", at: 4 } },
        { type: "saved", field, value: "Yes" },
        { type: "step", path: ["s1", "s2"] },
        { type: "action", action: "booked" },
      ],
    }).req.expect(200);
    let call = (await agent.get(`${ws}/calls/${callId}`)).body.call;
    expect(call.live).toBe(true);
    expect(call.transcript.map((l: { who: string }) => l.who)).toEqual(["agent", "caller"]);
    expect(call.saved[field]).toBe("Yes");
    expect(call.path).toEqual(["s1", "s2"]);
    await signed("POST", path, { events: [{ type: "ended", outcome: "not_now", summary: "They're happy.", endReason: "agent_ended", durationSec: 42.4 }] }).req.expect(200);
    call = (await agent.get(`${ws}/calls/${callId}`)).body.call;
    expect(call).toMatchObject({ outcome: "not_now", summary: "They're happy.", endReason: "agent_ended", durationSec: 42, test: true });
    expect(call.live).toBeUndefined();
    await signed("POST", path, { events: [{ type: "answered" }] }).req.expect(409);
  });

  it("keeps the frustration watch's summary on the call, for the team only (owner 2026-12-12)", async () => {
    const { agent, ws, callId } = await liveCall();
    const frustration = { reads: 7, peak: 0.8, mean: 0.41, turns: 8, armed: true, vetoes: 0, acted: "call_back" };
    await signed("POST", `/runtime/calls/${callId}/events`, { events: [{ type: "ended", outcome: "call_back_later", summary: "", endReason: "agent_ended", durationSec: 90, frustration }] }).req.expect(200);
    const calls: Model<unknown> = app.get(getModelToken("Call"));
    const stored = (await calls.findById(callId).select("+frustration").lean()) as { frustration?: unknown } | null;
    expect(stored?.frustration).toEqual(frustration);
    expect(JSON.stringify((await agent.get(`${ws}/calls/${callId}`)).body)).not.toMatch(/"frustration"|vetoes/);
  });

  it("prices the call from what it used, and never shows the cost to the workspace (owner 2026-12-11)", async () => {
    const { agent, ws, callId } = await liveCall();
    const usage = { llm: { model: "claude-haiku-4-5", input: 36_000, cachedInput: 0, cacheWrite: 0, output: 360, requests: 6 }, tts: { provider: "elevenlabs", chars: 800 }, sttSeconds: 60 };
    await signed("POST", `/runtime/calls/${callId}/events`, { events: [{ type: "ended", outcome: "not_now", summary: "", endReason: "agent_ended", durationSec: 60, usage }] }).req.expect(200);
    const calls: Model<unknown> = app.get(getModelToken("Call"));
    type Stored = { cost?: { usd: number; estimated: boolean; parts: Record<string, number> }; usage?: unknown } | null;
    let stored = null as Stored;
    for (let i = 0; i < 50 && !stored?.cost; i++) {
      stored = (await calls.findById(callId).select("+cost +usage").lean()) as Stored;
      if (!stored?.cost) await new Promise((r) => setTimeout(r, 20));
    }
    expect(stored?.usage).toEqual(usage);
    // A browser test call: no phone leg, no recording. Haiku 4.5 uncached 0.036 + 0.0018, voice 0.032, listening 0.002, LiveKit 0.01.
    expect(stored?.cost).toMatchObject({ estimated: false, parts: { model: 0.0378, voice: 0.032, listening: 0.002, agent: 0.01, phone: 0, recording: 0 } });
    expect(stored?.cost?.usd).toBeCloseTo(0.0818, 4);
    const shown = JSON.stringify((await agent.get(`${ws}/calls/${callId}`)).body);
    expect(shown).not.toMatch(/"cost"|"usage"|perMinute|cachedInput/);
    const listed = JSON.stringify((await agent.post(`${ws}/calls/query`).send({})).body);
    expect(listed).not.toMatch(/"cost"|"usage"|perMinute/);
    // No route serves it, not even to the team (owner 2026-12-11: read with scripts/call-costs.cjs).
    expect((await agent.get("/team/costs")).status).toBe(404);
    const team = await withWorkspace(app, "costs-team@example.com");
    expect((await team.agent.get("/team/costs?days=7")).status).toBe(404);
  });

  it("searches the knowledge the agent may use", async () => {
    const { callId } = await liveCall({ withKnowledge: true });
    const res = (await signed("POST", `/runtime/calls/${callId}/search`, { query: "warranty" }).req.expect(200)).body;
    expect(res.passages[0].docName).toMatch(/Warranty/i);
  });

  it("keeps test calls out of analytics", async () => {
    const { agent, ws, callId } = await liveCall();
    await signed("POST", `/runtime/calls/${callId}/events`, { events: [{ type: "ended", outcome: "zz_test_only", summary: "", endReason: "agent_ended", durationSec: 5 }] }).req.expect(200);
    const figures = (await agent.post(`${ws}/analytics`).send({ range: "7d" })).body;
    expect(JSON.stringify(figures)).not.toMatch(/zz_test_only/);
  });
});

describe("a test call left live by a call agent that stopped (2026-12-04: two crashed calls blocked the owner's next ones)", () => {
  it("is closed as failed once its room is gone; a call whose room is still there, or that LiveKit can't vouch for, is left", async () => {
    const { id } = await withWorkspace(app, `dead${Math.random()}@example.com`, { sample: true });
    const ws = new Types.ObjectId(id);
    const calls = app.get(getModelToken("Call")) as Model<Record<string, unknown>>;
    const agentId = new Types.ObjectId();
    const old = new Date(Date.now() - 2 * 60_000);
    const [dead, alive, fresh] = await calls.create([
      { workspaceId: ws, agentId, direction: "outbound", startedAt: old, live: true, test: true },
      { workspaceId: ws, agentId, direction: "outbound", startedAt: old, live: true, test: true },
      { workspaceId: ws, agentId, direction: "outbound", startedAt: new Date(), live: true, test: true },
    ]);
    const voice = app.get(VoiceService);
    const livekit = app.get(LiveKitService);
    const spy = jest.spyOn(livekit, "roomsAlive").mockResolvedValue(new Set([`pf-${String(alive._id)}`]));
    expect(await voice.closeDeadTestCalls(ws)).toBe(1);
    expect(await calls.findById(dead._id).lean()).toMatchObject({ live: false, endReason: "failed" });
    expect((await calls.findById(alive._id).lean())!.live).toBe(true);
    expect((await calls.findById(fresh._id).lean())!.live).toBe(true); // too new to judge
    spy.mockResolvedValue(null); // LiveKit can't be asked: nothing is closed
    await calls.updateOne({ _id: alive._id }, { $set: { startedAt: old } });
    expect(await voice.closeDeadTestCalls(ws)).toBe(0);
    spy.mockRestore();
  });
});

describe("delivery cues reach a Fish Audio voice only (owner 2026-12-04)", () => {
  it("an ElevenLabs agent's lines arrive without [cues] or <tags>; a Fish agent's keep them", async () => {
    const { callId } = await liveCall();
    const calls = app.get(getModelToken("Call")) as Model<{ config: { greeting: string; agent: { voiceId: string }; steps: { kind: string; text?: string }[] } }>;
    const call = (await calls.findById(callId).lean())!;
    const tagged = "[warm] Hi there, it's {agent}. <emphasis>Free for life</emphasis>. [light] Have you got 30 seconds?";
    const steps = [{ id: "s1", kind: "say", text: "[upbeat] It's called Fork Time." }, ...call.config.steps];
    await calls.updateOne({ _id: callId }, { $set: { "config.greeting": tagged, "config.steps": steps, "config.agent.voiceId": "el_hannah" } });
    const eleven = (await signed("GET", `/runtime/calls/${callId}`).req.expect(200)).body;
    expect(eleven.greeting).not.toMatch(/\[|<emphasis>/);
    expect(eleven.greeting).toMatch(/Free for life\. Have you got 30 seconds\?$/);
    expect(eleven.flow.steps[0].text).toBe("It's called Fork Time.");
    await calls.updateOne({ _id: callId }, { $set: { "config.agent.voiceId": "fish_sarah" } });
    const fish = (await signed("GET", `/runtime/calls/${callId}`).req.expect(200)).body;
    expect(fish.greeting).toMatch(/^\[warm\] Hi there/);
    expect(fish.greeting).toMatch(/<emphasis>Free for life<\/emphasis>/);
    expect(fish.flow.steps[0].text).toBe("[upbeat] It's called Fork Time.");
  });
});


describe("putting a call through (live transfer, owner 2026-12-11)", () => {
  const sales = { id: "tr_sales", name: "Sales", phone: "+61412345678", extension: "204", when: "they want a quote", hours: null as null | { days: number[]; from: string; to: string } };

  async function transferCall(transfers: unknown[]) {
    const { callId, ws } = await liveCall();
    const calls = app.get(getModelToken("Call")) as Model<Record<string, unknown>>;
    const numbers = app.get(getModelToken("PhoneNumber")) as Model<Record<string, unknown>>;
    const agents = app.get(getModelToken("Agent")) as Model<Record<string, unknown>>;
    const call = (await calls.findById(callId).lean())!;
    // The agent rings from its own number on a browser test call.
    const num = await numbers.create({ workspaceId: call.workspaceId, e164: `+1437555${String(Math.floor(Math.random() * 9000) + 1000)}`, display: "test", country: "CA", kind: "local", status: "active", provider: "telnyx" });
    await agents.updateOne({ _id: call.agentId }, { $set: { numberId: num._id } });
    await calls.updateOne({ _id: callId }, { $set: { "config.transfers": transfers } });
    return { callId, ws, calls, from: num.e164 as string };
  }

  it("rings the person from the agent's number, presses the extension, and files who it went to", async () => {
    const { callId, calls, from } = await transferCall([sales]);
    const livekit = app.get(LiveKitService);
    const line = jest.spyOn(app.get(SharedLine), "ready", "get").mockReturnValue(true);
    const ring = jest.spyOn(livekit, "ringIn").mockResolvedValue("answered");
    const res = await signed("POST", `/runtime/calls/${callId}/transfer`, { to: "tr_sales", reason: "a quote" }).req.expect(200);
    expect(res.body).toEqual({ ok: true });
    expect(ring).toHaveBeenCalledWith(`pf-${callId}`, expect.objectContaining({ to: "+61412345678", from, name: "Sales", dtmf: "ww204" }));
    expect(await calls.findById(callId).lean()).toMatchObject({ transferTo: "person", transfer: { id: "tr_sales", name: "Sales", phone: "+61412345678" } });
    ring.mockResolvedValue("busy");
    expect((await signed("POST", `/runtime/calls/${callId}/transfer`, { to: "tr_sales" }).req.expect(200)).body).toEqual({ ok: false, why: "busy" });
    ring.mockRestore();
    line.mockRestore();
  });

  it("refuses without ringing: someone not on the list, or outside their hours (with when they're back)", async () => {
    const closed = { ...sales, hours: { days: [], from: "09:00", to: "17:00" } };
    const { callId } = await transferCall([closed]);
    const ring = jest.spyOn(app.get(LiveKitService), "ringIn");
    expect((await signed("POST", `/runtime/calls/${callId}/transfer`, { to: "tr_nobody" }).req.expect(200)).body).toEqual({ ok: false, why: "unknown" });
    expect((await signed("POST", `/runtime/calls/${callId}/transfer`, { to: "tr_sales" }).req.expect(200)).body).toEqual({ ok: false, why: "closed", back: null });
    expect(ring).not.toHaveBeenCalled();
    ring.mockRestore();
  });
});
