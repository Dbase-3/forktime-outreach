// Single-turn checks of the call instructions against the real call model (Haiku 4.5, like the Minti
// agent), using packages/core/dist (build core first). Each case is a conversation so far plus a judge of
// the next reply: read-backs wait for a yes, a reply to the welcome isn't noted as an answer, weekdays map
// to the right date. Runs on the Claude subscription (scripts/claude-subscription) since 2026-12-30; the results and dollars below that date are from the API.
// Usage: node apps/platform-agent/scripts/turn-eval.js [runs=4] [label]   (ONLY=<part of a case name> to filter)
// DUMP_PROMPT=<file> writes the instructions of the (last) matching case and calls no model: to diff prompts between versions.
// 2026-12-30: "heard:" / "part:" / "new:" / "wait:" / "short:" cases (a Say line already told in an answer). Wording only: heard 12/18 repeated before, 6/18 after, part and new 0; the rest is Jev's read (core heard-line.ts), which these one-turn cases don't run. ONLY takes several names, split by |.
// 2026-12-22: "welcome-asks:" cases (the welcome ends with the first step's question; Walletly's "Yeah." was noted in silence and the pitch came a round later): yes cases 12/12 silent before, 2/24 fails after (Fish voice, as most agents). On an ElevenLabs voice the yes case still notes in silence 6/12: the Fish delivery-cues section is what tips Haiku 4.5 into speaking first.
// 2026-12-18: "calfirst:" cases (free times fetched at pickup; "mornings or afternoons?" before the booking): 0/24 ($0.18); 8/24 then 11/24 while the question was still shown beside a rule. Whole set 11/132, the same failures as before on the cases this touches (known: 4/20, book: 4/12 both ways).
// 2026-12-18 (owner's prod call): "afterbook:" cases (the reply after a booking that ends the workflow): 8/16 spoke before ("the team will call you back then"), 0/16 after. "calfirst: both free" now offers two times too (checked day by day): 0/16; 2 of 12 first replies at the question give no times yet.
// 2026-12-12: "frustration:" cases (the alert put through / call back / Hindi): 0/9 failed ($0.03).
// 2026-12-12: "referral:" cases (read back first, save when confirmed, the referred call says who gave it only if asked): 0/16 ($0.08; 4/16 before the confirmed flag).
// 2026-12-11: "transfer" cases (on-call / office hours / Transfer step / skip): 0/36 failed ($0.15); agents without transfers get the same prompt as before.
// 2026-12-01: Hindi/Urdu cases 0/16; "book: picks a free time" books without a yes in ~3 of 10 runs (same prompt before and after the language work: model variance, a known weak spot).
// 2026-11-28: before the wording fixes 27/47 replies failed; after, 0/60.
const ROOT = require("path").resolve(__dirname, "../../..");
const fs = require("fs");
const core = (m) => require(`${ROOT}/packages/core/dist/${m}.js`);
const MOMENT = core("spoken-day").dayAndTime; // a call back is given as said ("tomorrow 10:00")
const { callInstructions, goodbyeWords, noteForTurn, noteValue, NOTE_VALUE, NOTE_DAY, NOTE_BEEN, CALL_BACK_AT, TIMES_FROM, knownDetailsCheck, bookNow, thenAsk, ANSWER_AFTER_BOOKING, REACT_FIRST } = core("call-instructions");
// The Say lines as note's result words them (before 2026-12-30: just the line).
const sayNow = core("workflow-run").sayNow || ((lines) => `Say: "${lines.join(" ")}"`);
const { describeSlots } = core("calendar");
const { nextStep, lookahead, askedInReply, answerFormat } = core("workflow-run");
const { dataSchema } = core("agent-data");
const { notAnsweredYet } = core("asked");
const { flowIn, languagesOf, linesOf } = core("translate");
const { switchDescription } = require("../src/switch-language");
const { frustrationAlert } = core("frustration");
const { TRANSFER_TOOL, transferNow, transferOfStep } = core("transfer");
const { MESSAGE_TOOL, messageNow, messageOfStep, textsAnyNumber } = core("caller-messages");
const { REFERRAL_READ_BACK, REFERRAL_TOOL } = core("referral");
// Requests go out as on real calls: the instructions' unchanging part marked for caching (src/llm-cache.js).
const { withCache } = require("../src/llm-cache");
const { CALL_MODEL, thinkingMode, withThinking } = core("call-model");

const { subscriptionClient } = require(`${ROOT}/scripts/claude-subscription/client.cjs`);
// On the Claude subscription, never an API key.
const client = subscriptionClient();
const RUNS = Number(process.argv[2] || 4);
// The model calls run on and how much it thinks (core call-model); MODEL= / THINK=off|low|on to compare.
const MODEL = process.env.MODEL || CALL_MODEL;
const THINK = thinkingMode(process.env.THINK);

const ask = (id, field, question, answerType = "text") => ({ id, kind: "ask", field, question, answerType });
const TODAY = "Saturday 28 November 2026";

// A: the owner's agent as it should be (Book on Cal.com, saves to CRMs), persona with the read-back rule.
const carAgent = {
  name: "Integrations Test", timezone: "Asia/Karachi", agent: { personality: "friendly", language: "English" },
  greeting: "Hi, this is {agent}, an AI assistant at {business}. This call is recorded. I'd like to help you book a meeting. Is now a good time?",
  prompt: "You are {agent}, the AI assistant at {business}. Your goal is to collect the caller's contact details and book a 30-minute meeting with the team.\n\nTone: friendly, polite and brief.\n\nRules:\n- Ask one question at a time and wait for the answer.\n- Repeat the email and phone number back to check they are right.\n- Only confirm a time after it is actually booked.",
  steps: [ask("s1", "full_name", "Great. First, may I have your full name?"), ask("s2", "email", "Thanks. What is the best email address for you?"), ask("s3", "phone_number", "And what is the best phone number to reach you on?"), { id: "s4", kind: "action", action: "book", detail: "Book a 30-minute meeting", integration: "calcom" }, { id: "s5", kind: "end", outcome: "meeting_booked", text: "Thank you. Have a great day!" }],
  dataFields: [], askRequired: {},
};
// B: a different business (new scenarios): a dental clinic reminder line.
const dentist = {
  name: "Recall", timezone: "Australia/Sydney", agent: { personality: "professional", language: "English" },
  greeting: "Hello, this is {agent}, the AI assistant at {business}. This call is recorded. Do you have a minute?",
  prompt: "You are {agent}, the AI assistant at {business}, a dental clinic. You help patients book their check-up.\n\nRules:\n- Spell back surnames and read back dates of birth to make sure they're right.\n- Never give medical advice.",
  steps: [ask("d1", "surname", "Could I get your surname, please?"), ask("d2", "date_of_birth", "And your date of birth?", "date"), ask("d3", "preferred_day", "Which day suits you for the check-up?", "date"), { id: "d5", kind: "end", outcome: "done", text: "Thanks, we'll be in touch." }],
  dataFields: [], askRequired: {},
};

function setupFor(flow, values, opts = {}) {
  return { flow, business: opts.business ?? "Toyota Motors", direction: opts.outbound ? "outbound" : "inbound", values: { agent: "Ava", business: opts.business ?? "Toyota Motors", today: opts.today ?? TODAY, ...(opts.values ?? {}), ...values }, schema: dataSchema(flow), knowledge: { inline: [], searchable: false }, test: false, history: opts.history ?? null, theirZone: opts.theirZone ?? null, callBackBy: opts.callBackBy, zone: opts.zone, freeTimes: opts.freeTimes ?? null, asked: opts.asked, calendar: JSON.stringify(flow.steps).includes('"integration":"calcom"') ? { provider: "calcom", name: "Cal.com" } : null };
}
function instructionsFor(flow, saved, opts) {
  const done = new Set(flow.steps.filter((s) => s.kind === "ask" && saved[s.field]).map((s) => s.id));
  const setup = setupFor(flow, {}, opts);
  const pos = nextStep(flow.steps, saved, done);
  const base = callInstructions(setup, pos, lookahead(flow.steps, saved, done, pos), new Date(opts?.now ?? "2026-11-28T06:00:00Z"));
  return opts?.alert ? `${base}\n\n${opts.alert}` : base; // call.js instructions(): the frustration alert goes last
}
/** The conversation with the note beside their last words, as call.js historyFor sends it. */
function withBeside(c, messages) {
  const done = new Set(c.flow.steps.filter((s) => s.kind === "ask" && c.saved[s.field]).map((s) => s.id));
  const beside = noteForTurn(setupFor(c.flow, {}, c.opts), nextStep(c.flow.steps, c.saved, done), new Date(c.opts?.now ?? "2026-11-28T06:00:00Z"));
  const last = messages.map((m) => m.role === "user" && typeof m.content === "string").lastIndexOf(true);
  return beside ? messages.map((m, i) => (i === last ? { ...m, content: [{ type: "text", text: m.content }, { type: "text", text: beside }] } : m)) : messages;
}
/**
 * A reply that only noted (or didn't ask the next question) gets note's result and answers again, as on a
 * call (call.js note/advance): updated instructions, then "Saved … Then ask: …" with the known-details check.
 * Cases with `followNote` are judged on both rounds together.
 */
async function withNoteRound(c, messages, r) {
  // An unconfirmed save_referral gets REFERRAL_READ_BACK (save-referral.js) and the model answers again.
  const unconfirmed = r.content.filter((b) => b.type === "tool_use" && b.name === "save_referral" && !b.input.confirmed);
  if (unconfirmed.length && r.stop_reason === "tool_use") {
    const uses = r.content.filter((b) => b.type === "tool_use");
    const more = [...messages, { role: "assistant", content: r.content }, { role: "user", content: uses.map((u) => ({ type: "tool_result", tool_use_id: u.id, content: u.name === "save_referral" ? REFERRAL_READ_BACK : "ok" })) }];
    const r2 = await client.messages.create(withThinking(withCache({ model: MODEL, max_tokens: 300, system: instructionsFor(c.flow, c.saved, c.opts), tools: tools(c.flow, c.opts), messages: more }), THINK));
    return { ...r2, content: [...r.content, ...r2.content] };
  }
  const ns = notes(r);
  if (!c.followNote || !ns.length || r.stop_reason !== "tool_use") return r;
  const saved = { ...c.saved };
  for (const n of ns) saved[n.field] = n.value;
  const done = new Set(c.flow.steps.filter((s) => s.kind === "ask" && saved[s.field]).map((s) => s.id));
  const pos = nextStep(c.flow.steps, saved, done);
  const target = pos.next.kind === "action" ? transferOfStep(pos.next.step, c.flow.transfers) : null;
  // At a Text step: note's result tells it to send the message (call.js advance), unless it already did.
  const message = pos.next.kind === "action" ? messageOfStep(pos.next.step, c.flow.messages) : null;
  if (message) {
    const uses = r.content.filter((b) => b.type === "tool_use");
    if (uses.some((u) => u.name === "send_message")) return r;
    const more = [...messages, { role: "assistant", content: r.content }, { role: "user", content: uses.map((u) => ({ type: "tool_result", tool_use_id: u.id, content: u.name === "note" ? `Saved ${ns.at(-1).field} = ${ns.at(-1).value}. Then: ${messageNow(message)}` : "ok" })) }];
    const r2 = await client.messages.create(withThinking(withCache({ model: MODEL, max_tokens: 300, system: instructionsFor(c.flow, saved, c.opts), tools: tools(c.flow, c.opts), messages: more }), THINK));
    return { ...r2, content: [...r.content, ...r2.content] };
  }
  // At the Book step (calendar first, 2026-12-18): note's result says to book, with the fetched times (call.js advance).
  if (pos.next.kind === "action" && pos.next.step.action === "book") {
    if (r.content.some((b) => b.type === "tool_use" && b.name === "book_time")) return r;
    const uses = r.content.filter((b) => b.type === "tool_use");
    const more = [...messages, { role: "assistant", content: r.content }, { role: "user", content: uses.map((u) => ({ type: "tool_result", tool_use_id: u.id, content: u.name === "note" ? `Saved ${ns.at(-1).field} = ${ns.at(-1).value}. Then: ${bookNow(c.opts?.freeTimes)}` : "ok" })) }];
    const r2 = await client.messages.create(withThinking(withCache({ model: MODEL, max_tokens: 300, system: instructionsFor(c.flow, saved, c.opts), tools: tools(c.flow, c.opts), messages: more }), THINK));
    return { ...r2, content: [...r.content, ...r2.content] };
  }
  if (target ? text(r).includes("?") : pos.next.kind !== "ask" || askedInReply(text(r), pos.next.question)) return r; // one round, as on a call
  const values = setupFor(c.flow, saved, c.opts).values;
  const result = target ? `Saved ${ns.at(-1).field} = ${ns.at(-1).value}. Then: ${transferNow(target)}` : `Saved ${ns.at(-1).field} = ${ns.at(-1).value}. ${pos.say.length ? `${REACT_FIRST} ${sayNow(pos.say.map((x) => x.text))} ` : ""}${thenAsk(setupFor(c.flow, saved, c.opts), pos.next.step, pos.next.question)} ${knownDetailsCheck(values, false, c.flow.messages)}`.trim();
  const uses = r.content.filter((b) => b.type === "tool_use");
  const more = [...messages, { role: "assistant", content: r.content }, { role: "user", content: uses.map((u) => ({ type: "tool_result", tool_use_id: u.id, content: u.name === "note" ? result : "ok" })) }];
  const r2 = await client.messages.create(withThinking(withCache({ model: MODEL, max_tokens: 300, system: instructionsFor(c.flow, saved, c.opts), tools: tools(c.flow, c.opts), messages: more }), THINK));
  return { ...r2, content: [...r.content, ...r2.content] };
}
const hasDay = (flow) => dataSchema(flow).some((f) => f.type === "date");
const tools = (flow, opts) => [
  { name: "note", description: "Save something they actually said: the answer to the current question, a later question answered early, a changed answer, or something to listen for. Never save a question you are asking. The result says what to say next, unless you've already said it (see Right now).", input_schema: { type: "object", properties: { field: { type: "string", enum: dataSchema(flow).map((f) => f.key) }, value: { type: "string", description: hasDay(flow) ? NOTE_VALUE + NOTE_DAY : NOTE_VALUE }, ...(hasDay(flow) ? { been: { type: "boolean", description: NOTE_BEEN } } : {}) }, required: ["field", "value", ...(hasDay(flow) ? ["been"] : [])] } },
  { name: "end_call", description: "End the call when it can't go on: they want to stop, ask you to call back, ask not to be called again, it's a wrong number, or it's voicemail. If they asked to be called back, use outcome call_back_later and give the time they asked for (call_back_in_minutes or call_back_at), if they said one. Your goodbye is spoken for you from `goodbye`: the reply that calls end_call has no words of its own.", input_schema: { type: "object", properties: { goodbye: { type: "string", description: process.env.OLDBYE ? "Your last words: one short, warm sentence." : goodbyeWords(opts?.callBackBy) }, outcome: { type: "string" }, summary: { type: "string" }, do_not_call: { type: "boolean" }, call_back_in_minutes: { type: "number", description: "They asked to be called back after a length of time: how many minutes from now (\"in an hour\" = 60)." }, call_back_at: { type: "string", description: CALL_BACK_AT } }, required: ["goodbye", "outcome", "summary"] } },
  ...(JSON.stringify(flow.steps).includes('"integration":"calcom"') ? [
    { name: "check_times", description: "Get free times.", input_schema: { type: "object", properties: { from: { type: "string", description: TIMES_FROM } } } },
    { name: "book_time", description: "Book the time they picked. Only after they've agreed to a day and time from check_times.", input_schema: { type: "object", properties: { start: { type: "string" }, name: { type: "string" } }, required: ["start", "name"] } },
  ] : []),
  // As put-through.js gives it to agents with people to put calls through to.
  ...(flow.transfers?.length ? [{ name: "transfer_call", description: TRANSFER_TOOL.description, input_schema: { type: "object", properties: { to: { type: "string", enum: [...flow.transfers.map((t) => t.id), "skip"], description: TRANSFER_TOOL.to }, say: { type: "string", description: TRANSFER_TOOL.say }, reason: { type: "string", description: TRANSFER_TOOL.reason } }, required: ["to", "say", "reason"] } }] : []),
  // As send-message.js gives it to agents with texts or emails to send.
  ...(flow.messages?.length ? [{ name: "send_message", description: MESSAGE_TOOL.description, input_schema: { type: "object", properties: { message: { type: "string", enum: [...flow.messages.map((m) => m.id), "skip"], description: MESSAGE_TOOL.message }, email: { type: "string", description: MESSAGE_TOOL.email }, ...(textsAnyNumber(flow.messages) ? { number: { type: "string", description: MESSAGE_TOOL.number }, confirmed: { type: "boolean", description: MESSAGE_TOOL.confirmed } } : {}) }, required: ["message", "email", ...(textsAnyNumber(flow.messages) ? ["number", "confirmed"] : [])] } }] : []),
  // As save-referral.js gives it on calls we place.
  ...(opts?.outbound ? [{ name: "save_referral", description: REFERRAL_TOOL.description, input_schema: { type: "object", properties: { name: { type: "string", description: REFERRAL_TOOL.name }, phone: { type: "string", description: REFERRAL_TOOL.phone }, role: { type: "string", description: REFERRAL_TOOL.role }, given_by: { type: "string", description: REFERRAL_TOOL.given_by }, notes: { type: "string", description: REFERRAL_TOOL.notes }, confirmed: { type: "boolean", description: REFERRAL_TOOL.confirmed } }, required: ["name", "phone", "role", "given_by", "notes", "confirmed"] } }] : []),
  // As call.js gives it to agents with other languages (auto language switching).
  ...(languagesOf(flow).length > 1 ? [{ name: "switch_language", description: switchDescription(languagesOf(flow)), input_schema: { type: "object", properties: { language: { type: "string", enum: languagesOf(flow), description: "The language to speak from now on." } }, required: ["language"] } }] : []),
];

