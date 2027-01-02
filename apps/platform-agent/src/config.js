"use strict";

const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

// The voice stack, the same as the outreach agent's (apps/agent/src/config.js):
// Soniox listens, ElevenLabs or Fish Audio speaks (the agent's voice, from
// packages/core/src/voices.ts), Claude Haiku words the replies.

const { voiceById } = require("@outreach/core/voices");
const { CALL_MODEL, thinkingMode } = require("@outreach/core/call-model");

const VOICE = {
  // Everything below matches the outreach agent (apps/agent/src/config.js, owner 2026-11-27).
  stt: { model: "stt-rt-v6", languageHintsStrict: true, sampleRate: 16000, maxEndpointDelayMs: 800, enableSpeakerDiarization: false, enableLanguageIdentification: true },
  // Scribe v3 Live, when Soniox stops (listening.js): a line ends after this much quiet.
  sttBackup: { vadSilenceThresholdSecs: 0.5, vadThreshold: 0.5, minSpeechDurationMs: 100, minSilenceDurationMs: 200 },
  tts: {
    encoding: "pcm_16000",
    natural: { model: "eleven_v4_turbo", voiceSettings: { stability: 0.6 } },
    paced: { model: "eleven_flash_v2_5", voiceSettings: { stability: 0.6, similarity_boost: 0.75, style: 0.0, use_speaker_boost: false } },
    maxSpeed: 1.2,
  },
  // Fish Audio S3 Pro (owner 2026-12-04; released 2026-12-02): Fish's recommended model, best on pronunciation, faster
  // to first audio than s2.1-pro, same price, and it reads [bracket] delivery cues and <emphasis>-style tags.
  fish: { model: "s3-pro", temperature: 0.6, topP: 0.7 },
  // Claude 5 models refuse a temperature; older ones get the outreach agent's 0.4.
  llm: (() => {
    // Haiku 4.5 again since 2026-12-17 (core call-model has why and the numbers). PLATFORM_LLM_MODEL /
    // PLATFORM_LLM_THINKING (off | low | on) override, e.g. claude-haiku-5-5 with low thinking, which our client sets
    // (llm-cache.js cachingClient raises max_tokens for it).
    const model = process.env.PLATFORM_LLM_MODEL || CALL_MODEL;
    return /-[5-9]-\d/.test(model) ? { model, maxTokens: 300 } : { model, temperature: 0.4, maxTokens: 300 };
  })(),
  llmThinking: thinkingMode(process.env.PLATFORM_LLM_THINKING),
  // The one-off checks (who picked up, screening, frustration, the wrap-up) stay on Haiku 4.5 with no thinking: every
  // one of them was measured on it (line-eval, the screening and frustration checks), and they want one word at once.
  sideLlm: { model: "claude-haiku-4-5", temperature: 0.4, maxTokens: 800 } /* the wrap-up's JSON has to fit: cut off, all of it is lost */,
  vad: { activationThreshold: 0.5 },
  // Turns as on Forktime (owner 2026-12-05, after a "Sure, go ahead" was never heard): the text turn model decides from
  // Soniox's words whether they're done (0.6 s if so, 1 s if not), and no reply starts before the turn is theirs to end.
  endpointing: { mode: "fixed", minDelay: 600, maxDelay: 1000 },
  phoneEndpointing: { minDelay: 2400, maxDelay: 3000 },
  preemptiveGeneration: { enabled: false },
  // What they say over a line that can't be cut off (the welcome to a screener) is kept and answered after it, not
  // dropped: a person picking up mid-welcome still gets heard. A cough's pause isn't resumed (Forktime's setting).
  interruption: { enabled: true, mode: "vad", minDuration: 400, minWords: 2, discardAudioIfUninterruptible: false, resumeFalseInterruption: false },
  session: { maxToolSteps: 2, transcriptionTimeout: 1500, llmTimeoutMs: 15000, userAwayTimeoutSec: 12 },
};

