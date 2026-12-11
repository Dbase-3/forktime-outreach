// A number someone gives for the person we need (owner 2026-12-12, "the Jay number"): save_referral is offered on
// calls we place, saves nothing until it's confirmed, and puts the API's line on the transcript.
import { describe, expect, it, vi } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { PlatformCall } = require("../src/call");
const { dataSchema } = require("@outreach/core/agent-data");
const { REFERRAL_READ_BACK } = require("@outreach/core/referral");

const quiet = { log() {}, warn() {} };
const steps = [{ id: "q1", kind: "ask", question: "Is the owner around?", field: "owner_there", answerType: "yesno" }, { id: "e1", kind: "end", outcome: "done", text: "Thanks, bye!" }];

function makeCall(direction, answer = { saved: true, line: "Saved +61412345678 for Mark (owner), a call to them is queued in this campaign", text: "Saved, and a call to them is arranged." }) {
  const flow = { name: "Prospect", agent: { name: "Ava", voiceId: "el_eryn", personality: "friendly", speed: 1, language: "English" }, prompt: "You are {agent}.", greeting: "Hi.", steps, timezone: "Australia/Sydney", dataFields: [], askRequired: {} };
  const reports = [];
  const cfg = { flow, business: "Digital Growth Co", direction, values: { agent: "Ava", business: "Digital Growth Co" }, schema: dataSchema(flow), choices: {}, knowledge: { inline: [], searchable: false }, test: true, outcomes: ["done", "other"], voice: flow.agent, greeting: flow.greeting, maxCallMinutes: 10 };
  const ctx = { room: {}, shutdown: vi.fn(), deleteRoom: vi.fn(async () => undefined) };
  const api = { report: (e) => reports.push(e), flush: async () => undefined, referral: vi.fn(async () => answer) };
  const call = new PlatformCall({ ctx, api, cfg, vad: null, log: quiet });
  call.agent = { updateInstructions() {} };
  call.startedAt = Date.now();
  return { call, reports, api };
}
const mark = { name: "Mark", phone: "0412345678", role: "owner", given_by: "Jay", notes: "" };

describe("save_referral", () => {
  it("is offered only on calls we place", () => {
    expect(makeCall("inbound").call.tools().save_referral).toBeUndefined();
    expect(makeCall("outbound").call.tools().save_referral).toBeDefined();
  });

  it("saves nothing until confirmed: the model is told to read it back", async () => {
    const { call, api } = makeCall("outbound");
    expect(await call.tools().save_referral.execute({ ...mark, confirmed: false }, {})).toBe(REFERRAL_READ_BACK);
    expect(api.referral).not.toHaveBeenCalled();
  });

  it("once confirmed, asks the API and puts its line on the transcript", async () => {
    const { call, api, reports } = makeCall("outbound");
    expect(await call.tools().save_referral.execute({ ...mark, confirmed: true }, {})).toBe("Saved, and a call to them is arranged.");
    expect(api.referral).toHaveBeenCalledWith(mark);
    expect(reports.filter((e) => e.type === "line").map((e) => e.line.text)).toEqual(["Saved +61412345678 for Mark (owner), a call to them is queued in this campaign"]);
  });
});
