// The 2026-12-02 review's medium/low findings on the voice worker: how calls are filed when they end
// by themselves, voicemail by end_call, goodbyes that can't be talked over, early hang-ups, request time
// limits, reports the API can't refuse, the end of a call surviving an API restart, work still in flight
// at the end, nobody joining, and the model not answering.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "module";
import { EventEmitter } from "node:events";

const require = createRequire(import.meta.url);
const { PlatformCall } = require("../src/call");
const { createApi, fitEvent, startInbound } = require("../src/api");
const { participantOrNothing, fileNoShow } = require("../src/agent");
const { troubleLines, TROUBLE_LINES } = require("../src/model-trouble");
const { TIMING } = require("../src/config");
const { dataSchema } = require("@outreach/core/agent-data");
const { LANGUAGES } = require("@outreach/core/languages");

const quiet = { log() {}, warn() {} };
const steps = [
  { id: "q1", kind: "ask", question: "All good so far?", field: "all_good", answerType: "yesno" },
  { id: "e1", kind: "end", outcome: "done", text: "Thanks, bye!" },
];
const flow = { name: "Check", agent: { name: "Mia", voiceId: "v_mia", personality: "friendly", speed: 1, language: "English" }, prompt: "You are {agent}.", greeting: "Hi, Mia the AI assistant, this call is recorded.", steps, timezone: "Australia/Sydney", dataFields: [], askRequired: {} };

/** A call with fake session, room and API: every report and what was said is kept. */
function makeCall({ room } = {}) {
  const reports = [];
  const said = [];
  const cfg = { flow, business: "Northside", direction: "outbound", values: { agent: "Mia", business: "Northside" }, schema: dataSchema(flow), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["done", "voicemail", "other"], voice: flow.agent, greeting: flow.greeting, maxCallMinutes: 10 };
  const ctx = { room: room || {}, shutdown: vi.fn(), deleteRoom: vi.fn(async () => undefined) };
  const api = { report: (e) => reports.push(e), flush: async () => undefined };
  const call = new PlatformCall({ ctx, api, cfg, vad: null, log: quiet });
  call.agent = { updateInstructions() {} };
  call.session = {
    said,
    replies: [],
    say(text, opts) {
      said.push({ text, opts });
      return { waitForPlayout: async () => undefined, interrupted: false };
    },
    generateReply(o) {
      this.replies.push(o);
      return { waitForPlayout: async () => undefined };
    },
    close: async () => undefined,
    interrupt() {},
  };
  return { call, reports, said, ctx };
}
const ended = (reports) => reports.find((e) => e.type === "ended");

afterEach(() => vi.useRealTimers());

describe("R3: an answered call that ends by itself is never 'failed'", () => {
  it("never got going → failed; answered and the room went → caller_hung_up; our own error → agent_ended", () => {
    const { call } = makeCall();
    expect(call.closedReason("gone")).toBe("failed");
    expect(call.closedReason("error")).toBe("failed");
    call.startedAt = Date.now();
    expect(call.closedReason("gone")).toBe("caller_hung_up");
    expect(call.closedReason("error")).toBe("failed"); // answered, but nothing at all was said
    call.onItem({ role: "assistant", textContent: "Hi, it's Mia." });
    expect(call.closedReason("error")).toBe("agent_ended");
  });

  it("the owner presses End on a live phone test call (the room is deleted): filed as hung up, recording kept", async () => {
    const { call, reports } = makeCall();
    call.isPhone = true;
    call.startedAt = Date.now() - 20_000;
    call.filed = { outcome: "done", summary: "Talked." };
    await call.finalize(call.closedReason("gone")); // what the shutdown callback now does
    expect(ended(reports)).toMatchObject({ endReason: "caller_hung_up" });
  });
});

describe("R4: end_call with outcome voicemail is filed as a voicemail", () => {
  it("voicemail → endReason voicemail (the campaign tries again); other outcomes → agent_ended", async () => {
    const { call, reports } = makeCall();
    call.startedAt = Date.now();
    call.agentState = "listening";
    await call.tools().end_call.execute({ goodbye: "I'll try again later.", outcome: "voicemail", summary: "A voicemail greeting." });
    expect(call.pending.endReason).toBe("voicemail");
    TIMING.hangupDelayMs = 0;
    await call.runPending();
    expect(ended(reports)).toMatchObject({ endReason: "voicemail", outcome: "voicemail" });

    const other = makeCall();
    await other.call.tools().end_call.execute({ goodbye: "Bye.", outcome: "other", summary: "Wrong person." });
    expect(other.call.pending.endReason).toBe("agent_ended");
  });
});

