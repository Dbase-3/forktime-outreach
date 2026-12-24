// Who answered a call we placed (line-check.js), on the real call model with the eval key:
// receptionists (people and AI ones), voicemails and menus. node apps/platform-agent/scripts/line-eval.js [runs]
// 2026-12-02: AI receptionists were read as menus/voicemail 6/27; after naming them under "person", 0/42.

const ROOT = require("path").resolve(__dirname, "../../..");
const fs = require("fs");
const Anthropic = require(`${ROOT}/apps/api/node_modules/@anthropic-ai/sdk`).default;
const env = Object.fromEntries(fs.readFileSync(`${ROOT}/apps/platform-agent/.env`, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]));
const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY_EVAL });
delete require.cache[require.resolve("../src/line-check.js")];
const { lineCheckPrompt, parseLineKind } = require("../src/line-check.js");
const CASES = [
  ["person", "Thanks for calling Toyota Motors. This is Ava, the AI assistant. This call is recorded. How can I help?"],
  ["person", "Thanks for calling Bright Smiles Dental, this is Sarah, how can I help you today?"],
  ["person", "Good morning, Harbour Insurance, Mark speaking, how can I help?"],
  ["person", "Hi, you've reached Northside Motors, this is the AI assistant. How can I help?"],
  ["person", "Thank you for calling Sutherland Plumbing, you're speaking with Jess, what can I do for you?"],
  ["voicemail", "Hi, you've reached Sarah. I can't take your call right now, please leave a message after the tone."],
  ["voicemail", "The person you are calling is not available. Please leave a message after the tone."],
  ["voicemail", "Thanks for calling Toyota Motors. We're closed right now, please leave your name and number and we'll call you back."],
  ["menu", "Thanks for calling Northside Motors. For sales press 1, for service press 2."],
  // New, not tuned on: other AI and human greetings, and recordings that mention an assistant.
  ["person", "G'day, Shire Rewards, Ava here, the virtual assistant. What can I do for you?"],
  ["person", "Hello, Medusa Kitchen, this is the AI host. This call may be recorded. Are you calling to book a table?"],
  ["voicemail", "Hi, this is the AI assistant for Dr Lee's clinic. We're closed. Please leave a message after the beep and we'll call you back."],
  ["menu", "Welcome to City Dental. This call is recorded. For appointments press 1, for billing press 2, or stay on the line."],
  ["person", "Hello?"],
];
// The words after the first ones (`laterVoicemail`): judged with what came before and the welcome we said.
const W = "Hi there, it's Hannah from Walletly, just a quick thank-you call. Have you got 30 seconds?";
const LATER = [
  ["voicemail", W, "Dette er telefonsvareren tilhørende? Kim Jeppesen.", "Læg venligst en besked."], // real, 2026-12-23
  ["voicemail", W, "Hello.", "We are not available now. Please call again."], // real, 12-21
  ["voicemail", W, "Hi, it's Dave.", "Can't get to the phone, leave us a message and I'll ring you back. Cheers."],
  ["voicemail", W, "Bonjour.", "Vous êtes bien sur la messagerie de Claire. Laissez un message après le bip."],
  ["voicemail", W, "Ciao, sono Marco.", "Non posso rispondere, lasciate un messaggio dopo il segnale acustico."],
  ["person", W, "Hello?", "Yeah go on then, what's it about?"],
  ["person", W, "Hello?", "I'm just driving at the moment, can you call me back later?"],
  ["person", W, "Hi, Kim speaking.", "He's not available right now, can I take a message?"],
  ["person", W, "Good morning, Harbour Cafe.", "The owner isn't in, do you want to leave a message for her?"],
  ["person", W, "Hello?", "Sorry, can you just send me a text message or an email about it?"],
  ["person", W, "Hej, det er Kim.", "Ja, hvad drejer det sig om?"],
  ["person", W, "Hello?", "No thanks, not interested. Bye."],
  ["person", W, "Yeah?", "Is this a recording? Who are you?"],
  ["person", W, "Hello?", "Sorry I missed your call earlier, I was with a customer."],
];
const RUNS = Number(process.argv[2] || 3);
(async () => {
  let fails = 0, total = 0;
  const all = [...CASES.map(([want, line]) => [want, line, lineCheckPrompt(line)]), ...LATER.map(([want, said, a, b]) => [want, `… ${b}`, lineCheckPrompt(`${a} ${b}`, said), true])];
  const read = async (content) => parseLineKind((await client.messages.create({ model: "claude-haiku-4-5", max_tokens: 10, messages: [{ role: "user", content }] })).content.map((b) => b.text || "").join(""));
  const results = [];
  for (let i = 0; i < all.length; i += 6) results.push(...(await Promise.all(all.slice(i, i + 6).map(([, , prompt]) => Promise.all(Array.from({ length: RUNS }, () => read(prompt)))))));
  for (const [n, [want, line, , later]] of all.entries()) {
    const got = results[n];
    // Later words only ever act on "voicemail"; anything else carries on as a person.
    const bad = got.filter((g) => (later ? (g === "voicemail") !== (want === "voicemail") : g !== want)).length;
    fails += bad; total += RUNS;
    console.log(`${bad ? "FAIL" : "ok  "} want ${want.padEnd(9)} got ${got.join(",").padEnd(30)} ${line.slice(0, 70)}`);
  }
  console.log(`FAILS ${fails}/${total}`);
})();
