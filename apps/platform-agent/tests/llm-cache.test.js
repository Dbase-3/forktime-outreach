import { describe, expect, it } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { withCache, cachingClient } = require("../src/llm-cache");
const { callInstructions, splitForCache } = require("@outreach/core/call-instructions");

describe("prompt caching (owner 2026-12-11)", () => {
  it("marks the instructions' unchanging part for caching and keeps the rest after it", () => {
    const params = { model: "m", system: [{ type: "text", text: "Rules\n\n# This call\n- It's 3 pm\n\nRight now: Ask" }], messages: [] };
    const out = withCache(params);
    expect(out.system).toEqual([
      { type: "text", text: "Rules", cache_control: { type: "ephemeral" } },
      { type: "text", text: "# This call\n- It's 3 pm\n\nRight now: Ask" },
    ]);
    expect(params.system).toHaveLength(1); // the plugin's own request isn't changed underneath it
  });

  it("leaves requests without the marker alone (the side checks)", () => {
    const params = { system: [{ type: "text", text: "Is this a voicemail?" }] };
    expect(withCache(params)).toBe(params);
    expect(withCache({ messages: [] })).toEqual({ messages: [] });
  });

  it("the real instructions split there", () => {
    expect(typeof callInstructions).toBe("function");
    expect(splitForCache("A\n\n# This call\nB")).toEqual(["A", "# This call\nB"]);
  });

  it("gives the plugin a client with the same messages API", () => {
    const c = cachingClient({ apiKey: "test" });
    expect(typeof c.messages.create).toBe("function");
    expect(typeof c.models.list).toBe("function");
  });
});
