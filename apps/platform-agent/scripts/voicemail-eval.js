// The voicemail message (src/voicemail.js), written by the real side model with the eval key, on agents of different kinds.
// node apps/platform-agent/scripts/voicemail-eval.js [runs] [flows.json]   (flows.json: [{name, flow, business, values}])
// Prints every message; the fixed checks catch what went wrong on real voicemails (2026-12-21 and 23).

const ROOT = require("path").resolve(__dirname, "../../..");
const fs = require("fs");
const Anthropic = require(`${ROOT}/apps/api/node_modules/@anthropic-ai/sdk`).default;
const env = Object.fromEntries(fs.readFileSync(`${ROOT}/apps/platform-agent/.env`, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]));
const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY_EVAL });
const { voicemailPrompt, voicemailWords } = require("@outreach/core/voicemail");
const { fill } = require("@outreach/core/variables");
const say = (text) => ({ id: text.slice(0, 8), kind: "say", text });
const ask = (field, question) => ({ id: field, kind: "ask", field, question, answerType: "yesno" });
const agent = (name, language = "English") => ({ name, language, voiceId: "fish_sarah", personality: "friendly", speed: 1 });
const CASES = [
  { name: "dental recall", business: "Bright Smiles Dental", values: { first_name: "Priya" }, flow: { agent: agent("Mia"), greeting: "Hi {first_name|there}, it's Mia from Bright Smiles Dental. Is now an okay time?", steps: [ask("ok", "Is now an okay time?"), say("[warm] You're due for your six-month check-up and clean, and we've kept some times open next week."), ask("book", "Would you like me to book you in?")] } },
  { name: "payment reminder", business: "Harbour Gym", values: { first_name: "Tom" }, flow: { agent: agent("Alex"), greeting: "Hi {first_name}, Alex from Harbour Gym here, it's about your membership. Have you got a minute?", steps: [say("Your last membership payment didn't go through, so we wanted to check your card details are up to date.")] } },
  { name: "cold call, no name", business: "Shire Solar", values: {}, flow: { agent: agent("Ruby"), greeting: "Hi {first_name|there}, it's Ruby from Shire Solar. Have you got thirty seconds?", steps: [ask("ok", "Have you got thirty seconds?"), say("We're doing free roof assessments in your street this month to see if solar would pay off for you.")] } },
  { name: "staff pick up first", business: "Table Boost", values: { first_name: "+61400000000" }, flow: { agent: agent("Sara"), greeting: "Hi, it's Sara from Table Boost. Are you guys looking to get more repeat customers?", modes: [{ id: "s", name: "Staff", kind: "gatekeeper" }, { id: "o", name: "Owner", kind: "decider" }], steps: [say("We give restaurants a free gift card shop that takes two minutes to set up.")] } },
  { name: "Danish", business: "Nordlys Tandlæge", values: { first_name: "Kim" }, flow: { agent: agent("Freja", "Danish"), greeting: "Hej {first_name}, det er Freja fra Nordlys Tandlæge. Har du et øjeblik?", steps: [say("Det er tid til dit halvårlige tandeftersyn, og vi har ledige tider i næste uge.")] } },
  { name: "nothing but a welcome", business: "Lane Motors", values: { first_name: "Jo" }, flow: { agent: agent("Max"), greeting: "Hi {first_name}, it's Max from Lane Motors.", steps: [] } },
  ...(process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], "utf8")) : []),
];
const RUNS = Number(process.argv[2] || 3);
const wrong = (text, c) =>
  !text ? "not a message" : [/\?/.test(text) && "asks something", /30 seconds|thirty seconds|got a minute|okay time/i.test(text) && "asks for time", /call (me|us) back|ring (me|us) back|\d{4,}/i.test(text) && "call back or a number", !text.includes(c.flow.agent.name) && "no agent name", !text.includes(c.business) && "no business", /\b(AI|KI)\b|AI-|kunstig intelligens/i.test(text) ? false : "not said it's an AI", /voicemail|let me |I'm ready to|---/i.test(text) && "its own planning"].filter(Boolean).join(", ");
(async () => {
  let fails = 0;
  const out = await Promise.all(CASES.map((c) => Promise.all(Array.from({ length: RUNS }, async () => {
    const values = { agent: c.flow.agent.name, business: c.business, ...c.values };
    const prompt = voicemailPrompt({ flow: c.flow, business: c.business, values, greeting: fill(c.flow.greeting, values) });
    const t = Date.now();
    const r = await client.messages.create({ model: "claude-haiku-4-5", max_tokens: 300, temperature: 0.4, messages: [{ role: "user", content: prompt }] }, { headers: { "anthropic-version": "2023-06-01" } });
    return { text: voicemailWords(r.content.map((b) => b.text || "").join("")), ms: Date.now() - t };
  }))));
  for (const [i, c] of CASES.entries()) {
    console.log(`\n${c.name}`);
    for (const { text, ms } of out[i]) {
      const why = wrong(text, c);
      if (why) fails++;
      console.log(` ${why ? `FAIL (${why})` : "ok"} ${ms} ms  ${text}`);
    }
  }
  console.log(`\nFAILS ${fails}/${CASES.length * RUNS}`);
})();
