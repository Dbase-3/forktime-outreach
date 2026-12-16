import { describe, expect, it } from "vitest";
import { CALL_MODEL, thinkingMode, withThinking } from "../src/call-model";

describe("the call model's thinking (Haiku 5.5 thinks unless told)", () => {
  const base = { model: "claude-haiku-5-5", max_tokens: 300, messages: [] };

  it("low: adaptive thinking at low effort, room for it in max_tokens", () => {
    expect(withThinking(base, "low")).toEqual({ ...base, thinking: { type: "adaptive" }, output_config: { effort: "low" }, max_tokens: 4096 });
  });

  it("off: thinking disabled, max_tokens as it was", () => {
    expect(withThinking(base, "off")).toEqual({ ...base, thinking: { type: "disabled" } });
  });

  it("leaves models that don't think by default, and requests that already say, alone", () => {
    const old = { model: "claude-haiku-4-5", max_tokens: 300, temperature: 0.4 };
    expect(withThinking(old, "low")).toBe(old);
    const said = { ...base, thinking: { type: "disabled" } };
    expect(withThinking(said, "low")).toBe(said);
  });

  it("reads the setting, falling back to low for anything unknown", () => {
    expect(thinkingMode("off")).toBe("off");
    expect(thinkingMode(" LOW ")).toBe("low");
    expect(thinkingMode(undefined)).toBe("low");
    expect(thinkingMode("max")).toBe("low");
    expect(CALL_MODEL).toBe("claude-haiku-4-5");
  });
});