describe("R5: the goodbye can't be talked over, and the call always ends after it", () => {
  it("says it with interruptions off and ends even if the playout reports an interruption", async () => {
    const { call, reports, said } = makeCall();
    call.startedAt = Date.now();
    call.agentState = "listening";
    call.session.say = (text, opts) => (said.push({ text, opts }), { waitForPlayout: async () => undefined, interrupted: true });
    TIMING.hangupDelayMs = 0;
    call.pending = { type: "end", goodbye: "Thanks, bye!", endReason: "agent_ended" };
    await call.runPending();
    expect(said).toEqual([{ text: "Thanks, bye!", opts: { allowInterruptions: false } }]);
    expect(ended(reports)).toMatchObject({ endReason: "agent_ended" });
  });

  it("what they say during the goodbye goes on the transcript with no reply", async () => {
    const { call, reports } = makeCall();
    call.hangingUp = true;
    const { voice } = require("@livekit/agents");
    const { PlatformAgent } = require("../src/call");
    const agent = new PlatformAgent(call, { instructions: "x" });
    await expect(agent.onUserTurnCompleted(null, { textContent: "wait, one more thing" })).rejects.toBeInstanceOf(voice.StopResponse);
    expect(reports.find((e) => e.type === "line").line).toMatchObject({ who: "caller", text: "wait, one more thing" });
  });
});

describe("R6: a caller who's already gone when the call starts", () => {
  it("is filed at once as hung up: no session, no greeting", async () => {
    const room = new EventEmitter();
    room.remoteParticipants = new Map(); // they left during the look-up and setup
    const { call, reports } = makeCall({ room });
    call.session = undefined;
    call.startSession = vi.fn();
    await call.start({ identity: "sip_caller" }, { phone: true, answered: true });
    expect(call.startSession).not.toHaveBeenCalled();
    expect(ended(reports)).toMatchObject({ endReason: "caller_hung_up" });
    expect(reports.some((e) => e.type === "answered")).toBe(false);
  });

  it("one who's still there gets the call as usual; leaving later is noticed", async () => {
    const room = new EventEmitter();
    room.remoteParticipants = new Map([["sip_caller", { identity: "sip_caller" }]]);
    const { call, reports } = makeCall({ room });
    call.startSession = vi.fn(async () => undefined);
    await call.start({ identity: "sip_caller" }, { phone: true, answered: true });
    expect(call.startSession).toHaveBeenCalled();
    expect(reports.some((e) => e.type === "answered")).toBe(true);
    room.emit("participantDisconnected", { identity: "sip_caller" });
    await call.finalizing;
    expect(ended(reports)).toMatchObject({ endReason: "caller_hung_up" });
  });

  it("nothing is scheduled once the call is over", () => {
    const { call } = makeCall();
    call.ended = true;
    call.after(10, () => {
      throw new Error("should not run");
    });
    expect(call.timers.size).toBe(0);
  });
});

