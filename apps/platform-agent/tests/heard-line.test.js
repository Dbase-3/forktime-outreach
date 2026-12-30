// The owner's call to a gift card agent (2026-12-30): the offer told twice, then "on its way" twice.
import { describe, expect, it, vi } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { PlatformCall, PlatformAgent } = require("../src/call");
const { dataSchema } = require("@outreach/core/agent-data");

const steps = [
  { id: "want", kind: "ask", question: "Want a free week?", field: "wants", answerType: "yesno" },
  { id: "terms", kind: "say", text: "It covers every class, and it starts on a Monday." },
  { id: "name", kind: "ask", question: "What name?", field: "full_name", answerType: "text" },
  { id: "send", kind: "action", action: "text", detail: "", messageId: "m1" },
  { id: "bye", kind: "end", outcome: "done", text: "It's on its way. Bye!" },
];
const messages = [{ id: "m1", name: "Pass", channel: "text", when: "at the end", body: "Your pass." }];

function makeCall({ read = null } = {}) {
  const flow = { name: "Gym", agent: { name: "Mia", voiceId: "el_eryn", personality: "friendly", speed: 1, language: "English" }, prompt: "You are {agent}.", greeting: "Hi, want a free week?", steps, messages, timezone: "Australia/Sydney", dataFields: [], askRequired: {}, knowledgeIds: [], facts: [] };
  const cfg = { flow, business: "Harbour Gym", direction: "outbound", values: { agent: "Mia", business: "Harbour Gym" }, schema: dataSchema(flow), choices: {}, outcomes: ["done"], knowledge: { inline: [], searchable: false }, test: false };
  const api = { report: () => {}, flush: async () => undefined, message: vi.fn(async () => ({ sent: true, line: "Sent", text: "Sent. Tell them it's on its way." })) };
  const call = new PlatformCall({ ctx: { room: {}, shutdown: vi.fn(), deleteRoom: vi.fn() }, api, cfg, vad: null, log: { log() {}, warn() {} } });
  call.agent = { updateInstructions: vi.fn() };
  call.startedAt = Date.now();
  call.agentState = "listening";
  call.heardByJev = Boolean(read);
  call.jev = vi.fn(async () => read);
  return call;
}
const says = async (call, who, text) => {
  call.onItem({ role: who === "agent" ? "assistant" : "user", textContent: text });
  await call.heardRead;
};
const answer = (choice, all) => ({ ok: true, answers: { line_0: { choice, probabilities: { all } } } });

describe("a scripted line they've already heard", () => {
  it("said word for word in an answer: not in the workflow any more, with no read", async () => {
    const call = makeCall({ read: answer("none", 0) });
    await says(call, "caller", "What is it?");
    await says(call, "agent", "It covers every class, and it starts on a Monday. Sound good?");
    expect(call.jev).not.toHaveBeenCalled();
    expect(call.note("wants", "yes")).not.toContain("every class");
    expect(call.position.next.question).toBe("What name?");
  });

  it("told in other words: Jev decides; part of it, or no answer, and it's still said", async () => {
    for (const [read, gone] of [[answer("all", 0.9), true], [answer("part", 0.2), false], [{ ok: false, error: "timeout" }, false]]) {
      const call = makeCall({ read });
      await says(call, "caller", "What is it?");
      await says(call, "agent", "All the classes, from any Monday.");
      expect(call.jev).toHaveBeenCalledTimes(1);
      expect(call.done.has("terms")).toBe(gone);
      expect(call.note("wants", "yes").includes("every class")).toBe(!gone);
    }
  });

  it("isn't read before they've said anything, and only what this person heard counts", async () => {
    const call = makeCall({ read: answer("all", 0.9) });
    await says(call, "agent", "Hi, want a free week?");
    expect(call.jev).not.toHaveBeenCalled();
    await says(call, "caller", "Hang on, I'll get my wife.");
    call.heardFrom = call.lines.length;
    await says(call, "agent", "Sure.");
    expect(call.jev).not.toHaveBeenCalled();
  });
});

describe("the closing line is the last word", () => {
  it("an answer noted and the text sent in one round: the model isn't asked for another reply", async () => {
    const call = makeCall();
    call.note("wants", "yes");
    const [noted] = await Promise.all([call.note("full_name", "Sam"), call.tools().send_message.execute({ message: "m1", email: "" })]);
    expect(noted).toContain("send_message"); // words came back, so LiveKit would ask the model again
    expect(call.pending).toMatchObject({ type: "end", goodbye: "It's on its way. Bye!" });
    expect(await PlatformAgent.prototype.llmNode.call({ call }, {}, {}, {})).toBeNull();
  });

  it("the one reply after a booking is still wanted, and so is any reply while the call goes on", () => {
    const call = makeCall();
    expect(call.codeSpeaksNext()).toBe(false);
    call.pending = { type: "end", goodbye: "Bye!", afterReply: true };
    expect(call.codeSpeaksNext()).toBe(false);
  });
});
