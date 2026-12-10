import { describe, expect, it } from "vitest";
import { bytesPerChar, callCost, costSummary } from "../src/call-cost";

describe("callCost", () => {
  // The research's worked minute: outbound to an Australian mobile, Haiku 4.5 mostly cached, 800 characters.
  const minute = {
    durationSec: 60,
    recordedSec: 60,
    phone: { direction: "outbound" as const, country: "AU", mobile: true },
    usage: { llm: { model: "claude-haiku-4-5", input: 36_000, cachedInput: 32_400, cacheWrite: 3_600, output: 360, requests: 6 }, tts: { provider: "fishaudio", chars: 800 }, sttSeconds: 60 },
  };

  it("prices a minute on Fish the way the research worked it out", () => {
    const c = callCost(minute);
    expect(c.estimated).toBe(false);
    expect(c.voice).toBe("fishaudio");
    expect(c.parts).toEqual({ model: 0.0095, voice: 0.012, listening: 0.002, agent: 0.01, phone: 0.034, recording: 0.005 });
    expect(c.usd).toBeCloseTo(0.0725, 4);
    expect(c.perMinute).toBe(c.usd);
  });

  it("ElevenLabs costs more per character than Fish", () => {
    const c = callCost({ ...minute, usage: { ...minute.usage, tts: { provider: "elevenlabs", chars: 800 } } });
    expect(c.parts.voice).toBe(0.032);
    expect(c.usd).toBeCloseTo(0.0925, 4);
  });

  it("a browser test call has no phone leg, and no recording unless there was one", () => {
    const c = callCost({ ...minute, phone: null, recordedSec: 0 });
    expect(c.parts.phone).toBe(0);
    expect(c.parts.recording).toBe(0);
  });

  it("inbound and landline calls use their own carrier rate", () => {
    expect(callCost({ ...minute, phone: { direction: "inbound", country: "US" } }).parts.phone).toBe(0.0072);
    expect(callCost({ ...minute, phone: { direction: "outbound", country: "AU", mobile: false } }).parts.phone).toBe(0.0159);
  });

  it("marks guesses: no usage report, an unknown country or model", () => {
    const noUsage = callCost({ durationSec: 120, phone: { direction: "outbound", country: "US" }, agentChars: 1000, agentTurns: 8 });
    expect(noUsage.estimated).toBe(true);
    expect(noUsage.parts.model).toBeGreaterThan(0);
    expect(noUsage.parts.voice).toBe(0.04);
    expect(callCost({ ...minute, phone: { direction: "outbound", country: "FR" } }).estimated).toBe(true);
    expect(callCost({ ...minute, usage: { ...minute.usage, llm: { ...minute.usage.llm, model: "claude-new" } } }).estimated).toBe(true);
  });

  it("Fish charges bytes, so non-Latin scripts cost more", () => {
    expect(bytesPerChar("hello")).toBe(1);
    expect(bytesPerChar("سلام")).toBe(2);
    expect(callCost(minute, { bytesPerChar: 2 }).parts.voice).toBe(0.024);
  });

  it("an unanswered call costs nothing per minute", () => {
    expect(callCost({ durationSec: 0, phone: { direction: "outbound", country: "US" } }).perMinute).toBe(0);
  });
});

describe("costSummary", () => {
  it("adds calls up and divides by talk time", () => {
    const s = costSummary([
      { usd: 0.1, durationSec: 60, parts: { model: 0.01, phone: 0.03 } },
      { usd: 0.2, durationSec: 180, parts: { model: 0.02 } },
    ]);
    expect(s).toMatchObject({ calls: 2, usd: 0.3, minutes: 4, perMinute: 0.075 });
    expect(s.parts.model).toBe(0.03);
  });
});