describe("R7: requests to the API have a time limit", () => {
  /** A fetch that never answers, but gives up when its signal fires (as undici does). */
  const stalled = (seen) => (url, opts) =>
    new Promise((_, reject) => {
      seen.push(opts.signal);
      opts.signal.addEventListener("abort", () => reject(opts.signal.reason));
    });

  it("a tool's request gives up after its limit with a readable error", async () => {
    const seen = [];
    const api = createApi({ baseUrl: "http://api", key: "k", callId: "c", fetchImpl: stalled(seen), log: quiet, timeouts: { setup: 30, tool: 30, events: 30 } });
    await expect(api.freeTimes()).rejects.toMatchObject({ timeout: true, message: expect.stringMatching(/no answer in 30 ms/) });
    await expect(api.setup()).rejects.toMatchObject({ timeout: true });
    expect(seen).toHaveLength(2);
  });

  it("the model hears the usual 'can't be checked right now' when the calendar times out", async () => {
    const { call } = makeCall();
    call.cfg.calendar = { provider: "calcom", name: "Cal.com", eventType: "x" };
    call.api = { ...call.api, ...createApi({ baseUrl: "http://api", key: "k", callId: "c", fetchImpl: stalled([]), log: quiet, timeouts: { tool: 20, events: 20, setup: 20 } }), report: () => undefined };
    expect(await call.calendarTools().check_times.execute({})).toMatch(/can't be checked right now/);
    expect(await call.calendarTools().book_time.execute({ start: "x", name: "Ann" })).toMatch(/didn't answer/);
  });

  it("an inbound call's look-up has a limit too", async () => {
    await expect(startInbound({ baseUrl: "http://api", key: "k", fetchImpl: stalled([]), timeoutMs: 20 }, { to: "+1", from: "+2", room: "r" })).rejects.toMatchObject({ timeout: true });
  });
});

describe("R8: reports are trimmed to what the API takes, so one can't refuse the whole batch", () => {
  it("a call-back beyond the API's limit is dropped, the end still goes", () => {
    const e = fitEvent({ type: "ended", outcome: "call_back_later", summary: "x", endReason: "agent_ended", durationSec: 30, callBack: { inMinutes: 129600 } });
    expect(e).not.toHaveProperty("callBack");
    expect(e).toMatchObject({ type: "ended", outcome: "call_back_later", endReason: "agent_ended" });
    expect(fitEvent({ type: "ended", outcome: "o", endReason: "agent_ended", durationSec: 1, callBack: { inMinutes: 60 } }).callBack).toEqual({ inMinutes: 60 });
    expect(fitEvent({ type: "ended", outcome: "o", endReason: "agent_ended", durationSec: 1, callBack: { at: "2026-12-02 15:30" } }).callBack).toEqual({ at: "2026-12-02 15:30" });
  });

  it("long text, summaries, outcomes, ids and odd numbers are cut to the API's limits", () => {
    const end = fitEvent({ type: "ended", outcome: "x".repeat(100), summary: "s".repeat(5000), endReason: "agent_ended", durationSec: 99999 });
    expect(end.outcome).toHaveLength(64);
    expect(end.summary).toHaveLength(2000);
    expect(end.durationSec).toBe(36000);
    expect(fitEvent({ type: "ended", outcome: "o", endReason: "failed", durationSec: NaN }).durationSec).toBe(0);
    expect(fitEvent({ type: "line", line: { who: "action", text: "a".repeat(5000), at: 40000 } }).line).toMatchObject({ text: "a".repeat(4000), at: 36000 });
    expect(fitEvent({ type: "line", line: { who: "caller", text: "   " } })).toBeNull();
    expect(fitEvent({ type: "saved", field: "f".repeat(80), value: "v".repeat(600) })).toEqual({ type: "saved", field: "f".repeat(64), value: "v".repeat(500) });
    expect(fitEvent({ type: "action", action: "a".repeat(50) }).action).toHaveLength(40);
    const step = fitEvent({ type: "step", path: Array.from({ length: 600 }, () => "s".repeat(70)) });
    expect(step.path).toHaveLength(500);
    expect(step.path[0]).toHaveLength(64);
  });

  it("report() sends the trimmed event", async () => {
    const bodies = [];
    const fetchImpl = async (url, opts) => (bodies.push(JSON.parse(opts.body)), { ok: true, text: async () => "" });
    const api = createApi({ baseUrl: "http://api", key: "k", callId: "c", fetchImpl, log: quiet });
    await api.report({ type: "ended", outcome: "call_back_later", summary: "x", endReason: "agent_ended", durationSec: 5, callBack: { inMinutes: 129600 } });
    expect(bodies[0].events[0]).not.toHaveProperty("callBack");
  });

  it("a batch the API still refuses: the end of the call goes again on its own", async () => {
    const bodies = [];
    const fetchImpl = async (url, opts) => {
      const body = JSON.parse(opts.body);
      bodies.push(body);
      return body.events.length > 1 ? { ok: false, status: 422, text: async () => "bad event" } : { ok: true, text: async () => "" };
    };
    const api = createApi({ baseUrl: "http://api", key: "k", callId: "c", fetchImpl, log: quiet });
    api.report({ type: "line", line: { who: "caller", text: "hi" } });
    await api.report({ type: "ended", outcome: "other", summary: "", endReason: "caller_hung_up", durationSec: 5 });
    expect(bodies.map((b) => b.events.map((e) => e.type))).toEqual([["line", "ended"], ["ended"]]);
  });
});

describe("C6: the end of the call keeps being sent for about a minute (an API restart takes 5–15 s)", () => {
  it("retries with growing waits until the API is back", async () => {
    let clock = 0;
    const waits = [];
    let tries = 0;
    const fetchImpl = async () => {
      tries++;
      if (clock < 14_000) throw Object.assign(new Error("ECONNREFUSED"), {});
      return { ok: true, text: async () => "" };
    };
    const api = createApi({ baseUrl: "http://api", key: "k", callId: "c", fetchImpl, log: quiet, now: () => clock, wait: async (ms) => (waits.push(ms), (clock += ms)) });
    await api.report({ type: "ended", outcome: "other", summary: "", endReason: "caller_hung_up", durationSec: 5 });
    expect(waits).toEqual([500, 1000, 2000, 4000, 8000]);
    expect(tries).toBe(6);
  });

  it("gives up after about a minute, without throwing", async () => {
    let clock = 0;
    const warnings = [];
    const fetchImpl = async () => {
      throw new Error("ECONNREFUSED");
    };
    const api = createApi({ baseUrl: "http://api", key: "k", callId: "c", fetchImpl, log: { warn: (m) => warnings.push(m) }, now: () => clock, wait: async (ms) => (clock += ms) });
    await api.report({ type: "ended", outcome: "other", summary: "", endReason: "caller_hung_up", durationSec: 5 });
    expect(clock).toBeLessThanOrEqual(60_000);
    expect(clock).toBeGreaterThan(45_000);
    expect(warnings.join(" ")).toMatch(/not delivered \(the end of the call\)/);
  });

  it("an ordinary batch only tries a few times; a 'call is over' refusal is never retried", async () => {
    let tries = 0;
    const api = createApi({ baseUrl: "http://api", key: "k", callId: "c", fetchImpl: async () => (tries++, { ok: false, status: 503, text: async () => "" }), log: quiet, wait: async () => undefined });
    api.report({ type: "line", line: { who: "caller", text: "hi" } });
    await api.flush();
    expect(tries).toBe(4);
    tries = 0;
    const over = createApi({ baseUrl: "http://api", key: "k", callId: "c", fetchImpl: async () => (tries++, { ok: false, status: 409, text: async () => "ended" }), log: quiet, wait: async () => undefined });
    await over.report({ type: "ended", outcome: "other", summary: "", endReason: "caller_hung_up", durationSec: 5 });
    expect(tries).toBe(1);
  });

  it("the caller isn't held while the end is being sent: the session closes and the job is told to stop first", async () => {
    const { call, ctx } = makeCall();
    const order = [];
    let deliver;
    call.api.report = (e) => (e.type === "ended" ? new Promise((r) => (deliver = () => (order.push("delivered"), r()))) : undefined);
    call.session.close = async () => order.push("session closed");
    ctx.shutdown = () => order.push("shutdown");
    const done = call.finalize("agent_ended");
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(["session closed", "shutdown"]);
    deliver();
    await done; // the shutdown callback waits on this same promise
    expect(order).toEqual(["session closed", "shutdown", "delivered"]);
  });
});

describe("R9: work still running when they hang up is reported before the end", () => {
  it("a booking that finishes just after the hang-up: its line and 'booked' go before 'ended'", async () => {
    const { call, reports } = makeCall();
    call.cfg.calendar = { provider: "calcom", name: "Cal.com", eventType: "x" };
    let finish;
    call.api.book = () => new Promise((r) => (finish = () => r({ ok: true, when: "Wednesday at 9 am", text: "Booked" })));
    call.startedAt = Date.now();
    const booking = call.calendarTools().book_time.execute({ start: "x", name: "Ann" });
    const closing = call.finalize("caller_hung_up");
    setTimeout(() => finish(), 20);
    await closing;
    await booking;
    const types = reports.map((e) => e.type);
    expect(types.indexOf("action")).toBeGreaterThan(-1);
    expect(types.indexOf("action")).toBeLessThan(types.indexOf("ended"));
    expect(reports.find((e) => e.type === "line" && /Booked in Cal.com/.test(e.line.text))).toBeTruthy();
  });

  it("waits at most a few seconds for work that never finishes", async () => {
    vi.useFakeTimers();
    const { call, reports } = makeCall();
    call.track(new Promise(() => undefined));
    const closing = call.finalize("caller_hung_up");
    await vi.advanceTimersByTimeAsync(TIMING.inflightWaitMs + 10);
    await closing;
    expect(ended(reports)).toBeTruthy();
  });
});

describe("R11: nobody joins the room (a busy number's phone left before the agent came)", () => {
  it("gives up after the limit, and when the room closes while waiting", async () => {
    const never = { waitForParticipant: () => new Promise(() => undefined) };
    await expect(participantOrNothing(never, "phone", 20)).resolves.toBeNull();
    const closed = { waitForParticipant: () => Promise.reject(new Error("Room disconnected while waiting for participant")) };
    await expect(participantOrNothing(closed, "phone", 1000)).resolves.toBeNull();
    const there = { waitForParticipant: async () => ({ identity: "phone" }) };
    await expect(participantOrNothing(there, "phone", 1000)).resolves.toEqual({ identity: "phone" });
  });

  it("files the call as not answered (so a campaign tries again) and hangs up a phone", async () => {
    const done = [];
    const ctx = { deleteRoom: async () => done.push("room deleted") };
    const api = { report: async (e) => done.push(e), flush: async () => done.push("flushed") };
    await fileNoShow({ ctx, api, phone: true, log: quiet });
    expect(done).toEqual(["room deleted", expect.objectContaining({ type: "ended", endReason: "no_answer", outcome: "no_answer" }), "flushed"]);
    const browser = [];
    await fileNoShow({ ctx: { deleteRoom: async () => browser.push("room deleted") }, api: { report: async (e) => browser.push(e), flush: async () => undefined }, phone: false, log: quiet });
    expect(browser).toEqual([expect.objectContaining({ endReason: "no_answer" })]);
  });
});

describe("R12: the model doesn't answer", () => {
  const llmError = (recoverable) => ({ error: { type: "llm_error", recoverable, error: new Error("timeout") } });

  it("a retry the SDK is still making changes nothing; a final failure says 'one moment' and asks the model again", () => {
    const { call, said } = makeCall();
    call.startedAt = Date.now();
    call.onSessionError(llmError(true));
    expect(said).toEqual([]);
    call.onSessionError(llmError(false));
    expect(said.map((s) => s.text)).toEqual(["Sorry, one moment please."]);
    expect(call.session.replies).toHaveLength(1);
  });

  it("failing again before it answers: a polite goodbye, then the call ends", async () => {
    const { call, said, reports } = makeCall();
    call.startedAt = Date.now();
    call.agentState = "listening";
    TIMING.hangupDelayMs = 0;
    call.onSessionError(llmError(false));
    call.onSessionError(llmError(false));
    await vi.waitFor(() => expect(call.finalizing).toBeTruthy(), { timeout: 2000 });
    await call.finalizing;
    expect(said.map((s) => s.text)).toEqual(["Sorry, one moment please.", troubleLines("English").goodbye]);
    expect(said[1].opts).toEqual({ allowInterruptions: false });
    expect(ended(reports)).toMatchObject({ endReason: "agent_ended", summary: expect.stringMatching(/stopped answering/) });
  });

  it("an answer in between starts the count again; other errors (speech, voice) don't count", () => {
    const { call, said } = makeCall();
    call.onSessionError(llmError(false));
    call.modelFailures = 0; // what llmNode does when the model's words arrive
    call.onSessionError(llmError(false));
    call.onSessionError({ error: { type: "tts_error", recoverable: false, error: new Error("x") } });
    expect(said.map((s) => s.text)).toEqual(["Sorry, one moment please.", "Sorry, one moment please."]);
    expect(call.pending).toBeNull();
  });

  it("speaks the agent's current language, with a line for every language an agent can speak", () => {
    const { call, said } = makeCall();
    call.language = "Hindi";
    call.onSessionError(llmError(false));
    expect(said[0].text).toBe(TROUBLE_LINES.Hindi.moment);
    for (const l of LANGUAGES) expect(TROUBLE_LINES[l], l).toBeTruthy();
  });

  it("one-off checks use their own model client, so their failures aren't the call's", () => {
    const { call } = makeCall();
    call.llm = { id: "talk" };
    expect(call.sideModel()).toBe(call.llm);
    call.sideLlm = { id: "side" };
    expect(call.sideModel()).toEqual({ id: "side" });
  });
});

describe("a stray error doesn't kill the call (2026-12-04: Fish Audio's \"Queue is closed\" on call screening left two test calls live)", () => {
  const { strayErrorHandler, STRAY_LIMIT } = require("../src/agent");
  it("is logged and the call carries on; a run of them files the call and ends it", async () => {
    const finalized = [];
    const shut = [];
    const call = { ended: false, closedReason: (r) => `reason:${r}`, finalize: async (r) => void finalized.push(r) };
    const handler = strayErrorHandler({ callId: "c1", call, ctx: { shutdown: (why) => shut.push(why) }, log: { error: () => undefined } });
    for (let i = 1; i < STRAY_LIMIT; i++) handler(new Error("Queue is closed"));
    expect(finalized).toEqual([]);
    handler(new Error("Queue is closed"));
    await new Promise((r) => setTimeout(r, 0));
    expect(finalized).toEqual(["reason:error"]);
    expect(shut).toEqual(["too many errors"]);
  });
});

