"use strict";

// Texts and emails to the caller (owner 2026-12-11, AppSumo build step 5): the call model's send_message tool. The
// API fills the message in and sends it (a text to the number this call is on, or, for a text that allows it, to a
// number they gave and heard back; an email to the address they
// confirmed), and answers in words for the model plus a transcript line. A Text step that sends one of the agent's
// messages waits for it, like a Transfer step; "skip" finishes it when they don't want it.

const { llm } = require("@livekit/agents");
const { z } = require("zod");
const { MESSAGE_TOOL, TEXT_READ_BACK, textsAnyNumber } = require("@outreach/core/caller-messages");

/** The texts and emails this agent can send (a name and something in it each). */
function callerMessages(cfg) {
  return ((cfg && cfg.flow && cfg.flow.messages) || []).filter((m) => m && m.id && m.name && m.body);
}

/** send_message, when the agent has anything to send; null otherwise. `call.requestMessage` sends it. */
function messageTool(call) {
  const list = callerMessages(call.cfg);
  const ids = list.map((m) => m.id);
  if (!ids.length) return null;
  const elsewhere = textsAnyNumber(list);
  return llm.tool({
    description: MESSAGE_TOOL.description,
    parameters: z.object({
      message: z.enum([...ids, "skip"]).describe(MESSAGE_TOOL.message),
      email: z.string().describe(MESSAGE_TOOL.email),
      ...(elsewhere ? { number: z.string().describe(MESSAGE_TOOL.number), confirmed: z.boolean().describe(MESSAGE_TOOL.confirmed) } : {}),
    }),
    // A number they gave gets nothing until they've heard it back and said yes (as save_referral).
    execute: async ({ message, email, number, confirmed }) => (message !== "skip" && (number || "").trim() && !confirmed ? TEXT_READ_BACK : call.requestMessage(message, email, number)),
  });
}

module.exports = { callerMessages, messageTool };
