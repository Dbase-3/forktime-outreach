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

describe("the call model thinks a little (owner 2026-12-16, as Forktime)", () => {
  const { VOICE } = require("../src/config");

  it("calls talk on Haiku 5.5 at low thinking, with no temperature; the side checks stay on Haiku 4.5", () => {
    expect(VOICE.llm.model).toBe("claude-haiku-5-5");
    expect(VOICE.llm.temperature).toBeUndefined();
    expect(VOICE.llmThinking).toBe("low");
    expect(VOICE.sideLlm.model).toBe("claude-haiku-4-5");
  });

  it("the client sends the thinking setting with room for it (Haiku 5.5's thinking counts toward max_tokens)", async () => {
    let sent;
    const fetch = async (_url, init) => {
      sent = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const c = cachingClient({ apiKey: "test", thinking: "low", fetch });
    await c.messages.create({ model: "claude-haiku-5-5", max_tokens: 300, messages: [{ role: "user", content: "hi" }] });
    expect(sent).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "low" }, max_tokens: 4096 });
  });
});
