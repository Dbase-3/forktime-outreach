import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { PlatformCall } = require("../src/call");
const { callIdFrom } = require("../src/agent");
const { parseWrapUp, callBackOf, stillMissing, wrapUpPrompt } = require("../src/wrapup");
const { dataSchema } = require("@outreach/core/agent-data");

const steps = [
  { id: "hi", kind: "say", text: "Quick check on your {car_model}." },
  { id: "q1", kind: "ask", question: "All good so far?", field: "all_good", answerType: "yesno" },
  { id: "b", kind: "branch", condition: { field: "all_good", op: "is_no" }, yes: [{ id: "q2", kind: "ask", question: "What's wrong?", field: "problem", answerType: "text" }], no: [] },
  { id: "q3", kind: "ask", question: "Book a service?", field: "wants", answerType: "yesno" },
  { id: "b2", kind: "branch", condition: { field: "wants", op: "is_yes" }, yes: [{ id: "a1", kind: "action", action: "book", detail: "1 hour" }, { id: "e1", kind: "end", outcome: "booked", text: "All set, bye!" }], no: [{ id: "e2", kind: "end", outcome: "not_now", text: "No worries, bye!" }] },
];
const flow = { name: "Check", agent: { name: "Mia", voiceId: "v_mia", personality: "friendly", speed: 1, language: "English" }, prompt: "You are {agent}.", greeting: "Hi, Mia the AI assistant, this call is recorded.", steps, timezone: "Australia/Sydney", dataFields: [{ key: "mood", label: "Mood", type: "text", description: "How they feel", required: false }], askRequired: {} };

function makeCall() {
  const reports = [];
  const cfg = { flow, business: "Northside", direction: "outbound", values: { agent: "Mia", business: "Northside", car_model: "Corolla" }, schema: dataSchema(flow), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["booked", "not_now", "other"], voice: flow.agent, greeting: flow.greeting, maxCallMinutes: 10 };
  const call = new PlatformCall({ ctx: { room: {} }, api: { report: (e) => reports.push(e) }, cfg, vad: null, log: { log() {}, warn() {} } });
  call.agent = { updateInstructions() {} };
  return { call, reports };
}

describe("the workflow on a call", () => {
  it("starts on the first question, with the say step in the instructions", () => {
    const { call } = makeCall();
    expect(call.instructions()).toMatch(/Right now: Say: "Quick check on your Corolla\." \(leave out .*\)\. Then Ask: "All good so far\?"/);
  });

  it("notes an answer, follows the branch and says what to ask next", () => {
    const { call, reports } = makeCall();
    expect(call.note("all_good", "nah not really")).toBe(`Saved all_good = No. ${require("@outreach/core/call-instructions").REACT_FIRST} Then ask: "What\'s wrong?" Save the answer with note, field "problem" (their answer in a few words). ${require("@outreach/core/asked").UNLESS_SAID}`);
    expect(reports).toContainEqual({ type: "saved", field: "all_good", value: "No" });
    expect(call.done.has("hi")).toBe(true); // what it was told to say has been said
  });

  it("refuses an answer that doesn't fit, so the model asks again", () => {
    const { call, reports } = makeCall();
    expect(call.note("all_good", "hmm maybe")).toMatch(/needs Yes or No/);
    expect(reports.some((r) => r.type === "saved")).toBe(false);
  });

  it("runs the action in code and leaves the ending to the call (no reply from the model)", () => {
    const { call, reports } = makeCall();
    call.note("all_good", "yes");
    expect(call.note("wants", "yes please")).toBeUndefined();
    expect(call.pending).toEqual({ type: "end", workflow: true, goodbye: "All set, bye!" });
    expect(call.filed.outcome).toBe("booked");
    expect(reports).toContainEqual({ type: "action", action: "booked" });
    expect(reports.find((r) => r.type === "line" && r.line.who === "action").line.text).toMatch(/test call, nothing was really done/);
    expect(reports.filter((r) => r.type === "step").pop().path).toEqual(["hi", "q1", "b", "q3", "b2", "a1", "e1"]);
  });

  it("saves listen-for fields without moving the workflow", () => {
    const { call } = makeCall();
    expect(call.note("mood", "Pretty happy")).toBe("Saved mood. Carry on where you were.");
    expect(call.position.next.kind).toBe("ask");
  });

  // Owner's test call 2026-12-03: "…Have you got thirty seconds?" and, at once, "Let me ask that properly: are you
  // the owner?" The second line was a second model round, started by the result of noting something overheard.
  it("one question, then wait: a reply that already asked something gets no second round", () => {
    const { call, reports } = makeCall();
    // Something overheard, noted in a reply that asked the next question: nothing comes back, the call waits.
    call.replyText = "Great. All good so far?";
    expect(call.note("mood", "Pretty happy")).toBeUndefined();
    expect(reports).toContainEqual({ type: "saved", field: "mood", value: "Pretty happy" });
    // The same when it noted a workflow answer but asked something of its own (a confirmation): they answer that
    // first. The workflow has still moved on, so the next turn's instructions hold the next line.
    call.replyText = "Oh no. So something's not right with it?";
    expect(call.note("all_good", "nah not really")).toBeUndefined();
    expect(call.instructions()).toMatch(/Right now: Ask: "What's wrong\?"/);
    // A reply that only acknowledged (or said nothing) still gets its next line.
    const quiet = makeCall().call;
    quiet.replyText = "Got it.";
    expect(quiet.note("mood", "Pretty happy")).toBe("Saved mood. Carry on where you were.");
    expect(quiet.note("all_good", "no")).toMatch(/^Saved all_good = No\. Start your reply with .* Then ask: "What's wrong\?"/);
  });
});

describe("integrations that aren't connected", () => {
  it("skips the step, says so on the transcript, and carries on", () => {
    const { runAction } = require("../src/call");
    const skipped = runAction({ action: "crm", integration: "gohighlevel" }, "Save the lead", true, []);
    expect(skipped).toMatchObject({ line: "Updates the CRM: Save the lead (skipped, GoHighLevel isn't connected)", tag: null });
    expect(runAction({ action: "crm", integration: "gohighlevel" }, "Save the lead", true, ["gohighlevel"]).tag).toBe("crm");
    expect(runAction({ action: "webhook", integration: "webhook" }, "https://x.test", true, []).tag).toBe("webhook");
  });
});

describe("helpers", () => {
  it("only takes calls the platform sent", () => {
    expect(callIdFrom(JSON.stringify({ kind: "platform", callId: "a".repeat(24) }))).toBe("a".repeat(24));
    expect(callIdFrom(JSON.stringify({ kind: "outreach", callId: "a".repeat(24) }))).toBeNull();
    expect(callIdFrom("nope")).toBeNull();
  });

  it("keeps only what fits from the wrap-up", () => {
    const cfg = { outcomes: ["booked", "other"] };
    const out = parseWrapUp('Sure: {"outcome":"made_up","summary":"Sam called.","data":{"mood":"Happy","extra":"x"}}', cfg, [{ key: "mood" }]);
    expect(out).toEqual({ outcome: null, callBack: null, doNotCall: false, summary: "Sam called.", data: { mood: "Happy" }, been: [] });
    expect(parseWrapUp("no json", cfg, [])).toBeNull();
  });

  it("reads a call-back time from the wrap-up (Aadeel's call, 2026-12-01)", () => {
    const cfg = { outcomes: ["call_back_later", "other"] };
    expect(parseWrapUp('{"outcome":"call_back_later","summary":"Asked for a call back.","data":{},"call_back":{"in_minutes":60}}', cfg, []).callBack).toEqual({ inMinutes: 60 });
    expect(parseWrapUp('{"outcome":"call_back_later","summary":"x","data":{},"call_back":{"at":"2026-12-02 15:30"}}', cfg, []).callBack).toEqual({ at: "2026-12-02 15:30" });
    expect(parseWrapUp('{"outcome":"call_back_later","summary":"x","data":{},"call_back":{"at":"next Tuesday 15:00"}}', cfg, [], new Date("2027-01-02T02:00:00Z")).callBack).toEqual({ at: "2027-01-05 15:00" });
    expect(parseWrapUp('{"outcome":"call_back_later","summary":"x","data":{},"call_back":{"at":"tomorrow"}}', cfg, []).callBack).toBeNull();
    expect(callBackOf({ in_minutes: 0 })).toBeNull();
    expect(callBackOf(null)).toBeNull();
  });
});

