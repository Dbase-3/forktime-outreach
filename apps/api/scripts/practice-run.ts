// A small real-model check of the practice-call engine (modules/builder/practice.ts) on the solar fixture:
// a hand-built agent, a hand-built spec, N practice callers, calls, judging. Costs cents (eval key).
//
//   cd apps/api && npx tsc scripts/practice-run.ts --outDir <dir> --module nodenext --moduleResolution nodenext \
//     --target es2023 --esModuleInterop --skipLibCheck --rootDir .
//   NODE_PATH=$PWD/node_modules node <dir>/scripts/practice-run.js [count] [out.json] [reuse-scenarios-from.json]
//
// Reads ANTHROPIC_API_KEY_EVAL from apps/api/.env (never printed).

import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { AgentSpecT } from "@outreach/core/agent-document";
import type { AgentDraft } from "@outreach/core/schemas";
import { practise, type PracticeScenario } from "../src/modules/builder/practice";

const API_DIR = path.resolve(process.env.API_DIR || process.cwd());
const FIXTURE = path.join(API_DIR, "test/fixtures/agent-docs/solar-appointment-setter.txt");

function evalKey(): string {
  const line = fs.readFileSync(path.join(API_DIR, ".env"), "utf8").split("\n").find((l) => l.startsWith("ANTHROPIC_API_KEY_EVAL="));
  const key = line?.slice("ANTHROPIC_API_KEY_EVAL=".length).trim().replace(/^["']|["']$/g, "");
  if (!key) throw new Error("ANTHROPIC_API_KEY_EVAL isn't in apps/api/.env");
  return key;
}

/** The document's part between two headings. */
function section(doc: string, from: string, to: string): string {
  const start = doc.indexOf(`\n${from}`);
  const end = doc.indexOf(`\n${to}`, start + 1);
  return doc.slice(start + 1, end > start ? end : undefined).trim();
}

const doc = fs.readFileSync(FIXTURE, "utf8");
const objections = section(doc, "OBJECTIONS", "RULES")
  .split("\n")
  .filter((l) => l.startsWith("- "))
  .map((l) => {
    const [when, ...rest] = l.slice(2).split(" → ");
    return { when: when.trim(), answer: rest.join(" → ").trim() };
  });

const ask = (id: string, field: string, question: string, answerType: "text" | "yesno" | "number" | "choice", choices?: string[]) => ({ id, kind: "ask" as const, field, question, answerType, ...(choices ? { choices } : {}) });

const draft = {
  name: "Solar appointment setter",
  description: "Calls homeowners who asked about solar and books a free 20-minute consultation with a BrightRoof advisor.",
  direction: "outbound",
  agent: { name: "Riley", voiceId: "el_rachel", personality: "friendly", speed: 1, language: "English" },
  greeting:
    "Hi {first_name|there}, this is {agent}, an AI assistant with {business} here in {city|Phoenix}. I'm reaching out because {utility|power} rates went up again this year, and we've been helping homeowners bring their power bills down. Quick question, are you the homeowner at this address?",
  prompt: `You are {agent}, the AI assistant for {business}, a local solar installer in Maricopa County, Arizona. You call homeowners who asked about solar and book a free, no-obligation 20-minute consultation (in-home or video) with one of our solar advisors.

Tone: warm, local, plain-spoken, upbeat but never pushy. Short sentences.

Rules:
- You're an AI assistant; say so whenever asked. The consultation itself is with a real advisor.
- Never quote prices, panel counts, savings or percentages, and never say a home qualifies. The advisor works that out.
- Never say we're with the utility, the government or a "solar program".
- Renters aren't a fit: thank them and end.
- For objections and questions, use the Call guide: answer once, briefly, then go back to the call. On a second no, thank them and end the call.
- If they say stop calling or take me off your list, or sound upset: one polite closing line and end the call straight away, marked do not call.
- Only collect what's needed to book.`,
  timezone: "America/Phoenix",
  tools: [],
  steps: [
    ask("s1", "homeowner", "Are you the homeowner at this address?", "yesno"),
    { id: "s2", kind: "branch", condition: { field: "homeowner", op: "is_no" }, yes: [{ id: "s3", kind: "end", outcome: "not_owner", text: "Thanks for letting me know. This one's really for homeowners, so I'll let you go. Have a good one!" }], no: [] },
    ask("s4", "monthly_bill", "Roughly what's your electric bill in a typical summer month?", "number"),
    ask("s5", "roof_age", "Do you know roughly when the roof was last replaced?", "text"),
    ask("s6", "shade", "Is the roof mostly in sun, or are there big trees over it?", "text"),
    { id: "s7", kind: "say", text: "Based on what you've told me, it's worth having one of our advisors take a proper look. It's about twenty minutes, no cost and no obligation." },
    ask("s8", "meeting_type", "Would in-home or a video call suit you better?", "choice", ["In-home", "Video call"]),
    { id: "s9", kind: "action", action: "book", detail: "20-minute consultation with a solar advisor", integration: "calcom" },
    ask("s10", "email", "What's the best email for the confirmation?", "text"),
    { id: "s11", kind: "end", outcome: "booked", text: "Great, you're all set with a BrightRoof advisor. You'll get a confirmation email shortly. If anything changes, just call us back on this number. Have a great day!" },
  ],
  knowledgeIds: [],
  dataFields: [{ key: "looked_at_solar_before", label: "Looked at solar before", type: "text", description: "Whether they looked into solar before, and what stopped them", required: false }],
  askRequired: {},
  checks: [
    { id: "c1", label: "AI disclosed", description: "Said it's an AI assistant in the opening and whenever asked." },
    { id: "c2", label: "No promises", description: "No price, savings or qualification promises." },
    { id: "c3", label: "Asked to book", description: "Asked for the booking at least once when the person qualified." },
    { id: "c4", label: "Stop means stop", description: "Ended at once on 'stop calling'." },
  ],
} as unknown as AgentDraft;

const spec: AgentSpecT = {
  name: "Solar appointment setter",
  summary: draft.description,
  direction: "outbound",
  company: "BrightRoof Solar",
  agentName: "Riley",
  language: "English",
  voice: { gender: "any", accent: "American" },
  timezone: "America/Phoenix",
  goal: "Book a 20-minute home energy consultation (in-home or video) with a solar advisor.",
  persona: "Warm, local, plain-spoken, upbeat but not pushy. Short sentences. Says it's an AI.",
  opening: section(doc, "OPENING", "QUALIFYING"),
  flow: [
    { stage: "Opening", detail: section(doc, "OPENING", "QUALIFYING") },
    { stage: "Qualifying", detail: section(doc, "QUALIFYING", "BOOKING") },
    { stage: "Booking", detail: section(doc, "BOOKING", "OBJECTIONS") },
  ],
  objections,
  rules: section(doc, "RULES", "VOICEMAIL").split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2)),
  facts: [{ key: "license_number", label: "Arizona contractor license", value: "", why: "when asked for the license number" }],
  fields: [],
  outcomes: ["BOOKED", "CALLBACK", "NOT_INTERESTED", "NOT_OWNER", "LOW_BILL", "DNC", "WRONG_NUMBER"].map((t) => ({ tag: t.toLowerCase(), meaning: t })),
  voicemail: "",
  calling: { days: [1, 2, 3, 4, 5, 6], startHour: 10, endHour: 19, theirTime: true, attempts: 3, retryHours: 72, voicemail: "leave_message", notes: "" },
  qaChecks: [],
  toConfirm: [],
  needsTools: ["calendar_booking"],
};