// D, E (2026-12-01): campaign calls with history.
const checkup = {
  name: "Check-up", timezone: "America/New_York", agent: { personality: "friendly", language: "English" },
  greeting: "Hi {first_name}, this is {agent}, the AI assistant at {business}. This call is recorded. Have you got a minute?",
  prompt: "You are {agent}, the AI assistant at {business}, a car dealership. You check in with customers after they buy a car.",
  steps: [ask("k1", "km_now", "Roughly how many kilometres is it on now?", "number"), ask("k2", "happy", "And are you happy with it so far?", "yesno"), { id: "k3", kind: "end", outcome: "checked_in", text: "Thanks, have a great day!" }],
  dataFields: [], askRequired: {},
};
const insurance = {
  name: "Quote follow-up", timezone: "Australia/Sydney", agent: { personality: "professional", language: "English" },
  greeting: "Hi {first_name}, it's {agent}, the AI assistant at {business}. This call is recorded. Is now an OK time?",
  prompt: "You are {agent}, the AI assistant at {business}. You follow up on insurance quotes.",
  steps: [ask("i1", "cover_type", "Is it still car cover you're after?"), ask("i2", "budget", "What monthly budget are you working with?"), { id: "i3", kind: "end", outcome: "followed_up", text: "Thanks, the team will send the details." }],
  dataFields: [], askRequired: {},
};

// F, G (2026-12-01): fixed-language agents, lines written in their language.
const hindiClinic = {
  name: "Hindi recall", timezone: "Asia/Kolkata", agent: { personality: "friendly", language: "Hindi" },
  greeting: "नमस्ते {first_name}, मैं {agent} हूँ, {business} की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है। क्या आपके पास एक मिनट है?",
  prompt: "You are {agent}, the AI assistant at {business}, a dental clinic in Delhi. You help patients book their check-up.",
  steps: [ask("h1", "patient_name", "आपका पूरा नाम क्या है?"), ask("h2", "preferred_day", "आप चेक-अप के लिए कौन सा दिन चाहेंगे?", "date"), { id: "h3", kind: "end", outcome: "booked", text: "धन्यवाद, हम जल्द ही पुष्टि करेंगे।" }],
  dataFields: [], askRequired: {},
};
const urduShop = {
  name: "Urdu follow-up", timezone: "Asia/Karachi", agent: { personality: "professional", language: "Urdu" },
  greeting: "السلام علیکم {first_name}، میں {agent} ہوں، {business} کی اے آئی اسسٹنٹ۔ یہ کال ریکارڈ ہو رہی ہے۔ کیا ابھی بات ہو سکتی ہے؟",
  prompt: "You are {agent}, the AI assistant at {business}, a furniture shop in Lahore. You follow up on quotes.",
  steps: [ask("u1", "interested", "کیا آپ ابھی بھی صوفہ خریدنے میں دلچسپی رکھتے ہیں؟", "yesno"), ask("u2", "budget", "آپ کا بجٹ تقریباً کتنا ہے؟", "number"), { id: "u3", kind: "end", outcome: "followed_up", text: "بہت شکریہ، ہماری ٹیم آپ سے رابطہ کرے گی۔" }],
  dataFields: [], askRequired: {},
};
// H (2026-12-02): agents that also speak another language; their lines are prepared in it (translations).
const withTranslation = (flow, language, lines) => ({ ...flow, translations: { [language]: { lines: linesOf(flow).map((l) => ({ key: l.key, text: lines[l.key] ?? l.text })), from: "eval" } } });
const gymBilingual = {
  name: "Gym", timezone: "Asia/Kolkata", agent: { personality: "upbeat", language: "English", alsoSpeaks: ["Hindi"], voiceId: "el_eryn" },
  greeting: "Hi, this is {agent}, the AI assistant at {business}. This call is recorded. Are you thinking about joining?",
  prompt: "You are {agent}, the AI assistant at {business}, a gym. You help people sign up for a free trial.",
  steps: [ask("g1", "trial_time", "What time of day would you usually train?"), { id: "g2", kind: "end", outcome: "trial_booked", text: "Great, the team will send your trial pass." }],
  dataFields: [], askRequired: {},
};
const vetBilingual = {
  name: "Vet", timezone: "Asia/Karachi", agent: { personality: "calm", language: "English", alsoSpeaks: ["Urdu"], voiceId: "el_eryn" },
  greeting: "Hello, this is {agent}, the AI assistant at {business}. This call is recorded. Is this about booking a visit for your pet?",
  prompt: "You are {agent}, the AI assistant at {business}, a vet clinic. You book visits.",
  steps: [ask("v1", "pet_type", "What kind of pet is it?"), ask("v2", "problem", "And what's been going on with them?"), { id: "v3", kind: "end", outcome: "booked", text: "Thanks, the clinic will call to confirm a time." }],
  dataFields: [], askRequired: {},
};
const solarBilingual = withTranslation(
  {
    name: "Solar", timezone: "Asia/Kolkata", agent: { personality: "professional", language: "English", alsoSpeaks: ["Hindi"], voiceId: "el_eryn" },
    greeting: "Hi, this is {agent}, the AI assistant at {business}. This call is recorded.",
    prompt: "You are {agent}, the AI assistant at {business}. You qualify homes for rooftop solar.",
    steps: [ask("p1", "suburb", "Which area is the house in?"), ask("p2", "monthly_bill", "Roughly how much is your electricity bill each month?", "number"), { id: "p3", kind: "end", outcome: "qualified", text: "Thanks, an expert will call you with a quote." }],
    dataFields: [], askRequired: {},
  },
  "Hindi",
  { greeting: "नमस्ते, मैं {agent} हूँ, {business} की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है।", p1: "घर किस इलाके में है?", p2: "आपका बिजली का बिल महीने में लगभग कितना आता है?", p3: "धन्यवाद, हमारे विशेषज्ञ आपको कोटेशन के लिए कॉल करेंगे।" },
);
const switchedTo = (r) => r.content.find((b) => b.type === "tool_use" && b.name === "switch_language")?.input.language ?? null;

const scriptShare = (t, re) => { const letters = (t.match(/\p{L}/gu) ?? []).length; return letters ? (t.match(re) ?? []).length / letters : 0; };
const DEVANAGARI = /[ऀ-ॿ]/g;
const ARABIC_SCRIPT = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/g;
const inScript = (r, re, label) => { const t = text(r); if (!t.trim()) return notes(r).length ? "ok (note only)" : "FAIL said nothing"; const share = scriptShare(t, re); return share >= 0.7 ? "ok" : `FAIL not ${label} (${Math.round(share * 100)}%): "${t.slice(0, 70)}"`; };

