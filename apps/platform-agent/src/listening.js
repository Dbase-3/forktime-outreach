// What turns the caller's voice into words: Soniox first, ElevenLabs Scribe v3 Live when Soniox refuses or drops
// (owner 2026-12-25: Soniox ran out of credit and a whole call went unheard). LiveKit's own FallbackAdapter does the
// switching, inside the call; every new call tries Soniox first again, so it goes back by itself.
const { stt } = require("@livekit/agents");
const soniox = require("@livekit/agents-plugin-soniox");
const elevenlabs = require("@livekit/agents-plugin-elevenlabs");
const WebSocket = require("ws");
const { VOICE } = require("./config");

const BACKUP_MODEL = "scribe_v3_live";
const CONNECT_MS = 10_000;

/**
 * The plugin's own connection, asking for Scribe v3 Live: plugin 1.9.2 streams only under the name
 * scribe_v2_realtime (1.12 knows v3, but needs the whole SDK moved up). Same socket, same messages. When the SDK
 * is upgraded, drop this and pass `model: "scribe_v3_live"`.
 */
function connectV3(url, { headers, signal } = {}) {
  const at = new URL(url);
  at.searchParams.set("model_id", BACKUP_MODEL);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(at, { headers, handshakeTimeout: CONNECT_MS });
    const onAbort = () => ws.terminate();
    const settle = (fn, value) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      ws.off("open", onOpen);
      ws.off("close", onClose);
      fn(value);
    };
    const onOpen = () => {
      ws.off("error", onError);
      settle(resolve, ws);
    };
    // Stays on after a failure: terminating a socket that never opened emits one more error.
    const onError = (err) => settle(reject, err);
    const onClose = (code) => settle(reject, new Error(`closed before it opened (${code})`));
    ws.once("open", onOpen);
    ws.on("error", onError);
    ws.once("close", onClose);
    if (signal) signal.aborted ? onAbort() : signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The call's speech recognition. `languages` = the codes it listens for, the agent's own first; `context` = what the
 * call is about (Soniox only). `onBackup(err)` hears that Soniox stopped, and why. With no ElevenLabs key it's Soniox alone. `urls` points the tests at local servers.
 */
function speechToText({ languages, context, onBackup, log = console, keys = {}, urls = {} }) {
  const sonioxKey = keys.soniox || process.env.SONIOX_API_KEY;
  const elevenKey = keys.elevenlabs || process.env.ELEVENLABS_API_KEY;
  const first = new soniox.STT({ ...VOICE.stt, languageHints: languages, apiKey: sonioxKey, context, ...(urls.soniox ? { baseUrl: urls.soniox } : {}) });
  if (!elevenKey) return first;
  const [own, ...others] = languages;
  const backup = new elevenlabs.STT({
    apiKey: elevenKey,
    model: "scribe_v2_realtime", // connectV3 asks for v3
    httpSession: { wsConnect: connectV3 },
    sampleRate: VOICE.stt.sampleRate,
    languageCode: own,
    ...(others.length ? { secondaryLanguages: others } : {}),
    serverVad: VOICE.sttBackup,
    ...(urls.elevenlabs ? { baseURL: urls.elevenlabs } : {}),
  });
  // No second try on the same service: the caller is talking, and the other one is ready in under a second.
  const both = new stt.FallbackAdapter({ sttInstances: [first, backup], maxRetryPerSTT: 0, retryIntervalMs: 500 });
  // The adapter says that one stopped, not why.
  let why;
  first.on("error", (e) => { why = e?.error || e; });
  both.on("stt_availability_changed", ({ stt: which, available }) => {
    const name = which === first ? "Soniox" : "ElevenLabs";
    log.warn(available ? `[Listening] ${name} is back` : `[Listening] 🚨 ${name} stopped working, switching to ${which === first ? "ElevenLabs" : "Soniox"}`);
    if (!available && which === first) onBackup?.(why);
  });
  return both;
}

module.exports = { speechToText, connectV3, BACKUP_MODEL };
