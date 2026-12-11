"use strict";

// A number someone gives for the person we need (owner 2026-12-12, "the Jay number"): the call model's
// save_referral tool. The API saves it as a contact with notes and, on a campaign call, queues a call to it; the
// answer is words for the model plus a transcript line. Offered on calls we place only.

const { llm } = require("@livekit/agents");
const { z } = require("zod");
const { REFERRAL_READ_BACK, REFERRAL_TOOL } = require("@outreach/core/referral");

/** save_referral on a call we place; null otherwise. `call.requestReferral` saves it. */
function referralTool(call) {
  if (!call.cfg || call.cfg.direction !== "outbound") return null;
  return llm.tool({
    description: REFERRAL_TOOL.description,
    parameters: z.object({
      name: z.string().describe(REFERRAL_TOOL.name),
      phone: z.string().describe(REFERRAL_TOOL.phone),
      role: z.string().describe(REFERRAL_TOOL.role),
      given_by: z.string().describe(REFERRAL_TOOL.given_by),
      notes: z.string().describe(REFERRAL_TOOL.notes),
      confirmed: z.boolean().describe(REFERRAL_TOOL.confirmed),
    }),
    // Nothing is saved until they've heard the number back and said yes (Haiku 4.5 saved it silently 4/4 when only told to).
    execute: async ({ confirmed, ...r }) => (confirmed ? call.requestReferral(r) : REFERRAL_READ_BACK),
  });
}

module.exports = { referralTool };