describe("booking into a connected calendar", () => {
  const calSteps = steps.map((s) => (s.id === "b2" ? { ...s, yes: [{ ...s.yes[0], integration: "calcom" }, s.yes[1]] } : s));
  function calendarCall(book) {
    const reports = [];
    const f = { ...flow, steps: calSteps };
    const cfg = { flow: f, business: "Northside", direction: "outbound", values: { agent: "Mia", business: "Northside", car_model: "Corolla" }, schema: dataSchema(f), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["booked", "not_now", "other"], voice: f.agent, greeting: f.greeting, maxCallMinutes: 10, connected: ["calcom"], calendar: { provider: "calcom", name: "Cal.com", eventType: "Service" } };
    const api = { report: (e) => reports.push(e), freeTimes: async () => ({ text: "Wednesday 2 December: 9 am [2026-12-02T09:00:00.000+11:00]" }), book };
    const call = new PlatformCall({ ctx: { room: {} }, api, cfg, vad: null, log: { warn() {}, log() {} } });
    call.agent = { updateInstructions() {} };
    call.note("all_good", "yes");
    return { call, reports };
  }

  it("waits at the Book step: the model is told to check times and book, nothing runs on its own", () => {
    const { call, reports } = calendarCall(async () => ({ ok: true }));
    const said = call.note("wants", "yes");
    expect(said).toMatch(/Then: Book a time with them now\..*check_times/);
    expect(call.position.next).toMatchObject({ kind: "action", step: { id: "a1" } });
    expect(reports.some((r) => r.type === "action")).toBe(false);
    expect(call.instructions()).toMatch(/Right now: Book a time with them now\./);
    expect(Object.keys(call.tools())).toEqual(expect.arrayContaining(["check_times", "book_time", "skip_booking"]));
  });

  it("end_call after the booking doesn't replace the workflow's ending (owner's prod call 2026-12-18)", async () => {
    const { call } = calendarCall(async () => ({ ok: true, when: "Wednesday 2 December at 9 am", text: "Booked" }));
    call.note("wants", "yes");
    await call.calendarTools().book_time.execute({ start: "2026-12-02T09:00:00.000+11:00", name: "Ann Lee" }, {});
    const filed = call.filed;
    expect(await call.tools().end_call.execute({ goodbye: "Thanks again, and I'll see you Monday!", outcome: "other", summary: "Booked." })).toBeUndefined();
    expect(call.pending).toMatchObject({ type: "end", workflow: true, goodbye: "All set, bye!" });
    expect(call.filed).toEqual(filed);
  });

  it("a booking moves the workflow on to its ending, and is on the transcript", async () => {
    const { call, reports } = calendarCall(async (b) => ({ ok: true, when: "Wednesday 2 December at 9 am", text: "Booked", got: b }));
    call.note("wants", "yes");
    const out = await call.calendarTools().book_time.execute({ start: "2026-12-02T09:00:00.000+11:00", name: "Ann Lee" }, {});
    // One reply before the closing line (owner 2026-12-04): for anything they asked while agreeing the time.
    expect(out).toMatch(/^Booked\. Unless their last words asked you a question/);
    expect(call.pending).toEqual({ type: "end", workflow: true, goodbye: "All set, bye!", afterReply: true });
    expect(reports).toContainEqual({ type: "action", action: "booked" });
    expect(reports.find((r) => r.type === "line" && r.line.who === "action").line.text).toBe("Booked in Cal.com: Wednesday 2 December at 9 am (test call, really booked)");    // {booked_time} for the confirmation line (2026-12-03: "you're all set for {appointment_time}" was said as "for.").
    expect(call.values.booked_time).toBe("Wednesday 2 December at 9 am");
  });

  it("after a booking, the closing line waits for that one reply to be thought of and spoken", async () => {
    const { call } = calendarCall(async () => ({ ok: true, when: "Wednesday 2 December at 9 am", text: "Booked" }));
    call.note("wants", "yes");
    await call.calendarTools().book_time.execute({ start: "2026-12-02T09:00:00.000+11:00", name: "Ann Lee" }, {});
    const said = [];
    call.session = { say: (text) => (said.push(text), { waitForPlayout: async () => undefined }) };
    call.finalize = async () => "ended";
    call.agentState = "thinking";
    const done = call.runPending();
    await new Promise((r) => setTimeout(r, 700));
    expect(call.hangingUp).toBe(true); // what they say now is transcribed, not answered
    expect(said).toEqual([]); // still waiting for the model's reply
    call.agentState = "speaking";
    await new Promise((r) => setTimeout(r, 300));
    expect(said).toEqual([]);
    call.agentState = "listening";
    await done;
    expect(said).toEqual(["All set, bye!"]);
  });

  // A day goes in as they said it; the code works out the date (core spoken-day.ts).
  it("saves a day from their words, and the last one when it has already happened", () => {
    vi.useFakeTimers({ now: new Date("2027-01-02T05:00:00Z"), toFake: ["Date"] });
    const { call, reports } = makeCall();
    call.fields.set("ship_date", { key: "ship_date", label: "Ship date", type: "date" });
    call.note("ship_date", "next Tuesday", undefined, false);
    call.note("ship_date", "Monday", undefined, true);
    call.note("ship_date", "Tuesday 7 January", undefined, false); // a Thursday: not saved
    vi.useRealTimers();
    expect(reports.filter((r) => r.type === "saved").map((r) => r.value)).toEqual(["2027-01-05", "2026-12-28"]);
  });

  it("looks up the day they asked about from their words", async () => {
    const { call } = calendarCall(async () => ({ ok: true }));
    const asked = [];
    call.api.freeTimes = async (day) => (asked.push(day), { text: "x" });
    vi.useFakeTimers({ now: new Date("2027-01-02T02:00:00Z"), toFake: ["Date"] });
    await call.calendarTools().check_times.execute({ from: "next Friday" }, {});
    vi.useRealTimers();
    expect(asked).toEqual(["2027-01-08"]);
  });

  // 2027-01-02: a ship date said before the agent had the right person was in the transcript and never in the answers.
  it("the wrap-up looks for the workflow's own answers, unless the workflow reached its ending", () => {
    const ask = (field) => ({ id: field, kind: "ask", field, question: "?", answerType: "text" });
    const steps = [{ id: "b", kind: "branch", condition: { field: "talking_to", op: "any_of", value: "Staff" }, yes: [ask("staff_answer")], no: [ask("shipped"), ask("ship_date"), ask("phone")] }];
    const schema = [...["staff_answer", "shipped", "ship_date", "phone"].map((key) => ({ key, from: "step" })), { key: "their_question", from: "listen" }];
    const left = (saved, ended) => stillMissing(schema, saved, steps, ended).map((f) => f.key);
    // Nothing says who it was: either side's answers may be there. Once it does, only theirs.
    expect(left({ shipped: "No" }, false)).toEqual(["staff_answer", "ship_date", "their_question"]);
    expect(left({ talking_to: "Owner", shipped: "No" }, false)).toEqual(["ship_date", "their_question"]);
    expect(left({ shipped: "No" }, true)).toEqual(["their_question"]);
    const cfg = { voice: { name: "Mia" }, business: "X", direction: "outbound", outcomes: ["other"], flow: { timezone: "Australia/Sydney" }, values: { late_order: "order 7" }, choices: { who: ["Staff", "Owner"] } };
    const text = wrapUpPrompt([], cfg, [{ key: "shipped", type: "yesno", from: "step", description: "It's about {late_order}. Has it shipped?" }, { key: "who", type: "choice", from: "listen", label: "Who" }]);
    expect(text).toContain('"shipped": their answer to "It\'s about order 7. Has it shipped?" (Yes or No), "who": Who (one of ["Staff","Owner"])');
  });

  it("the wrap-up marks a day that has already been", () => {
    const fields = [{ key: "ship_date", label: "Ship date", type: "date" }];
    const cfg = { voice: { name: "Mia" }, business: "X", direction: "outbound", outcomes: ["other"], flow: { timezone: "Australia/Sydney" } };
    expect(wrapUpPrompt([], cfg, fields)).toMatch(/"been": \[\][\s\S]*"ship_date": Ship date \(the day in their own words\)/);
    expect(wrapUpPrompt([], cfg, [{ key: "mood", label: "Mood", type: "text" }])).not.toMatch(/"been"/);
    expect(parseWrapUp('{"outcome":"other","summary":"x","data":{"ship_date":"Monday"},"been":["ship_date"]}', cfg, fields)).toMatchObject({ data: { ship_date: "Monday" }, been: ["ship_date"] });
  });

  // Calendar first (owner 2026-12-18): the free times are fetched once the call is answered.
  it("fetches the free times once, and check_times answers from them without asking the calendar again", async () => {
    const { call } = calendarCall(async () => ({ ok: true }));
    let asked = 0;
    call.api.freeTimes = async () => (asked++, { text: "Wednesday 2 December: 9 am [2026-12-02T09:00:00.000+11:00]" });
    await call.prefetchTimes();
    expect(asked).toBe(1);
    expect(call.note("wants", "yes")).toMatch(/already checked: don't call check_times[\s\S]*Wednesday 2 December: 9 am/);
    expect(call.instructions()).toMatch(/Right now: Book a time with them now\. The calendar's free times are below/);
    expect(await call.calendarTools().check_times.execute({}, {})).toMatch(/Wednesday 2 December: 9 am/);
    expect(asked).toBe(1);
    // A day they asked about is looked up.
    await call.calendarTools().check_times.execute({ from: "2026-12-09" }, {});
    expect(asked).toBe(2);
  });

  it("keeps no times when the calendar can't be checked, and drops them after a refused booking", async () => {
    const { call } = calendarCall(async () => ({ ok: false, text: "It couldn't be booked (that time isn't free). Call check_times again." }));
    call.api.freeTimes = async () => ({ text: "The calendar can't be checked right now. Say the team will confirm a time with them." });
    await call.prefetchTimes();
    expect(call.freeTimes).toBeNull();
    call.api.freeTimes = async () => ({ text: "Wednesday 2 December: 9 am [2026-12-02T09:00:00.000+11:00]" });
    call.timesFetch = null;
    await call.prefetchTimes();
    expect(call.freeTimes).toMatch(/9 am/);
    call.note("wants", "yes");
    await call.calendarTools().book_time.execute({ start: "2026-12-02T09:00:00.000+11:00", name: "Ann" }, {});
    expect(call.freeTimes).toBeNull();
    expect(call.timesFetch).toBeNull();
  });

  it("an agent with no booking step fetches nothing", () => {
    const reports = [];
    const cfg = { flow, business: "Northside", direction: "outbound", values: { agent: "Mia", business: "Northside" }, schema: dataSchema(flow), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["other"], voice: flow.agent, greeting: flow.greeting, maxCallMinutes: 10, connected: [], calendar: null };
    const call = new PlatformCall({ ctx: { room: {} }, api: { report: (e) => reports.push(e), freeTimes: async () => { throw new Error("asked"); } }, cfg, vad: null, log: { warn() {}, log() {} } });
    expect(call.prefetchTimes()).toBeNull();
  });

  it("a refused booking keeps the step waiting and tells the model why", async () => {
    const { call } = calendarCall(async () => ({ ok: false, text: "This calendar needs an email address to book." }));
    call.note("wants", "yes");
    expect(await call.calendarTools().book_time.execute({ start: "x", name: "Ann" }, {})).toMatch(/needs an email/);
    expect(call.position.next.kind).toBe("action");
  });

  it("a booking no time would get through ends the step as not booked, and the workflow's ending is said by the code (owner's call 2026-12-18)", async () => {
    const { call } = calendarCall(async () => ({ ok: false, final: true, text: "Nothing is booked, and it can't be booked on this call." }));
    call.note("wants", "yes");
    expect(await call.calendarTools().book_time.execute({ start: "x", name: "Ann" }, {})).toBeUndefined();
    expect([call.saved.booked, call.values.booked_time]).toEqual(["No", ""]);
    expect(call.done.has("a1")).toBe(true);
    expect(call.pending && call.pending.type).toBe("end");
  });

  it("once they've heard it's an AI, a later goodbye leaves the note out", async () => {
    const { call } = calendarCall(async () => ({ ok: true }));
    call.onItem({ role: "assistant", textContent: "Thanks! Before I go, I'm Mia, an AI assistant for Northside." });
    expect(call.instructions()).toMatch(/already heard on this call that you're an AI assistant/);
    const said = [];
    call.session = { say: (text) => (said.push(text), { waitForPlayout: async () => undefined }) };
    call.finalize = async () => "ended";
    call.agentState = "listening";
    call.replyText = "";
    call.pending = { type: "end", goodbye: "Lovely, talk soon. Before I go, I'm Mia, an AI assistant for Northside." };
    await call.runPending();
    expect(said).toEqual(["Lovely, talk soon."]);
  });

  it("declining finishes the step and carries on", async () => {
    const { call } = calendarCall(async () => ({ ok: true }));
    call.note("wants", "yes");
    expect(await call.calendarTools().skip_booking.execute({ reason: "will call back" }, {})).toBeUndefined();
    expect(call.done.has("a1")).toBe(true);
    // booked = No for a decision after the Book step (owner 2026-12-03: a skipped booking reached "you're all set").
    expect([call.saved.booked, call.values.booked, call.values.booked_time]).toEqual(["No", "No", ""]);
  });

  it("booking saves booked = Yes and reports it", async () => {
    const { call, reports } = calendarCall(async () => ({ ok: true, when: "Wednesday 2 December at 9 am" }));
    call.note("wants", "yes");
    await call.calendarTools().book_time.execute({ start: "x", name: "Ann" }, {});
    expect(call.saved.booked).toBe("Yes");
    expect(reports).toContainEqual({ type: "saved", field: "booked", value: "Yes" });
  });
});

describe("a CRM step on a connected CRM", () => {
  it("saves in the background with the answers so far, and the call carries on", async () => {
    const crmSteps = [
      { id: "q1", kind: "ask", question: "Your name?", field: "contactName", answerType: "text" },
      { id: "c1", kind: "action", action: "crm", detail: "Save the lead", integration: "gohighlevel" },
      { id: "q2", kind: "ask", question: "Best time?", field: "time", answerType: "text" },
      { id: "e1", kind: "end", outcome: "done", text: "Bye!" },
    ];
    const reports = [];
    const sent = [];
    const f = { ...flow, steps: crmSteps };
    const cfg = { flow: f, business: "Northside", direction: "outbound", values: { agent: "Mia", business: "Northside" }, schema: dataSchema(f), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["done", "other"], voice: f.agent, greeting: f.greeting, maxCallMinutes: 10, connected: ["gohighlevel"], crms: ["gohighlevel"], calendar: null };
    const api = { report: (e) => reports.push(e), saveToCrm: async (p, saved) => (sent.push({ p, saved }), { text: "saved Ann Lee to GoHighLevel" }) };
    const call = new PlatformCall({ ctx: { room: {} }, api, cfg, vad: null, log: { warn() {}, log() {} } });
    call.agent = { updateInstructions() {} };
    expect(call.note("contactName", "Ann Lee")).toMatch(/Saved to GoHighLevel\. Don't mention it.*Then ask: "Best time\?"/);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([{ p: "gohighlevel", saved: { contactName: "Ann Lee" } }]);
    expect(reports).toContainEqual({ type: "action", action: "crm" });
    expect(reports.find((r) => r.type === "line" && r.line.who === "action").line.text).toBe("Save the lead: saved Ann Lee to GoHighLevel");
  });
});

describe("phone calls", () => {
  const { phoneIdentityFrom, waitForPickup } = require("../src/phone");
  const { EventEmitter } = require("node:events");
  const room = () => {
    const r = new EventEmitter();
    r.remoteParticipants = new Map();
    return r;
  };

  it("reads the phone's identity from the room metadata, and nothing else", () => {
    expect(phoneIdentityFrom(JSON.stringify({ kind: "platform", callId: "a".repeat(24), phone: "phone" }))).toBe("phone");
    expect(phoneIdentityFrom(JSON.stringify({ kind: "platform", callId: "a".repeat(24) }))).toBeNull();
    expect(phoneIdentityFrom("not json")).toBeNull();
  });

  it("waits for the pickup, ignoring anyone else in the room", async () => {
    const r = room();
    r.remoteParticipants.set("listen-1", { identity: "listen-1", attributes: {} });
    const phone = { identity: "phone", attributes: { "sip.callStatus": "ringing" } };
    r.remoteParticipants.set("phone", phone);
    const waiting = waitForPickup(r, "phone", 5000);
    phone.attributes["sip.callStatus"] = "active";
    r.emit("participantAttributesChanged");
    await expect(waiting).resolves.toBe("answered");
  });

  it("no answer when the phone hangs up or leaves before picking up, or rings out", async () => {
    const r = room();
    const phone = { identity: "phone", attributes: { "sip.callStatus": "ringing" } };
    r.remoteParticipants.set("phone", phone);
    const hung = waitForPickup(r, "phone", 5000);
    phone.attributes["sip.callStatus"] = "hangup";
    r.emit("participantAttributesChanged");
    await expect(hung).resolves.toBe("not_answered");

    const left = waitForPickup(r, "phone", 5000);
    r.emit("participantDisconnected", { identity: "listen-1" }); // someone else leaving changes nothing
    r.emit("participantDisconnected", phone);
    await expect(left).resolves.toBe("not_answered");

    phone.attributes["sip.callStatus"] = "ringing";
    await expect(waitForPickup(r, "phone", 20)).resolves.toBe("not_answered");
  });
});

describe("who answers a phone call we placed", () => {
  const { parseLineKind, worthChecking } = require("../src/line-check");
  const phoneCall = (voicemail) => {
    const { call, reports } = makeCall();
    call.cfg.voicemail = voicemail;
    call.log = { log() {}, warn() {} };
    call.session = { interrupt() {}, said: [], replies: [], say(text) { this.said.push(text); return { waitForPlayout: async () => undefined }; }, generateReply(o) { this.replies.push(o); return { waitForPlayout: async () => undefined }; } };
    call.finalize = (endReason) => { call.endedWith = endReason; return Promise.resolve(); };
    return { call, reports };
  };
  const turn = (text) => ({ textContent: text });

  it("reads the one-word judgement; anything unclear is a person; short replies aren't checked", () => {
    expect(parseLineKind("Voicemail")).toBe("voicemail");
    expect(parseLineKind("menu.")).toBe("menu");
    expect(parseLineKind("voicemail or person")).toBe("person");
    expect(parseLineKind("")).toBe("person");
    expect(worthChecking("Hello? Who's this?")).toBe(false);
    expect(worthChecking("Hi, you've reached Sam, leave a message after the tone")).toBe(true);
  });

  it("a person: the turn goes to the model as usual, and only the first two turns are checked (the second beside the reply)", async () => {
    const { call } = phoneCall({ action: "hang_up", text: "" });
    let asked = 0;
    call.classify = async () => (asked++, "person");
    expect(await call.screenFirstTurn(turn("Hi, this is Sam speaking, how can I help"))).toBe(true);
    expect(await call.screenFirstTurn(turn("Hi, you've reached Sam, leave a message"))).toBe(true);
    expect(await call.screenFirstTurn(turn("And what is this about then"))).toBe(true);
    expect(asked).toBe(2);
  });

  it("a voicemail: hangs up as voicemail (tried again later), the greeting kept on the transcript", async () => {
    const { call, reports } = phoneCall({ action: "hang_up", text: "" });
    call.classify = async () => "voicemail";
    expect(await call.screenFirstTurn(turn("Hi, you've reached Sam, leave a message after the tone"))).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(call.endedWith).toBe("voicemail");
    expect(call.filed).toEqual({ outcome: "voicemail", summary: "A voicemail answered. Hung up without leaving a message." });
    expect(call.session.said).toEqual([]);
    expect(reports.find((e) => e.type === "line").line).toMatchObject({ who: "caller", text: "Hi, you've reached Sam, leave a message after the tone" });
  });

  it("on the campaign's last try: leaves its message after the greeting, then hangs up", async () => {
    const { call } = phoneCall({ action: "leave_message", text: "Hi Sam, it's Mia from Northside. Call us back any time." });
    call.classify = async () => "voicemail";
    const { TIMING } = require("../src/config");
    TIMING.beepWaitMs = 0;
    await call.screenFirstTurn(turn("Hi, you've reached Sam, leave a message after the tone"));
    await new Promise((r) => setTimeout(r, 10));
    expect(call.session.said).toEqual(["Hi Sam, it's Mia from Northside. Call us back any time."]);
    expect(call.endedWith).toBe("voicemail");
    expect(call.filed.summary).toMatch(/message was left/);
  });

  it("after a quiet pickup the welcome went out first: the check is told what we said (2026-12-17 local call)", async () => {
    const { lineCheckPrompt } = require("../src/line-check");
    expect(lineCheckPrompt("Yeah, who doesn't", "Hi, it's Sara. More repeat customers?")).toMatch(/we spoke first and said:\n"Hi, it's Sara\. More repeat customers\?"\nThen we heard:\n"Yeah, who doesn't"/);
    expect(lineCheckPrompt("Hi, you've reached Sam")).toMatch(/The first thing heard was:\n"Hi, you've reached Sam"/);
    const { call } = phoneCall({ action: "hang_up", text: "" });
    call.cfg.greeting = "Hi, it's Sara. More repeat customers?";
    const heard = [];
    call.classify = async (text, said) => (heard.push(said), "person");
    call.welcomePending = false; // already said
    expect(await call.screenFirstTurn(turn("Yeah, who does not want repeat customers, Sara"))).toBe(true);
    const { call: first } = phoneCall({ action: "hang_up", text: "" });
    first.classify = async (text, said) => (heard.push(said), "voicemail");
    first.welcomePending = true; // they spoke first
    await first.screenFirstTurn(turn("Hi, you've reached Sam, leave a message after the tone"));
    expect(heard).toEqual(["Hi, it's Sara. More repeat customers?", ""]);
  });

  it("browser calls and inbound calls are never checked", async () => {
    const { call } = phoneCall(null);
    call.classify = async () => { throw new Error("should not be asked"); };
    expect(await call.screenFirstTurn(turn("Hi, you've reached Sam, leave a message after the tone"))).toBe(true);
  });
});

describe("they ask not to be called again", () => {
  it("end_call with do_not_call reports it with the end", async () => {
    const { call, reports } = makeCall();
    call.isPhone = false;
    call.ctx.shutdown = () => {};
    call.api.flush = async () => {};
    await call.tools().end_call.execute({ goodbye: "Sorry to bother you.", outcome: "other", summary: "They asked us to stop calling.", do_not_call: true });
    await call.closeCall("agent_ended");
    expect(reports.find((e) => e.type === "ended")).toMatchObject({ doNotCall: true, outcome: "other" });
  });
});

describe("the agent's voice", () => {
  const { voiceSetup } = require("../src/config");
  it("an ElevenLabs voice goes to ElevenLabs with its id; faster speech uses the paced model", () => {
    expect(voiceSetup("el_danielle", 1)).toMatchObject({ provider: "elevenlabs", options: { voiceId: "TgnhEILA8UwUqIMi20rp", model: "eleven_v4_turbo" } });
    expect(voiceSetup("el_danielle", 1.15).options).toMatchObject({ model: "eleven_flash_v2_5", voiceSettings: { speed: 1.15 } });
  });
  it("a Fish Audio voice goes to Fish with its id, S3 Pro (2026-12-04) and its speed", () => {
    expect(voiceSetup("fish_hamza", 1.1)).toMatchObject({ provider: "fish", options: { voiceId: "7a3572d4ca954981a2d605d7b362dcfc", model: "s3-pro", speed: 1.1, sampleRate: 16000 } });
    expect(voiceSetup("fish_hamza", 0.5).options.speed).toBe(0.9);
  });
  it("older voices keep their sound; an unknown id gets the first voice", () => {
    expect(voiceSetup("v_ava", 1).options.voiceId).toBe("r1KmysJdVYZjJCm4mL3b");
    expect(voiceSetup("nope", 1)).toMatchObject({ provider: "elevenlabs", options: { voiceId: "kdnRe2koJdOK4Ovxn2DI" } });
  });
});

describe("call screening and voicemail messages (owner 2026-12-01)", () => {
  const { parseLineKind } = require("../src/line-check");
  const phoneCall = (voicemail) => {
    const { call, reports } = makeCall();
    call.cfg.voicemail = voicemail;
    call.log = { log() {}, warn() {} };
    call.session = { interrupt() {}, said: [], replies: [], say(text) { this.said.push(text); return { waitForPlayout: async () => undefined }; }, generateReply(o) { this.replies.push(o); return { waitForPlayout: async () => undefined }; }, close: async () => undefined };
    call.ctx.shutdown = () => {};
    call.api.flush = async () => {};
    return { call, reports };
  };
  const apple = "Hi, if you record your name and reason for calling, I'll see if this person is available.";

  it("reads 'screening'", () => {
    expect(parseLineKind("Screening")).toBe("screening");
  });

  it("the phone's call screening: the agent says its welcome, word for word, and the call goes on (2026-12-04)", async () => {
    const { call } = phoneCall({ action: "leave_message", text: "" });
    call.classify = async () => "screening";
    expect(await call.screenFirstTurn({ textContent: apple })).toBe(false);
    await new Promise((r) => setTimeout(r, 10));
    expect(call.session.said).toEqual([call.cfg.greeting]); // the welcome they'll read on their screen
    expect(call.session.replies).toEqual([]); // no model-written introduction
    expect(call.ended).toBe(false);
  });

  it("screening and the person never comes on: filed as not reached, so the campaign tries again", async () => {
    const { call, reports } = phoneCall({ action: "leave_message", text: "" });
    call.classify = async () => "screening";
    await call.screenFirstTurn({ textContent: apple });
    call.onItem({ role: "assistant", textContent: "Hi, this is Mia, an AI assistant from Northside, calling about your car." });
    await call.closeCall("agent_ended");
    expect(reports.find((e) => e.type === "ended")).toMatchObject({ endReason: "no_answer", outcome: "no_answer" });
  });

  it("listening first (2026-12-04): a person's hello gets the welcome from the code, not a reply from the model", async () => {
    const { call } = phoneCall({ action: "leave_message", text: "" });
    call.welcomePending = true;
    call.classify = async () => "person";
    expect(await call.screenFirstTurn({ textContent: "Hello?" })).toBe(false);
    expect(call.session.said).toEqual([call.cfg.greeting]);
    expect(call.welcomePending).toBe(false);
  });

  it("listening first: a screener gets the welcome once, after it has spoken; a voicemail gets none", async () => {
    const screened = phoneCall({ action: "hang_up", text: "" });
    screened.call.welcomePending = true;
    screened.call.classify = async () => "screening";
    await screened.call.screenFirstTurn({ textContent: apple });
    await new Promise((r) => setTimeout(r, 10));
    expect(screened.call.session.said).toEqual([screened.call.cfg.greeting]);
    const vm = phoneCall({ action: "hang_up", text: "" });
    vm.call.welcomePending = true;
    vm.call.classify = async () => "voicemail";
    await vm.call.screenFirstTurn({ textContent: "Hi, you've reached Sam, leave a message after the tone." });
    vm.call.sayWelcome("late");
    expect(vm.call.session.said).toEqual([]);
  });

  it("listening first: nobody speaks, the welcome; they started talking, their turn decides; a late fallback waits for quiet", () => {
    const quiet = phoneCall({ action: "hang_up", text: "" });
    quiet.call.welcomePending = true;
    quiet.call.welcomeIfQuiet();
    expect(quiet.call.session.said).toEqual([quiet.call.cfg.greeting]);
    const talking = phoneCall({ action: "hang_up", text: "" });
    talking.call.welcomePending = true;
    talking.call.onUserState("speaking");
    talking.call.welcomeIfQuiet();
    talking.call.welcomeFallback(); // still speaking: tries again later
    expect(talking.call.session.said).toEqual([]);
    talking.call.onUserState("listening");
    talking.call.lastSpokeAt = Date.now() - 3000;
    talking.call.welcomeFallback();
    expect(talking.call.session.said).toEqual([talking.call.cfg.greeting]);
  });

  it("screening, and they pick up already answering what they read: no welcome again (2026-12-04: it was said three times)", async () => {
    const { call } = phoneCall({ action: "leave_message", text: "" });
    call.classify = async () => "screening";
    let asked = null;
    call.whoNow = async (screening, heard, said) => ((asked = { heard, said }), "answer");
    const said = [];
    call.session = { ...(call.session || {}), say: (text) => void said.push(text), interrupt: () => undefined, generateReply: () => undefined };
    await call.screenFirstTurn({ textContent: apple });
    await new Promise((r) => setTimeout(r, 10));
    call.onItem({ role: "assistant", textContent: "Hi there, it's Hannah from Walletly. Have you got 30 seconds?" });
    expect(await call.whileScreening({ textContent: "Sure, go ahead." })).toBe(true); // an ordinary turn the model answers
    expect(said).toEqual([call.cfg.greeting]); // only the one said to the screening
    expect(asked).toEqual({ heard: "Sure, go ahead.", said: "Hi there, it's Hannah from Walletly. Have you got 30 seconds?" });
  });

  it("screening and they pick up: an ordinary call", async () => {
    const { call, reports } = phoneCall({ action: "leave_message", text: "" });
    call.classify = async () => "screening";
    call.filed = { outcome: "booked", summary: "Booked." };
    call.whoNow = async () => "person";
    await call.screenFirstTurn({ textContent: apple });
    expect(await call.whileScreening({ textContent: "Hi, yes, this is Sam." })).toBe(false); // picking up: the code says the welcome to them
    expect(await call.whileScreening({ textContent: "Sure, go on." })).toBe(true); // then ordinary turns
    await call.closeCall("caller_hung_up");
    expect(reports.find((e) => e.type === "ended")).toMatchObject({ endReason: "caller_hung_up", outcome: "booked" });
  });

  it("a voicemail with no campaign message: one is written, said word for word once, and it's reported", async () => {
    const { call } = phoneCall({ action: "leave_message", text: "" });
    call.classify = async () => "voicemail";
    call.voicemailMessage = async () => "Hi Sam, it's Mia, an AI assistant from Northside. I rang about your Corolla. I'll try you another time.";
    const { TIMING } = require("../src/config");
    TIMING.beepWaitMs = 0;
    let ended = null;
    call.finalize = (r) => { ended = r; return Promise.resolve(); };
    await call.screenFirstTurn({ textContent: "Hi, you've reached Sam, leave a message after the tone" });
    await new Promise((r) => setTimeout(r, 10));
    expect(call.session.said).toEqual([expect.stringMatching(/I rang about your Corolla/)]);
    expect(call.session.replies).toEqual([]); // never the call's own model, mid-script
    expect(call.hangingUp).toBe(true); // the rest of the recording gets no reply
    expect(call.messageLeft).toBe(true);
    expect(ended).toBe("voicemail");
  });

  it("no message could be written: hangs up quietly, and a later try can still leave one", async () => {
    const { call } = phoneCall({ action: "leave_message", text: "" });
    call.classify = async () => "voicemail";
    call.voicemailMessage = async () => null;
    call.finalize = () => Promise.resolve();
    await call.screenFirstTurn({ textContent: "Hi, you've reached Sam, leave a message after the tone" });
    await new Promise((r) => setTimeout(r, 10));
    expect(call.session.said).toEqual([]);
    expect(call.messageLeft).toBeFalsy();
    expect(call.filed.summary).toMatch(/without leaving a message/);
  });

  it("a greeting taken for a person at first: the next words are checked beside the reply (Danish voicemail 2026-12-23)", async () => {
    const { call } = phoneCall({ action: "leave_message", text: "Hi, it's Mia." });
    call.finalize = (r) => { call.endedWith = r; return Promise.resolve(); };
    call.welcomePending = false;
    const asked = [];
    call.classify = async (text, said, min) => (asked.push([text, min]), min ? "voicemail" : "person");
    expect(await call.screenFirstTurn({ textContent: "Dette er telefonsvareren tilhørende?" })).toBe(true);
    expect(await call.screenFirstTurn({ textContent: "Læg venligst en besked." })).toBe(true); // nobody waits for it
    await new Promise((r) => setTimeout(r, 10));
    expect(asked[1]).toEqual(["Dette er telefonsvareren tilhørende? Læg venligst en besked.", 1]);
    expect(call.session.said).toEqual(["Hi, it's Mia."]);
    expect(call.endedWith).toBe("voicemail");
    await call.screenFirstTurn({ textContent: "And one more thing here" });
    expect(asked).toHaveLength(2); // once a call
  });

  it("a person's next words change nothing, and two words aren't asked about", async () => {
    const { call } = phoneCall({ action: "leave_message", text: "" });
    call.welcomePending = false;
    let asked = 0;
    call.classify = async () => (asked++, "person");
    await call.screenFirstTurn({ textContent: "Hello?" });
    await call.screenFirstTurn({ textContent: "Yeah, sure." });
    await new Promise((r) => setTimeout(r, 10));
    expect(asked).toBe(1);
    expect(call.hangingUp).toBe(false);
  });
});

describe("after call screening: wait for the person (Aadeel's call, 2026-12-01; the welcome is said once, to the screening, since 2026-12-04)", () => {
  const { parseAfterScreening } = require("../src/line-check");
  const phoneCall = () => {
    const { call, reports } = makeCall();
    call.cfg.voicemail = { action: "leave_message", text: "" };
    call.cfg.greeting = "Hi Aadeel, this is Jasmine, an AI assistant. This call is recorded.";
    call.log = { log() {}, warn() {} };
    call.session = { interrupt() {}, said: [], replies: [], say(text) { this.said.push(text); return { waitForPlayout: async () => undefined }; }, generateReply(o) { this.replies.push(o); return { waitForPlayout: async () => undefined }; }, close: async () => undefined };
    call.ctx.shutdown = () => {};
    call.api.flush = async () => {};
    call.classify = async () => "screening";
    return { call, reports };
  };
  const apple = "Hi, if you record your name and reason for calling, I'll see if this person is available.";

  it("reads the judgement; unclear is a person", () => {
    expect(parseAfterScreening("assistant")).toBe("assistant");
    expect(parseAfterScreening("Person.")).toBe("person");
    expect(parseAfterScreening("answer")).toBe("answer");
    expect(parseAfterScreening("answer or person")).toBe("person");
    expect(parseAfterScreening("")).toBe("person");
  });

  it("the assistant's 'please stay on the line' isn't answered; the person picking up hears the welcome", async () => {
    const { call, reports } = phoneCall();
    await call.screenFirstTurn({ textContent: apple });
    call.whoNow = async () => "assistant";
    expect(await call.whileScreening({ textContent: "Thanks. Please stay on the line." })).toBe(false);
    await new Promise((r) => setTimeout(r, 10));
    expect(call.session.said).toEqual(["Hi Aadeel, this is Jasmine, an AI assistant. This call is recorded."]); // the welcome, to the screening; nothing more
    await call.onSilence(); // waiting quietly: no "are you still there?"
    expect(call.session.replies.filter((r) => /still there/i.test(r.instructions || ""))).toEqual([]);
    call.whoNow = async () => "person";
    expect(await call.whileScreening({ textContent: "Hello." })).toBe(false); // picking up: they hear the welcome themselves
    await new Promise((r) => setTimeout(r, 10));
    const welcome = "Hi Aadeel, this is Jasmine, an AI assistant. This call is recorded.";
    expect(call.session.said).toEqual([welcome, welcome]); // to the screening, then to the person
    expect(reports.filter((e) => e.type === "line").map((e) => e.line.text)).toEqual([apple, "Thanks. Please stay on the line.", "Hello."]);
  });

  it("nobody comes on: three quiet spells end it as not reached", async () => {
    const { call, reports } = phoneCall();
    await call.screenFirstTurn({ textContent: apple });
    await call.onSilence();
    await call.onSilence();
    await call.onSilence();
    await call.finalizing;
    expect(reports.find((e) => e.type === "ended")).toMatchObject({ endReason: "no_answer", outcome: "no_answer" });
  });
});

describe("calls to a bought number (owner 2026-12-02)", () => {
  const { isInbound, sipNumbers } = require("../src/agent.js");
  it("knows the lisna rule's rooms and reads the numbers off the caller", () => {
    expect(isInbound(JSON.stringify({ kind: "platform", inbound: true }))).toBe(true);
    expect(isInbound(JSON.stringify({ kind: "platform", callId: "a".repeat(24) }))).toBe(false);
    expect(isInbound("not json")).toBe(false);
    expect(sipNumbers({ attributes: { "sip.trunkPhoneNumber": "+12125550141", "sip.phoneNumber": "+15125550000" } })).toEqual({ to: "+12125550141", from: "+15125550000" });
    expect(sipNumbers({})).toEqual({ to: "", from: "" });
  });
});

describe("silence after the 'still there?' nudge (the SDK says 'away' only once)", () => {
  const { VOICE } = require("../src/config");
  const QUIET = VOICE.session.userAwayTimeoutSec * 1000;
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const liveCall = (opts = {}) => {
    const { call, reports } = makeCall();
    call.log = { log() {}, warn() {} };
    call.session = { interrupt() {}, said: [], replies: [], say(text) { this.said.push(text); return { waitForPlayout: async () => undefined }; }, generateReply(o) { this.replies.push(o); return { waitForPlayout: async () => undefined }; }, close: async () => undefined };
    call.ctx.shutdown = () => {};
    call.api.flush = async () => {};
    if (opts.voicemail) call.cfg.voicemail = opts.voicemail;
    call.onAgentState("listening");
    return { call, reports };
  };
  /** The agent says the nudge: thinking, speaking, then listening again. */
  const agentSpeaks = (call) => ["thinking", "speaking", "listening"].forEach((s) => call.onAgentState(s));
  const ended = (reports) => reports.find((e) => e.type === "ended");

  it("silence → one nudge → silence again → the call ends (no second 'away' from the SDK)", async () => {
    const { call, reports } = liveCall();
    call.onUserState("away"); // the SDK's one and only "away"
    expect(call.session.replies.map((r) => r.instructions)).toEqual([expect.stringMatching(/still there/)]);
    agentSpeaks(call);
    await vi.advanceTimersByTimeAsync(QUIET - 100);
    expect(call.ended).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await call.finalizing;
    expect(call.session.replies).toHaveLength(1); // one nudge only
    expect(ended(reports)).toMatchObject({ endReason: "agent_ended" });
    expect(call.quietTimer).toBeNull();
  });

  it("no check while the nudge is being said; the clock starts again once the agent listens", async () => {
    const { call } = liveCall();
    call.onUserState("away");
    call.onAgentState("speaking");
    await vi.advanceTimersByTimeAsync(QUIET * 3); // a long nudge: still one silence
    expect(call.silences).toBe(1);
    expect(call.ended).toBe(false);
    call.onAgentState("listening");
    await vi.advanceTimersByTimeAsync(QUIET);
    expect(call.ended).toBe(true);
  });

  it("the caller speaking in between starts the count again", async () => {
    const { call, reports } = liveCall();
    call.onUserState("away");
    agentSpeaks(call);
    await vi.advanceTimersByTimeAsync(QUIET / 2);
    call.onUserState("speaking"); // "yes, sorry, I'm here"
    call.onUserState("listening");
    agentSpeaks(call);
    await vi.advanceTimersByTimeAsync(QUIET * 3); // ours is off: they're not "away" (the SDK's own timer would say so)
    expect(call.silences).toBe(0);
    expect(call.ended).toBe(false);
    call.onUserState("away"); // a fresh "away" from the SDK: a nudge again, not the end
    expect(call.session.replies).toHaveLength(2);
    expect(call.ended).toBe(false);
    agentSpeaks(call);
    await vi.advanceTimersByTimeAsync(QUIET);
    await call.finalizing;
    expect(ended(reports)).toMatchObject({ endReason: "agent_ended" });
  });

  it("waiting behind call screening: no nudge, ends as not reached after three quiet spells", async () => {
    const { call, reports } = liveCall({ voicemail: { action: "leave_message", text: "" } });
    call.classify = async () => "screening";
    await call.screenFirstTurn({ textContent: "Hi, if you record your name and reason for calling, I'll see if this person is available." });
    agentSpeaks(call); // the introduction
    call.onUserState("away");
    await vi.advanceTimersByTimeAsync(QUIET);
    expect(call.silences).toBe(2);
    expect(call.ended).toBe(false);
    await vi.advanceTimersByTimeAsync(QUIET);
    await call.finalizing;
    expect(call.session.replies.filter((r) => /still there/i.test(r.instructions || ""))).toEqual([]);
    expect(ended(reports)).toMatchObject({ endReason: "no_answer", outcome: "no_answer" });
  });
});

describe("the call's setup doesn't come (the API mid-restart)", () => {
  const { setupWithRetry, giveUpOnSetup } = require("../src/agent.js");
  const quiet = { warn() {}, log() {} };

  it("tries three times, waiting 1 s then 2 s, and takes the first that works", async () => {
    let tries = 0;
    const waited = [];
    const api = { setup: async () => { if (++tries < 3) throw new Error("ECONNREFUSED"); return { flow: { name: "x" } }; } };
    await expect(setupWithRetry(api, { wait: async (ms) => waited.push(ms), log: quiet })).resolves.toEqual({ flow: { name: "x" } });
    expect(tries).toBe(3);
    expect(waited).toEqual([1000, 2000]);
  });

  it("gives up after three tries with the last error", async () => {
    let tries = 0;
    const api = { setup: async () => { tries++; throw new Error("502"); } };
    await expect(setupWithRetry(api, { wait: async () => undefined, log: quiet })).rejects.toThrow("502");
    expect(tries).toBe(3);
  });

  const fakes = () => {
    const done = [];
    const ctx = { deleteRoom: async () => done.push("room deleted") };
    const api = { report: async (e) => done.push(e), flush: async () => done.push("flushed") };
    const sayAndHangUp = async (c) => { done.push("not taking calls"); await c.deleteRoom(); };
    return { done, ctx, api, sayAndHangUp };
  };
  const failed = { type: "ended", outcome: "failed", endReason: "failed", durationSec: 0 };

  it("a caller to our number hears 'not taking calls', is hung up on, and the call is filed as failed", async () => {
    const { done, ctx, api, sayAndHangUp } = fakes();
    await giveUpOnSetup({ ctx, api, inbound: true, phone: true, sayAndHangUp, log: quiet });
    expect(done).toEqual(["not taking calls", "room deleted", expect.objectContaining(failed), "flushed"]);
  });

  it("a phone we rang is hung up on; a browser call is only filed as failed", async () => {
    const phone = fakes();
    await giveUpOnSetup({ ctx: phone.ctx, api: phone.api, inbound: false, phone: true, sayAndHangUp: phone.sayAndHangUp, log: quiet });
    expect(phone.done).toEqual(["room deleted", expect.objectContaining(failed), "flushed"]);
    const browser = fakes();
    await giveUpOnSetup({ ctx: browser.ctx, api: browser.api, inbound: false, phone: false, sayAndHangUp: browser.sayAndHangUp, log: quiet });
    expect(browser.done).toEqual([expect.objectContaining(failed), "flushed"]);
  });

  it("never throws, even when hanging up and filing both fail", async () => {
    const ctx = { deleteRoom: async () => { throw new Error("gone"); } };
    const api = { report: async () => { throw new Error("down"); }, flush: async () => undefined };
    await expect(giveUpOnSetup({ ctx, api, inbound: true, phone: true, sayAndHangUp: async () => { throw new Error("tts"); }, log: quiet })).resolves.toBeUndefined();
  });
});

describe("they asked not to be called again, then hung up (wrap-up)", () => {
  it("reads do_not_call from the wrap-up, true only when it says true", () => {
    const cfg = { outcomes: ["other"] };
    expect(parseWrapUp('{"outcome":"other","summary":"x","data":{},"call_back":null,"do_not_call":true}', cfg, []).doNotCall).toBe(true);
    expect(parseWrapUp('{"outcome":"other","summary":"x","data":{},"do_not_call":"yes"}', cfg, []).doNotCall).toBe(false);
    expect(parseWrapUp('{"outcome":"other","summary":"x","data":{}}', cfg, []).doNotCall).toBe(false);
  });

  it("the wrap-up's do_not_call goes into the ended event, as end_call's does", async () => {
    const { call, reports } = makeCall();
    call.log = { log() {}, warn() {} };
    call.ctx.shutdown = () => {};
    call.api.flush = async () => {};
    call.llm = { chat: async function* () { yield { delta: { content: '{"outcome":"other","summary":"They asked to be taken off the list and hung up.","data":{},"call_back":null,"do_not_call":true}' } }; } };
    call.onItem({ role: "assistant", textContent: "Hi, it's Mia from Northside." });
    call.onItem({ role: "user", textContent: "Take me off your list." });
    await call.closeCall("caller_hung_up");
    expect(reports.find((e) => e.type === "ended")).toMatchObject({ doNotCall: true, endReason: "caller_hung_up" });
  });
});

// Owner's test call 2026-12-03 ended with "I'm having a technical problem": the model refused the request twice,
// "tool_use ids were found without tool_result blocks". He had spoken while the agent's reply (with a note call) was
// still finishing, so the history held the call and not yet its result.
describe("never the same question a third time (owner 2026-12-25)", () => {
  const { historyFor, listeningContext } = require("../src/call");

  it("a question a decision reads: after two tries the model is told to stop asking, and \"not clear\" moves on", () => {
    const { call } = makeCall();
    for (const line of ["All good so far?", "So is it all good so far?"]) call.countAsked(line);
    expect(call.instructions()).toMatch(/"all_good" has been asked 2 times: never ask it again/);
    expect(call.instructions()).not.toMatch(/Right now:[^\n]*All good so far/);
    expect(call.noteForTurn()).toMatch(/all_good: asked 2 times, that's closed/);
    call.note("all_good", "not clear");
    expect(call.saved.all_good).toBeUndefined();
    expect(call.done.has("q1")).toBe(true);
  });

  it("old note results give no orders, and the note sits with their last words; the real history is untouched", () => {
    const items = [
      { type: "function_call_output", callId: "a", name: "note", output: '"Saved all_good = No. Then ask: \\"What\'s wrong?\\""' },
      { type: "function_call_output", callId: "b", name: "check_times", output: "Monday 9 am" },
      { type: "message", role: "user", content: ["It rattles."] },
    ];
    const now = historyFor(items, "(closed)");
    expect(now.map((i) => i.output)).toEqual(["Saved.", "Monday 9 am", undefined]);
    expect(now[2].content).toEqual(["It rattles.", "(closed)"]);
    expect(items[2].content).toEqual(["It rattles."]);
    // In the round after a tool, the fresh result is whole and the note stays with their words (it was asked a third time there).
    const after = [items[2], { type: "function_call_output", callId: "c", name: "note", output: '"Saved x = y. Then ask: z"' }];
    const next = historyFor(after, "(closed)");
    expect(next[1]).toBe(after[1]);
    expect(next[0].content).toEqual(["It rattles.", "(closed)"]);
  });

  // Owner's supplier call 2027-01-02: "…is that right?" came with its own Yes, and the goodbye played over his answer.
  it("a yes noted in the reply that first asks for it isn't saved; the one they give is", () => {
    const { call } = makeCall();
    call.note("all_good", "yes");
    const { question, step } = call.position.next;
    expect(step.field).toBe("wants");
    call.replyText = `Great. ${question}`;
    expect(call.note("wants", "yes", "t1")).toBeUndefined();
    expect(call.saved.wants).toBeUndefined();
    expect(call.pending).toBeFalsy();
    expect([...call.tooSoon]).toEqual(["t1"]);
    call.countAsked(call.replyText); // spoken; now they answer
    call.replyText = "";
    call.note("wants", "yes", "t2");
    expect(call.saved.wants).toBe("Yes");
    expect([...call.tooSoon]).toEqual(["t1"]);
  });

  it("speech recognition is told what the agent does", () => {
    const cfg = { business: "Northside Vets", voice: { name: "Mia" }, flow: { description: "Takes bookings and quotes." } };
    expect(listeningContext(cfg).general).toContainEqual({ key: "topic", value: "Takes bookings and quotes." });
    expect(listeningContext({ ...cfg, flow: {} }).general).toHaveLength(1);
  });
});

describe("a tool call still in flight is left out of the next model request", () => {
  const { settledItems, PlatformAgent } = require("../src/call");
  const msg = (role, text) => ({ type: "message", role, content: [text] });
  const call = (callId) => ({ type: "function_call", callId, name: "note" });
  const result = (callId) => ({ type: "function_call_output", callId, output: "" });

  it("keeps finished pairs, drops a call with no result and a result with no call", () => {
    const items = [msg("assistant", "Who are you with?"), call("a"), result("a"), msg("user", "My bank."), msg("assistant", "Right,"), call("b"), msg("user", "I'm with my bank."), result("z")];
    expect(settledItems(items)).toEqual([items[0], items[1], items[2], items[3], items[4], items[6]]);
    const whole = [msg("user", "hi"), call("a"), result("a")];
    expect(settledItems(whole)).toEqual(whole);
    expect(settledItems(undefined)).toEqual([]);
  });

  it("the model is asked with the tidied history; the real one is left as it is", async () => {
    const items = [msg("user", "My bank."), call("b"), msg("user", "I'm with my bank.")];
    const chatCtx = { items, copy() { return { items: [...this.items] }; } };
    const { voice } = require("@livekit/agents");
    const seen = [];
    const original = voice.Agent.default.llmNode;
    voice.Agent.default.llmNode = async (_agent, ctx) => { seen.push(ctx.items); return null; };
    try {
      await PlatformAgent.prototype.llmNode.call({ call: {} }, chatCtx, {}, {});
    } finally {
      voice.Agent.default.llmNode = original;
    }
    expect(seen[0]).toEqual([items[0], items[2]]);
    expect(chatCtx.items).toBe(items); // untouched: the SDK adds the result when the reply has finished
  });
});

describe("someone else on the line (owner's test calls 2026-12-15)", () => {
  const { SWITCH_NOTE } = require("@outreach/core/modes");
  const modes = [{ id: "m1", kind: "gatekeeper", name: "Staff", recognise: "", goal: "" }, { id: "m2", kind: "decision_maker", name: "Owner", recognise: "", goal: "" }];
  const steps2 = [{ id: "b0", kind: "branch", condition: { field: "talking_to", op: "any_of", value: "Staff" }, yes: [{ id: "s1", kind: "ask", question: "Can I speak to the owner?", field: "reply", answerType: "text" }], no: [{ id: "hi2", kind: "say", text: "Hi, it's {agent} from {business}." }, { id: "t1", kind: "ask", question: "Have you got thirty seconds?", field: "thirty", answerType: "yesno" }] }];
  it("the switch gives the owner's lines and says who has already heard the welcome", () => {
    const f = { ...flow, modes, steps: steps2 };
    const cfg = { flow: f, business: "Northside", direction: "outbound", values: { agent: "Mia", business: "Northside", talking_to: "Staff" }, schema: dataSchema(f), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["other"], voice: f.agent, greeting: f.greeting, maxCallMinutes: 10 };
    const call = new PlatformCall({ ctx: { room: {} }, api: { report() {} }, cfg, vad: null, log: { warn() {} } });
    call.agent = { updateInstructions() {} };
    const result = call.note("talking_to", "Owner");
    expect(result).toContain('Say: "Hi, it\'s Mia from Northside."');
    expect(result).toContain('Then ask: "Have you got thirty seconds?"');
    expect(result.endsWith(SWITCH_NOTE)).toBe(true);
    expect(SWITCH_NOTE).toMatch(/"speaking", "that's me"\), they heard your welcome: say those lines without a hello or who you are/);
  });
});

describe("it reacts to what they said before the workflow's next line (owner 2026-12-16: \"it read the next line like a robot\")", () => {
  const { REACT_FIRST } = require("@outreach/core/call-instructions");
  it("note's result asks for a reaction first, ahead of the lines it gives", () => {
    const f = { ...flow, steps: [{ id: "a1", kind: "ask", question: "Busy at the moment?", field: "busy", answerType: "text" }, { id: "s1", kind: "say", text: "Here's the idea." }, { id: "a2", kind: "ask", question: "Want a demo?", field: "demo", answerType: "yesno" }] };
    const cfg = { flow: f, business: "Northside", direction: "outbound", values: { agent: "Mia", business: "Northside" }, schema: dataSchema(f), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["other"], voice: f.agent, greeting: f.greeting, maxCallMinutes: 10 };
    const call = new PlatformCall({ ctx: { room: {} }, api: { report() {} }, cfg, vad: null, log: { warn() {} } });
    call.agent = { updateInstructions() {} };
    const result = call.note("busy", "Not really");
    expect(result.indexOf(REACT_FIRST)).toBeGreaterThan(-1);
    expect(result.indexOf(REACT_FIRST)).toBeLessThan(result.indexOf('Say: "Here\'s the idea."'));
    // A principle, not phrases to copy, in the call's language.
    expect(REACT_FIRST).toMatch(/in the language you're speaking with them/);
    expect(REACT_FIRST).not.toMatch(/"/);
  });
});

describe("the wrap-up reads when to ring back (2026-12-15: staff said \"maybe in 3 hours\" and no call back was booked)", () => {
  const cfg = { voice: { name: "Ava" }, business: "Fork Time", direction: "outbound", outcomes: ["call_back_later", "other"], theirZone: "Asia/Karachi" };
  it("a time given for when the person they need will be there counts, not only one asked for", () => {
    expect(wrapUpPrompt([{ who: "caller", text: "Maybe they'll come in 3 hours." }], cfg, [])).toMatch(/when the person you need will be there: "she's in after 3", "maybe in 3 hours"\), "call_back" is/);
  });
});

describe("the wrap-up knows whether a booking went through (2026-12-04: a refused booking was filed as meeting_booked)", () => {
  const cfg = { voice: { name: "Hannah" }, business: "Walletly", direction: "outbound", outcomes: ["meeting_booked", "other"], theirZone: "Australia/Sydney" };
  const lines = [{ who: "agent", text: "Let me book that in for you now." }, { who: "caller", text: "Great." }];
  it("none booked: it's told no outcome or summary may say one was", () => {
    expect(wrapUpPrompt(lines, cfg, [], { booked: false })).toMatch(/No booking went through on this call/);
  });
  it("booked: it's told when", () => {
    expect(wrapUpPrompt(lines, cfg, [], { booked: true, when: "Tuesday 8 December at 9 am" })).toMatch(/A booking went through on this call: Tuesday 8 December at 9 am/);
  });
  it("an agent that doesn't book: nothing said about bookings", () => {
    expect(wrapUpPrompt(lines, cfg, [])).not.toMatch(/booking went through/i);
  });
  // Owner's local test 2026-12-17: the booking failed, and the wrap-up filed the picked meeting time (Friday 5 am) as a
  // call back on Saturday 19th. A meeting time is never a call back, and days come from the coming-days list.
  it("a meeting time is never a call back, and days are read from the coming days", () => {
    const text = wrapUpPrompt(lines, cfg, [], { booked: false });
    expect(text).toMatch(/A time picked or offered for a meeting or booking is never a call back/);
    expect(text).toMatch(/A time they picked for the meeting is not a call back\./);
    expect(text).toMatch(/The days after it:/);
  });
});

describe("delivery cues (Fish Audio S3 Pro only, owner 2026-12-04)", () => {
  const { withoutCues } = require("../src/call");
  const read = async (stream) => {
    const out = [];
    for await (const piece of stream) out.push(piece);
    return out;
  };
  it("a stream loses its cues, even one split across pieces; the words and their spacing stay", async () => {
    const pieces = ["[warm] Hi there, ", "it's Hannah. [li", "ght] Have you got ", "<emphasis>30 seconds</emphasis>?"];
    const out = await read(withoutCues((async function* () { yield* pieces; })()));
    expect(out.join("")).toBe(" Hi there, it's Hannah. Have you got 30 seconds?");
  });
  it("captions' timed pieces keep their timing, without the cues", async () => {
    const out = await read(withoutCues((async function* () { yield { text: "[happy] Brilliant!", startTime: 1 }; })()));
    expect(out[0]).toMatchObject({ text: " Brilliant!", startTime: 1 });
  });
  it("the transcript keeps the words only", () => {
    const { call, reports } = makeCall();
    call.onItem({ role: "assistant", textContent: "[happy] Brilliant! You're all booked. [warm] Thanks again!" });
    expect(reports.find((e) => e.type === "line").line.text).toBe("Brilliant! You're all booked. Thanks again!");
  });
});


describe("Jev reads who is on the line (owner 2026-12-16: \"use Jev to smooth the transition from the gatekeeper\")", () => {
  const { saidAlready } = require("../src/call");
  const modes = [{ id: "m1", kind: "gatekeeper", name: "Staff", recognise: "", goal: "" }, { id: "m2", kind: "decision_maker", name: "Owner", recognise: "", goal: "" }];
  const steps2 = [{ id: "b0", kind: "branch", condition: { field: "talking_to", op: "any_of", value: "Staff" }, yes: [{ id: "s1", kind: "ask", question: "Can I speak to the owner?", field: "reply", answerType: "text" }], no: [{ id: "t1", kind: "ask", question: "Hi, it's {agent} from {business}. Have you got thirty seconds?", field: "thirty", answerType: "yesno" }] }];
  function jevCall(answer) {
    const f = { ...flow, modes, steps: steps2 };
    const reports = [];
    const cfg = { flow: f, business: "Northside", direction: "outbound", values: { agent: "Mia", business: "Northside" }, schema: dataSchema(f), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["other"], voice: f.agent, greeting: f.greeting, maxCallMinutes: 10 };
    const call = new PlatformCall({ ctx: { room: {} }, api: { report: (e) => reports.push(e) }, cfg, vad: null, log: { warn() {}, log() {} } });
    call.agent = { updateInstructions() {} };
    call.whoByJev = true;
    const asked = [];
    call.jev = async (state, questions) => (asked.push({ state, questions }), answer);
    call.lines.push({ who: "agent", text: "Hi, it's Mia from Northside. Can I speak to the owner?" });
    return { call, reports, asked };
  }
  const said = (choice, p) => ({ ok: true, ms: 400, answers: { who: { choice, probabilities: { [choice]: p } } } });

  // The front desk (owner 2026-12-17: staff pressed and got the whole offer): with staff, the decider's tools refuse,
  // only the front desk's own fields can be noted, and holding for the owner brings no "are you still there?".
  it("at the front desk, decider-side tools refuse and only its own fields are noted", async () => {
    const { call } = jevCall(said("first", 0.99));
    call.cfg.knowledge = { inline: [], searchable: true };
    call.api.search = async () => ({ passages: [{ docName: "Pricing", text: "SECRET $49" }] });
    const tools = call.tools();
    expect(await tools.search_knowledge.execute({ question: "price" })).toMatch(/^Not with staff/);
    expect(call.note("thirty", "Yes")).toMatch(/^Not with staff/);
    expect(call.note("decider_name", "Raj")).toMatch(/^Saved\. You have their name \(Raj\)\. Ask when's a good time/);
    expect(call.saved.decider_name).toBe("Raj");
    call.values.talking_to = "Owner";
    expect(await tools.search_knowledge.execute({ question: "price" })).toContain("SECRET $49");
  });

  it("a refused note in a reply that already asked something brings no second round", () => {
    const { call } = jevCall(said("first", 0.99));
    call.values.talking_to = "Owner";
    call.replyText = "Great! Have you got 30 seconds?";
    expect(call.note("thirty", "waiting for answer")).toBeUndefined();
    call.replyText = "";
    expect(call.note("thirty", "waiting for answer")).toMatch(/needs Yes or No/);
  });

  it("holding for the owner stays quiet through the quiet spells", async () => {
    const { call } = jevCall(said("first", 0.99));
    const nudges = [];
    call.session = { generateReply: (o) => nudges.push(o) };
    call.finalize = async () => (call.ended = true);
    call.replyText = "Sure, I'll hold.";
    expect(call.note("decider_coming", "Yes")).toBeUndefined();
    call.replyText = "";
    for (let i = 0; i < 5; i++) await call.onSilence();
    expect(nudges).toEqual([]);
    expect(call.ended).toBeFalsy();
  });

  it("the same person saying it's them: switched by the code, and the reply is told not to greet again", async () => {
    const { call, reports, asked } = jevCall(said("same_0", 0.96));
    expect(await call.readWho("You've got her. What's up?")).toBe(true);
    expect(asked[0].state.conversation).toMatch(/Assistant: Hi, it's Mia from Northside\. Can I speak to the owner\?\nCaller: You've got her\. What's up\?$/);
    expect(Object.keys(asked[0].questions.who.criteria)).toEqual(["first", "same_0", "new_0", "go_ahead"]);
    expect(call.values.talking_to).toBe("Owner");
    expect(reports).toContainEqual({ type: "saved", field: "talking_to", value: "Owner" });
    const text = call.instructions();
    expect(text).toMatch(/Right now: Ask: "Hi, it's Mia from Northside\. Have you got thirty seconds\?"/);
    expect(text).toMatch(/already heard who you are: no hello and don't say who you are again/);
  });

  it("someone new after a hold is greeted with who's calling", async () => {
    const { call } = jevCall(said("new_0", 0.9));
    await call.readWho("Hi.");
    expect(call.values.talking_to).toBe("Owner");
    expect(call.instructions()).toMatch(/Owner has just come to the phone and hasn't heard you yet: greet them, say your name and who you're calling from/);
  });

  it("\"go ahead\" alone: no switch, ask whether it's them", async () => {
    const { call } = jevCall(said("go_ahead", 0.8));
    await call.readWho("Yeah, go on, I'm listening.");
    expect(call.values.talking_to).toBe("Staff");
    expect(call.instructions()).toMatch(/ask in a few words whether they themselves are "Owner", and note nothing yet/);
  });

  it("staff, an unsure read or no answer change nothing", async () => {
    for (const answer of [said("first", 0.99), said("same_0", 0.4), { ok: false, ms: 900, error: "timeout" }]) {
      const { call } = jevCall(answer);
      expect(await call.readWho("Hang on, I'll grab him.")).toBe(true);
      expect(call.values.talking_to).toBe("Staff");
      expect(call.alert).toBe("");
    }
  });

  it("once with the owner, Jev isn't asked again; the model can't note talking_to on these calls", async () => {
    const { call, asked } = jevCall(said("same_0", 0.96));
    await call.readWho("I'm the owner.");
    await call.readWho("Sure, go on.");
    expect(asked).toHaveLength(1);
    expect(call.tools().note.parameters.shape.field.options).not.toContain("talking_to");
    expect(call.instructions()).toMatch(/never note talking_to/);
  });

  // "What do you do?" to "Have you got thirty seconds?" (owner 2026-12-18, "pitch said twice"): a yes, by the code.
  const both = (leave, reply, p = 0.9) => ({ ok: true, ms: 400, answers: { leave: { choice: leave, probabilities: { [leave]: p } }, reply: { choice: reply, probabilities: { [reply]: p } } } });
  const withOwner = (answer) => {
    const made = jevCall(answer);
    made.call.permissionByJev = true;
    made.call.values.talking_to = "Owner";
    made.call.position = require("@outreach/core/workflow-run").nextStep(made.call.flow.steps, made.call.values, made.call.done);
    return made;
  };

  it("the owner asking what we do answers the thirty seconds with a yes, and the reply is told not to ask it again", async () => {
    const { call, reports, asked } = withOwner(both("asks_leave", "asks_what"));
    expect(await call.readPermission("What exactly do you guys do?")).toBe(true);
    expect(asked[0].questions.leave.instructions).toContain('"Hi, it\'s Mia from Northside. Have you got thirty seconds?"');
    expect(call.values.thirty).toBe("Yes");
    expect(reports).toContainEqual({ type: "saved", field: "thirty", value: "Yes" });
    expect(call.instructions()).toMatch(/which answers "Hi, it's Mia from Northside\. Have you got thirty seconds\?" with a yes: don't ask it again/);
  });

  it("another kind of question, another kind of reply, an unsure or missing read, or staff on the line change nothing", async () => {
    for (const answer of [both("other", "asks_what"), both("asks_leave", "other"), both("asks_leave", "asks_what", 0.55), { ok: false, ms: 900, error: "timeout" }]) {
      const { call } = withOwner(answer);
      expect(await call.readPermission("What's this about?")).toBe(true);
      expect(call.values.thirty).toBeUndefined();
      expect(call.alert).toBe("");
    }
    const { call, asked } = jevCall(both("asks_leave", "asks_what"));
    call.permissionByJev = true;
    expect(await call.readPermission("What's it about?")).toBe(true);
    expect(asked).toHaveLength(0);
  });

  it("a goodbye the reply already said isn't said again", () => {
    expect(saidAlready("Sure, I'll have the team call you back. [warm] Before I go, I'm Sara, an AI assistant for Fork Time.", "Before I go, I'm Sara, an AI assistant for Fork Time.")).toBe(true);
    expect(saidAlready("Sure thing.", "Thanks for your time. Before I go, I'm Sara.")).toBe(false);
    expect(saidAlready("", "Bye.")).toBe(false);
  });
});

describe("instructions changed while their turn is handled reach that same reply (owner's call 2026-12-16 22:00Z)", () => {
  const { syncInstructions } = require("../src/call");
  const { llm } = require("@livekit/agents");
  const withInstructions = (text) => {
    const ctx = llm.ChatContext.empty();
    ctx.items.push(llm.ChatMessage.create({ id: "lk.agent_task.instructions", role: "system", content: [text] }));
    ctx.items.push(llm.ChatMessage.create({ role: "user", content: ["Yeah, go ahead. Speak."] }));
    return ctx;
  };
  it("the reply's copy gets the instructions as they are now", () => {
    const ctx = withInstructions("Right now: Ask: Can I speak to the owner?");
    expect(syncInstructions(ctx, "Right now: …\n\nThey said to go ahead but not who they are")).toBe(true);
    expect(ctx.items[0].id).toBe("lk.agent_task.instructions");
    expect(ctx.items[0].role).toBe("system");
    expect(ctx.items[0].content).toEqual(["Right now: …\n\nThey said to go ahead but not who they are"]);
    expect(ctx.items[1].content).toEqual(["Yeah, go ahead. Speak."]);
  });
  it("unchanged, or no instructions in the copy: left alone", () => {
    const ctx = withInstructions("Same");
    expect(syncInstructions(ctx, "Same")).toBe(false);
    expect(syncInstructions(llm.ChatContext.empty(), "New")).toBe(false);
  });
  it("PlatformAgent syncs after its checks", async () => {
    const { PlatformAgent } = require("../src/call");
    const call = { hangingUp: false, screenFirstTurn: async () => true, whileScreening: async () => true, acceptCallerTurn: () => true, watch: { onCallerTurn: async () => undefined }, readWho: async () => true, readPermission: async () => true, checkWelcome: () => false };
    const agent = new PlatformAgent(call, { instructions: "NEW instructions" });
    const ctx = withInstructions("OLD instructions");
    await agent.onUserTurnCompleted(ctx, { textContent: "Yeah, go ahead." });
    expect(ctx.items[0].content).toEqual(["NEW instructions"]);
  });
});

describe("words over the start of the welcome (Walletly's first run, 2026-12-22)", () => {
  const turn = (textContent) => ({ textContent });
  /** A call whose welcome starts at 2 s; `t` is the call's clock, `said` every welcome said. */
  function welcomed() {
    const { call, reports } = makeCall();
    call.log = { warn() {}, log() {} };
    const clock = { t: 0 };
    call.secondsIn = () => clock.t;
    const said = [];
    const handles = [];
    call.session = { say: (text) => { said.push(text); const h = { interrupted: false, done: () => false }; handles.push(h); return h; } };
    call.sayGreeting();
    clock.t = 2;
    call.onAgentState("speaking");
    return { call, clock, said, handles, reports };
  }
  const heard = (reports) => reports.filter((e) => e.type === "line" && e.line.who === "caller").map((e) => e.line.text);

  it("cut off a second in: the welcome is said again, once a call, and their words are on the transcript", () => {
    const { call, clock, said, handles, reports } = welcomed();
    clock.t = 3.1;
    call.onUserState("speaking");
    call.onWords();
    handles[0].interrupted = true;
    expect(call.checkWelcome(turn("Hello, this is Jason."))).toBe(true);
    expect(said).toEqual([flow.greeting, flow.greeting]);
    expect(heard(reports)).toContain("Hello, this is Jason.");
    // Cut off again: the model replies this time (said again only once).
    clock.t = 8;
    call.onAgentState("speaking");
    clock.t = 8.5;
    call.onUserState("speaking");
    call.onWords();
    handles[1].interrupted = true;
    expect(call.checkWelcome(turn("Sorry?"))).toBe(false);
    expect(said).toHaveLength(2);
  });

  it("talked over but it carried on: no reply, nothing said again", () => {
    const { call, clock, said, reports } = welcomed();
    clock.t = 2.6;
    call.onUserState("speaking");
    call.onWords();
    expect(call.checkWelcome(turn("Hello?"))).toBe(true);
    expect(said).toHaveLength(1);
    expect(heard(reports)).toContain("Hello?");
  });

  it("noise over its start then words near its end, or a later turn: an ordinary reply", () => {
    const { call, clock, said } = welcomed();
    clock.t = 2.5;
    call.onUserState("speaking"); // a cough: no words
    call.onUserState("listening");
    clock.t = 9.5;
    call.onUserState("speaking");
    call.onWords(); // "yes" near the end
    expect(call.checkWelcome(turn("Yes."))).toBe(false);
    expect(call.checkWelcome(turn("Go on."))).toBe(false); // once per welcome
    expect(said).toHaveLength(1);
  });

  it("the hello the welcome answers doesn't count", () => {
    const { call } = makeCall();
    const clock = { t: 0 };
    call.log = { warn() {}, log() {} };
    call.secondsIn = () => clock.t;
    clock.t = 0.4;
    call.onUserState("speaking"); // "Hello?" before the welcome
    call.session = { say: () => ({ interrupted: true, done: () => true }) };
    call.sayGreeting();
    clock.t = 2;
    call.onAgentState("speaking");
    call.onWords(); // that hello's last words arriving late
    expect(call.checkWelcome(turn("Hello?"))).toBe(false);
  });
});
