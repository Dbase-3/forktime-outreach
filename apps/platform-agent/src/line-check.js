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

/**
 * `said` = what we said before their first words (the welcome after a quiet pickup). Without it, "Yeah, who
 * doesn't want repeat customers, Sara" in reply to the welcome read as call screening 8/8 (owner's local
 * test call 2026-12-17: the welcome was said three times and he hung up).
 */
function lineCheckPrompt(firstHeard, said = "") {
  const heard = said
    ? `A phone call we placed was just answered. Nobody spoke, so we spoke first and said:
"${said}"
Then we heard:`
    : "A phone call we placed was just answered. The first thing heard was:";
  return `${heard}
"${firstHeard}"

Who said it? Answer with exactly one word:
screening - the phone's call-screening assistant asking who is calling and why, so the person can decide to pick up (like "if you record your name and reason for calling, I'll see if this person is available", or "the person you're calling is using a screening service, go ahead and say your name and why you're calling")
voicemail - a recording that takes a message: the person's own greeting, or the phone company's "not available" / "voice message system" recording
menu - a recording reading out options to press, or opening hours
person - someone who answered and is waiting for a reply: a person, or an AI or virtual receptionist that greets and asks how it can help (a greeting, however formal, that ends by asking what you need is a person, even if it says it's an AI assistant or that the call is recorded)${said ? "; anyone replying to what we said, or using our name, is a person" : ""}
If you are not sure, answer person.`;
}

/** The one word out of the model's reply. Anything unclear is a person. Pure. */
function parseLineKind(reply) {
  const said = String(reply || "").toLowerCase();
  const found = KINDS.filter((kind) => new RegExp(`\\b${kind}\\b`).test(said));
  return found.length === 1 ? found[0] : "person";
}

/**
 * After a phone's call screening answered (owner 2026-12-01, Aadeel's iPhone): is this new line the
 * screening assistant again ("Thanks. Please stay on the line.") or the person who picked up ("Hello?")?
 */
function afterScreeningPrompt(screening, heard, said = "") {
  return `We placed a phone call and the phone's call-screening assistant answered, saying:
"${screening}"
We introduced ourselves${said ? `, and the person can read what we said:\n"${said}"` : "."}
Now we hear:
"${heard}"

Who said this? Answer with exactly one word:
assistant - the call-screening assistant again, not the person: thanking us, asking us to wait or stay on the line, saying the person is unavailable (like "Thanks. Please stay on the line.", "Hold on while I see if this person is available.")
answer - the person, who has picked up and clearly answers the question we asked (like "sure, go ahead", "yes, I've got a minute", "not interested, thanks", "no, I'm busy")
person - the person, who has just picked up: a greeting, an "okay" or "yeah?", asking who's calling or what it's about, saying their name (like "hello?", "okay", "yeah?", "who is this?", "this is Sam")
If you are not sure, answer person.`;
}

/** The one word: "assistant", "answer" or (anything else) "person". Pure. */
function parseAfterScreening(reply) {
  const said = String(reply || "").toLowerCase();
  const found = ["assistant", "answer", "person"].filter((k) => new RegExp(`\\b${k}\\b`).test(said));
  return found.length === 1 ? found[0] : "person";
}

/** Ask the model whether the screening assistant or the person is speaking now. Never throws; "person" when unsure or unreachable. */
async function whoAfterScreening({ llmModel, screening, heard, said = "", ChatContext, timeoutMs = 4000, log = console }) {
  if (!String(heard || "").trim()) return "person";
  try {
    const chatCtx = ChatContext.empty();
    chatCtx.addMessage({ role: "user", content: afterScreeningPrompt(String(screening).slice(0, 400), String(heard).slice(0, 400), String(said).slice(0, 600)) });
    const read = (async () => {
      let reply = "";
      for await (const chunk of llmModel.chat({ chatCtx })) reply += (chunk.delta && chunk.delta.content) || "";
      return reply;
    })();
    const timeout = new Promise((resolve) => setTimeout(() => resolve(""), timeoutMs));
    return parseAfterScreening(await Promise.race([read, timeout]));
  } catch (err) {
    log.warn(`[LineCheck] after screening failed: ${err.message}`);
    return "person";
  }
}

/** Long enough to be worth asking about. Pure. */
const worthChecking = (text, minWords = MIN_WORDS) => String(text || "").trim().split(/\s+/).filter(Boolean).length >= minWords;

/** Ask the model who answered. Never throws; "person" when it can't tell, can't be reached, or takes over `timeoutMs`. */
async function classifyLine({ llmModel, firstHeard, said = "", minWords = MIN_WORDS, ChatContext, timeoutMs = 4000, log = console }) {
  if (!worthChecking(firstHeard, minWords)) return "person";
  try {
    const chatCtx = ChatContext.empty();
    chatCtx.addMessage({ role: "user", content: lineCheckPrompt(String(firstHeard).slice(0, 600), String(said).slice(0, 600)) });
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

/**
 * Their next words, checked beside the reply and never in front of it (no pause for a person). A greeting that starts
 * short was taken for a person and talked to: "Dette er telefonsvareren tilhørende?" then "Læg venligst en besked."
 * (2026-12-23). One the speech recognition garbles ("They sent a message, and I'll get back to you.") still reads as a person.
 * `before` = what they said first. Fewer than 3 words tell nothing.
 */
const LATER_MIN_WORDS = 3;
async function laterVoicemail({ before, heard, said, classify }) {
  if (String(heard || "").trim().split(/\s+/).filter(Boolean).length < LATER_MIN_WORDS) return false;
  return (await classify([before, heard].filter(Boolean).join(" "), said, 1)) === "voicemail";
}

module.exports = { laterVoicemail, classifyLine, parseLineKind, lineCheckPrompt, worthChecking, whoAfterScreening, parseAfterScreening, afterScreeningPrompt };