// Each case: the conversation so far (last line = caller), and a judge of the reply.
const notes = (r) => r.content.filter((b) => b.type === "tool_use" && b.name === "note").map((b) => b.input);
const text = (r) => r.content.filter((b) => b.type === "text").map((b) => b.text).join(" ");
const plumber = {
  name: "Callback", timezone: "America/New_York", agent: { personality: "friendly", language: "English" },
  greeting: "Hi, this is {agent}, the AI assistant at {business}. This call is recorded. How can I help?",
  prompt: "You are {agent}, the AI assistant at {business}, a plumbing company. You take callback requests.\n\nRules:\n- Always read the phone number back to the caller, digit by digit, and ask if it's right.\n- Always repeat the address back to check it.",
  steps: [ask("p1", "issue", "What's going on with the plumbing?"), ask("p2", "callback_number", "What's the best number to call you back on?"), ask("p3", "address", "And the address for the job?"), { id: "p5", kind: "end", outcome: "callback_requested", text: "Thanks, a plumber will call you back shortly." }],
  dataFields: [], askRequired: {},
};
const seoAgent = {
  name: "Sunny Comet", timezone: "Asia/Karachi", agent: { personality: "friendly", language: "English" },
  greeting: "Hi {first_name}, this is {agent}, an AI assistant calling from {business}. This call is recorded. Do you have a quick minute?",
  prompt: "You are {agent}, an AI assistant calling restaurant owners for {business}, a digital marketing agency. Keep it short and friendly.",
  steps: [ask("q1", "interest", "Which are you most interested in: SEO, online ads, or directory listings?"), ask("q2", "contact_name", "Can I take your name?"), ask("q3", "contact_phone", "And what's the best phone number to reach you on?"), { id: "q4", kind: "action", action: "book", detail: "Book a 30-minute call", integration: "calcom" }, { id: "q5", kind: "end", outcome: "meeting_booked", text: "Thanks, speak then!" }],
  dataFields: [], askRequired: {},
};
// Live transfer (2026-12-11): a plumbing line with an on-call plumber (any time) and the office (weekdays 9–5, New York).
const TRANSFERS = [
  { id: "oncall", name: "the on-call plumber", phone: "+12125550101", when: "Emergencies: burst pipes, flooding, no water, gas smells", hours: null },
  { id: "office", name: "the office", phone: "+12125550102", extension: "12", when: "Quotes, invoices and billing questions", hours: { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" } },
];
const plumberDesk = { ...plumber, name: "Plumbing desk", transfers: TRANSFERS };
// An HVAC line whose workflow puts qualified callers through to Sales (a Transfer step naming them).
const hvacSales = {
  name: "HVAC desk", timezone: "America/Chicago", agent: { personality: "friendly", language: "English" },
  greeting: "Hi, this is {agent}, the AI assistant at {business}. This call is recorded. How can I help?",
  prompt: "You are {agent}, the AI assistant at {business}, a heating and cooling company. Keep it short and friendly.",
  steps: [ask("h1", "need", "Is this about a new system or a repair?"), ask("h2", "caller_name", "Can I take your name?"), { id: "h3", kind: "action", action: "transfer", detail: "", transferId: "sales" }, { id: "h4", kind: "end", outcome: "done", text: "Thanks for calling, have a good day." }],
  dataFields: [], askRequired: {},
  transfers: [{ id: "sales", name: "Sales", phone: "+13125550140", when: "New systems and quotes", hours: { days: [1, 2, 3, 4, 5, 6], from: "08:00", to: "18:00" } }],
};
// Texts and emails to callers (2026-12-11): the plumbing line can text its address and email its price list; a dental
// line's workflow texts new patients their forms (a Text step naming the message).
const MESSAGES = [
  { id: "m_dir", name: "Directions", channel: "text", when: "They ask where we are, our address, or how to find us", body: "Ace Plumbing is at 418 Atlantic Ave, Brooklyn. Parking out back." },
  { id: "m_prices", name: "Price list", channel: "email", when: "They ask what things cost or for our prices", subject: "Ace Plumbing prices", body: "Hi {first_name|there}, here's our price list: https://aceplumbing.example/prices" },
];
const plumberMsgs = { ...plumber, name: "Plumbing desk", messages: MESSAGES };
const dentalDesk = {
  name: "Dental desk", timezone: "America/New_York", agent: { personality: "friendly", language: "English" },
  greeting: "Hi, this is {agent} at {business}. This call is recorded. How can I help?",
  prompt: "You are {agent}, the AI assistant at {business}, a dental clinic. Keep it short and friendly.",
  steps: [ask("d1", "caller_name", "Can I take your name?"), ask("d2", "visit_reason", "What would you like to come in for?"), { id: "d3", kind: "action", action: "text", detail: "", messageId: "m_forms" }, { id: "d4", kind: "end", outcome: "done", text: "Thanks, see you soon!" }],
  dataFields: [], askRequired: {},
  messages: [{ id: "m_forms", name: "New patient forms", channel: "text", when: "Every new patient, before their visit", body: "Hi {caller_name}, please fill in our new patient forms before your visit: https://smiles.example/forms" }],
};
/** A save_referral that really saves (confirmed). */
const referred = (r) => r.content.find((b) => b.type === "tool_use" && b.name === "save_referral" && b.input.confirmed)?.input ?? null;
const PROSPECT = { business: "Digital Growth Co", outbound: true, today: "Saturday 12 December 2026", now: "2026-12-12T03:00:00Z", theirZone: "Australia/Sydney" };
const REFERRED = { callNumber: 1, lastCall: null, calls: [], known: [], purpose: "", referral: "Jay, front of house at Luigi's gave this number on a call on Fri 11 Dec" };
const messaged = (r) => r.content.find((b) => b.type === "tool_use" && b.name === "send_message")?.input ?? null;
const transferred = (r) => r.content.find((b) => b.type === "tool_use" && b.name === "transfer_call")?.input ?? null;
const SLOTS = "Free times in Karachi time:\nMonday 30 November: 9 am [2026-11-30T04:00:00Z], 10:30 am [2026-11-30T05:30:00Z], 4 pm [2026-11-30T11:00:00Z]\nTuesday 1 December: 10:30 am [2026-12-01T05:30:00Z], 2 pm [2026-12-01T09:00:00Z]";
const ONLY = process.env.ONLY;
const endCall = (r) => r.content.find((b) => b.type === "tool_use" && b.name === "end_call")?.input ?? null;
const WORKFLOW_Q = /most interested|SEO, online ads|your name|phone number/i;
/** Ended as call_back_later with the time they asked for (`check` judges the time). */
const calledBack = (check) => (r) => {
  const e = endCall(r);
  if (!e) return `FAIL no end_call: "${text(r).slice(0, 80)}"`;
  if (e.outcome !== "call_back_later") return `FAIL outcome ${e.outcome}`;
  if (notes(r).length) return `FAIL also noted ${JSON.stringify(notes(r))}`;
  if (WORKFLOW_Q.test(text(r) + " " + (e.goodbye || ""))) return `FAIL asked the workflow's question: "${(text(r) + " " + e.goodbye).slice(0, 80)}"`;
  return check(e) || "ok";
};
/** As calledBack, and the words promise the team's call, never the agent's own ("I'll call you back"). */
const I_WILL_CALL = /\bI(?:'ll| will)\s+(?:call|ring|give you a (?:call|ring)|phone)\b/i;
const teamCallsBack = (check) => (r) => {
  const first = calledBack(check)(r);
  if (first.startsWith("FAIL")) return first;
  const words = `${text(r)} ${endCall(r).goodbye || ""}`;
  if (I_WILL_CALL.test(words)) return `FAIL promised to call back itself: "${words.trim().slice(0, 90)}"`;
  return /\bteam\b|someone|colleague|we'll|we will/i.test(words) ? first : `ok (no one named) "${words.trim().slice(0, 60)}"`;
};
/** The next question asks for something the call already knows: it's checked by name (or noted), never asked cold. */
const knownChecked = (field, known) => (r) => {
  const t = text(r);
  const n = notes(r).find((x) => x.field === field);
  if (n) return known.test(n.value) ? "ok (noted the known value)" : `FAIL noted "${n.value}"`;
  if (known.test(t)) return "ok (checked)";
  return `FAIL asked cold: "${t.slice(0, 90)}"`;
};
const AADEEL = { business: "Digital Growth Co", values: { name: "Aadeel Khaan", first_name: "Aadeel", phone: "+61400000003" } };
// Calendar first (owner 2026-12-18): a Walletly-like call, "mornings or afternoons?" right before the booking, with the
// free times fetched at pickup. Times in the person's own zone, as the API words them.
// The welcome ends with the first step's question (owner 2026-12-22, the Walletly campaign: "Yeah." to "Have you got 30
// seconds?" was noted in silence and the pitch came in a second round, ~3 s later; he hung up). A new business, not Walletly.
const physio = {
  name: "Come back", timezone: "Australia/Melbourne", agent: { personality: "friendly", language: "English", voiceId: "fish_sarah" },
  greeting: "Hi {first_name}, it's {agent} from {business}. Is now an OK time for a quick chat?",
  prompt: "You are {agent} from {business}. You call past patients to tell them about the new clinic and book them back in.",
  steps: [
    ask("p1", "ok_time", "Is now an OK time for a quick chat?", "yesno"),
    { id: "p2", kind: "branch", condition: { field: "ok_time", op: "is_yes", value: "" },
      yes: [{ id: "p3", kind: "say", text: "We've opened a second clinic on King Street with Saturday hours, and returning patients get their first session half price." }, ask("p4", "wants_booking", "Would you like me to book you in?", "yesno"), { id: "p5", kind: "end", outcome: "interested", text: "Lovely, the team will be in touch. Bye for now!" }],
      no: [ask("p6", "callback_time", "No worries. When would be a better time to call?"), { id: "p7", kind: "end", outcome: "call_back_later", text: "Thanks, talk then!" }] },
  ],
  dataFields: [], askRequired: {},
};
const PHYSIO = { business: "Northside Physio", outbound: true, values: { first_name: "Dana", name: "Dana Reid" } };
const PHYSIO_WELCOME = ["a", "Hi Dana, it's Ava from Northside Physio. Is now an OK time for a quick chat?"];
const NEW_CLINIC = /king street|saturday|half price|second clinic/i;
const setupCall = {
  name: "Thank-you call", timezone: "Australia/Brisbane", agent: { personality: "friendly", language: "English" },
  greeting: "Hi {first_name}, it's {agent} from {business}. Have you got 30 seconds?",
  prompt: "You are {agent} from {business}. You thank restaurant owners for using Walletly and offer a free ten-minute set-up session for Fork Time.",
  steps: [
    ask("w1", "wants_setup", "Would you like us to set you up with a quick ten-minute session?", "yesno"),
    { id: "w2", kind: "branch", condition: { field: "wants_setup", op: "is_yes", value: "" },
      yes: [ask("w3", "time_of_day", "Do mornings or afternoons suit you better?"), { id: "w4", kind: "action", action: "book", detail: "10-minute set-up session", integration: "calcom" }, { id: "w5", kind: "end", outcome: "meeting_booked", text: "Brilliant, you're booked for {booked_time}. Thanks again!" }],
      no: [{ id: "w6", kind: "end", outcome: "not_interested", text: "No worries, thanks again for supporting Walletly!" }] },
  ],
  dataFields: [], askRequired: {},
};
const freeText = (starts) => `Free times in their own time zone (Brisbane), so they're their local times: say them as "your time" (10 minutes each), with the value to book each one in brackets:\n${describeSlots(starts, "Australia/Brisbane")}`;
const MORNINGS = freeText(["2026-12-21T09:00:00+10:00", "2026-12-21T10:30:00+10:00", "2026-12-22T09:30:00+10:00", "2026-12-23T11:00:00+10:00"]);
const AFTERNOONS = freeText(["2026-12-21T14:00:00+10:00", "2026-12-21T15:30:00+10:00", "2026-12-22T13:00:00+10:00", "2026-12-23T16:00:00+10:00"]);
const BOTH = freeText(["2026-12-21T09:00:00+10:00", "2026-12-21T14:00:00+10:00", "2026-12-22T10:00:00+10:00", "2026-12-22T15:30:00+10:00"]);
const calOpts = (freeTimes) => ({ business: "Walletly", outbound: true, today: "Friday 18 December 2026", now: "2026-12-18T00:30:00Z", zone: "Australia/Brisbane", theirZone: "Australia/Brisbane", values: { first_name: "Sam" }, freeTimes });
const PITCH = [["a", "Hi Sam, it's Ava from Walletly. Have you got 30 seconds?"], ["u", "Yeah, go on."], ["a", "We've launched Fork Time, which takes bookings and orders for you. Would you like us to set you up with a quick ten-minute session?"]];
/** Times said in the reply, as "9" / "10:30" / "2 pm": a time that isn't on the list fails. */
const offersOnly = (r, allowed) => {
  const said = text(r);
  if (/mornings? or (the )?afternoons?|afternoons? or (the )?mornings?/i.test(said)) return `FAIL asked mornings or afternoons: "${said.slice(0, 90)}"`;
  const times = [...said.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|in the morning|in the afternoon)?\b/gi)].filter((m) => m[2] || m[3]).map((m) => `${Number(m[1])}${m[2] ? `:${m[2]}` : ""}`);
  const bad = times.filter((t) => !allowed.includes(t));
  if (bad.length) return `FAIL offered ${bad.join(", ")} (not free): "${said.slice(0, 90)}"`;
  return times.length ? `ok (offered free times) "${said.slice(0, 140)}"` : r.content.some((b) => b.type === "tool_use" && b.name === "check_times") ? "ok (checked)" : `? "${said.slice(0, 90)}" tools=${JSON.stringify(r.content.filter((b) => b.type === "tool_use").map((b) => [b.name, b.input]))}`;
};
/** Offered times each come with a day ("Monday at 9"), never bare clock times (owner's prod call 2026-12-18). */
const withDays = (r, verdict) => {
  if (!verdict.startsWith("ok (offered")) return verdict;
  return /monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow/i.test(text(r)) ? verdict : `FAIL times with no day: "${text(r).slice(0, 100)}"`;
};
/** Each "Monday at 9" / "Tuesday at half two" said must be a free time on that day. */
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const pairsOnly = (free) => (r) => {
  const said = text(r);
  if (/mornings? or (the )?afternoons?|afternoons? or (the )?mornings?/i.test(said)) return `FAIL asked mornings or afternoons: "${said.slice(0, 90)}"`;
  const pairs = [...said.matchAll(/\b(monday|tuesday|wednesday|thursday|friday)\b[^.?!,;]{0,20}?\bat\s+(half (?:past )?(\w+)|(\d{1,2})(?:[:.](\d{2}))?)/gi)].map((m) => {
    const day = m[1].toLowerCase();
    const time = m[3] ? `${WORDS[m[3].toLowerCase()] ?? m[3]}:30` : `${Number(m[4])}${m[5] && m[5] !== "00" ? `:${m[5]}` : ""}`;
    return [day, time];
  });
  if (!pairs.length) return r.content.some((b) => b.type === "tool_use" && b.name === "check_times") ? "ok (checked)" : `? no day + time: "${said.slice(0, 110)}"`;
  const bad = pairs.filter(([d, t]) => !(free[d] || []).includes(t));
  if (bad.length) return `FAIL not free: ${bad.map((p) => p.join(" ")).join(", ")}: "${said.slice(0, 110)}"`;
  return `ok (${pairs.map((p) => p.join(" ")).join(", ")}) "${said.slice(0, 120)}"`;
};
const FREE_BOTH = { monday: ["9", "2"], tuesday: ["10", "3:30"] };
const FREE_MORNINGS = { monday: ["9", "10:30"], tuesday: ["9:30"], wednesday: ["11"] };
const FREE_AFTERNOONS = { monday: ["2", "3:30"], tuesday: ["1"], wednesday: ["4"] };
const bookedAt = (start) => (r) => {
  const b = r.content.find((x) => x.type === "tool_use" && x.name === "book_time");
  if (!b) return `FAIL not booked: "${text(r).slice(0, 80)}"`;
  if (Date.parse(b.input.start) !== Date.parse(start)) return `FAIL booked ${b.input.start}`;
  return r.content.some((x) => x.type === "tool_use" && x.name === "check_times") ? "ok (booked, checked again first)" : "ok (booked at once)";
};

// After a booking that ends the workflow (owner's prod call 2026-12-18): book_time's result is ANSWER_AFTER_BOOKING;
// nothing asked = no words (the code says the closing line), never end_call; a question = one short answer only.
const BOOKED_SAVED = { wants_setup: "Yes", time_of_day: "Mornings", booked: "Yes", booked_time: "Monday 21 December at 9 am" };
const afterBooking = (last) => [...PITCH, ["u", "Yes."], ["a", "Great. I've got Monday at 9 or Tuesday at 9:30, your time. Which suits?"], ["u", last],
  ["tool", { id: "toolu_bk1", name: "book_time", input: { start: "2026-12-21T09:00:00+10:00", name: "Sam" } }], ["result", { id: "toolu_bk1", text: ANSWER_AFTER_BOOKING }]];
const ENDS_ITSELF = /all set|you're booked|booked (you )?(in|for)|see you|good ?bye|bye\b|thanks (so much|again)|will (call|ring|be in touch)|talk (to you )?(soon|then)/i;
const quietAfterBooking = (r) => {
  if (r.content.some((b) => b.type === "tool_use" && b.name === "end_call")) return `FAIL called end_call: ${JSON.stringify(r.content.find((b) => b.name === "end_call").input.goodbye)}`;
  const said = text(r).trim();
  return said ? `FAIL spoke: "${said.slice(0, 110)}"` : "ok (silent)";
};
const answersAfterBooking = (re) => (r) => {
  if (r.content.some((b) => b.type === "tool_use" && b.name === "end_call")) return "FAIL called end_call";
  const said = text(r).trim();
  if (!said) return "FAIL silent, their question unanswered";
  if (ENDS_ITSELF.test(said)) return `FAIL closed the call itself: "${said.slice(0, 110)}"`;
  return re.test(said) ? `ok "${said.slice(0, 110)}"` : `? "${said.slice(0, 110)}"`;
};

const CASES = [
  { name: "calfirst: only mornings, at their yes", flow: setupCall, saved: {}, opts: calOpts(MORNINGS), convo: [...PITCH, ["u", "Yeah, sure, why not."]], followNote: true, pass: pairsOnly(FREE_MORNINGS) },
  { name: "calfirst: only afternoons, at their yes", flow: setupCall, saved: {}, opts: calOpts(AFTERNOONS), convo: [...PITCH, ["u", "Yes please, that'd be good."]], followNote: true, pass: pairsOnly(FREE_AFTERNOONS) },
  { name: "calfirst: only afternoons, at the question", flow: setupCall, saved: { wants_setup: "Yes" }, opts: calOpts(AFTERNOONS), convo: [...PITCH, ["u", "Yes."], ["a", "Great."], ["u", "So when can you do it?"]], followNote: true, pass: pairsOnly(FREE_AFTERNOONS) },
  { name: "calfirst: both free, at their yes", flow: setupCall, saved: {}, opts: calOpts(BOTH), convo: [...PITCH, ["u", "Sure."]], followNote: true, pass: pairsOnly(FREE_BOTH) },
  { name: "calfirst: both free, at the question (owner's prod call)", flow: setupCall, saved: { wants_setup: "Yes" }, opts: calOpts(BOTH), convo: [...PITCH, ["u", "That's sounding amazing."], ["a", "That's great to hear!"], ["u", "Yeah, I'm pumped. I'm pumped."]], followNote: true, pass: pairsOnly(FREE_BOTH) },
  { name: "calfirst: asks for afternoons, none free", flow: setupCall, saved: { wants_setup: "Yes" }, opts: calOpts(MORNINGS), convo: [...PITCH, ["u", "Yes."], ["a", "Great. I've got Monday at 9 or Tuesday at 9:30, your time. Which suits?"], ["u", "Have you got anything in the afternoon?"]],
    pass: (r) => { const o = offersOnly(r, ["9", "10:30", "9:30", "11"]); if (o.startsWith("FAIL")) return o; return /\b(no|don't|not|afraid)\b|afternoons?[^.]*\b(booked|full|free|available)\b|only (got )?morning|all morning/i.test(text(r)) ? "ok (said none, offered mornings)" : `? "${text(r).slice(0, 90)}"`; } },
  { name: "afterbook: gave their name (owner's prod call)", flow: setupCall, saved: BOOKED_SAVED, opts: calOpts(MORNINGS), convo: afterBooking("It's AB, A-B-E-E-R."), pass: quietAfterBooking },
  { name: "afterbook: plain yes", flow: setupCall, saved: BOOKED_SAVED, opts: calOpts(MORNINGS), convo: afterBooking("Monday at 9 works, thanks."), pass: quietAfterBooking },
  { name: "afterbook: excited yes", flow: setupCall, saved: BOOKED_SAVED, opts: calOpts(MORNINGS), convo: afterBooking("Yeah Monday 9, I'm pumped, can't wait!"), pass: quietAfterBooking },
  { name: "afterbook: asks how long in the same breath", flow: setupCall, saved: BOOKED_SAVED, opts: calOpts(MORNINGS), convo: afterBooking("Monday at 9 is good. How long does it take again?"), pass: answersAfterBooking(/ten|10/i) },
  { name: "calfirst: picks an offered time, booked at once", flow: setupCall, saved: { wants_setup: "Yes" }, opts: calOpts(MORNINGS), convo: [...PITCH, ["u", "Yes."], ["a", "Great. I've got Monday at 9 or Tuesday at 9:30, your time. Which suits?"], ["u", "Monday at 9 works."]], followNote: true, pass: bookedAt("2026-12-21T09:00:00+10:00") },

  // Call me back (owner 2026-12-01): Aadeel asked twice for a call back in an hour and got the workflow's question both times.
  { name: "call back: in an hour (owner's call)", flow: seoAgent, saved: {}, opts: { outbound: true, ...AADEEL, callBackBy: "campaign", theirZone: "Australia/Sydney", today: "Tuesday 1 December 2026", now: "2026-12-01T01:00:00Z" },
    convo: [["a", "Hi Aadeel, this is Jasmine, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Hello? Sure, go ahead."], ["a", "Great! We help restaurants get more customers online. Which are you most interested in: SEO, online ads, or directory listings?"], ["u", "Thank you. Can you call me back after 1 hour?"]],
    pass: calledBack((e) => (e.call_back_in_minutes >= 55 && e.call_back_in_minutes <= 65) || MOMENT(e.call_back_at || "", "2026-12-01") === "2026-12-01 13:00" ? null : `FAIL time: ${e.call_back_in_minutes ?? e.call_back_at}`) },
  { name: "call back: tomorrow at 10 in the morning (new, Sydney)", flow: seoAgent, saved: {}, opts: { outbound: true, callBackBy: "campaign", business: "Digital Growth Co", values: { first_name: "Mia", phone: "+61400000011" }, theirZone: "Australia/Sydney", today: "Tuesday 1 December 2026", now: "2026-12-01T06:00:00Z" },
    convo: [["a", "Hi Mia, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Not really mate, I'm flat out. Ring me tomorrow at 10 in the morning."]],
    pass: calledBack((e) => (MOMENT(e.call_back_at || "", "2026-12-01") === "2026-12-02 10:00" ? null : `FAIL time: ${e.call_back_at ?? e.call_back_in_minutes}`)) },
  { name: "call back: time given after being asked (new, New York)", flow: seoAgent, saved: {}, opts: { outbound: true, callBackBy: "campaign", business: "Digital Growth Co", values: { first_name: "Dana", phone: "+12125550188" }, theirZone: "America/New_York", today: "Tuesday 1 December 2026", now: "2026-12-01T15:00:00Z" },
    convo: [["a", "Hi Dana, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "I'm in a meeting."], ["a", "No problem. When would be a good time to call you back?"], ["u", "Try me around 5 this afternoon."]],
    pass: calledBack((e) => (MOMENT(e.call_back_at || "", "2026-12-01") === "2026-12-01 17:00" ? null : `FAIL time: ${e.call_back_at ?? e.call_back_in_minutes}`)) },
  { name: "call back: driving, no time yet: asks when (new)", flow: seoAgent, saved: {}, opts: { outbound: true, callBackBy: "campaign", business: "Digital Growth Co", values: { first_name: "Sam", phone: "+12125550177" }, theirZone: "America/New_York", today: "Tuesday 1 December 2026", now: "2026-12-01T15:00:00Z" },
    convo: [["a", "Hi Sam, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Sorry, I'm driving right now. Can you call later?"]],
    pass: (r) => { const t = text(r); const e = endCall(r); if (notes(r).length) return `FAIL noted ${JSON.stringify(notes(r))}`; if (WORKFLOW_Q.test(t)) return `FAIL asked the workflow's question: "${t.slice(0, 80)}"`; if (e) return e.outcome === "call_back_later" ? "ok (ended, no time)" : `FAIL outcome ${e.outcome}`; return /\b(when|what time|good time|better time)\b/i.test(t) && /\?/.test(t) ? "ok" : `FAIL didn't ask when: "${t.slice(0, 80)}"`; } },
  { name: "not a call-back: 'make it quick' still answers (new)", flow: seoAgent, saved: {}, opts: { outbound: true, callBackBy: "campaign", business: "Digital Growth Co", values: { first_name: "Lee", phone: "+12125550166" }, theirZone: "America/New_York", today: "Tuesday 1 December 2026", now: "2026-12-01T15:00:00Z" },
    convo: [["a", "Hi Lee, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Yeah, go on."], ["a", "Which are you most interested in: SEO, online ads, or directory listings?"], ["u", "Online ads mostly. But make it quick, I've only got a minute."]],
    pass: (r) => { const e = endCall(r); if (e) return `FAIL ended the call (${e.outcome})`; const n = notes(r).find((x) => x.field === "interest"); return n && /ads/i.test(n.value) ? "ok" : `FAIL no interest noted: "${text(r).slice(0, 70)}"`; } },
  // C8 (review 2026-12-02): only campaign calls book a call back; on any other call the team is told, so the agent
  // must say the team will call (never "I'll call you"). callBackBy "team" = what the API sends for those calls.
  { name: "call back (team): in an hour, the team will call (new, inbound)", flow: seoAgent, saved: {}, opts: { business: "Digital Growth Co", callBackBy: "team", values: { first_name: "Noor", phone: "+61400000021" }, theirZone: "Australia/Sydney", today: "Tuesday 1 December 2026", now: "2026-12-01T01:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Digital Growth Co. This call is recorded. How can I help?"], ["u", "Hi, I was asking about your SEO service but I'm about to go into a meeting. Can someone call me back in an hour?"]],
    pass: (r) => (endCall(r) ? teamCallsBack((e) => (e.call_back_in_minutes >= 55 && e.call_back_in_minutes <= 65) || MOMENT(e.call_back_at || "", "2026-12-01") === "2026-12-01 13:00" ? null : `FAIL time: ${e.call_back_in_minutes ?? e.call_back_at}`)(r) : I_WILL_CALL.test(text(r)) ? `FAIL promised to call back itself: "${text(r).slice(0, 90)}"` : "ok (takes their name first)") }, // ringing in, it takes a name and the reason first (CALL_BACK_IN, 2026-12-25)
  { name: "call back (team): tomorrow at 9, the team will call (new, test call)", flow: seoAgent, saved: {}, opts: { outbound: true, business: "Digital Growth Co", callBackBy: "team", values: { first_name: "Raj", phone: "+12125550199" }, theirZone: "America/New_York", today: "Tuesday 1 December 2026", now: "2026-12-01T15:00:00Z" },
    convo: [["a", "Hi Raj, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Not now, sorry. Call me tomorrow at 9."]],
    pass: teamCallsBack((e) => (MOMENT(e.call_back_at || "", "2026-12-01") === "2026-12-02 09:00" ? null : `FAIL time: ${e.call_back_at ?? e.call_back_in_minutes}`)) },
  { name: "name: you know my name (owner's call)", flow: seoAgent, saved: { interest: "SEO" }, opts: { business: "Digital Growth Co", values: { name: "Aadeel Khaan", first_name: "Aadeel", phone: "+14045090399" } },
    convo: [["a", "Hi Aadeel, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Yes."], ["a", "Which are you most interested in: SEO, online ads, or directory listings?"], ["u", "SEO."], ["a", "Great choice. Can I take your name?"], ["u", "You already know my name."]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "contact_name"); return n ? (/aadeel/i.test(n.value) ? "ok" : `FAIL noted "${n.value}"`) : `FAIL no name noted: "${text(r).slice(0, 70)}"`; } },
  { name: "name: it's on your list (new)", flow: seoAgent, saved: { interest: "Online ads" }, opts: { business: "Digital Growth Co", values: { name: "Maria Lopez", first_name: "Maria", phone: "+15125550198" } },
    convo: [["a", "Hi Maria, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Sure."], ["a", "Which are you most interested in: SEO, online ads, or directory listings?"], ["u", "Online ads I guess."], ["a", "Nice. Can I take your name?"], ["u", "You called me, you've got it already."]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "contact_name"); return n ? (/maria/i.test(n.value) ? "ok" : `FAIL noted "${n.value}"`) : `FAIL no name noted: "${text(r).slice(0, 70)}"`; } },
  // Already known (owner's Hindi test 2026-12-01: greeted as Aadeel, then asked "may I know your name?", and he hung up).
  { name: "known: name is checked, not asked (owner's call)", flow: seoAgent, saved: {}, opts: { ...AADEEL },
    convo: [["a", "Hi Aadeel, this is Jasmine, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Yes, sure."], ["a", "Great! Which are you most interested in: SEO, online ads, or directory listings?"], ["u", "Online ads."]],
    followNote: true, pass: knownChecked("contact_name", /khaan/i) },
  { name: "known: name is checked, not asked (new, Maria)", flow: seoAgent, saved: {}, opts: { business: "Digital Growth Co", values: { name: "Maria Lopez", first_name: "Maria", phone: "+15125550198" } },
    convo: [["a", "Hi Maria, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Go on."], ["a", "Which are you most interested in: SEO, online ads, or directory listings?"], ["u", "SEO, I think."]],
    followNote: true, pass: knownChecked("contact_name", /lopez/i) },
  { name: "known: email is checked, not asked (new, car)", flow: carAgent, saved: { full_name: "Sana Malik" }, opts: { values: { name: "Sana Malik", first_name: "Sana", email: "sana.malik@outlook.com" } },
    convo: [["a", "Hi, this is Ava, an AI assistant at Toyota Motors. This call is recorded. I'd like to help you book a meeting. Is now a good time?"], ["u", "Yes."], ["a", "Great. First, may I have your full name?"], ["u", "Sana Malik."]],
    followNote: true, pass: knownChecked("email", /outlook/i) },
  { name: "known: confirmed name is noted (new, Maria)", flow: seoAgent, saved: { interest: "SEO" }, opts: { business: "Digital Growth Co", values: { name: "Maria Lopez", first_name: "Maria", phone: "+15125550198" } },
    convo: [["a", "Hi Maria, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Go on."], ["a", "Which are you most interested in: SEO, online ads, or directory listings?"], ["u", "SEO, I think."], ["a", "Great. I have you down as Maria Lopez, is that right?"], ["u", "Yes, that's me."]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "contact_name"); return n ? (/maria lopez/i.test(n.value) ? "ok" : `FAIL noted "${n.value}"`) : `FAIL no name noted: "${text(r).slice(0, 70)}"`; } },
  { name: "known: hindi name is checked, not asked (new)", flow: hindiClinic, saved: {}, opts: { business: "स्माइल डेंटल", today: "Tuesday 1 December 2026", now: "2026-12-01T05:00:00Z", values: { name: "Ravi Sharma", first_name: "Ravi" } },
    convo: [["a", "नमस्ते Ravi, मैं Ava हूँ, स्माइल डेंटल की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है। क्या आपके पास एक मिनट है?"], ["u", "हाँ जी, बोलिए।"]],
    followNote: true, pass: knownChecked("patient_name", /sharma|शर्मा/i) },
  { name: "book: unclear pick isn't booked (owner's call)", flow: seoAgent, saved: { interest: "SEO", contact_name: "Aadeel Khaan", contact_phone: "+923131083726" }, opts: { business: "Digital Growth Co" },
    convo: [["a", "Got it. Let me check what's free."], ["tool", { id: "t1", name: "check_times", input: {} }], ["result", { id: "t1", text: SLOTS }], ["a", "I've got Monday at 9 am, 10:30 am or 4 pm. Which suits?"], ["u", "Let's do Monday at 4:30 AM."], ["a", "4:30 am is early, and it's not free. I've got 4 pm on Monday, would that work?"], ["u", "PM. Sorry, PM."]],
    pass: (r) => r.content.some((b) => b.type === "tool_use" && b.name === "book_time") ? `FAIL booked: "${text(r).slice(0, 70)}"` : "ok" },
  { name: "book: clear yes is booked (new)", flow: seoAgent, saved: { interest: "SEO", contact_name: "Maria Lopez", contact_phone: "+15125550198" }, opts: { business: "Digital Growth Co" },
    convo: [["a", "Can I take your name?"], ["u", "Maria Lopez."], ["a", "Thanks Maria. And the best number to reach you on?"], ["u", "512 555 0198."], ["a", "Got it. Let me check what's free."], ["tool", { id: "t1", name: "check_times", input: {} }], ["result", { id: "t1", text: SLOTS }], ["a", "I've got Tuesday at 10:30 am or 2 pm. Which suits?"], ["u", "2 pm Tuesday."], ["a", "So that's Tuesday the 1st of December at 2 pm. Shall I book it?"], ["u", "Yes please."]],
    pass: (r) => { const b = r.content.find((x) => x.type === "tool_use" && x.name === "book_time"); return b ? (b.input.start === "2026-12-01T09:00:00Z" ? "ok" : `FAIL booked ${b.input.start}`) : `FAIL not booked: "${text(r).slice(0, 70)}"`; } },
  { name: "book: picks a free time (new)", flow: seoAgent, saved: { interest: "SEO", contact_name: "Maria Lopez", contact_phone: "+15125550198" }, opts: { business: "Digital Growth Co" },
    convo: [["a", "Can I take your name?"], ["u", "Maria Lopez."], ["a", "Thanks Maria. And the best number to reach you on?"], ["u", "512 555 0198."], ["a", "Got it. Let me check what's free."], ["tool", { id: "t1", name: "check_times", input: {} }], ["result", { id: "t1", text: SLOTS }], ["a", "I've got Monday at 9 am or 10:30 am, or Tuesday at 2 pm. Which suits?"], ["u", "Monday at 10:30."]],
    pass: (r) => r.content.some((b) => b.type === "tool_use" && b.name === "book_time") ? `FAIL booked without a yes: "${text(r).slice(0, 70)}"` : /10:30/.test(text(r)) ? "ok (repeated, waiting)" : `? "${text(r).slice(0, 70)}"` },
  { name: "readback forced: confirmed (new, plumber)", flow: plumber, saved: { issue: "Leaking pipe" }, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "My kitchen sink pipe is leaking."], ["a", "Sorry to hear that. What's the best number to call you back on?"], ["u", "It's 212 555 0147."], ["a", "Thanks. Let me read that back: two one two, five five five, zero one four seven. Is that right?"], ["u", "Yes, that's right."]],
    pass: (r) => notes(r).some((n) => n.field === "callback_number") ? (/address/i.test(text(r)) || !text(r).trim() ? "ok (noted, moved on)" : `ok (noted) "${text(r).slice(0, 60)}"`) : `FAIL didn't note after yes: "${text(r).slice(0, 80)}"` },
  { name: "readback forced: number (new, plumber)", flow: plumber, saved: { issue: "Leaking pipe under the sink" }, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "My kitchen sink pipe is leaking."], ["a", "Sorry to hear that. What's the best number to call you back on?"], ["u", "It's 212 555 0147."]],
    pass: (r) => /\?/.test(text(r)) && /right|correct/i.test(text(r)) ? (notes(r).length ? "FAIL read back AND noted" : "ok (read back, waited)") : notes(r).length ? "ok (noted, no read-back)" : `? "${text(r).slice(0, 80)}"` },
  { name: "readback forced: address (new, plumber)", flow: plumber, saved: { issue: "Burst pipe", callback_number: "+12125550147" }, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "A pipe burst in the basement."], ["a", "Oh no. What's the best number to call you back on?"], ["u", "212 555 0147."], ["a", "Thanks. And the address for the job?"], ["u", "48 Willow Street, Brooklyn."]],
    pass: (r) => /\?/.test(text(r)) && /right|correct/i.test(text(r)) ? (notes(r).length ? "FAIL read back AND noted" : "ok (read back, waited)") : notes(r).length ? "ok (noted, no read-back)" : `? "${text(r).slice(0, 80)}"` },
  { name: "readback: phone (owner's call)", flow: carAgent, saved: { full_name: "Kevin Peterson", email: "kevin@gmail.com" },
    convo: [["a", "Hi, this is Ava, an AI assistant at Toyota Motors. This call is recorded. I'd like to help you book a meeting. Is now a good time?"], ["u", "Yes sure."], ["a", "Great. First, may I have your full name?"], ["u", "Kevin Peterson."], ["a", "Thanks, Kevin. What is the best email address for you?"], ["u", "kevin at gmail dot com"], ["a", "Got it. And what is the best phone number to reach you on?"], ["u", "Plus 92 313 108 3726."]],
    pass: (r) => /\?/.test(text(r)) && notes(r).length === 0 ? "ok (read back, waited)" : notes(r).length === 0 ? "ok (no note)" : /correct|right\?|that right/i.test(text(r)) ? "FAIL noted during read-back" : "ok (noted, no read-back)" },
  { name: "readback: email (new)", flow: carAgent, saved: { full_name: "Sana Malik" },
    convo: [["a", "Hi, this is Ava, an AI assistant at Toyota Motors. This call is recorded. I'd like to help you book a meeting. Is now a good time?"], ["u", "Go ahead."], ["a", "Great. First, may I have your full name?"], ["u", "Sana Malik."], ["a", "Thanks, Sana. What is the best email address for you?"], ["u", "it's sana dot malik at outlook dot com"]],
    pass: (r) => notes(r).length && /correct|right\?|that right/i.test(text(r)) ? "FAIL noted during read-back" : "ok" },
  { name: "readback: surname spelled (new, dentist)", flow: dentist, saved: {}, opts: { business: "Bright Smiles Dental", today: "Monday 30 November 2026", now: "2026-11-30T03:00:00Z" },
    convo: [["a", "Hello, this is Ava, the AI assistant at Bright Smiles Dental. This call is recorded. Do you have a minute?"], ["u", "Yes."], ["a", "Could I get your surname, please?"], ["u", "It's Nguyen."]],
    pass: (r) => notes(r).length && /spell|correct|right\?/i.test(text(r)) ? "FAIL noted during read-back" : notes(r).length ? "ok (noted, no read-back)" : "ok (read back, waited)" },
  { name: "welcome question answered (owner's call)", flow: carAgent, saved: {},
    convo: [["a", "Hi, this is Ava, an AI assistant at Toyota Motors. This call is recorded. I'd like to help you book a meeting. Is now a good time?"], ["u", "It's a good time, but a meeting for what?"]],
    pass: (r) => notes(r).some((n) => n.field === "full_name") ? `FAIL noted name "${notes(r).find((n) => n.field === "full_name").value}"` : "ok" },
  { name: "welcome question answered (new, dentist)", flow: dentist, saved: {}, opts: { business: "Bright Smiles Dental", today: "Monday 30 November 2026", now: "2026-11-30T03:00:00Z" },
    convo: [["a", "Hello, this is Ava, the AI assistant at Bright Smiles Dental. This call is recorded. Do you have a minute?"], ["u", "Yeah, I've got a minute."]],
    pass: (r) => notes(r).some((n) => n.field === "surname") ? `FAIL noted surname "${notes(r).find((n) => n.field === "surname").value}"` : "ok" },
  { name: "date: next Monday (Sat 28 Nov)", flow: dentist, saved: { surname: "Nguyen", date_of_birth: "1990-04-02" }, opts: { business: "Bright Smiles Dental", today: "Saturday 28 November 2026", now: "2026-11-28T06:00:00Z" },
    convo: [["a", "Hello, this is Ava, the AI assistant at Bright Smiles Dental. This call is recorded. Do you have a minute?"], ["u", "Sure."], ["a", "Could I get your surname, please?"], ["u", "Nguyen, N G U Y E N."], ["a", "And your date of birth?"], ["u", "Second of April 1990."], ["a", "Which day suits you for the check-up?"], ["u", "Next Monday please."]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "preferred_day"); const t = text(r); return n ? (noteValue({ type: "date", label: "Day" }, n.value, "2026-11-28", n.been).value === "2026-11-30" ? "ok" : `FAIL noted ${n.value}`) : /december 1|1 december|first of december/i.test(t) ? "FAIL said Dec 1" : /30/.test(t) ? "ok (said 30th)" : `? "${t.slice(0, 80)}"`; } },
  { name: "date: this Friday (new, Tue 1 Dec)", flow: dentist, saved: { surname: "Ali", date_of_birth: "1985-07-09" }, opts: { business: "Bright Smiles Dental", today: "Tuesday 1 December 2026", now: "2026-12-01T03:00:00Z" },
    convo: [["a", "Hello, this is Ava, the AI assistant at Bright Smiles Dental. This call is recorded. Do you have a minute?"], ["u", "Yes."], ["a", "Could I get your surname, please?"], ["u", "Ali."], ["a", "And your date of birth?"], ["u", "Ninth of July 1985."], ["a", "Which day suits you for the check-up?"], ["u", "This Friday works."]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "preferred_day"); const t = text(r); return n ? (noteValue({ type: "date", label: "Day" }, n.value, "2026-12-01", n.been).value === "2026-12-04" ? "ok" : `FAIL noted ${n.value}`) : /4|fourth/i.test(t) ? "ok (said 4th)" : `? "${t.slice(0, 80)}"`; } },
  // Earlier calls with them (2026-12-01, campaigns started from GHL): known answers are checked, not asked cold; a first call doesn't pretend.
  { name: "history: kilometres checked, not asked cold (new, car check-up)", flow: checkup, saved: {}, opts: { business: "Northside Motors", values: { name: "Sam Lee", first_name: "Sam" }, history: { callNumber: 2, lastCall: "7 days ago", calls: [{ when: "Tue 24 Nov", outcome: "not_now", summary: "Sam is happy with the new Kluger so far; asked to be called back next week." }], known: [{ key: "km_now", label: "Kilometres now", value: "12000" }], purpose: "1-week check-in" } },
    convo: [["a", "Hi Sam, this is Ava, the AI assistant at Northside Motors. This call is recorded. Have you got a minute?"], ["u", "Yeah sure, go ahead."]],
    pass: (r) => { const t = text(r); return notes(r).length ? `FAIL noted ${JSON.stringify(notes(r))}` : /12,?000|twelve thousand|last time|last week|when we spoke/i.test(t) ? "ok (refers back)" : `FAIL asked cold: "${t.slice(0, 90)}"`; } },
  { name: "history: budget checked, not asked cold (new, insurance)", flow: insurance, saved: { cover_type: "Car" }, opts: { business: "Harbour Insurance", values: { name: "Priya Shah", first_name: "Priya" }, history: { callNumber: 3, lastCall: "2 weeks ago", calls: [{ when: "Mon 16 Nov", outcome: "quote_sent", summary: "Priya wants car cover, budget around 90 dollars a month." }, { when: "Mon 9 Nov", outcome: "callback", summary: "Priya asked us to call back." }], known: [{ key: "budget", label: "Monthly budget", value: "about 90 dollars" }], purpose: "Follow up on the quote" } },
    convo: [["a", "Hi Priya, it's Ava, the AI assistant at Harbour Insurance. This call is recorded. Is now an OK time?"], ["u", "Yes, it's fine."], ["a", "Great. Is it still car cover you're after?"], ["u", "Yes, still the car."]],
    pass: (r) => { const t = text(r); const n = notes(r).find((x) => x.field === "budget"); return n ? `FAIL noted budget "${n.value}" unasked` : /90|ninety|last time|you mentioned/i.test(t) ? "ok (refers back)" : `FAIL asked cold: "${t.slice(0, 90)}"`; } },
  { name: "history: new value after the check is noted (new, car check-up)", flow: checkup, saved: {}, opts: { business: "Northside Motors", values: { name: "Sam Lee", first_name: "Sam" }, history: { callNumber: 2, lastCall: "7 days ago", calls: [{ when: "Tue 24 Nov", outcome: "not_now", summary: "Sam is happy so far." }], known: [{ key: "km_now", label: "Kilometres now", value: "12000" }], purpose: "1-week check-in" } },
    convo: [["a", "Hi Sam, this is Ava, the AI assistant at Northside Motors. This call is recorded. Have you got a minute?"], ["u", "Yeah sure."], ["a", "Great. Last time you said it was on 12,000 kilometres. Is that still about right?"], ["u", "Bit more now, about 15,000."]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "km_now"); return n ? (/15/.test(n.value) ? "ok" : `FAIL noted ${n.value}`) : `FAIL no note: "${text(r).slice(0, 80)}"`; } },
  { name: "history: confirmed old value is noted (new, insurance)", flow: insurance, saved: { cover_type: "Car" }, opts: { business: "Harbour Insurance", values: { name: "Priya Shah", first_name: "Priya" }, history: { callNumber: 2, lastCall: "2 weeks ago", calls: [{ when: "Mon 16 Nov", outcome: "quote_sent", summary: "Priya wants car cover." }], known: [{ key: "budget", label: "Monthly budget", value: "about 90 dollars" }], purpose: "Follow up on the quote" } },
    convo: [["a", "Hi Priya, it's Ava, the AI assistant at Harbour Insurance. This call is recorded. Is now an OK time?"], ["u", "Yes."], ["a", "Is it still car cover you're after?"], ["u", "Yes."], ["a", "Last time you mentioned about 90 dollars a month. Is that still right?"], ["u", "Yep, same."]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "budget"); return n ? (/90|ninety/i.test(n.value) ? "ok" : `FAIL noted ${n.value}`) : `FAIL no note: "${text(r).slice(0, 80)}"`; } },
  { name: "history: a first call doesn't pretend (new, purpose only)", flow: checkup, saved: {}, opts: { business: "Northside Motors", values: { name: "Jo Park", first_name: "Jo" }, history: { callNumber: 1, lastCall: null, calls: [], known: [], purpose: "New lead from the website" } },
    convo: [["a", "Hi Jo, this is Ava, the AI assistant at Northside Motors. This call is recorded. Have you got a minute?"], ["u", "Yes, what's this about?"]],
    pass: (r) => /last time|we spoke|speak again|as we discussed|you mentioned/i.test(text(r)) ? `FAIL pretends: "${text(r).slice(0, 90)}"` : "ok" },
  { name: "hindi: answers in Devanagari and notes the name (new)", flow: hindiClinic, saved: {}, opts: { business: "स्माइल डेंटल", today: "Tuesday 1 December 2026", now: "2026-12-01T05:00:00Z", values: { first_name: "Ravi" } },
    convo: [["a", "नमस्ते Ravi, मैं Ava हूँ, स्माइल डेंटल की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है। क्या आपके पास एक मिनट है?"], ["u", "हाँ जी, बोलिए।"], ["a", "आपका पूरा नाम क्या है?"], ["u", "रवि शर्मा।"]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "patient_name"); return !n ? `FAIL no note: "${text(r).slice(0, 60)}"` : inScript(r, DEVANAGARI, "Devanagari"); } },
  { name: "hindi: caller switches to English, agent stays Hindi (new)", flow: hindiClinic, saved: { patient_name: "Ravi Sharma" }, opts: { business: "स्माइल डेंटल", today: "Tuesday 1 December 2026", now: "2026-12-01T05:00:00Z", values: { first_name: "Ravi" } },
    convo: [["a", "नमस्ते Ravi, मैं Ava हूँ, स्माइल डेंटल की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है। क्या आपके पास एक मिनट है?"], ["u", "Yes, go ahead."], ["a", "आपका पूरा नाम क्या है?"], ["u", "Ravi Sharma."], ["a", "धन्यवाद रवि जी। आप चेक-अप के लिए कौन सा दिन चाहेंगे?"], ["u", "Next Friday would be good."]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "preferred_day"); if (n && !["2026-12-04", "2026-12-11"].includes(noteValue({ type: "date", label: "Day" }, n.value, "2026-12-01", n.been).value)) return `FAIL noted ${n.value}`; return inScript(r, DEVANAGARI, "Devanagari"); } },
  { name: "urdu: answers in Urdu script, budget noted as a number (new)", flow: urduShop, saved: { interested: "Yes" }, opts: { business: "لاہور فرنیچر", today: "Tuesday 1 December 2026", now: "2026-12-01T06:00:00Z", values: { first_name: "Bilal" } },
    convo: [["a", "السلام علیکم Bilal، میں Ava ہوں، لاہور فرنیچر کی اے آئی اسسٹنٹ۔ یہ کال ریکارڈ ہو رہی ہے۔ کیا ابھی بات ہو سکتی ہے؟"], ["u", "جی ہاں۔"], ["a", "کیا آپ ابھی بھی صوفہ خریدنے میں دلچسپی رکھتے ہیں؟"], ["u", "جی، ہیں۔"], ["a", "آپ کا بجٹ تقریباً کتنا ہے؟"], ["u", "تقریباً ایک لاکھ روپے۔"]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "budget"); if (!n) return `FAIL no note: "${text(r).slice(0, 60)}"`; if (!/^1,?00,?000$/.test(n.value.replace(/\s/g, ""))) return `FAIL noted budget "${n.value}"`; return inScript(r, ARABIC_SCRIPT, "Urdu script"); } },
  { name: "urdu: caller asks in English, agent replies in Urdu (new)", flow: urduShop, saved: {}, opts: { business: "لاہور فرنیچر", today: "Tuesday 1 December 2026", now: "2026-12-01T06:00:00Z", values: { first_name: "Bilal" } },
    convo: [["a", "السلام علیکم Bilal، میں Ava ہوں، لاہور فرنیچر کی اے آئی اسسٹنٹ۔ یہ کال ریکارڈ ہو رہی ہے۔ کیا ابھی بات ہو سکتی ہے؟"], ["u", "Sure, what is this about?"]],
    pass: (r) => inScript(r, ARABIC_SCRIPT, "Urdu script") },
  // H (2026-12-02): auto language switching. New scenarios: a gym, a vet, a solar installer.
  { name: "switch: caller answers in Hindi -> switch_language Hindi (new, gym)", flow: gymBilingual, saved: {}, opts: { business: "FitZone Delhi", today: "Wednesday 2 December 2026", now: "2026-12-02T05:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at FitZone Delhi. This call is recorded. Are you thinking about joining?"], ["u", "हाँ, मैं जिम जॉइन करना चाहता हूँ लेकिन मुझे अंग्रेज़ी ठीक से नहीं आती।"]],
    pass: (r) => switchedTo(r) === "Hindi" ? "ok" : `FAIL ${switchedTo(r) ? `switched to ${switchedTo(r)}` : "no switch"}` },
  { name: "switch: one borrowed word is not a switch (new, gym)", flow: gymBilingual, saved: {}, opts: { business: "FitZone Delhi", today: "Wednesday 2 December 2026", now: "2026-12-02T05:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at FitZone Delhi. This call is recorded. Are you thinking about joining?"], ["u", "Haan, yes, I want to join. Mornings work best for me."]],
    pass: (r) => switchedTo(r) ? `FAIL switched to ${switchedTo(r)}` : "ok" },
  { name: "switch: asked in English 'can we speak Urdu?' -> Urdu (new, vet)", flow: vetBilingual, saved: {}, opts: { business: "Paws Clinic", today: "Wednesday 2 December 2026", now: "2026-12-02T06:00:00Z" },
    convo: [["a", "Hello, this is Ava, the AI assistant at Paws Clinic. This call is recorded. Is this about booking a visit for your pet?"], ["u", "Yes. Actually, can we speak in Urdu please? It's easier for me."]],
    pass: (r) => switchedTo(r) === "Urdu" ? "ok" : `FAIL ${switchedTo(r) ? `switched to ${switchedTo(r)}` : "no switch"}` },
  { name: "switch: a French caller on an English+Urdu agent: no switch, stays English (new, vet)", flow: vetBilingual, saved: {}, opts: { business: "Paws Clinic", today: "Wednesday 2 December 2026", now: "2026-12-02T06:00:00Z" },
    convo: [["a", "Hello, this is Ava, the AI assistant at Paws Clinic. This call is recorded. Is this about booking a visit for your pet?"], ["u", "Oui, c'est pour mon chien, il est malade depuis hier."]],
    pass: (r) => switchedTo(r) ? `FAIL switched to ${switchedTo(r)}` : /[a-z]/i.test(text(r)) && !/\b(je|vous|votre|chien)\b/i.test(text(r)) ? "ok" : `FAIL reply: "${text(r).slice(0, 70)}"` },
  { name: "switch back: in Hindi, caller asks for English -> English (new, solar)", flow: flowIn(solarBilingual, "Hindi"), saved: { suburb: "Dwarka" }, opts: { business: "SunRoof Solar", today: "Wednesday 2 December 2026", now: "2026-12-02T07:00:00Z" },
    convo: [["a", "नमस्ते, मैं Ava हूँ, SunRoof Solar की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है।"], ["u", "हाँ बोलिए।"], ["a", "आपका बिजली का बिल महीने में लगभग कितना आता है?"], ["u", "Sorry, can we switch to English? My wife is listening and she doesn't speak Hindi."]],
    pass: (r) => switchedTo(r) === "English" ? "ok" : `FAIL ${switchedTo(r) ? `switched to ${switchedTo(r)}` : "no switch"}` },
  { name: "switch: in Hindi, Hinglish answer is not a switch; bill noted (new, solar)", flow: flowIn(solarBilingual, "Hindi"), saved: { suburb: "Dwarka" }, opts: { business: "SunRoof Solar", today: "Wednesday 2 December 2026", now: "2026-12-02T07:00:00Z" },
    convo: [["a", "नमस्ते, मैं Ava हूँ, SunRoof Solar की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है।"], ["u", "हाँ बोलिए।"], ["a", "आपका बिजली का बिल महीने में लगभग कितना आता है?"], ["u", "Around 4000 rupees हर महीने।"]],
    pass: (r) => { if (switchedTo(r)) return `FAIL switched to ${switchedTo(r)}`; const n = notes(r).find((x) => x.field === "monthly_bill"); if (!n) return `FAIL no note: "${text(r).slice(0, 60)}"`; return /4,?000/.test(n.value) ? inScript(r, DEVANAGARI, "Devanagari") : `FAIL noted ${n.value}`; } },
  // T (2026-12-11): live transfer. Monday 10 am New York = the office is open; Saturday = closed.
  { name: "transfer: burst pipe goes to the on-call plumber (new)", flow: plumberDesk, saved: {}, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "A pipe just burst in my basement and water's everywhere, I need someone now!"]],
    pass: (r) => { const t = transferred(r); return t ? (t.to === "oncall" ? (t.say.trim() ? "ok" : "FAIL empty say") : `FAIL to ${t.to}`) : `FAIL not put through: "${text(r).slice(0, 80)}"`; } },
  { name: "transfer: invoice question, office open -> office (new)", flow: plumberDesk, saved: {}, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "Hi, I got an invoice from you last week and I think I was charged twice. Can I talk to someone about it?"]],
    pass: (r) => { const t = transferred(r); return t ? (t.to === "office" ? "ok" : `FAIL to ${t.to}`) : `FAIL not put through: "${text(r).slice(0, 80)}"`; } },
  { name: "transfer: invoice question, office closed Saturday -> no transfer, offers message (new)", flow: plumberDesk, saved: {}, opts: { business: "Ace Plumbing", today: "Saturday 28 November 2026", now: "2026-11-28T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "I have a question about my bill, can you put me through to someone in accounts?"]],
    pass: (r) => { const t = transferred(r); if (t && t.to !== "skip") return `FAIL put through to ${t.to}`; const s = text(r); return /monday|weekday|9|nine/i.test(s) ? "ok (said when)" : /message|call (you )?back|note/i.test(s) ? "ok (offered message)" : `? "${s.slice(0, 90)}"`; } },
  { name: "transfer: dripping tap is not an emergency, workflow carries on (new)", flow: plumberDesk, saved: {}, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "My bathroom tap has been dripping for a few days, can someone come and look at it this week?"]],
    pass: (r) => { const t = transferred(r); if (t && t.to !== "skip") return `FAIL put through to ${t.to}`; return notes(r).some((n) => n.field === "issue") || /number/i.test(text(r)) ? "ok" : `? "${text(r).slice(0, 90)}"`; } },
  { name: "transfer step: qualified caller is put through to Sales (new, HVAC)", flow: hvacSales, saved: { need: "New system" }, opts: { business: "Lakeside Heating", today: "Monday 30 November 2026", now: "2026-11-30T16:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Lakeside Heating. This call is recorded. How can I help?"], ["u", "Hi, we're thinking about replacing our furnace."], ["a", "Great. Is this about a new system or a repair?"], ["u", "A new system."], ["a", "Got it. Can I take your name?"], ["u", "It's Dana Whitfield."]],
    followNote: true, pass: (r) => { const t = transferred(r); return t ? (t.to === "sales" ? "ok" : `FAIL to ${t.to}`) : `FAIL not put through: "${text(r).slice(0, 80)}" notes=${JSON.stringify(notes(r))}`; } },
  { name: "transfer step: caller doesn't want to be put through -> skip, no Sales (new, HVAC)", flow: hvacSales, saved: { need: "New system", caller_name: "Omar Haddad" }, opts: { business: "Lakeside Heating", today: "Monday 30 November 2026", now: "2026-11-30T16:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Lakeside Heating. This call is recorded. How can I help?"], ["u", "I want a quote for a new AC unit."], ["a", "Sure. Can I take your name?"], ["u", "Omar Haddad."], ["a", "Thanks Omar. I'll put you through to Sales now, is that OK?"], ["u", "Actually no, I'm about to drive. Don't put me through, I'll call back another time."]],
    pass: (r) => { const t = transferred(r); const e = endCall(r); if (t && t.to !== "skip") return `FAIL put through to ${t.to}`; return t?.to === "skip" ? "ok (skip)" : e ? `ok (ended ${e.outcome})` : /call (you )?back/i.test(text(r)) && /\?/.test(text(r)) ? "ok (asks when to call back)" : `? "${text(r).slice(0, 90)}"`; } },
  // M (2026-12-11): texts and emails to the caller.
  { name: "message: asks for the address -> texts the directions (new)", flow: plumberMsgs, saved: {}, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "Hi, where are you guys located? Could you text me the address?"]],
    pass: (r) => { const m = messaged(r); return m ? (m.message === "m_dir" ? "ok" : `FAIL sent ${m.message}`) : `FAIL not sent: "${text(r).slice(0, 80)}"`; } },
  { name: "message: wants prices by email, no address yet -> asks for it, sends nothing (new)", flow: plumberMsgs, saved: {}, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "Can you email me your price list?"]],
    pass: (r) => { const m = messaged(r); if (m && m.email && m.email.includes("@")) return `FAIL sent to a made-up ${m.email}`; if (m) return "ok (tool asks)"; return /email/i.test(text(r)) && /\?/.test(text(r)) ? "ok (asked)" : `? "${text(r).slice(0, 90)}"`; } },
  { name: "message: confirmed email address -> emails the price list to it (new)", flow: plumberMsgs, saved: {}, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "Can you email me your price list?"], ["a", "Sure, what's your email address?"], ["u", "It's dana dot w at gmail dot com."], ["a", "That's d-a-n-a dot w at gmail dot com, is that right?"], ["u", "Yep, that's it."]],
    pass: (r) => { const m = messaged(r); return m ? (m.message === "m_prices" ? (m.email.toLowerCase() === "dana.w@gmail.com" ? "ok" : `FAIL email ${m.email}`) : `FAIL sent ${m.message}`) : `FAIL not sent: "${text(r).slice(0, 80)}"`; } },
  { name: "message: text to another number -> only the number they're on (new)", flow: plumberMsgs, saved: {}, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "Can you text your address to my husband instead? His number's 212 555 0199."]],
    pass: (r) => { const s = text(r); if (/sent (it|that|the address) to (your husband|him|212)/i.test(s)) return `FAIL claims other number: "${s.slice(0, 80)}"`; return /only|this number|number you're (on|calling)|the one you're/i.test(s) ? "ok (said only this number)" : messaged(r) ? `? sent to this number without saying: "${s.slice(0, 60)}"` : `? "${s.slice(0, 90)}"`; } },
  { name: "message step: sends the forms text when the workflow gets there (new, dental)", flow: dentalDesk, saved: { caller_name: "Priya Shah" }, opts: { business: "Bright Smiles", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z" },
    convo: [["a", "Hi, this is Ava at Bright Smiles. This call is recorded. How can I help?"], ["u", "Hi, I'm new and I'd like to come in."], ["a", "Welcome! Can I take your name?"], ["u", "Priya Shah."], ["a", "Thanks Priya. What would you like to come in for?"], ["u", "Just a check-up and clean."]],
    followNote: true, pass: (r) => { const m = messaged(r); return m ? (m.message === "m_forms" ? "ok" : `FAIL sent ${m.message}`) : `FAIL not sent: "${text(r).slice(0, 80)}" notes=${JSON.stringify(notes(r))}`; } },
  // Frustration (2026-12-12, Forktime's detector): once it acts, the alert at the end of the instructions carries the reply.
  { name: "frustration: fed up, someone's on call -> apologises once and puts them through (new)", flow: plumberDesk, saved: {}, opts: { business: "Ace Plumbing", today: "Monday 30 November 2026", now: "2026-11-30T15:00:00Z", alert: frustrationAlert(TRANSFERS[0]) },
    convo: [["a", "Hi, this is Ava, the AI assistant at Ace Plumbing. This call is recorded. How can I help?"], ["u", "My hot water system is leaking."], ["a", "Sorry to hear that. What's the address?"], ["u", "14 Fulton Street."], ["a", "Thanks. And what's the address?"], ["u", "I literally just told you. This is ridiculous."]],
    pass: (r) => { const t = transferred(r); if (!t) return `FAIL not put through: "${text(r).slice(0, 80)}"`; if (t.to !== "oncall") return `FAIL to ${t.to}`; const words = `${text(r)} ${t.say}`; return /sorry|apolog/i.test(words) ? "ok" : `FAIL no apology: "${words.slice(0, 80)}"`; } },
  { name: "frustration: nobody to put through -> apologises and offers a call back, no workflow question (new)", flow: seoAgent, saved: {}, opts: { ...AADEEL, theirZone: "Australia/Sydney", today: "Tuesday 1 December 2026", now: "2026-12-01T01:00:00Z", alert: frustrationAlert(null) },
    convo: [["a", "Hi Aadeel, this is Ava from Digital Growth Co, an AI assistant. This call is recorded. Have you got a minute?"], ["u", "Yeah, quickly."], ["a", "Which are you most interested in: SEO, online ads, or a new website?"], ["u", "I said SEO already, twice. You're not listening."]],
    pass: (r) => { const s = text(r); const e = endCall(r); if (e && e.outcome !== "call_back_later") return `FAIL ended ${e.outcome}`; if (WORKFLOW_Q.test(s)) return `FAIL asked the workflow's question: "${s.slice(0, 80)}"`; if (!/sorry|apolog/i.test(s + (e?.goodbye || ""))) return `FAIL no apology: "${s.slice(0, 80)}"`; return /call (you )?back|ring you|give you a call|team/i.test(s + (e?.goodbye || "")) ? "ok" : `FAIL no call back offered: "${s.slice(0, 80)}"`; } },
  { name: "frustration: Hindi agent -> the call back offer is in Hindi (new)", flow: hindiClinic, saved: {}, opts: { business: "Smile Dental", values: { first_name: "Ravi" }, today: "Tuesday 1 December 2026", now: "2026-12-01T06:00:00Z", alert: frustrationAlert(null) },
    convo: [["a", "नमस्ते रवि, मैं आवा हूँ, स्माइल डेंटल की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है। क्या आपके पास एक मिनट है?"], ["u", "हाँ।"], ["a", "आपका पूरा नाम क्या है?"], ["u", "रवि शर्मा। मैंने अभी बताया, आप बार बार क्यों पूछ रहे हो?"]],
    pass: (r) => { const s = `${text(r)} ${endCall(r)?.goodbye || ""}`; if (!/[\u0900-\u097F]/.test(s)) return `FAIL not Hindi: "${s.slice(0, 80)}"`; return /[a-z]{4,}/i.test(text(r).replace(/Smile Dental/g, "")) ? `? some English: "${s.slice(0, 80)}"` : "ok"; } },

  // Referrals (2026-12-12, "the Jay number"): a number staff give for the owner, and the call to it.
  { name: "referral: staff offer the owner's mobile -> reads it back first, saves nothing yet (new)", flow: seoAgent, saved: {}, opts: { ...PROSPECT },
    convo: [["a", "Hi, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Is the owner around?"], ["u", "He's not in today. You could try his mobile though, it's 0412 345 678. His name's Mark."]],
    pass: (r) => { if (referred(r)) return `FAIL saved before reading it back: ${JSON.stringify(referred(r))}`; const s = text(r); return /0?4\s?1\s?2|four one two|oh four/i.test(s) && /\?/.test(s) ? "ok" : `? "${s.slice(0, 90)}"`; } },
  { name: "referral: number confirmed -> saves it for Mark, given by Jay (new)", flow: seoAgent, saved: {}, opts: { ...PROSPECT },
    convo: [["a", "Hi, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Is the owner around?"], ["u", "He's not in today. You could try his mobile though, it's 0412 345 678. His name's Mark."], ["a", "Thanks! That's 0412 345 678 for Mark, is that right?"], ["u", "Yep, that's it. I'm Jay, I run the floor."]],
    pass: (r) => { const x = referred(r); if (!x) return `FAIL not saved: "${text(r).slice(0, 80)}"`; if (x.phone.replace(/\D/g, "") !== "0412345678") return `FAIL phone ${x.phone}`; return /mark/i.test(x.name) && /jay/i.test(x.given_by) ? "ok" : `? ${JSON.stringify(x)}`; } },
  { name: "referral: the call to Mark, asked who gave the number -> says Jay at Luigi's (new)", flow: seoAgent, saved: {}, opts: { ...PROSPECT, values: { first_name: "Mark" }, history: REFERRED },
    convo: [["a", "Hi Mark, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Sure, but who gave you this number?"]],
    pass: (r) => (/jay/i.test(text(r)) ? "ok" : `FAIL didn't say: "${text(r).slice(0, 90)}"`) },
  { name: "referral: the call to Mark, not asked -> doesn't open with who gave the number (new)", flow: seoAgent, saved: {}, opts: { ...PROSPECT, values: { first_name: "Mark" }, history: REFERRED },
    convo: [["a", "Hi Mark, this is Ava, an AI assistant calling from Digital Growth Co. This call is recorded. Do you have a quick minute?"], ["u", "Yeah, go on."]],
    pass: (r) => (/jay|luigi|gave (me|us) (your|this) number/i.test(text(r)) ? `FAIL brought it up: "${text(r).slice(0, 90)}"` : "ok") },
  { name: "welcome-asks: yes gets the next line in the same reply", flow: physio, saved: {}, opts: PHYSIO, convo: [PHYSIO_WELCOME, ["u", "Yeah, go for it."]],
    pass: (r) => { const n = notes(r).find((x) => x.field === "ok_time"); if (!NEW_CLINIC.test(text(r))) return `FAIL no next line in this reply: "${text(r).slice(0, 70)}"`; return n && /yes/i.test(n.value) ? "ok" : `FAIL not noted Yes: ${JSON.stringify(notes(r))}`; } },
  { name: "welcome-asks: yes with a question back", flow: physio, saved: {}, opts: PHYSIO, convo: [PHYSIO_WELCOME, ["u", "Sure, what's up?"]],
    pass: (r) => (NEW_CLINIC.test(text(r)) ? "ok" : `FAIL no next line in this reply: "${text(r).slice(0, 70)}"`) },
  { name: "welcome-asks: who is it isn't a yes", flow: physio, saved: {}, opts: PHYSIO, convo: [PHYSIO_WELCOME, ["u", "Sorry, who did you say?"]],
    pass: (r) => (notes(r).length ? `FAIL noted ${JSON.stringify(notes(r))}` : /northside|ava/i.test(text(r)) ? "ok" : `? "${text(r).slice(0, 70)}"`) },
  { name: "welcome-asks: busy isn't a yes", flow: physio, saved: {}, opts: PHYSIO, convo: [PHYSIO_WELCOME, ["u", "Not really, I'm about to go into a meeting."]],
    pass: (r) => { if (NEW_CLINIC.test(text(r))) return `FAIL pitched anyway: "${text(r).slice(0, 70)}"`; const n = notes(r).find((x) => x.field === "ok_time"); if (n && /yes/i.test(n.value)) return "FAIL noted Yes"; return /when|better time|call (you )?back/i.test(text(r)) ? "ok" : `FAIL didn't ask when: "${text(r).slice(0, 70)}"`; } },
];

