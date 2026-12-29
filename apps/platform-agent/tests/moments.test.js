import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { PlatformCall } = require("../src/call");
const { dataSchema } = require("@outreach/core/agent-data");
const { MOMENT_REFUSAL } = require("@outreach/core/moments");

// Danger, a call back, a booking that can't be found: the system takes the reply over on calls in (owner 2026-12-25).
const flow = {
  name: "Dentist", prompt: "OWN-PROMPT", greeting: "Hi, Bright Smiles.", timezone: "Australia/Brisbane", dataFields: [], askRequired: {}, modes: [],
  agent: { name: "Mia", voiceId: "el_hannah", personality: "friendly", speed: 1, language: "English" },
  steps: [{ id: "a1", kind: "ask", question: "What's your full name?", field: "full_name", answerType: "text" }, { id: "a2", kind: "ask", question: "What do you need?", field: "need", answerType: "text" }, { id: "e1", kind: "end", outcome: "done", text: "Bye." }],
};
const pick = (choice, p = 0.95) => ({ choice, probabilities: { [choice]: p } });
const read = (danger, wants) => ({ ok: true, ms: 300, answers: { danger: pick(danger), wants: pick(wants) } });

function made({ direction = "inbound", calendar = null, mine } = {}) {
  const reports = [], looked = [], asked = [];
  const cfg = { flow, business: "Bright Smiles", direction, values: { agent: "Mia", business: "Bright Smiles" }, schema: dataSchema(flow), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["other", "call_back_later"], voice: flow.agent, greeting: flow.greeting, maxCallMinutes: 10, calendar };
  const api = { report: (e) => reports.push(e), myBookings: async () => (looked.push(1), mine) };
  const call = new PlatformCall({ ctx: { room: {} }, api, cfg, vad: null, log: { warn() {}, log() {} } });
  call.agent = { updateInstructions() {}, updateTools() {} };
  call.momentsByJev = direction === "inbound";
  const next = { answer: null };
  call.jev = async (state, questions) => (asked.push({ state, questions }), next.answer);
  return { call, reports, looked, asked, say: (words, answer) => ((next.answer = answer), call.readMoment(words)) };
}

describe("the system takes three moments over", () => {
  it("danger: the emergency number, every other tool refused", async () => {
    const { call, reports, say } = made();
    await say("My face is swelling and I can't breathe", read("now", "other"));
    expect(call.instructions()).toMatch(/triple zero \(000\)/);
    expect(call.instructions()).not.toMatch(/OWN-PROMPT/);
    expect(call.note("full_name", "Raj")).toBe(MOMENT_REFUSAL);
    expect(JSON.stringify(reports)).toMatch(/Someone may be in danger/);
  });

  it("a call that ends in danger is filed as an emergency, whatever ending the model named; one that went on isn't", async () => {
    const filed = async (...turns) => {
      const { call, reports, say } = made();
      for (const t of turns) await say(...t);
      call.filed = { outcome: "other", summary: "They smelled gas." };
      await call.closeCall("agent_ended");
      return reports.find((r) => r.type === "ended");
    };
    const gas = ["I can smell gas in the kitchen", read("now", "other")];
    expect(await filed(gas, ["Okay, calling them", read("going", "other")])).toMatchObject({ outcome: "emergency", summary: "They smelled gas." });
    expect(await filed(gas, ["Oh no, it was the bin. Can you fix my tap?", read("no", "other")])).toMatchObject({ outcome: "other" });
  });

  it("a call back: the name goes under the agent's own question and isn't asked for again afterwards", async () => {
    const { call, reports, say } = made();
    await say("Can someone call me back?", read("no", "call_back"));
    expect(call.instructions()).toMatch(/Right now: .*then ask their name/);
    expect(call.note("need", "x")).toBe(MOMENT_REFUSAL);
    expect(call.note("full_name", "Raj Mehta")).toMatch(/^Saved\. .*ask what it's about/);
    expect(reports).toContainEqual({ type: "saved", field: "full_name", value: "Raj Mehta" });
    await say("Actually, just book me in now", read("no", "other"));
    expect(call.moment).toBeNull();
    expect(call.instructions()).toMatch(/OWN-PROMPT/);
    expect(call.position.next.step.id).toBe("a2");
  });

  it("a change with nothing in the calendar: looked up once, then a note", async () => {
    const { call, looked, say } = made({ calendar: { id: "calcom", name: "Cal.com" }, mine: { text: "No upcoming booking.", none: true } });
    await say("I need to move my Tuesday booking", read("no", "change"));
    await say("It's Raj", read("no", "change"));
    expect(looked).toHaveLength(1);
    expect(call.instructions()).toMatch(/there's no booking there/);
  });

  it("a change that IS in the calendar, a failed look-up or no calendar: left to the agent", async () => {
    const found = made({ calendar: { id: "calcom", name: "Cal.com" }, mine: { text: "- Tuesday at 9 am [b1]" } });
    await found.say("I need to move my booking", read("no", "change"));
    expect(found.call.moment).toBeNull();
    expect(found.call.instructions()).toMatch(/Tuesday at 9 am \[b1\]/);
    const none = made();
    await none.say("I need to move my booking", read("no", "change"));
    expect([none.call.moment, none.looked.length]).toEqual([null, 0]);
  });

  it("mid-message, an agent with no calendar keeps its own questions", async () => {
    const { call, say } = made();
    call.saved.need = "a crown";
    await say("Yes, call me back on this number", read("no", "call_back"));
    expect(call.moment).toBeNull();
  });

  it("a missing read leaves the call where it is, and calls out are never read", async () => {
    const { call, say } = made();
    await say("Hello?", { ok: false, ms: 900, error: "timeout" });
    expect(call.moment).toBeNull();
    const out = made({ direction: "outbound" });
    await out.say("Call me back", read("no", "call_back"));
    expect(out.asked).toHaveLength(0);
  });
});
