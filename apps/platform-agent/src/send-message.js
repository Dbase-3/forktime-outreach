"use strict";

// Texts and emails to the caller (owner 2026-12-11, AppSumo build step 5): the call model's send_message tool. The
// API fills the message in and sends it (a text only to the number this call is on; an email to the address they
// confirmed), and answers in words for the model plus a transcript line. A Text step that sends one of the agent's
// messages waits for it, like a Transfer step; "skip" finishes it when they don't want it.

const { llm } = require("@livekit/agents");
const { z } = require("zod");
const { MESSAGE_TOOL } = require("@outreach/core/caller-messages");

/** The texts and emails this agent can send (a name and something in it each). */
function callerMessages(cfg) {
  return ((cfg && cfg.flow && cfg.flow.messages) || []).filter((m) => m && m.id && m.name && m.body);
}

/** send_message, when the agent has anything to send; null otherwise. `call.requestMessage` sends it. */
function messageTool(call) {
  const ids = callerMessages(call.cfg).map((m) => m.id);
  if (!ids.length) return null;
  return llm.tool({
    description: MESSAGE_TOOL.description,
    parameters: z.object({
      message: z.enum([...ids, "skip"]).describe(MESSAGE_TOOL.message),
      email: z.string().describe(MESSAGE_TOOL.email),
    }),
    execute: async ({ message, email }) => call.requestMessage(message, email),
  });
}

module.exports = { callerMessages, messageTool };