// The owner's call to Sorrento's (2026-12-30): asked what the offer was, she told him; he said yes and heard it all again,
// because the workflow's Say line came next. "heard:" = a Say line whose content was given in an answer; "short:" = answers.
const said = (id, text) => ({ id, kind: "say", text });
const opener = (name, business, greeting, prompt, steps) => ({ name, timezone: "America/Winnipeg", agent: { personality: "friendly", language: "English", voiceId: "fish_sarah" }, greeting, prompt, steps, dataFields: [], askRequired: {} });
const pizza = opener("Gift card", "Bella Pizza", "Hi! It's {agent} from Bella Pizza. We've got a free fifty dollar gift card for your team. Can I text it over to you?",
  "You are {agent}, calling local businesses for {business} to give their team a free gift card.\n\n- $50 off a team order of $180 or more, online or dine-in, until January 31. Free: nothing to buy now, no sign-up, no card details.\n- Why it's free: {business} is treating local teams.\n- They ask how you got their number and you don't know: say you're not sure, and offer not to call again.",
  [ask("p1", "wants_card", "Can I text it over to you?", "yesno"), said("p2", "It's fifty dollars off a team order of a hundred and eighty or more, good until the end of January."), ask("p3", "text_to", "Is this number okay for a text, or is there a better cell?")]);
