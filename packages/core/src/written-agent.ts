// An agent written by the person's own assistant (Claude over MCP): the shape it writes in, how that becomes an agent,
// and the guide it reads first. The rules are the ones Minti's own builders follow, by import, so an agent written
// from outside is held to the same lines; nothing here calls a model. Pure.

import { z } from "zod";
import { DRAFT_SYSTEM, applyDraft, fieldKey } from "./agent-draft";
import { DOCUMENT_BUILD_RULES } from "./agent-document";
import { buildSteps, setFact, setModes, type EditableAgent, type StepInput } from "./agent-edits";
import { linkSteps } from "./agent-setup";
import { BUILDER_INTEGRATION_IDS } from "./agent-builder";
import { bookingText } from "./caller-messages";
import { OPS } from "./conditions";
import { newId } from "./flow-tree";
import { integrationsFor } from "./integrations";
import { LANGUAGES } from "./languages";
import { MODE_FIELD } from "./modes";
import type { AgentDraft as Draft } from "./schemas";
import { flowFromTemplate } from "./templates";
import type { Flow, Step } from "./types";
import { PICKABLE_VOICES, voiceById, voiceFor, type Voice } from "./voices";

// ---- The pieces, shared by creating an agent and changing one ----

const ANSWERS = ["text", "yesno", "number", "date", "choice"] as const;
const DATA = [...ANSWERS, "phone", "email"] as const;
const text = (max: number) => z.string().trim().min(1).max(max);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour time, like 09:00.");

export const ConditionIn = z.strictObject({
  field: z.string().max(64).describe("The answer it checks"),
  op: z.enum(Object.keys(OPS) as [keyof typeof OPS, ...(keyof typeof OPS)[]]),
  value: z.string().max(200).optional().describe("Not for is_yes, is_no, is_set, is_empty"),
  value2: z.string().max(200).optional().describe("The upper end, for between"),
}).meta({ id: "Condition" }); // an id = written once in a tool's schema and pointed to, which keeps the tools short
const leaves = [
  z.strictObject({ kind: z.literal("say"), text: text(2000) }).meta({ id: "Say" }),
  z.strictObject({ kind: z.literal("ask"), question: text(1000), field: text(64).describe("snake_case key the answer is saved under"), answerType: z.enum(ANSWERS), choices: z.array(text(100)).max(20).optional().describe("2 to 5, for answerType choice"), required: z.boolean().optional().describe("false if a call may end without it") }).meta({ id: "Ask" }),
  z.strictObject({ kind: z.literal("action"), action: z.enum(["book", "transfer", "text", "crm", "webhook"]), detail: z.string().max(1000).describe("What it does, in a few words. transfer: the person's name. text: the message's name. webhook: the URL"), integration: z.enum(BUILDER_INTEGRATION_IDS).optional().describe("The tool it runs on, for book and crm") }).meta({ id: "Action" }),
  z.strictObject({ kind: z.literal("end"), outcome: text(64).describe("snake_case result, like meeting_booked"), text: text(1000).describe("The last thing it says") }).meta({ id: "End" }),
] as const;
export const LeafIn = z.discriminatedUnion("kind", [...leaves]);
/** Checked here, not listed in the tool: the guide has them with who they are. */
export const VoiceIdIn = z.string().refine((v) => PICKABLE_VOICES.some((x) => x.id === v), "There's no voice with that id: get_writing_guide lists them.").describe("From the writing guide");
/** Decisions inside decisions, written out to a set depth: a schema that refers to itself isn't read by every assistant. */
const holding = <T extends z.ZodType>(id: string, side: T) => z.discriminatedUnion("kind", [...leaves, z.strictObject({ kind: z.literal("branch"), condition: ConditionIn, yes: z.array(side).max(60), no: z.array(side).max(60) })]).meta({ id });
export const StepIn = holding("Step", holding("Step2", holding("Step3", holding("Step4", LeafIn))));

