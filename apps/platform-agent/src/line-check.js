"use strict";

// Who answered a phone call we placed: a person, a phone's call screening, a
// voicemail greeting, or a phone menu? The model reads the first thing heard and answers with one word.
// Asked this plainly it is reliable; asked to notice it mid-conversation it was
// not (outreach agent, 2026-11-20). Same approach as apps/agent/src/lineCheck.js.
//
// Unsure means "person": hanging up on a person is the worse mistake.

const KINDS = ["screening", "voicemail", "menu", "person"];

/** A voicemail greeting or menu is never this short: below it we don't ask, so a person's "Hello?" isn't slowed down. */
const MIN_WORDS = 5;

function lineCheckPrompt(firstHeard) {
  return `A phone call we placed was just answered. The first thing heard was:
"${firstHeard}"

Who said it? Answer with exactly one word:
screening - the phone's call-screening assistant asking who is calling and why, so the person can decide to pick up (like "if you record your name and reason for calling, I'll see if this person is available", or "the person you're calling is using a screening service, go ahead and say your name and why you're calling")
voicemail - a recording that takes a message: the person's own greeting, or the phone company's "not available" / "voice message system" recording
menu - a recording reading out options to press, or opening hours
person - a person who answered and is waiting for a reply (a greeting, however formal, is a person)
If you are not sure, answer person.`;
}

/** The one word out of the model's reply. Anything unclear is a person. Pure. */
function parseLineKind(reply) {
  const said = String(reply || "").toLowerCase();
  const found = KINDS.filter((kind) => new RegExp(`\\b${kind}\\b`).test(said));
  return found.length === 1 ? found[0] : "person";
}

/** Long enough to be worth asking about. Pure. */
const worthChecking = (text) => String(text || "").trim().split(/\s+/).filter(Boolean).length >= MIN_WORDS;

/** Ask the model who answered. Never throws; "person" when it can't tell, can't be reached, or takes over `timeoutMs`. */
async function classifyLine({ llmModel, firstHeard, ChatContext, timeoutMs = 4000, log = console }) {
  if (!worthChecking(firstHeard)) return "person";
  try {
    const chatCtx = ChatContext.empty();
    chatCtx.addMessage({ role: "user", content: lineCheckPrompt(String(firstHeard).slice(0, 600)) });
    const read = (async () => {
      let reply = "";
      for await (const chunk of llmModel.chat({ chatCtx })) reply += (chunk.delta && chunk.delta.content) || "";
      return reply;
    })();
    const timeout = new Promise((resolve) => setTimeout(() => resolve(""), timeoutMs));
    return parseLineKind(await Promise.race([read, timeout]));
  } catch (err) {
    log.warn(`[LineCheck] failed: ${err.message}`);
    return "person";
  }
}

module.exports = { classifyLine, parseLineKind, lineCheckPrompt, worthChecking };
