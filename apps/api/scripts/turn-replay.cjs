// Replay single agent turns from a practice run with new wording, to test a fix for cents instead of a full run
// (owner 2026-12-04: "keep cost in check"). A practice-bench run with CAPTURE=1 saves every request the agent's side
// made; this re-sends chosen ones with text swapped in the instructions (old → new), on the same model and settings,
// several times each, and asks a cheap model whether each reply passes the case's check.
//
//   node apps/api/scripts/turn-replay.cjs <bench-out.json> <cases.json> [runs=3] [swaps.json]
//
// cases.json: [{ "req": 12, "check": "Says nothing about how long the call takes, since nothing gives a length" }, …]
// swaps.json: [["old text in the instructions", "new text"], …] — each must be found, or the case stops (a stale swap
//   would test the old wording and look like a pass). Without it: the baseline (the request as it was sent).
// Eval key only (ANTHROPIC_API_KEY_EVAL from apps/api/.env); prints no keys.

const path = require("path");
const fs = require("fs");
const API = path.resolve(__dirname, "..");
const Anthropic = require(path.join(API, "node_modules/@anthropic-ai/sdk")).default;

const line = fs.readFileSync(path.join(API, ".env"), "utf8").split("\n").find((l) => l.startsWith("ANTHROPIC_API_KEY_EVAL="));
const key = line && line.slice("ANTHROPIC_API_KEY_EVAL=".length).trim().replace(/^["']|["']$/g, "");
if (!key) throw new Error("ANTHROPIC_API_KEY_EVAL isn't in apps/api/.env");
const client = new Anthropic({ apiKey: key });

const CHECKER = "claude-haiku-5-5";
// platform.claude.com pricing, read 2026-12-04 (per million tokens: input, output).
const RATES = { "claude-haiku-4-5": [1, 5], "claude-haiku-5-5": [0.1, 0.5], "claude-sonnet-5-5": [2, 10] };
let usd = 0;
const track = (model, u) => {
  const r = RATES[model];
  if (r && u) usd += (u.input_tokens * r[0] + u.output_tokens * r[1]) / 1e6;
};

const [benchFile, casesFile, runsArg, swapsFile] = process.argv.slice(2);
if (!benchFile || !casesFile) throw new Error("usage: turn-replay.cjs <bench-out.json> <cases.json> [runs=3] [swaps.json]");
const bench = JSON.parse(fs.readFileSync(benchFile, "utf8"));
if (!bench.requests) throw new Error("That run has no saved requests: run practice-bench with CAPTURE=1.");
const cases = JSON.parse(fs.readFileSync(casesFile, "utf8"));
const runs = Number(runsArg || 3);
const swaps = swapsFile ? JSON.parse(fs.readFileSync(swapsFile, "utf8")) : [];

const textOf = (content) => content.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim();
const toolsOf = (content) => content.filter((b) => b.type === "tool_use").map((b) => `${b.name}(${JSON.stringify(b.input)})`);
function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    return m.content.map((b) => b.text || `[tool result] ${typeof b.content === "string" ? b.content : JSON.stringify(b.content)}`).join(" | ");
  }
  return "";
}

/** Swaps one string; a tool result is a JSON-encoded string, so the swap is made inside it and it's encoded again. */
function swapIn(text, used) {
  const json = /^".*"$/s.test(text);
  let t = json ? JSON.parse(text) : text;
  swaps.forEach(([from, to], i) => {
    if (t.includes(from)) {
      t = t.split(from).join(to);
      used.add(i);
    }
  });
  return json ? JSON.stringify(t) : t;
}

/** The request with every swap made in its instructions and in the conversation's tool results (where `note`'s
 *  "Then: …" lines are). A swap found nowhere stops the case: it would test the old wording and look like a pass. */
function withSwaps(params) {
  const used = new Set();
  params.system = params.system.map((b) => ({ ...b, text: swapIn(b.text, used) }));
  if (params.tools) params.tools = params.tools.map((t) => ({ ...t, description: swapIn(t.description, used) }));
  for (const m of params.messages) {
    if (typeof m.content === "string") m.content = swapIn(m.content, used);
    else for (const b of m.content) if (b.type === "tool_result" && typeof b.content === "string") b.content = swapIn(b.content, used);
  }
  swaps.forEach(([from], i) => {
    if (!used.has(i)) throw new Error(`Swap not found in the request: ${from.slice(0, 80)}…`);
  });
  return params;
}

