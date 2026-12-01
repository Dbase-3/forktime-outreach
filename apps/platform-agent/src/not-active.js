"use strict";

// A call to a bought number nobody can answer right now (no subscription, minutes used up, no live
// agent on it): say so in one sentence, then hang up, instead of silence (owner 2026-12-02). Any
// failure just hangs up, as before.

const { voice } = require("@livekit/agents");
const elevenlabs = require("@livekit/agents-plugin-elevenlabs");
const { voiceSetup } = require("./config");

const NOT_ACTIVE = "Sorry, this number isn't taking calls right now. Please try again later. Goodbye.";
const DEFAULT_VOICE = "el_eryn";

/** Speak `text` to the caller (at most 15 s), then end the call. */
async function sayAndHangUp(ctx, text = NOT_ACTIVE, log = console) {
  let session = null;
  try {
    const setup = voiceSetup(DEFAULT_VOICE, 1);
    session = new voice.AgentSession({ tts: new elevenlabs.TTS(setup.options) });
    await session.start({ agent: new voice.Agent({ instructions: "Say only what you're given." }), room: ctx.room });
    const handle = session.say(text, { allowInterruptions: false });
    await Promise.race([handle.waitForPlayout(), new Promise((r) => setTimeout(r, 15_000))]);
  } catch (err) {
    log.warn(`[Platform] not-active message: ${err && err.message}`);
  } finally {
    await session?.close().catch(() => undefined);
    await ctx.deleteRoom().catch(() => undefined);
  }
}

module.exports = { sayAndHangUp, NOT_ACTIVE };
