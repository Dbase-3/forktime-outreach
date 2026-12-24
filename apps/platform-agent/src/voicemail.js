"use strict";

// The message left on a voicemail when the campaign has none of its own: written by one request of its own (core
// `voicemailPrompt` says why), checked, then said word for word. The same model as the other one-off checks.

const { voicemailPrompt, voicemailWords } = require("@outreach/core/voicemail");

/** The message, or null when none could be written (the call then hangs up quietly, and a later try leaves one). Never throws. */
async function writeVoicemail({ llmModel, cfg, ChatContext, timeoutMs = 6000, log = console }) {
  const ask = async () => {
    const chatCtx = ChatContext.empty();
    chatCtx.addMessage({ role: "user", content: voicemailPrompt(cfg) });
    let reply = "";
    for await (const chunk of llmModel.chat({ chatCtx })) reply += (chunk.delta && chunk.delta.content) || "";
    return voicemailWords(reply);
  };
  let timer;
  try {
    const timeout = new Promise((resolve) => (timer = setTimeout(() => resolve(null), timeoutMs)));
    return await Promise.race([ask().then((words) => words || ask()), timeout]);
  } catch (err) {
    log.warn(`[Voicemail] message not written: ${err.message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { writeVoicemail };