export const FactIn = z.strictObject({ key: text(60).describe("snake_case; lines say it as {key}"), label: z.string().max(120).optional(), value: z.string().max(2000).describe("Empty when they haven't told you: they fill it in") });
export const PersonIn = z.strictObject({ kind: z.enum(["gatekeeper", "decision_maker", "customer", "custom"]), name: z.string().max(60).optional().describe("Like Staff, Owner, Supplier"), recognise: z.string().max(500).optional().describe("How it can tell it's them"), goal: z.string().max(2000).optional().describe("What it does with them") });
export const TransferIn = z.strictObject({ name: text(80).describe("As the caller hears it: Sales, Dr Patel"), phone: text(20).describe("With the country code, like +61400000000"), extension: z.string().regex(/^[0-9*#w]{0,20}$/).optional(), when: text(500).describe("When to put callers through to them"), hours: z.strictObject({ days: z.array(z.number().int().min(0).max(6)).max(7).describe("0 is Sunday"), from: clock, to: clock }).optional().describe("Only if they take calls at set times") });
export const MessageIn = z.strictObject({ name: text(80), channel: z.enum(["text", "email"]), when: z.string().max(500).default("").describe("When to send it; empty with afterBooking"), subject: z.string().max(200).optional().describe("Emails only"), body: text(5000).describe("May use {variables}. A text is 459 characters at most"), afterBooking: z.boolean().optional().describe("true: goes by itself after every booking"), anyNumber: z.boolean().optional().describe("Texts only. true: may go to another number they give on the call, read back first; without it, only to the number they're on") });
export const DataIn = z.strictObject({ key: z.string().max(64).optional(), label: text(100), type: z.enum(DATA), description: z.string().max(500).describe("What to listen for"), required: z.boolean(), choices: z.array(text(100)).max(20).optional() });
export const CheckIn = z.strictObject({ label: text(120), description: z.string().max(500).describe("How to tell the call did its job") });
export const AfterCallIn = z.strictObject({ kind: z.enum(["save_contact", "send_webhook"]), integration: z.enum(BUILDER_INTEGRATION_IDS), fields: z.array(z.string().max(64)).max(60).default([]).describe("Answers to send; empty for everything"), detail: z.string().max(1000).describe("In plain words; for a webhook, the URL") });

export const WrittenAgent = z.strictObject({
  name: text(80).describe("2 to 4 words: its job"),
  summary: text(300).describe("One sentence: what it does"),
  direction: z.enum(["outbound", "inbound", "both"]).describe("outbound: it makes calls. inbound: it answers them"),
  greeting: text(1000).describe("The first thing it says"),
  prompt: text(12000).describe("Who it is and how it behaves, never the steps"),
  steps: z.array(StepIn).min(1).max(60),
  dataFields: z.array(DataIn).max(50).default([]).describe("Picked up from the conversation without a question"),
  checks: z.array(CheckIn).max(10).default([]),
  afterCall: z.array(AfterCallIn).max(20).default([]),
  facts: z.array(FactIn).max(40).default([]).describe("What the business tells callers: prices, hours, address"),
  callGuide: z.string().max(100_000).default("").describe("Replies to objections, answers to questions and reference detail, as plain text it reads mid-call"),
  contactFields: z.array(z.strictObject({ key: text(60), label: text(80) })).max(20).default([]).describe("Details that differ per person on their list, used as {key|fallback}. Only ones the workspace doesn't have"),
  people: z.array(PersonIn).max(6).default([]).describe("Who it may be talking to, when each is handled differently. The first is who it assumes"),
  putThroughTo: z.array(TransferIn).max(20).default([]),
  sends: z.array(MessageIn).max(20).default([]),
  business: z.string().max(120).default("").describe("The company it speaks for, if not this workspace's business"),
  agentName: z.string().max(60).default("").describe("What it calls itself on calls"),
  language: z.enum(LANGUAGES as [string, ...string[]]).default("English"),
  voiceId: VoiceIdIn.optional(),
  personality: z.enum(["friendly", "professional", "upbeat", "calm"]).optional(),
});
export type WrittenAgentT = z.infer<typeof WrittenAgent>;

/** The agent as Minti keeps it (still to be checked against AgentDraftSchema), its call guide, and the contact fields to add. */
export function writtenAgent(w: WrittenAgentT, o: { now: Date; timezone: string }): { draft: Omit<Draft, "knowledgeIds"> & { knowledgeIds: string[] }; guide: string; contactFields: { key: string; label: string }[] } {
  const { id: _i, status: _s, numberId: _n, updatedAt: _u, ...blank } = flowFromTemplate(null, o.now, o.timezone);
  const { steps, askRequired } = buildSteps(w.steps as StepInput[]);
  // The same cleaning as Write with AI for everything but the steps, which may nest deeper here.
  const parts = applyDraft({ ...w, steps: [], dataFields: w.dataFields.map((f) => ({ ...f, key: f.key || f.label })), afterCall: w.afterCall } as never);
  const asked = new Set(askedIn(steps));
  const transfers = w.putThroughTo.map((t) => ({ ...t, id: newId("tr") }));
  const messages = w.sends.map((m) => ({ ...m, id: newId("msg") }));
  let agent = {
    ...blank,
    name: parts.name.slice(0, 80),
    description: parts.description,
    direction: w.direction,
    greeting: parts.greeting,
    prompt: parts.prompt,
    business: parts.business,
    steps: linkSteps(steps, transfers, messages.filter((m) => !m.afterBooking)),
    askRequired,
    dataFields: parts.dataFields.filter((f) => !asked.has(f.key)).map((f) => ({ ...f, choices: w.dataFields.find((x) => fieldKey(x.key || x.label) === f.key)?.choices })),
    checks: parts.checks,
    afterCall: w.afterCall.map((a) => ({ ...a, id: newId("ac") })),
    transfers,
    messages,
    textsIn: w.language,
    agent: { ...blank.agent, ...(w.agentName ? { name: w.agentName } : {}), language: w.language, voiceId: w.voiceId ?? voiceFor(w.language, voiceById(blank.agent.voiceId)).id, ...(w.personality ? { personality: w.personality } : {}) },
  } as unknown as EditableAgent & Pick<Flow, "facts">;
  if (w.people.length) agent = setModes(agent, w.people).agent;
  for (const f of w.facts) agent = setFact(agent, f).agent;
  return { draft: agent as never, guide: w.callGuide.trim(), contactFields: w.contactFields.map((f) => ({ key: fieldKey(f.key).slice(0, 60), label: f.label })) };
}
const askedIn = (steps: Step[]): string[] => steps.flatMap((s) => (s.kind === "ask" ? [s.field] : s.kind === "branch" ? [...askedIn(s.yes), ...askedIn(s.no)] : []));

// ---- The guide ----

export interface GuideWorkspace {
  business: string;
  timezone: string;
  fields: { key: string; label: string; type: string }[];
  connected: string[];
  /** Sign-in calendars this server can connect. */
  signIn?: string[];
}

const voiceLine = (v: Voice) => `${v.id}: ${v.name}, ${v.gender}, ${v.accent}, ${v.languages.join("/")}${v.multilingual ? " and more" : ""}, ${v.tone.toLowerCase()}`;

/** What an assistant reads before it writes or changes an agent. */
export function writingGuide(ws: GuideWorkspace): string {
  const have = new Set(ws.connected);
  return `# Before you write
Know these first, from the person, their website or a document they give you: which business it speaks for, whether it makes or answers calls, who is on the other end, what every call is for and what counts as success, and what they'll ask it. Ask for what's missing in one short message. What the business says about itself is theirs to say: use it as they put it. Never add a price, number, result or promise of your own; a detail nobody gave you is a fact with an empty value, which they fill in.
When it takes messages, ask too whether the team rings people back, and how soon if they want that said. Then the rules and the lines say the same thing. Not told: "the team will get back to you" is true (they're emailed every message), so the goodbye says it and no rule forbids it or has the agent doubt it; only WHEN stays unsaid. A rule against something one of its own lines says makes every call wrong.

# How an agent is written
${DRAFT_SYSTEM}

# When they give you a script or a document
"The specification" and "the document" below are what they gave you. The knowledge document called "Call guide" is what you write in callGuide.
${DOCUMENT_BUILD_RULES}

# People, putting calls through, texts and emails
These replace any rule above they contradict.
- Calls CAN be put through to a person, and texts and emails CAN be sent, but only to the people in putThroughTo and only the messages in sends. Where the workflow does it, use a transfer action whose detail is that person's name, or a text action (for an email too) whose detail is that message's name. The steps after a transfer run only when nobody could be reached: take a message there. Nothing in the two lists: no line offers either.
- A booking on a calendar can be confirmed by a text that goes by itself: a message with channel text and afterBooking true, e.g. "${bookingText().body}"
- people is for calls where different people are handled differently (staff pick up, then the owner). The call notes who it's talking to by itself, in ${MODE_FIELD}, starting as the first in the list: never an Ask for who they are. With two or more, the steps START with a decision on ${MODE_FIELD} (op any_of, value = the first one's name): yes = their steps, no = the next person's. Each side ends with its own End. Everyone handled the same way: leave people out.
- On calls it makes to a business, the welcome is heard by whoever picks up: it says who's calling and asks for the right person, or asks one short question in their world. When someone new comes on, they heard none of it: say who's calling again in a sentence. While staff fetch them, an Ask of a few words ("Sure, thanks, I'll hold."), saved as text: when the new person comes on, the call moves to their side by itself, so the steps after that Ask are for staff coming back without them: ask when's a better time, then an End with outcome call_back_later.

# callGuide
Plain text the agent looks things up in during a call. "When they say: … Reply: …" for each objection or question, answers one or two spoken sentences long, then rules and details. Write a fact as {key}, never its value twice. Never in the prompt too.

# After writing
Read what the answer says is left to fix and fix it with change_agent. Business facts left empty: tell the person which. Then offer a rehearsal, which finds what reading can't.

# This workspace
Business ({business}): ${ws.business || "not named yet"}
Time zone, for every agent here: ${ws.timezone}. If the business you're writing for is somewhere else, its hours and "today" would be wrong, so say so and offer set_time_zone.
Contact fields, as {key|fallback}: first_name, name, phone${ws.fields.map((f) => `, ${f.key} (${f.label}, ${f.type})`).join("")}
Tools: ${integrationsFor(ws.connected, ws.signIn).map((i) => `${i.id} (${i.name}, ${have.has(i.id) ? "connected" : "not connected: the agent can use it, and can't go live until they connect it"})`).join("; ")}; webhook (their own URL)
Voices, by voiceId (leave it out for the usual one; pick one that speaks the language, and the accent of the people called):
${PICKABLE_VOICES.map(voiceLine).join("\n")}`;
}
