// Hears one recording through the call's own speech recognition (listening.js), at talking speed, with the real
// services: node --env-file=.env scripts/listening-check.js <16 kHz mono .wav> [seconds of quiet first] [language codes]
const fs = require("fs");
const { initializeLogger } = require("@livekit/agents");
const { AudioFrame } = require("@livekit/rtc-node");
initializeLogger({ pretty: false, level: "fatal" });
const { speechToText } = require("../src/listening");
const [file, lead = "1.5", langs = "en"] = process.argv.slice(2);
(async () => {
  const pcm = fs.readFileSync(file).subarray(44);
  const quiet = Math.round(Number(lead) * 32000 / 640) * 640;
  const all = Buffer.concat([Buffer.alloc(quiet), pcm, Buffer.alloc(32000 * 3)]);
  const ear = speechToText({ languages: langs.split(","), context: { general: [{ key: "topic", value: "a phone call" }] } });
  ear.on("error", () => {});
  const usage = {};
  ear.on("metrics_collected", (m) => (usage[m.label] = (usage[m.label] || 0) + (m.audioDurationMs || 0) / 1000));
  const t0 = Date.now();
  const at = () => ((Date.now() - t0) / 1000).toFixed(2);
  const stream = ear.stream();
  (async () => { for await (const e of stream) if (["final_transcript", "start_of_speech", "end_of_speech"].includes(e.type) || e.type === 2 || e.type === 0 || e.type === 4) console.log(at(), e.type, e.alternatives ? JSON.stringify(e.alternatives[0].text) : ""); })().catch((e) => console.log("stream ended:", e.message));
  console.log(`speech from ${lead} s to ${((quiet + pcm.length) / 32000).toFixed(2)} s`);
  for (let i = 0; i < all.length; i += 640) {
    const b = all.subarray(i, i + 640);
    stream.pushFrame(new AudioFrame(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), 16000, 1, b.length / 2));
    const wait = t0 + ((i + 640) / 32) - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  console.log("heard seconds", JSON.stringify(usage), "| serving", ear.model);
  process.exit(0);
})();
