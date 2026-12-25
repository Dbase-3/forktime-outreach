import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { WebSocketServer } = require("ws");
const { initializeLogger } = require("@livekit/agents");
const { AudioFrame } = require("@livekit/rtc-node");
const { speechToText } = require("../src/listening");

const servers = [];
const server = async (onConnection) => {
  const wss = new WebSocketServer({ port: 0 });
  servers.push(wss);
  await new Promise((r) => wss.once("listening", r));
  const asked = [];
  wss.on("connection", (ws, req) => { asked.push(new URL(req.url, "ws://x")); onConnection(ws, asked.length); });
  return { url: `ws://127.0.0.1:${wss.address().port}`, asked };
};
afterEach(async () => { for (const s of servers.splice(0)) { s.clients.forEach((c) => c.terminate()); s.close(); } });

const OUT_OF_CREDIT = { tokens: [], error_code: 402, error_message: "Organization balance exhausted." };
const sonioxLine = (text) => JSON.stringify({ tokens: [{ text, is_final: true, language: "en", start_ms: 0, end_ms: 300 }, { text: "<end>", is_final: true }] });
/** ElevenLabs hears `text` once audio with sound in it arrives. */
const eleven = (text) => server((ws) => {
  let said = false;
  ws.send(JSON.stringify({ message_type: "session_started" }));
  ws.on("message", (m) => {
    const audio = JSON.parse(m).audio_base_64;
    if (said || !audio) return;
    said = true;
    ws.send(JSON.stringify({ message_type: "partial_transcript", text }));
    ws.send(JSON.stringify({ message_type: "committed_transcript", text }));
  });
});

async function hear(soniox, backup, { until, languages = ["en"] }) {
  const log = { warn: vi.fn() };
  const onBackup = vi.fn();
  const ear = speechToText({ languages, log, onBackup, keys: { soniox: "s", elevenlabs: "e" }, urls: { soniox: soniox.url, elevenlabs: backup.url.replace("ws:", "http:") } });
  ear.on("error", () => {});
  const stream = ear.stream();
  const lines = [];
  const reading = (async () => { for await (const e of stream) if (e.type === 2) lines.push(e.alternatives[0].text.trim()); })().catch(() => {});
  const audio = setInterval(() => { try { stream.pushFrame(new AudioFrame(new Int16Array(320).fill(900), 16000, 1, 320)); } catch {} }, 20);
  await vi.waitFor(() => expect(lines).toHaveLength(until), { timeout: 4000, interval: 20 });
  clearInterval(audio);
  stream.close();
  await reading;
  return { lines, warnings: log.warn.mock.calls.flat(), stopped: onBackup.mock.calls.map(([e]) => [e?.statusCode, e?.message]) };
}

describe("speech recognition: Soniox, then Scribe v3 Live (owner 2026-12-25)", () => {
  beforeAll(() => initializeLogger({ pretty: false, level: "silent" }));

  it("hears the caller through ElevenLabs when Soniox is out of credit", async () => {
    const soniox = await server((ws) => ws.once("message", () => ws.send(JSON.stringify(OUT_OF_CREDIT))));
    const backup = await eleven("A quote for a solar battery.");
    const { lines, warnings, stopped } = await hear(soniox, backup, { until: 1 });
    expect(stopped).toEqual([[402, expect.stringContaining("balance exhausted")]]);
    expect(lines).toEqual(["A quote for a solar battery."]);
    expect(warnings[0]).toMatch(/Soniox stopped working, switching to ElevenLabs/);
    const q = backup.asked[0].searchParams;
    expect([q.get("model_id"), q.get("commit_strategy"), q.get("language_code"), q.getAll("secondary_languages")]).toEqual(["scribe_v3_live", "vad", "en", []]);
  });

  it("carries on when Soniox drops in the middle of a call", async () => {
    const soniox = await server((ws, n) => {
      let frames = 0;
      ws.on("message", (_, binary) => {
        if (!binary || n > 1) return n > 1 ? ws.close() : undefined;
        frames += 1;
        if (frames === 3) ws.send(sonioxLine("Hello there."));
        if (frames === 10) ws.close();
      });
    });
    const backup = await eleven("Are you open tomorrow?");
    expect((await hear(soniox, backup, { until: 2, languages: ["hi", "en"] })).lines).toEqual(["Hello there.", "Are you open tomorrow?"]);
    const q = backup.asked[0].searchParams;
    expect([q.get("language_code"), q.getAll("secondary_languages")]).toEqual(["hi", ["en"]]);
  });

  it("never calls ElevenLabs while Soniox works", async () => {
    const soniox = await server((ws) => { let sent = false; ws.on("message", (_, binary) => { if (binary && !sent) { sent = true; ws.send(sonioxLine("Hello there.")); } }); });
    const backup = await eleven("nothing");
    const { lines, warnings, stopped } = await hear(soniox, backup, { until: 1 });
    expect([lines, warnings, stopped, backup.asked.length]).toEqual([["Hello there."], [], [], 0]);
  });
});