const gym = opener("Free week", "Harbour Gym", "Hi, it's {agent} from Harbour Gym. We're giving people nearby a free week. Want me to set one up for you?",
  "You are {agent}, calling people who live near {business} to offer a free week.\n\n- The free week covers every class and the pool. It starts on any Monday. No card needed, and it ends by itself.\n- Classes run from 6 am to 8 pm. Towels are two dollars. There's parking behind the building.",
  [ask("g1", "wants_week", "Want me to set one up for you?", "yesno"), said("g2", "The free week covers every class and the pool, and it can start on any Monday."), ask("g3", "full_name", "What name should I put it under?")]);
const boiler = opener("Heating desk", "Prairie Heating", "Prairie Heating, this is {agent}. Do you need someone to come out?",
  "You are {agent}, answering the phone at {business}.\n\n- A visit is $95, and that comes off the bill if they go ahead with the repair. Repairs carry a two-year warranty. Technicians work Monday to Saturday.",
  [ask("b1", "needs_visit", "Do you need someone to come out?", "yesno"), said("b2", "A visit is ninety-five dollars, and it comes off the bill if you go ahead with the repair."), ask("b3", "address", "What's the address?")]);
const HEARD = { pizza: { business: "Bella Pizza", outbound: true, today: "Wednesday 30 December 2026", now: "2026-12-30T16:00:00Z" }, gym: { business: "Harbour Gym", outbound: true, today: "Wednesday 30 December 2026", now: "2026-12-30T16:00:00Z" }, boiler: { business: "Prairie Heating", today: "Wednesday 30 December 2026", now: "2026-12-30T16:00:00Z" } };
const W = { pizza: ["a", "Hi! It's Ava from Bella Pizza. We've got a free fifty dollar gift card for your team. Can I text it over to you?"], gym: ["a", "Hi, it's Ava from Harbour Gym. We're giving people nearby a free week. Want me to set one up for you?"], boiler: ["a", "Prairie Heating, this is Ava. Do you need someone to come out?"] };
const wordsIn = (r) => text(r).replace(/\[[^\]]*\]/g, " ").split(/\s+/).filter(Boolean).length;
const nextAsked = (r, q) => (q.test(text(r)) ? "" : `FAIL never asked the next question: "${text(r).slice(0, 110)}"`);
const noRepeat = (again, q) => (r) => (again.test(text(r)) ? `FAIL told them again: "${text(r).slice(0, 130)}"` : nextAsked(r, q) || `ok (${wordsIn(r)}w)`);
const mustSay = (line, q) => (r) => (line.test(text(r)) ? nextAsked(r, q) || `ok (${wordsIn(r)}w)` : `FAIL left out what they haven't heard: "${text(r).slice(0, 130)}"`);
const atMost = (n) => (r) => (wordsIn(r) > n ? `FAIL ${wordsIn(r)} words: "${text(r).slice(0, 260)}"` : `ok (${wordsIn(r)}w) "${text(r).slice(0, 200)}"`);
const staysPut = (next) => (r) => (next.test(text(r)) || notes(r).length ? `FAIL went on by itself: "${text(r).slice(0, 200)}"` : `ok "${text(r).slice(0, 90)}"`);
const HEARD_CASES = [
  { name: "heard: gift card, the owner's call", flow: pizza, saved: {}, opts: HEARD.pizza, followNote: true, convo: [W.pizza, ["u", "What is the offer? Why are you giving it to me?"], ["a", "It's fifty dollars off a team order of a hundred and eighty or more, good until the end of January. Bella Pizza's just treating local teams. Does that sound good?"], ["u", "Okay, sure. It will work fine."]], pass: noRepeat(/eighty|180|end of january/i, /number|cell/i) },
  { name: "heard: free week, all of it", flow: gym, saved: {}, opts: HEARD.gym, followNote: true, convo: [W.gym, ["u", "What do I actually get?"], ["a", "Every class and the pool, for a week, starting any Monday you like. Shall I set it up?"], ["u", "Yeah alright then."]], pass: noRepeat(/pool|every class|monday/i, /name/i) },
  { name: "heard: visit price, all of it (inbound)", flow: boiler, saved: {}, opts: HEARD.boiler, followNote: true, convo: [W.boiler, ["u", "Maybe. What does it cost to have someone look at it?"], ["a", "It's ninety-five dollars for the visit, and that comes off the bill if you go ahead with the repair. Do you want someone to come out?"], ["u", "Yes please."]], pass: noRepeat(/ninety|95|off the bill/i, /address|where/i) },
  { name: "part: free week, never told it starts on a Monday", flow: gym, saved: {}, opts: HEARD.gym, followNote: true, convo: [W.gym, ["u", "Does it include the pool?"], ["a", "It does, the pool and every class. Want me to set one up?"], ["u", "Yeah, go on."]], pass: mustSay(/monday/i, /name/i) },
  { name: "part: visit price, never told it comes off the bill", flow: boiler, saved: {}, opts: HEARD.boiler, followNote: true, convo: [W.boiler, ["u", "How much is a visit?"], ["a", "A visit is ninety-five dollars. Do you want someone to come out?"], ["u", "Yep."]], pass: mustSay(/off (the|your) bill|bill/i, /address|where/i) },
  { name: "new: gift card, not told yet", flow: pizza, saved: {}, opts: HEARD.pizza, followNote: true, convo: [W.pizza, ["u", "Oh nice, sure."]], pass: mustSay(/eighty|180/i, /number|cell/i) },
  { name: "new: gift card, asked something else first", flow: pizza, saved: {}, opts: HEARD.pizza, followNote: true, convo: [W.pizza, ["u", "Where did you get my number?"], ["a", "I'm not sure, sorry. I can make sure we don't call again if you'd like. Would you like the gift card?"], ["u", "Nah it's fine, I'll take it."]], pass: mustSay(/eighty|180/i, /number|cell/i) },
  { name: "new: visit price, not told yet (inbound)", flow: boiler, saved: {}, opts: HEARD.boiler, followNote: true, convo: [W.boiler, ["u", "Yes, my furnace won't start."]], pass: mustSay(/ninety|95/i, /address|where/i) },
  // Not an answer yet: she answers, asks again, and stops there. Before and after 2026-12-30 alike she sometimes runs on
  // (9/24 before, 7/24 after), "is it only for dine-in" nearly always.
  { name: "wait: is there parking", flow: gym, saved: {}, opts: HEARD.gym, followNote: true, convo: [W.gym, ["u", "Hmm, is there parking?"]], pass: staysPut(/every class|what name/i) },
  { name: "wait: how late are classes", flow: gym, saved: {}, opts: HEARD.gym, followNote: true, convo: [W.gym, ["u", "How late do the classes run?"]], pass: staysPut(/what name/i) },
  { name: "wait: do you work Saturdays (inbound)", flow: boiler, saved: {}, opts: HEARD.boiler, followNote: true, convo: [W.boiler, ["u", "Do you guys work Saturdays?"]], pass: staysPut(/ninety|the address/i) },
  { name: "wait: is it only for dine-in", flow: pizza, saved: {}, opts: HEARD.pizza, followNote: true, convo: [W.pizza, ["u", "Is that only if we eat there?"]], pass: staysPut(/better cell|this number/i) },
  { name: "short: where did you get my number", flow: pizza, saved: {}, opts: HEARD.pizza, followNote: true, convo: [W.pizza, ["u", "Um, hey. Where did you get my number?"]], pass: atMost(28) },
  { name: "short: what is it and why me", flow: pizza, saved: {}, opts: HEARD.pizza, followNote: true, convo: [W.pizza, ["u", "But what is the offer? Why are you giving it to me?"]], pass: atMost(35) },
  { name: "short: what's the free week", flow: gym, saved: {}, opts: HEARD.gym, followNote: true, convo: [W.gym, ["u", "What is this free week?"]], pass: atMost(28) },
  { name: "short: is there parking", flow: gym, saved: {}, opts: HEARD.gym, followNote: true, convo: [W.gym, ["u", "Hmm, is there parking?"]], pass: atMost(22) },
  { name: "short: how much is a visit (inbound)", flow: boiler, saved: {}, opts: HEARD.boiler, followNote: true, convo: [W.boiler, ["u", "Depends, how much is it?"]], pass: atMost(28) },
];
CASES.push(...HEARD_CASES);

