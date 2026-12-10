// What one call used of each paid service (owner 2026-12-11: "know what a call minute costs us"), from the SDK's own
// metrics: the call model's tokens, the voice's characters, the seconds speech recognition listened to. Sent with the
// call's `ended` event; the API prices it (core call-cost.js). The side checks (who answered, the wrap-up) use their
// own small model calls and aren't counted here.

class Usage {
  constructor() {
    this.input = 0;
    this.cachedInput = 0;
    this.cacheWrite = 0;
    this.output = 0;
    this.requests = 0;
    this.ttsChars = 0;
    this.sttSeconds = 0;
  }

  /** One `metrics_collected` event's metrics. `promptTokens` already includes cache reads and writes (Anthropic plugin). */
  add(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "llm_metrics") {
      this.input += num(m.promptTokens);
      this.cachedInput += num(m.promptCachedTokens);
      this.cacheWrite += num(m.cacheCreationTokens);
      this.output += num(m.completionTokens);
      this.requests += 1;
    } else if (m.type === "tts_metrics") {
      this.ttsChars += num(m.charactersCount);
    } else if (m.type === "stt_metrics") {
      this.sttSeconds += num(m.audioDurationMs) / 1000;
    }
  }

  /** For the `ended` event (the API's `usage`), or undefined when nothing was used. */
  toEvent({ model, voiceProvider }) {
    if (!this.requests && !this.ttsChars && !this.sttSeconds) return undefined;
    return {
      llm: { model: String(model || ""), input: this.input, cachedInput: Math.min(this.cachedInput, this.input), cacheWrite: Math.min(this.cacheWrite, Math.max(0, this.input - this.cachedInput)), output: this.output, requests: this.requests },
      tts: { provider: voiceProvider || "", chars: this.ttsChars },
      sttSeconds: Math.round(this.sttSeconds * 10) / 10,
    };
  }
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

module.exports = { Usage };
