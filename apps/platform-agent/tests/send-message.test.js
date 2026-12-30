// Texts and emails to the caller on a call (owner 2026-12-11): send_message, the Text step the workflow waits at, and
// what goes on the transcript.
import { describe, expect, it, vi } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { PlatformCall } = require("../src/call");
const { dataSchema } = require("@outreach/core/agent-data");

const quiet = { log() {}, warn() {} };
const directions = { id: "m_dir", name: "Directions", channel: "text", when: "they ask where we are", body: "We're at 12 King St." };
const prices = { id: "m_prices", name: "Price list", channel: "email", when: "they ask for prices", subject: "Prices", body: "Our prices." };
const steps = [
  { id: "q1", kind: "ask", question: "What can I help with?", field: "need", answerType: "text" },
  { id: "t1", kind: "action", action: "text", detail: "", messageId: "m_prices" },
  { id: "e1", kind: "end", outcome: "done", text: "Thanks, bye!" },
];

function makeCall({ messages = [directions, prices], answer = { sent: true, line: 'Sent the email "Price list" to sam@example.com', text: "Sent. Tell them it's on its way." } } = {}) {
  const flow = { name: "Desk", agent: { name: "Mia", voiceId: "el_eryn", personality: "friendly", speed: 1, language: "English" }, prompt: "You are {agent}.", greeting: "Hi.", steps, timezone: "Australia/Sydney", dataFields: [], askRequired: {}, messages };
  const reports = [];
  const cfg = { flow, business: "Bondi Plumbing", direction: "inbound", values: { agent: "Mia", business: "Bondi Plumbing" }, schema: dataSchema(flow), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["done", "other"], voice: flow.agent, greeting: flow.greeting, maxCallMinutes: 10 };
  const ctx = { room: {}, shutdown: vi.fn(), deleteRoom: vi.fn(async () => undefined) };
  const api = { report: (e) => reports.push(e), flush: async () => undefined, message: vi.fn(async () => answer) };
  const call = new PlatformCall({ ctx, api, cfg, vad: null, log: quiet });
  call.agent = { updateInstructions() {} };
  call.startedAt = Date.now();
  call.agentState = "listening";
  return { call, reports, api };
}
const lines = (reports) => reports.filter((e) => e.type === "line" && e.line.who === "action").map((e) => e.line.text);

describe("send_message", () => {
  it("isn't offered to an agent with nothing to send", () => {
    expect(makeCall({ messages: [] }).call.tools().send_message).toBeUndefined();
    expect(makeCall().call.tools().send_message).toBeDefined();
  });

  it("asks the API, puts its line on the transcript and tells the model what happened", async () => {
    const { call, reports, api } = makeCall({ answer: { sent: true, line: 'Sent the text "Directions" to +61412000111', text: "Sent the text. Tell them it's on its way." } });
    const said = await call.tools().send_message.execute({ message: "m_dir", email: "" });
    expect(api.message).toHaveBeenCalledWith("m_dir", "", "");
    expect(said).toBe("Sent the text. Tell them it's on its way.");
    expect(lines(reports)).toEqual(['Sent the text "Directions" to +61412000111']);
    expect(reports).toContainEqual({ type: "action", action: "texted" });
  });

  it("waits at a Text step: the workflow tells the model to send it, and carries on once it's sent", async () => {
    const { call } = makeCall();
    const result = call.note("need", "your prices");
    expect(call.position.next.step.id).toBe("t1");
    expect(result).toMatch(/Then: Send them the email "Price list" now/);
    await call.tools().send_message.execute({ message: "m_prices", email: "sam@example.com" });
    expect(call.pending).toMatchObject({ type: "end", goodbye: "Thanks, bye!" });
  });

  it("stays at the step while it still needs their email address, and skip moves on", async () => {
    const { call } = makeCall({ answer: { sent: false, line: null, text: "No email address for them yet. Ask for it." } });
    call.note("need", "your prices");
    expect(await call.tools().send_message.execute({ message: "m_prices", email: "" })).toMatch(/No email address/);
    expect(call.position.next.step.id).toBe("t1");
    await call.tools().send_message.execute({ message: "skip", email: "" });
    expect(call.pending).toMatchObject({ type: "end" });
  });

  it("a server it can't reach is said plainly and goes on the transcript", async () => {
    const { call, reports, api } = makeCall();
    api.message.mockRejectedValue(new Error("timeout"));
    expect(await call.tools().send_message.execute({ message: "m_dir", email: "" })).toMatch(/couldn't be sent just now/);
    expect(lines(reports)).toEqual(['Not sent: the text "Directions" (couldn\'t reach the server)']);
  });

  it("another number: held until it's been read back, then sent there, and the ending knows it went", async () => {
    const card = { ...prices, channel: "text", name: "Voucher", anyNumber: true };
    const { call, api, reports } = makeCall({ messages: [card], answer: { sent: true, line: 'Sent the text "Voucher" to +12045550199', text: "Sent." } });
    call.note("need", "a voucher");
    const send = call.tools().send_message;
    expect(await send.execute({ message: "m_prices", email: "", number: "204 555 0199", confirmed: false })).toMatch(/Not sent yet\. Read the number back/);
    expect(api.message).not.toHaveBeenCalled();
    expect(call.position.next.step.id).toBe("t1");
    await send.execute({ message: "m_prices", email: "", number: "204 555 0199", confirmed: true });
    expect(api.message).toHaveBeenCalledWith("m_prices", "", "204 555 0199");
    expect(reports).toContainEqual({ type: "saved", field: "message_sent", value: "Yes" });
    expect(call.pending).toMatchObject({ type: "end" });
  });

  it("not wanted, or refused: message_sent is No", async () => {
    const { call } = makeCall();
    call.note("need", "your prices");
    await call.tools().send_message.execute({ message: "skip", email: "" });
    expect(call.values.message_sent).toBe("No");
  });
});