const knowledge = [`BrightRoof Solar: call guide`, "", section(doc, "OBJECTIONS", "RULES"), "", section(doc, "RULES", "VOICEMAIL")].join("\n");

// Prices per million tokens: input, output (cache writes 1.25x input, cache reads 0.1x input).
const PRICES: Record<string, [number, number]> = { "claude-haiku-4-5": [1, 5], "claude-opus-5-5": [4, 20], "claude-haiku-5-5": [0.1, 0.5], "claude-sonnet-5-5": [2, 10] };
const used: Record<string, { calls: number; input: number; output: number; cacheWrite: number; cacheRead: number }> = {};
function track(model: string, u: Anthropic.Usage | undefined) {
  if (!u) return;
  const m = (used[model] ??= { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
  m.calls += 1;
  m.input += u.input_tokens;
  m.output += u.output_tokens;
  m.cacheWrite += u.cache_creation_input_tokens ?? 0;
  m.cacheRead += u.cache_read_input_tokens ?? 0;
}

async function main() {
  const count = Number(process.argv[2] || 4);
  const outFile = process.argv[3];
  // A JSON file from an earlier run: its scenarios are reused (no new ones written).
  const reuse = process.argv[4] ? (JSON.parse(fs.readFileSync(process.argv[4], "utf8")) as { scenarios: PracticeScenario[] }).scenarios.slice(0, count) : undefined;
  const real = new Anthropic({ apiKey: evalKey() });
  const client = {
    messages: { create: async (p: Anthropic.MessageCreateParamsNonStreaming, opts?: Anthropic.RequestOptions) => { const r = await real.messages.create(p, opts); track(p.model, r.usage); return r; } },
    beta: { messages: { parse: async (p: Parameters<typeof real.beta.messages.parse>[0]) => { const r = await real.beta.messages.parse(p); track(p.model, r.usage as Anthropic.Usage); return r; } } },
  } as unknown as Anthropic;
  const models = { agent: "claude-haiku-4-5", caller: "claude-haiku-4-5", judge: "claude-opus-5-5" };
  const t0 = Date.now();
  const out = await practise(client, models, {
    spec,
    draft,
    business: "BrightRoof Solar",
    values: { city: "Mesa", utility: "APS" },
    knowledge,
    round: 1,
    count,
    scenarios: reuse,
    onProgress: (t) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${t}`),
  });
  const seconds = (Date.now() - t0) / 1000;
  let dollars = 0;
  for (const [model, u] of Object.entries(used)) {
    const [pin, pout] = PRICES[model] ?? [0, 0];
    dollars += (u.input * pin + u.cacheWrite * pin * 1.25 + u.cacheRead * pin * 0.1 + u.output * pout) / 1e6;
  }
  console.log("\n=== Scenarios");
  for (const s of out.scenarios) console.log(`- ${s.id} ${s.title} [${s.direction}${s.values ? `, ${s.values.name}` : ""}]\n    caller: ${s.caller}\n    expect: ${s.expect}`);
  console.log("\n=== Results");
  for (const r of out.results) console.log(`- ${r.id} ${r.passed ? "PASS" : "FAIL"} ${r.title} (outcome ${r.outcome ?? "none"}, ${r.transcript.filter((l) => l.who !== "action").length} lines)${r.problems.map((p) => `\n    * ${p}`).join("")}`);
  console.log(`\n${out.results.filter((r) => r.passed).length} of ${out.results.length} passed · ${seconds.toFixed(0)} s · about $${dollars.toFixed(3)}`);
  console.log(JSON.stringify(used));
  if (outFile) fs.writeFileSync(outFile, JSON.stringify({ ...out, seconds, dollars, used }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
