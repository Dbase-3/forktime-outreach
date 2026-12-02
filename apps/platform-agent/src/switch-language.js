// The switch_language tool's words (auto language switching, owner 2026-12-01), in one place: call.js gives
// the tool to agents with other languages, and scripts/turn-eval.js checks the same words on the real model.

/** What the model reads about switch_language, given every language the agent speaks on this call. */
function switchDescription(all) {
  return `Switch the call to another of your languages (${all.join(", ")}). Call it when they speak one of them (a whole reply in it, not one borrowed word) or ask for it, then reply in it. Don't switch back unless they do.`;
}

module.exports = { switchDescription };
