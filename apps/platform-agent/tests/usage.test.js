import { describe, expect, it } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { Usage } = require("../src/usage");

describe("Usage", () => {
  it("adds up the model, voice and listening from the SDK's metrics", () => {
    const u = new Usage();
    u.add({ type: "llm_metrics", promptTokens: 3000, promptCachedTokens: 0, cacheCreationTokens: 2500, completionTokens: 40 });
    u.add({ type: "llm_metrics", promptTokens: 3200, promptCachedTokens: 2500, completionTokens: 25 });
    u.add({ type: "tts_metrics", charactersCount: 120 });
    u.add({ type: "tts_metrics", charactersCount: 80 });
    u.add({ type: "stt_metrics", audioDurationMs: 61234 });
    u.add({ type: "vad_metrics" });
    expect(u.toEvent({ model: "claude-haiku-4-5", voiceProvider: "fishaudio" })).toEqual({
      llm: { model: "claude-haiku-4-5", input: 6200, cachedInput: 2500, cacheWrite: 2500, output: 65, requests: 2 },
      tts: { provider: "fishaudio", chars: 200 },
      sttSeconds: 61.2,
    });
  });

  it("ignores missing, negative and odd numbers", () => {
    const u = new Usage();
    u.add(null);
    u.add({ type: "llm_metrics", promptTokens: -5, completionTokens: NaN });
    u.add({ type: "tts_metrics", charactersCount: "12" });
    expect(u.toEvent({ model: "m" }).llm).toEqual({ model: "m", input: 0, cachedInput: 0, cacheWrite: 0, output: 0, requests: 1 });
    expect(u.toEvent({ model: "m" }).tts).toEqual({ provider: "", chars: 0 });
  });

  it("never reports more cached than sent", () => {
    const u = new Usage();
    u.add({ type: "llm_metrics", promptTokens: 100, promptCachedTokens: 500, completionTokens: 1 });
    expect(u.toEvent({ model: "m" }).llm.cachedInput).toBe(100);
  });

  it("sends nothing for a call that never got going", () => {
    expect(new Usage().toEvent({ model: "m", voiceProvider: "elevenlabs" })).toBeUndefined();
  });
});