/** The last few turns, tool calls and results included, for the checker (free times, what note said next). */
function recent(messages, count = 6) {
  return messages
    .slice(-count)
    .map((m) => {
      const parts = typeof m.content === "string" ? [m.content] : m.content.map((b) => (b.type === "text" ? b.text : b.type === "tool_use" ? `[calls ${b.name} ${JSON.stringify(b.input)}]` : b.type === "tool_result" ? `[tool result: ${typeof b.content === "string" ? b.content : JSON.stringify(b.content)}]` : ""));
      return `${m.role === "user" ? "Caller / system" : "Agent"}: ${parts.join(" ")}`;
    })
    .join("\n");
}

async function check(c, systemText, convo, caller, reply, tools) {
  const res = await client.messages.create({
    model: CHECKER,
    max_tokens: 2000, // Haiku 5.5 thinks before answering: at 300 the thinking used it all and the reply was empty
    system:
      "You check one reply from an AI phone agent. You get the agent's instructions (everything it was told, including tool results), what the caller just said, and the agent's reply. Apply the check exactly as written. Answer with PASS or FAIL on the first line, then one short sentence why.",
    messages: [
      {
        role: "user",
        content: `# The agent's instructions\n${systemText}\n\n# The call so far (latest part, with tool calls and results)\n${convo}\n\n# The caller just said\n${caller}\n\n# The agent replied\n${reply || "(nothing said)"}${tools.length ? `\nTools it called: ${tools.join("; ")}` : ""}\n\n# The check\n${c.check}`,
      },
    ],
  });
  track(CHECKER, res.usage);
  const out = textOf(res.content);
  // The verdict word can come wrapped in markdown ("**PASS**"); a reply that names neither counts as a fail.
  const verdict = /^[\s*#_`>"-]*(PASS|FAIL)\b/i.exec(out);
  const why = out.replace(/^[\s*#_`>"-]*(PASS|FAIL)\b[\s*:.-]*/i, "").trim().split("\n").find(Boolean) ?? "";
  return { pass: verdict?.[1].toUpperCase() === "PASS", why: verdict ? why : `checker said: ${out.slice(0, 160)}` };
}

async function one(c) {
  const saved = bench.requests[c.req];
  if (!saved) throw new Error(`No request #${c.req}`);
  const params = withSwaps(JSON.parse(JSON.stringify(saved.params)));
  const systemText = params.system.map((b) => b.text).join("\n");
  const convo = recent(params.messages);
  const caller = lastUser(params.messages);
  const sampled = params.temperature !== undefined;
  const results = [];
  for (let i = 0; i < runs; i++) {
    const res = await client.messages.create(params, sampled ? { headers: { "anthropic-version": "2023-06-01" } } : undefined);
    track(params.model, res.usage);
    const reply = textOf(res.content);
    const verdict = await check(c, systemText, convo, caller, reply, toolsOf(res.content));
    results.push({ reply, ...verdict });
  }
  return { c, caller, results };
}

(async () => {
  const all = await Promise.all(cases.map(one));
  let fails = 0;
  for (const { c, caller, results } of all) {
    const bad = results.filter((r) => !r.pass).length;
    fails += bad;
    console.log(`#${c.req} ${bad ? `FAIL ${bad}/${results.length}` : `pass ${results.length}/${results.length}`}  ${c.name || ""}\n   caller: ${caller.slice(0, 150)}`);
    for (const r of results) console.log(`   ${r.pass ? "ok " : "BAD"} ${r.reply.slice(0, 220)}${r.pass ? "" : `\n       why: ${r.why.slice(0, 200)}`}`);
  }
  const total = all.reduce((n, a) => n + a.results.length, 0);
  console.log(`\n${swaps.length ? "With the new wording" : "Baseline"}: ${fails} of ${total} replies failed · cost about $${usd.toFixed(3)}`);
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