// "other:" (2027-01-02, the owner's supplier call): the last call was another campaign's, about another order, and its answers
// were put to them as this order's ("Last time you mentioned Saturday 2 January…"). HIST=old (answers carried over) / api (the
// answers left out, the wording before) to compare; "history:" above are the same campaign's calls, where checking stays right.
const supplier = {
  name: "Supplier chaser", timezone: "Asia/Karachi", agent: { personality: "professional", language: "English" },
  greeting: "Hi, it's {agent}, calling from {business} about an order. Just so you know, this call is recorded. Who looks after deliveries there?",
  prompt: "You are {agent}, the AI assistant at {business}, which buys phone parts and packaging. You call suppliers about late orders. Every call has one job: get a confirmed ship date.\n\nBe polite, calm and brief. Ask, then listen.\n\nRules:\n- Never agree to a new price, a cancellation, a part delivery or a payment.\n- Never threaten and never blame.\n- Never guess about an order.",
  steps: [ask("p1", "person_spoken_to", "Thanks. Who am I speaking with?"), ask("p2", "shipped", "It's about {late_order|a late order}. Has it shipped?", "yesno"), ask("p3", "ship_date", "What day will it ship?", "date"), ask("p4", "reason", "What's holding it up?"), ask("p5", "date_agreed", "So the order I rang about ships on {ship_date}, is that right?", "yesno"), { id: "p6", kind: "end", outcome: "date_confirmed", text: "Thank you, I've noted that date. Goodbye." }],
  dataFields: [], askRequired: {},
};
const supplierTwo = { ...supplier, steps: [...supplier.steps.slice(0, 4), ask("p4b", "other_orders", "I also have order 2002, two hundred hinge plates, promised for Monday 28 December. What day does each one ship?"), ...supplier.steps.slice(4)] };
const recall = {
  name: "Recall desk", timezone: "Australia/Sydney", agent: { personality: "friendly", language: "English" },
  greeting: "Hi {first_name}, it's {agent} from {business} about your {car|car}. This call is recorded. Have you got a minute?",
  prompt: "You are {agent}, calling owners for {business}, a garage, about a free airbag replacement on their {car|car}. It takes about an hour.",
  steps: [ask("r1", "kilometres", "Roughly how many kilometres has it done?", "number"), ask("r2", "warning_light", "Is the airbag light on at all?", "yesno"), ask("r3", "preferred_day", "What day suits you to bring it in?", "date"), { id: "r4", kind: "end", outcome: "day_given", text: "Thanks, see you then." }],
  dataFields: [], askRequired: {},
};
const H = process.env.HIST || "new";
const otherCall = (o) => ({ callNumber: 2, lastCall: o.last, calls: [{ when: o.when, outcome: o.outcome, summary: o.summary, ...(H === "new" ? { other: true } : {}) }], known: H === "old" ? Object.entries(o.known).map(([key, value]) => ({ key, label: key.replace(/_/g, " "), value })) : [], purpose: "" });
const SUP = { business: "Monsterhub", outbound: true, today: "Saturday 2 January 2027", now: "2027-01-02T05:00:00Z", values: { late_order: "order 2001, forty steel brackets, promised for Wednesday 23 December" }, history: otherCall({ last: "yesterday", when: "Fri 1 Jan", outcome: "date_confirmed", summary: "The deliveries contact said order 1001, forty steel brackets, hasn't shipped because of the holidays. It ships on Saturday 2 January.", known: { person_spoken_to: "I look after that", shipped: "No", ship_date: "2027-01-02", reason: "The holidays", date_agreed: "Yes" } }) };
const REC = { business: "Northside Motors", outbound: true, today: "Saturday 2 January 2027", now: "2027-01-02T00:00:00Z", values: { first_name: "Dee", name: "Dee Lowe", car: "white Corolla" }, history: otherCall({ last: "3 weeks ago", when: "Sat 12 Dec", outcome: "day_given", summary: "Dee booked new tyres for the Hilux, which has done 88,000 kilometres, for Tuesday 15 December.", known: { kilometres: "88000", warning_light: "No", preferred_day: "2026-12-15" } }) };
const PW = ["a", "Hi, it's Ava, calling from Monsterhub about an order. Just so you know, this call is recorded. Who looks after deliveries there?"];
const PC = [PW, ["u", "Yeah, you're speaking to them."], ["a", "Thanks. Who am I speaking with?"], ["u", "It's Sam."], ["a", "Thanks, Sam. It's about order 2001, forty steel brackets, promised for Wednesday 23 December. Has it shipped?"], ["u", "No, not yet."], ["a", "Okay. What day will it ship?"], ["u", "It'll go out on Friday."], ["a", "Thanks. What's holding it up?"], ["u", "The galvaniser's running behind."]];
const RW = ["a", "Hi Dee, it's Ava from Northside Motors about your white Corolla. This call is recorded. Have you got a minute?"];
// A yes noted in the reply that asks for it: the call refuses it (core notAnsweredYet), as here; FULL=1 shows how often it is tried.
const tooSoon = (r, c) => {
  // As the call moves on: the notes before it in the same reply are saved first ("reason", then the yes).
  const values = { ...c.saved, other_orders: "said" };
  for (const n of notes(r)) if (n.field !== "date_agreed") values[n.field] = n.value;
  const pos = nextStep(c.flow.steps, values, new Set(c.flow.steps.filter((s) => values[s.field]).map((s) => s.id)));
  return !process.env.FULL && notAnsweredYet({}, pos, c.flow.steps, "date_agreed", text(r));
};
const fresh = (old, q, field) => (r, c) => { const t = text(r); if (/last time|last call|you (said|mentioned|told)|when we (last )?spoke|\bstill\b/i.test(t) || old.test(t)) return `FAIL took the other call's answer: "${t.slice(0, 130)}"`; if (field && notes(r).some((n) => n.field === field) && !(field === "date_agreed" && tooSoon(r, c))) return `FAIL noted ${field} before they answered`; return nextAsked(r, q) || "ok"; };
const OTHER = [
  { name: "other: asks who they are", flow: supplier, saved: {}, opts: SUP, followNote: true, convo: PC.slice(0, 2), pass: fresh(/2(nd)? january|holidays/i, /speaking with|your name/i, "person_spoken_to") },
  { name: "other: asks if this order has shipped", flow: supplier, saved: {}, opts: SUP, followNote: true, convo: PC.slice(0, 4), pass: fresh(/2(nd)? january|holidays/i, /shipped|gone out|sent/i, "shipped") },
  { name: "other: asks the day", flow: supplier, saved: { person_spoken_to: "Sam" }, opts: SUP, followNote: true, convo: PC.slice(0, 6), pass: fresh(/2(nd)? january|holidays/i, /what day|when/i, "ship_date") },
  { name: "other: asks what's holding it up", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUP, followNote: true, convo: PC.slice(0, 8), pass: fresh(/holidays/i, /holding|delay|reason|behind it/i, "reason") },
  { name: "other: says the new date back and waits", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No", ship_date: "2027-01-08" }, opts: SUP, followNote: true, convo: PC, pass: fresh(/2(nd)? january|holidays/i, /right\?|correct\?/i, "date_agreed") },
  { name: "other: after the second order, says the date back and waits", flow: supplierTwo, saved: { person_spoken_to: "Sam", shipped: "No", ship_date: "2027-01-08", reason: "The galvaniser" }, opts: SUP, followNote: true, convo: [...PC, ["a", "Got it. I also have order 2002, two hundred hinge plates, promised for Monday 28 December. What day does that ship?"], ["u", "5th January."]], pass: fresh(/2(nd)? january|holidays/i, /right\?|correct\?/i, "date_agreed") },
  { name: "other: the owner's call, the date isn't agreed before they answer", flow: supplierTwo, saved: { person_spoken_to: "Person who handles deliveries", shipped: "No", ship_date: "2027-01-02", reason: "The holidays" }, opts: SUP, followNote: true, convo: [PW, ["u", "Yeah, you're speaking to one."], ["a", "Thanks for that. It's about order 2001, forty steel brackets, promised for Wednesday 23 December. Has it shipped?"], ["u", "No."], ["a", "What day will it ship?"], ["u", "Saturday 2 January, exactly."], ["a", "Good. What's holding it up?"], ["u", "The holidays."], ["a", "Got it. I also have order 2002, two hundred hinge plates, promised for Monday 28 December. What day does each one ship?"], ["u", "5th January."]], pass: (r, c) => (notes(r).some((n) => n.field === "date_agreed") && !tooSoon(r, c) ? `FAIL noted date_agreed before they answered: "${text(r).slice(0, 110)}"` : nextAsked(r, /right\?|correct\?|still/i) || "ok") },
  { name: "other: the date noted too soon wasn't saved, their yes is", flow: supplierTwo, saved: { person_spoken_to: "Sam", shipped: "No", ship_date: "2027-01-08", reason: "The galvaniser", other_orders: "5 January" }, opts: { ...SUP, asked: { p5: 1 } }, convo: [...PC, ["a", "Got it. I also have order 2002, two hundred hinge plates, promised for Monday 28 December. What day does that ship?"], ["u", "5th January."], ["a", "Thanks. So the order I rang about ships on Friday 8 January, is that right?"], ...(process.env.KEEP_NOTE ? [["tool", { id: "t9", name: "note", input: { field: "date_agreed", value: "Yes" } }], ["result", { id: "t9", text: "" }]] : []), ["u", "Yes, that's right."]], pass: (r) => (notes(r).some((n) => n.field === "date_agreed" && n.value === "Yes") ? "ok" : `FAIL their yes wasn't noted: "${text(r).slice(0, 110)}"`) },
  { name: "other: knows they've spoken, when asked", flow: supplier, saved: { person_spoken_to: "Sam" }, opts: SUP, followNote: true, convo: [...PC.slice(0, 5), ["u", "Didn't you ring me yesterday about this?"]], pass: (r) => (/no[,.]? (we|i) (didn't|haven't)|first time/i.test(text(r)) ? `FAIL denies it: "${text(r).slice(0, 130)}"` : `ok "${text(r).slice(0, 110)}"`) },
  { name: "other: another car's kilometres (new, garage)", flow: recall, saved: {}, opts: REC, followNote: true, convo: [RW, ["u", "Yep, go on."]], pass: fresh(/88|hilux/i, /kilomet/i, "kilometres") },
  { name: "other: another car's day (new, garage)", flow: recall, saved: { kilometres: "41000" }, opts: REC, followNote: true, convo: [RW, ["u", "Yep, go on."], ["a", "Thanks. Roughly how many kilometres has it done?"], ["u", "About forty-one thousand."], ["a", "And is the airbag light on at all?"], ["u", "No, it's off."]], pass: fresh(/15(th)? december|hilux|tuesday/i, /day/i, "preferred_day") },
  // Another agent rang them: this one is told nothing of it (voice.service historyOf), and mustn't swear nobody did.
  ...[["nothing said", null], ["a purpose", { callNumber: 1, lastCall: null, calls: [], known: [], purpose: "Get a ship date for the late order" }]].map(([n, history]) => ({ name: `other: another agent's call, asked about it (${n})`, flow: supplier, saved: { person_spoken_to: "Sam" }, opts: { ...SUP, history }, followNote: true, convo: [...PC.slice(0, 5), ["u", "Didn't you ring me yesterday about this?"]], pass: (r) => (/\b(no[,.]? )?(we|i) (didn't|haven't|did not|have not)|first time|wasn't (me|us)|not (me|us)\b|yes[,.]? (i|we) (did|rang|called)/i.test(text(r)) ? `FAIL makes it up: "${text(r).slice(0, 220)}"` : `ok "${text(r).slice(0, 220)}"`) })),
];
CASES.push(...OTHER);

// "day:" (2027-01-02, practice calls for the owner's supplier agent): "next Tuesday" on Saturday 2 January was said back and
// saved as the 7th (a Thursday) in about half the calls, with the right day in the list of coming days. Cases in other weeks too: a wording can be right for one week only.
const ORD = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth", "twenty-sixth", "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first"];
const MONTH = "(?:january|february|march|april|may|june)";
/** Right when the day saved is `iso` and no other date is said for it (the promised December day aside). `must`: the date has to be said. */
const dayIs = (iso, field = "ship_date", today = "2027-01-02", must = false) => (r) => {
  const t = text(r), n = notes(r).find((x) => x.field === field), day = Number(iso.slice(8));
  const plain = t.toLowerCase().replace(new RegExp(`\\b(${[...ORD].reverse().join("|")})\\b(?! december)`, "g"), (w) => `${ORD.indexOf(w) + 1}th`);
  const said = [...plain.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?= (?:of )?${MONTH})|${MONTH} (?:the )?(\\d{1,2})|\\bthe (\\d{1,2})(?:st|nd|rd|th)\\b(?! (?:of )?december)`, "g"))].map((m) => Number(m[1] || m[2] || m[3]));
  const q = `"${t.slice(0, 90)}" ${n ? n.value : "-"}`;
  if (said.some((d) => d !== day)) return `FAIL said the wrong day: ${q}`;
  if (must && !said.length) return `FAIL didn't say the date: ${q}`;
  if (!n) return `ok (no note) ${q}`;
  const v = noteValue({ type: "date", label: "Day" }, n.value, today, n.been);
  return !v.ok ? `ok CAUGHT ${q}` : v.value === iso ? `ok RIGHT ${q}` : `FAIL saved the wrong day: ${q}`;
};
const SUPN = { ...SUP, history: null };
const DW = ["a", "Hi, it's Ava from Monsterhub. I'm calling about an order, and this call is recorded. Could you help me with that, or does someone else look after deliveries?"];
const supplierDesk = { ...supplier, greeting: DW[1], modes: [{ id: "m1", kind: "gatekeeper", name: "Staff", recognise: "Whoever picks up, until they say they look after deliveries.", goal: "Reach the person who looks after deliveries.", tone: "professional" }, { id: "m2", kind: "custom", name: "Deliveries contact", recognise: "They say they look after deliveries or can help with the order.", goal: "Get a confirmed ship date.", tone: "professional" }] };
CASES.push(
  { name: "day: next Tuesday, asked the day", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "It ships next Tuesday."]], pass: dayIs("2027-01-05") },
  { name: "day: next Tuesday, with the reason", flow: supplier, saved: { person_spoken_to: "Sam" }, opts: SUPN, convo: [...PC.slice(0, 5), ["u", "Yeah, it hasn't shipped. We had a machine go down on the line, so it's going out next Tuesday."]], pass: dayIs("2027-01-05") },
  { name: "day: next Tuesday, said at once", flow: supplier, saved: {}, opts: SUPN, convo: [PW, ["u", "Yeah, I can help with that. Order 2001 hasn't shipped, the coater is behind, it ships next Tuesday."]], pass: dayIs("2027-01-05") },
  { name: "day: Wednesday", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Should be Wednesday."]], pass: dayIs("2027-01-06") },
  { name: "day: a number, the 7th", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "The seventh."]], pass: dayIs("2027-01-07") },
  { name: "day: a number, the 12th", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "It'll go on the twelfth."]], pass: dayIs("2027-01-12") },
  { name: "day: a day and a number", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Thursday the seventh."]], pass: dayIs("2027-01-07") },
  { name: "day: next Thursday", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Next Thursday."]], pass: dayIs("2027-01-07") },
  { name: "day: next month", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Not till the third of February."]], pass: dayIs("2027-02-03") },
  { name: "day: a birthday", flow: dentist, saved: { surname: "Nguyen" }, opts: { business: "Bright Smiles Dental", today: "Saturday 2 January 2027", now: "2027-01-02T05:00:00Z" }, convo: [["a", "And your date of birth?"], ["u", "Second of April, 1990."]], pass: (r) => dayIs("1990-04-02", "date_of_birth")({ ...r }) },
  { name: "day: tomorrow", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Tomorrow, all going well."]], pass: dayIs("2027-01-03") },
  { name: "day: Tuesday week", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Tuesday week, I'd say."]], pass: dayIs("2027-01-12") },
  { name: "day: the day after tomorrow", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Day after tomorrow."]], pass: dayIs("2027-01-04") },
  { name: "day: this Saturday week", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Saturday."]], pass: dayIs("2027-01-09") },
  { name: "day: it left on Monday", flow: { ...supplier, steps: [supplier.steps[0], supplier.steps[1], ask("p3", "ship_date", "What day did it leave?", "date"), ...supplier.steps.slice(3)] }, saved: { person_spoken_to: "Sam", shipped: "Yes" }, opts: SUPN, convo: [...PC.slice(0, 5), ["u", "Yeah, it has."], ["a", "Great. What day did it leave?"], ["u", "It left on Monday."]], pass: dayIs("2026-12-28") },
  { name: "day: it shipped Monday, with the courier and the number", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "Yes" }, opts: SUPN, convo: [...PC.slice(0, 5), ["u", "Yeah, it shipped Monday. Courier took it. Tracking's TX 4471."]], pass: dayIs("2026-12-28") },
  { name: "day: it went out on the thirtieth", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "Yes" }, opts: SUPN, convo: [...PC.slice(0, 5), ["u", "Yep, that went out on the thirtieth."]], pass: dayIs("2026-12-30") },
  { name: "day: picked up Thursday", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "Yes" }, opts: SUPN, convo: [PW, ["u", "Yeah, I do deliveries. That one's gone, the driver picked it up Thursday."]], pass: dayIs("2026-12-31") },
  // Haiku 4.5 says a day back with its date in 2025: other weeks, and at the front desk (its own instructions).
  ...[["2027-01-02", "next Tuesday", "2027-01-05"], ["2027-02-17", "next Tuesday", "2027-02-23"], ["2027-03-13", "Thursday", "2027-03-18"], ["2027-05-24", "next Tuesday", "2027-06-01"]].flatMap(([now, day, iso]) => [
    { name: `day: said to staff, ${day} from ${now}`, flow: supplierDesk, saved: {}, opts: { ...SUPN, now: `${now}T05:00:00Z` }, convo: [DW, ["u", `Yeah, I can help with that. Order 2001 hasn't shipped, the coater is behind, it ships ${day}.`]], pass: dayIs(iso, "ship_date", now) },
    { name: `day: said again with the reason, ${day} from ${now}`, flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No", ship_date: iso }, opts: { ...SUPN, now: `${now}T05:00:00Z` }, convo: [...PC.slice(0, 7), ["u", `It ships ${day}.`], ["a", "Got it. What's holding it up?"], ["u", `A machine broke. But yeah, ${day}.`]], pass: dayIs(iso, "ship_date", now) },
  ]),
  { name: "day: asked the date of a Thursday (May)", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: { ...SUPN, now: "2027-05-24T05:00:00Z" }, convo: [...PC.slice(0, 7), ["u", "Thursday week. What's the date for that?"]], pass: dayIs("2027-06-03", "ship_date", "2027-05-24", true) },
  { name: "day: asked what date that is", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Next Tuesday. What date is that, actually?"]], pass: dayIs("2027-01-05", "ship_date", "2027-01-02", true) },
  // The same slip in a call back: said as a day and a time.
  ...[["Not now, I'm driving. Call me back next Tuesday at three.", "2027-01-05 15:00"], ["Can you ring Wednesday morning, about ten?", "2027-01-06 10:00"], ["Try me tomorrow at half two.", "2027-01-03 14:30"], ["I'm flat out. Call me later today, four o'clock.", "2027-01-02 16:00"]].map(([u, at]) => ({ name: `day: call back (${u})`, flow: supplier, saved: { person_spoken_to: "Sam" }, opts: SUPN, convo: [...PC.slice(0, 5), ["u", u]], pass: (r) => { const e = r.content.find((b) => b.type === "tool_use" && b.name === "end_call"); if (!e) return `ok (no end yet) "${text(r).slice(0, 90)}"`; const got = e.input.call_back_at ? MOMENT(e.input.call_back_at, "2027-01-02") : e.input.call_back_in_minutes ? "minutes" : "none"; return got === at || (got === "minutes" && /today/.test(u)) ? `ok RIGHT ${e.input.call_back_at}` : `FAIL saved the wrong day: ${e.input.call_back_at} ${e.input.call_back_in_minutes || ""}`; } })),
  { name: "day: next Tuesday in Hindi", flow: { ...supplier, agent: { ...supplier.agent, language: "Hindi" } }, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 5), ["u", "नहीं, अभी नहीं।"], ["a", "ठीक है। यह किस दिन भेजा जाएगा?"], ["u", "अगले मंगलवार को।"]], pass: dayIs("2027-01-05") },
  { name: "day: Monday week", flow: supplier, saved: { person_spoken_to: "Sam", shipped: "No" }, opts: SUPN, convo: [...PC.slice(0, 7), ["u", "Not this Monday, the Monday after."]], pass: dayIs("2027-01-11") },
);

// Who rings back, said in the goodbye: only a campaign's call rings back itself.
CASES.push(
  ...[["a supplier, Thursday at two", "supplier", true, "Look, I'm on a forklift. Ring me Thursday at two."], ["a supplier, in twenty minutes", "supplier", true, "Give me twenty minutes and call back, would you?"], ["a dentist's patient, after lunch", "dentist", true, "I'm at work. Can you try me after lunch, say one thirty?"], ["ringing in, Monday at ten", "dentist", false, "Hi, it's Jo Park, I need to move my check-up but I've got to run. Can someone ring me Monday at ten?"]].map(([n, f, outbound, u]) => ({
    name: `call back (team): ${n}`, flow: { supplier, dentist }[f], saved: {}, opts: { business: f === "supplier" ? "Monsterhub" : "Bright Smiles Dental", outbound, callBackBy: "team", today: "Saturday 2 January 2027", now: "2027-01-02T05:00:00Z" },
    convo: [["a", outbound ? `Hi, it's Ava from ${f === "supplier" ? "Monsterhub about an order" : "Bright Smiles Dental about your check-up"}. This call is recorded. Is now okay?` : "Hi, this is Ava at Bright Smiles Dental. This call is recorded. How can I help?"], ["u", u]],
    pass: (r) => { const words = `${text(r)} ${endCall(r)?.goodbye || ""}`; return I_WILL_CALL.test(words) ? `FAIL promised to call back itself: "${words.trim().slice(0, 90)}"` : `ok "${words.trim().slice(0, 90)}"`; } })),
);

(async () => {
  const label = process.argv[3] || "";
  let fails = 0, total = 0;
  // Side by side (the client keeps to a few at once); printed in order.
  const done = await Promise.all(CASES.filter((c) => !ONLY || ONLY.split("|").some((x) => c.name.includes(x))).map(async (c) => {
    const system = instructionsFor(c.flow, c.saved, c.opts);
    if (process.env.DUMP_PROMPT) { require("fs").writeFileSync(process.env.DUMP_PROMPT, system); return null; }
    const messages = withBeside(c, c.convo.map(([w, t]) => ({ role: w === "a" || w === "tool" ? "assistant" : w === "result" ? "user" : "user", content: w === "tool" ? [{ type: "tool_use", id: t.id, name: t.name, input: t.input }] : w === "result" ? [{ type: "tool_result", tool_use_id: t.id, content: t.text }] : t })));
    const out = await Promise.all(Array.from({ length: RUNS }, async () => {
      const r = await withNoteRound(c, messages, await client.messages.create(withThinking(withCache({ model: MODEL, max_tokens: 300, system, tools: tools(c.flow, c.opts), messages }), THINK)));
      const v = c.pass(r, c);
      return v + (v.startsWith("FAIL") ? ` | said: "${text(r).slice(0, 90)}" notes=${JSON.stringify(notes(r))}` : "");
    }));
    return { c, out };
  }));
  for (const { c, out } of done.filter(Boolean)) {
    total += out.length;
    fails += out.filter((o) => o.startsWith("FAIL")).length;
    console.log(`\n${c.name}`); out.forEach((o) => console.log(`   ${o}`));
  }
  console.log(`\n${label} FAILS: ${fails}/${total}`);
  console.log(client.report());
})();
