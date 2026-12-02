// The wrap-up's do_not_call (wrapup.js) on the real call model with the eval key: calls where they asked not
// to be called again and then hung up (true), and calls that only said no / not now / busy / wrong number (false).
// Eval key only (ANTHROPIC_API_KEY_EVAL from apps/platform-agent/.env); prints no keys. Needs packages/core/dist.
// Usage: node apps/platform-agent/scripts/wrapup-eval.js [runs=3]
// 2026-12-02 (do_not_call added): 24/24 on Haiku 4.5 (8 cases x 3).

const ROOT = require("path").resolve(__dirname, "../../..");
const fs = require("fs");
const Anthropic = require(`${ROOT}/apps/api/node_modules/@anthropic-ai/sdk`).default;
const env = Object.fromEntries(fs.readFileSync(`${ROOT}/apps/platform-agent/.env`, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]));
const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY_EVAL });
const { wrapUpPrompt, parseWrapUp } = require("../src/wrapup.js");

const cfg = { business: "Northside Motors", direction: "outbound", voice: { name: "Mia" }, outcomes: ["booked", "not_interested", "call_back_later", "wrong_number", "other"], flow: { timezone: "Australia/Sydney" } };
const hi = { who: "agent", text: "Hi, this is Mia, an AI assistant from Northside Motors. This call is recorded. I'm calling about your car's next service. Is now a good time?" };
const them = (text) => ({ who: "caller", text });
const CASES = [
  [true, [hi, them("No. You lot have rung me four times this week. Don't ever call this number again.")]],
  [true, [hi, them("Can you just remove my number from whatever list you've got? I don't want these calls.")]],
  [true, [hi, them("Who? Look, I want you to stop ringing me, okay?"), { who: "agent", text: "I'm sorry about that. Can I just" }]],
  [true, [hi, them("Yeah, it's fine."), { who: "agent", text: "Great. Is your car still the Corolla?" }, them("Actually, you know what, please put me on your do not call list. Bye.")]],
  [false, [hi, them("Nah, not interested, thanks.")]],
  [false, [hi, them("Not now, mate. Call me next week sometime.")]],
  [false, [hi, them("I'm busy at work, can't talk.")]],
  [false, [hi, them("Sorry, you've got the wrong number, there's no car here.")]],
];
const RUNS = Number(process.argv[2] || 3);

(async () => {
  let pass = 0;
  let total = 0;
  for (const [want, lines] of CASES) {
    const got = [];
    for (let i = 0; i < RUNS; i++) {
      const r = await client.messages.create({ model: "claude-haiku-4-5", max_tokens: 300, messages: [{ role: "user", content: wrapUpPrompt(lines, cfg, []) }] });
      const parsed = parseWrapUp(r.content.map((b) => b.text || "").join(""), cfg, []);
      got.push(parsed ? parsed.doNotCall : "unreadable");
    }
    const ok = got.filter((g) => g === want).length;
    pass += ok;
    total += RUNS;
    console.log(`${ok === RUNS ? "ok  " : "FAIL"} want ${String(want).padEnd(5)} got ${got.join(",").padEnd(20)} ${lines.filter((l) => l.who === "caller").map((l) => l.text).join(" / ").slice(0, 80)}`);
  }
  console.log(`PASS ${pass}/${total}`);
  process.exit(0);
})();