const TIMING = {
  /** The person is already in the room (a test call, or an answered phone): the greeting starts after this beat. */
  greetingDelayMs: 600,
  /**
   * A phone call we placed: the agent listens first and answers what picked up (owner 2026-12-04). If nothing is
   * said for this long after pickup, the welcome is said anyway; if words started but no turn came of them, the
   * welcome follows by `listenFirstMaxMs`.
   */
  listenFirstMs: 2000,
  listenFirstMaxMs: 7000,
  /** Free times fetched when the call was answered are looked up again once they're this old (call.js prefetchTimes). */
  freeTimesMs: 4 * 60_000,
  /** A phone call that isn't picked up in this long is "no answer" (the API rings for 35 s; this covers the setup). */
  ringMs: 45000,
  /** After the last words, how long before the line is closed, so they aren't cut off. */
  hangupDelayMs: 1200,
  /** A voicemail greeting has stopped: wait out its beep before leaving the message. */
  beepWaitMs: 1200,
  /** After being told to wrap up at the time limit, how long before the line is cut. */
  timeLimitGraceMs: 20000,
  /** The call's person (the phone, the browser) hasn't joined the room in this long: filed as no answer (a busy number's phone left before the agent came). */
  joinMs: 60000,
  /** At the end of a call, how long to wait for a booking or CRM save still running, so its line is reported. */
  inflightWaitMs: 4000,
};

/** ElevenLabs model and settings for a speaking speed: normal speed gets the most natural model. Pure. */
function ttsOptions(voiceSpeed) {
  const speed = Math.min(Number(voiceSpeed) || 1, VOICE.tts.maxSpeed);
  if (!(speed > 1)) return { encoding: VOICE.tts.encoding, ...VOICE.tts.natural };
  return { encoding: VOICE.tts.encoding, model: VOICE.tts.paced.model, voiceSettings: { ...VOICE.tts.paced.voiceSettings, speed } };
}

/**
 * The text-to-speech for an agent's voice: which plugin, and its options. Fish Audio takes the
 * speed natively; ElevenLabs goes through ttsOptions. An unknown voice id falls back to the
 * catalogue's first voice. Pure: builds nothing.
 */
function voiceSetup(voiceId, voiceSpeed) {
  const voice = voiceById(voiceId);
  if (voice.provider === "fish") {
    return {
      provider: "fish",
      options: {
        apiKey: process.env.FISH_API_KEY,
        voiceId: voice.providerVoiceId,
        model: VOICE.fish.model,
        sampleRate: 16000,
        latencyMode: "low",
        speed: Math.min(Math.max(Number(voiceSpeed) || 1, 0.9), VOICE.tts.maxSpeed),
        temperature: VOICE.fish.temperature,
        topP: VOICE.fish.topP,
      },
    };
  }
  return { provider: "elevenlabs", options: { ...ttsOptions(voiceSpeed), voiceId: voice.providerVoiceId, apiKey: process.env.ELEVENLABS_API_KEY } };
}

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (apps/platform-agent/.env)`);
  return value;
}

const env = {
  agentName: () => process.env.PLATFORM_AGENT_NAME || "platform-agent-local",
  apiUrl: () => (process.env.PLATFORM_API_URL || "http://localhost:4300").replace(/\/$/, ""),
  runtimeKey: () => required("AGENT_RUNTIME_KEY"),
  /** LiveKit's text turn model by default, as on Forktime; "audio" (LiveKit's audio model) or "stt" (Soniox alone) override it. */
  turnDetector: () => {
    const d = process.env.TURN_DETECTOR;
    return d === "audio" || d === "stt" ? d : "multilingual";
  },
  /** Local and test calls spend on the eval key; a deployed agent sets ANTHROPIC_API_KEY. */
  anthropicKey: () => process.env.ANTHROPIC_API_KEY || required("ANTHROPIC_API_KEY_EVAL"),
};

module.exports = { VOICE, TIMING, env, ttsOptions, voiceSetup };
