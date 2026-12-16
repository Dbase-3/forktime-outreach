// Prompt caching for the call model (owner 2026-12-11: "fix the caching"). The LiveKit Anthropic plugin 1.9.2 sends
// no cache markers, so every reply paid full price for the whole prompt (about half a browser call's cost). The
// plugin takes a ready-made client (`client`), so we give it one whose messages.create marks where the instructions
// stop being the same from turn to turn (core `splitForCache`: before "# This call"). Anthropic caches the tools and
// that part for 5 minutes; later replies read it at a tenth of the price, and usually start sooner.
// Haiku 4.5 only caches a prefix of 4,096 tokens or more: a small agent's prompt isn't cached, and costs nothing extra.

const path = require("path");
const { splitForCache } = require("@outreach/core/call-instructions");
const { withThinking } = require("@outreach/core/call-model");

/** The Anthropic SDK the plugin itself uses (not a dependency of ours, so the versions can't drift apart). */
function sdk() {
  const plugin = path.dirname(require.resolve("@livekit/agents-plugin-anthropic"));
  const mod = require(require.resolve("@anthropic-ai/sdk", { paths: [plugin] }));
  return mod.default || mod.Anthropic || mod;
}

/** The request with the unchanging part of the instructions marked for caching (unchanged when there's no such part). */
function withCache(params) {
  if (!params || !params.system) return params;
  const blocks = typeof params.system === "string" ? [{ type: "text", text: params.system }] : params.system;
  if (!Array.isArray(blocks)) return params;
  const system = [];
  let marked = false;
  for (const b of blocks) {
    if (!marked && b && b.type === "text" && typeof b.text === "string") {
      const [same, changes] = splitForCache(b.text);
      if (same) {
        system.push({ type: "text", text: same, cache_control: { type: "ephemeral" } });
        if (changes) system.push({ type: "text", text: changes });
        marked = true;
        continue;
      }
    }
    system.push(b);
  }
  return marked ? { ...params, system } : params;
}

/**
 * An Anthropic client for the plugin (`new anthropic.LLM({ client })`) that caches the instructions and sets how much a
 * model that thinks by default may think (`thinking`: core call-model; the plugin can't set it, and it skips thinking
 * blocks in the stream, so only the words and tool calls reach the call).
 */
function cachingClient({ apiKey, maxRetries = 0, thinking = "off", fetch }) {
  const Anthropic = sdk();
  const client = new Anthropic({ apiKey, maxRetries, ...(fetch ? { fetch } : {}) });
  const create = client.messages.create.bind(client.messages);
  client.messages.create = (params, options) => {
    const sent = withThinking(withCache(params), thinking);
    capture(sent);
    return create(sent, options);
  };
  return client;
}

/** Local debugging only: with PLATFORM_CAPTURE_DIR set, every request the call model gets is saved there as JSON, so a
 *  live call's turn can be replayed exactly (2026-12-16: a fix passed every replay and still failed on the owner's call). */
function capture(params) {
  const dir = process.env.PLATFORM_CAPTURE_DIR;
  if (!dir) return;
  try {
    const fs = require("fs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${Date.now()}-${process.pid}.json`), JSON.stringify(params));
  } catch {
    // Never let debugging break a call.
  }
}

module.exports = { withCache, cachingClient };
