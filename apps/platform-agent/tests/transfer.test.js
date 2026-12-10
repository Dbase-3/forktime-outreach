// Live transfer on a call (owner 2026-12-11): transfer_call, the Transfer step the workflow waits at, what's said
// and filed when the person picks up, and what the caller hears when they don't.
import { describe, expect, it, vi } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { PlatformCall } = require("../src/call");
const { TIMING } = require("../src/config");
const { dataSchema } = require("@outreach/core/agent-data");

const quiet = { log() {}, warn() {} };
const sales = { id: "tr_sales", name: "Sales", phone: "+61412345678", extension: "204", when: "they want a quote", hours: null };
const closed = { id: "tr_night", name: "On-call", phone: "+61298765432", when: "a burst pipe", hours: { days: [], from: "22:00", to: "06:00" } };
const steps = [
  { id: "q1", kind: "ask", question: "What can I help with?", field: "need", answerType: "text" },
  { id: "t1", kind: "action", action: "transfer", detail: "", transferId: "tr_sales" },
  { id: "e1", kind: "end", outcome: "done", text: "Thanks, bye!" },
];

function makeCall({ transfers = [sales, closed], answer = { ok: true } } = {}) {
  const flow = { name: "Desk", agent: { name: "Mia", voiceId: "el_eryn", personality: "friendly", speed: 1, language: "English" }, prompt: "You are {agent}.", greeting: "Hi.", steps, timezone: "Australia/Sydney", dataFields: [], askRequired: {}, transfers };
  const reports = [];
  const said = [];
  const cfg = { flow, business: "Bondi Plumbing", direction: "inbound", values: { agent: "Mia", business: "Bondi Plumbing" }, schema: dataSchema(flow), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["done", "other"], voice: flow.agent, greeting: flow.greeting, maxCallMinutes: 10 };
  const ctx = { room: {}, shutdown: vi.fn(), deleteRoom: vi.fn(async () => undefined) };
  const api = { report: (e) => reports.push(e), flush: async () => undefined, transfer: vi.fn(async () => answer) };
  const call = new PlatformCall({ ctx, api, cfg, vad: null, log: quiet });
  call.agent = { updateInstructions() {} };
  call.startedAt = Date.now();
  call.agentState = "listening";
  call.session = {
    replies: [],
    say(text, opts) {
      said.push({ text, opts });
      return { waitForPlayout: async () => undefined };
    },
    generateReply(o) {
      this.replies.push(o);
    },
    close: async () => undefined,
  };
  return { call, reports, said, api, ctx };
}
const lines = (reports) => reports.filter((e) => e.type === "line" && e.line.who === "action").map((e) => e.line.text);

describe("transfer_call", () => {
  it("isn't offered to an agent with nobody to put through to", () => {
    expect(makeCall({ transfers: [] }).call.tools().transfer_call).toBeUndefined();
    expect(makeCall().call.tools().transfer_call).toBeDefined();
  });

  it("says its line, rings them, then stays quiet; the call is filed as put through when either side hangs up", async () => {
    TIMING.hangupDelayMs = 0;
    const { call, reports, said, api, ctx } = makeCall();
    expect(await call.tools().transfer_call.execute({ to: "tr_sales", say: "Sure, putting you through to Sales.", reason: "a quote" })).toBeUndefined();
    await call.runPending();
    expect(said[0]).toMatchObject({ text: "Sure, putting you through to Sales.", opts: { allowInterruptions: false } });
    expect(api.transfer).toHaveBeenCalledWith("tr_sales", "a quote");
    expect(lines(reports)).toEqual(["Putting the call through to Sales", "Put through to Sales"]);
    expect(reports).toContainEqual({ type: "action", action: "transferred" });
    // From here the agent says nothing: no "still there?", no time-limit line, their words unanswered.
    expect(call.hangingUp).toBe(true);
    await call.onSilence();
    call.onTimeLimit();
    expect(call.session.replies).toEqual([]);
    await call.finalize("caller_hung_up");
    expect(reports.find((e) => e.type === "ended")).toMatchObject({ endReason: "transferred", outcome: "transferred" });
    expect(ctx.deleteRoom).toHaveBeenCalled(); // the person's phone is hung up too
  });

  it("not picked up: tells them why and offers a message or a call back, and the call carries on", async () => {
    const { call, reports } = makeCall({ answer: { ok: false, why: "busy" } });
    await call.tools().transfer_call.execute({ to: "tr_sales", say: "One moment.", reason: "" });
    await call.runPending();
    expect(lines(reports)).toContain("Not put through to Sales: the line was busy");
    expect(call.hangingUp).toBe(false);
    expect(call.transferred).toBeFalsy();
    expect(call.session.replies[0].instructions).toMatch(/Sales's line is busy\. Tell them .* take a message for Sales or to arrange a call back/);
  });

  it("someone not taking calls now isn't rung: the model is told, with when they're back", async () => {
    const { call, api, reports } = makeCall();
    const result = await call.tools().transfer_call.execute({ to: "tr_night", say: "Putting you through.", reason: "" });
    expect(result).toMatch(/On-call isn't taking calls right now\./);
    expect(call.pending).toBeNull();
    expect(api.transfer).not.toHaveBeenCalled();
    expect(lines(reports)).toEqual(["Not put through to On-call: not taking calls now"]);
  });
});

describe("a Transfer step in the workflow", () => {
  it("the workflow waits there and tells the model to put them through; skipping it carries on to the end", async () => {
    const { call } = makeCall();
    const result = call.note("need", "a quote for a hot water system");
    expect(result).toMatch(/Then: Put them through to Sales now: .*transfer_call with to "tr_sales"/);
    expect(call.position.next.step.id).toBe("t1");
    expect(call.instructions()).toMatch(/Right now: Put them through to Sales now/);
    // They'd rather not: the step is done and the workflow ends (its closing line is said by the call).
    expect(await call.tools().transfer_call.execute({ to: "skip", say: "", reason: "" })).toBeUndefined();
    expect(call.pending).toMatchObject({ type: "end", goodbye: "Thanks, bye!" });
  });

  it("not picked up at a step that ends the workflow: why first, then the closing line", async () => {
    TIMING.hangupDelayMs = 0;
    const { call, reports, said } = makeCall({ answer: { ok: false, why: "no_answer" } });
    call.note("need", "a quote");
    await call.tools().transfer_call.execute({ to: "tr_sales", say: "Putting you through now.", reason: "a quote" });
    await call.runPending();
    expect(call.session.replies[0].instructions).toMatch(/Sales didn't pick up\..*Don't say goodbye/);
    expect(said.map((s) => s.text)).toEqual(["Putting you through now.", "Thanks, bye!"]);
    expect(reports.find((e) => e.type === "ended")).toMatchObject({ endReason: "agent_ended", outcome: "done" });
  });
});
