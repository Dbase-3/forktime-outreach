"use strict";

// Live transfer (owner 2026-12-11, AppSumo build step 3): the call model's transfer_call tool. The API rings the
// person into the room (the caller hears ringing; their extension is pressed once they pick up); once they have,
// the agent says nothing more and the call ends when either side hangs up. Not put through (busy, no answer, out of
// hours, a free-plan test call): the agent says so and offers a message or a call back.

const { llm } = require("@livekit/agents");
const { z } = require("zod");
const { TRANSFER_TOOL } = require("@outreach/core/transfer");

/** The person a call is put through to, in the room (the API's TRANSFER_IDENTITY). */
const TRANSFER_IDENTITY = "transfer";

/** The people this agent can put callers through to (a name and a number each). */
function transferTargets(cfg) {
  return ((cfg && cfg.flow && cfg.flow.transfers) || []).filter((t) => t && t.id && t.name && t.phone);
}

/** transfer_call, when the agent has anyone to put callers through to; null otherwise. `call.requestTransfer` decides. */
function transferTool(call) {
  const ids = transferTargets(call.cfg).map((t) => t.id);
  if (!ids.length) return null;
  return llm.tool({
    description: TRANSFER_TOOL.description,
    parameters: z.object({
      to: z.enum([...ids, "skip"]).describe(TRANSFER_TOOL.to),
      say: z.string().describe(TRANSFER_TOOL.say),
      reason: z.string().describe(TRANSFER_TOOL.reason),
    }),
    execute: async ({ to, say, reason }) => call.requestTransfer(to, say, reason),
  });
}

/** What the transcript says when a transfer didn't go through. Pure. */
function notPutThroughLine(name, why) {
  const what = { closed: "not taking calls now", busy: "the line was busy", no_answer: "no answer", plan: "not on the free plan", unknown: "not on this agent's list" }[why] || "the call didn't connect";
  return `Not put through to ${name}: ${what}`;
}

module.exports = { TRANSFER_IDENTITY, transferTargets, transferTool, notPutThroughLine };
