// Reading a client's document into an agent (owner 2026-12-03). Two model passes:
//  1. understand: the whole document → AgentSpec (structured): goal, persona, the call flow, objections, rules,
//     the facts it leaves blank, fields, outcomes, voicemail, calling settings, open questions, what Lisna can't do.
//  2. build: the spec → an agent (the AgentDraft shape Write with AI uses), with DOCUMENT_BUILD_RULES added.
// Long reference parts (objection answers, terms, rules in detail) go into a knowledge document (`guideText`),
// so the agent's instructions stay short enough to follow on a call.

import { z } from "zod";
import { LANGUAGES } from "./languages";

const FIELD_TYPES = ["text", "number", "date", "yesno", "choice", "phone", "email"] as const;

// Read in two calls on the same document (one schema with everything is over the structured-output grammar limit):
// the conversation (SpecTalk) and the data around it (SpecData). `RawSpec` is both, merged; `cleanSpec` makes it an `AgentSpecT`.
export const SpecTalk = z.object({
  name: z.string().describe("2 to 4 words naming the agent's job, e.g. 'Solar appointment setter'"),
  summary: z.string().describe("one sentence: what the agent does"),
  direction: z.string().describe("outbound, inbound or both"),
  company: z.string().describe("the company the agent speaks for, as named in the document; empty if not named"),
  agentName: z.string().describe("the name the agent uses on calls, if the document gives one; else empty"),
  language: z.string().describe(`the language the calls are in: one of ${LANGUAGES.join(", ")}`),
  voice: z.object({ gender: z.string().describe("female, male or any"), accent: z.string().describe("e.g. Australian, American, British; empty if not said") }),
  timezone: z.string().describe("the IANA time zone of the business or the people called, from places named in the document (e.g. Australia/Brisbane); empty if none is named"),
  goal: z.string().describe("what every call is for, and what counts as success"),
  persona: z.string().describe("tone and manner, in a few lines"),
  opening: z.string().describe("how the call opens, word for word where the document gives the words, including any version for when the person's name is unknown"),
  flow: z.array(z.object({ stage: z.string().describe("short name, e.g. Gatekeeper, Pitch, Discovery, Booking"), detail: z.string().describe("what happens in this stage: the lines (word for word where given), the questions, and each branch: what the person says → what the agent does next") })).describe("the call from start to end, in order"),
  objections: z.array(z.object({ when: z.string().describe("what the person says or asks"), answer: z.string().describe("the reply, word for word where given") })),
  rules: z.array(z.string()).describe("must-do and never-say rules for the conversation itself (disclosures, claims never to make, when to end the call, privacy lines), each one line"),
  voicemail: z.string().describe("the voicemail message, word for word where given; empty if none"),
});

export const SpecData = z.object({
  facts: z.array(z.object({ key: z.string().describe("snake_case"), label: z.string(), value: z.string().describe("the value if the document gives it; empty if it's a blank or placeholder"), why: z.string().describe("when the agent says it") })).describe("business details the agent must be able to say: phone numbers, IDs, emails, addresses, prices, names of people, links. Include every placeholder or blank the document leaves for these"),
  contactFields: z.array(z.object({ key: z.string().describe("snake_case"), label: z.string(), example: z.string().describe("a typical value") })).describe("details that differ per person called and come from the business's list (their city, their utility, last visit date, product bought). Not their name (first_name and name always exist) and not the business's own details (those are facts)"),
  fields: z.array(z.object({ key: z.string().describe("snake_case"), label: z.string(), type: z.string().describe(`one of ${FIELD_TYPES.join(", ")}`), description: z.string() })).describe("what to capture on each call"),
  outcomes: z.array(z.object({ tag: z.string().describe("snake_case"), meaning: z.string() })).describe("how a call can end"),
  calling: z.object({
    days: z.array(z.number()).describe("days calls may go out, 0 = Sunday … 6 = Saturday"),
    startHour: z.number().describe("0 to 23"),
    endHour: z.number().describe("1 to 24"),
    theirTime: z.boolean().describe("true if hours are in the called person's local time"),
    attempts: z.number().describe("tries per person, 1 to 10"),
    retryHours: z.number().describe("hours between tries"),
    voicemail: z.string().describe("leave_message or hang_up"),
    notes: z.string().describe("calling rules the settings above can't hold (e.g. other hours on Saturdays, windows by industry)"),
  }),
  qaChecks: z.array(z.object({ label: z.string(), description: z.string() })).describe("how to tell a call went well: the document's own checklist if it has one, else 2 to 4 of your own"),
  toConfirm: z.array(z.string()).describe("questions the document itself leaves open, one line each"),
  needsTools: z.array(z.string()).describe("what the calls need beyond talking, from: calendar_booking, transfer_to_person, send_text, send_email, crm_save, do_not_call_register"),
});

export type RawSpec = z.infer<typeof SpecTalk> & z.infer<typeof SpecData>;
type FieldType = (typeof FIELD_TYPES)[number];
const TOOLS = ["calendar_booking", "transfer_to_person", "send_text", "send_email", "crm_save", "do_not_call_register"] as const;

/** The spec with its loose parts made exact (the schema is kept small: a strict one is too big for structured outputs). */
export type AgentSpecT = Omit<RawSpec, "direction" | "language" | "voice" | "fields" | "calling" | "needsTools"> & {
  direction: "outbound" | "inbound" | "both";
  language: string;
  voice: { gender: "female" | "male" | "any"; accent: string };
  fields: { key: string; label: string; type: FieldType; description: string }[];
  calling: { days: number[]; startHour: number; endHour: number; theirTime: boolean; attempts: number; retryHours: number; voicemail: "leave_message" | "hang_up"; notes: string };
  needsTools: (typeof TOOLS)[number][];
};

const clampInt = (n: number, lo: number, hi: number, d: number) => (Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d);

/** What the model read, made exact: unknown words become the safe default, numbers are clamped. */
export function cleanSpec(raw: RawSpec): AgentSpecT {
  const dir = raw.direction.trim().toLowerCase();
  const lang = LANGUAGES.find((l) => l.toLowerCase() === raw.language.trim().toLowerCase()) ?? "English";
  const g = raw.voice.gender.trim().toLowerCase();
  const startHour = clampInt(raw.calling.startHour, 0, 23, 9);
  return {
    ...raw,
    direction: dir === "inbound" || dir === "both" ? dir : "outbound",
    language: lang,
    voice: { gender: g === "female" || g === "male" ? g : "any", accent: raw.voice.accent },
    fields: raw.fields.map((f) => ({ ...f, type: (FIELD_TYPES as readonly string[]).includes(f.type.trim().toLowerCase()) ? (f.type.trim().toLowerCase() as FieldType) : "text" })),
    calling: {
      days: [...new Set(raw.calling.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(),
      startHour,
      endHour: Math.max(startHour + 1, clampInt(raw.calling.endHour, 1, 24, 17)),
      theirTime: raw.calling.theirTime,
      attempts: clampInt(raw.calling.attempts, 1, 10, 2),
      retryHours: clampInt(raw.calling.retryHours, 1, 336, 24),
      voicemail: raw.calling.voicemail.trim().toLowerCase() === "leave_message" ? "leave_message" : "hang_up",
      notes: raw.calling.notes,
    },
    needsTools: raw.needsTools.map((t) => t.trim().toLowerCase()).filter((t): t is AgentSpecT["needsTools"][number] => (TOOLS as readonly string[]).includes(t)),
  };
}

/** What each of the two reading calls fills in (the user message's last line). */
export const UNDERSTAND_PART = {
  talk: "Fill in the conversation part: who the agent is, the goal, the opening, the flow with every branch, objections, rules and the voicemail message.",
  data: "Fill in the data part: the business facts, the contact's own details, what to capture, the outcomes, the calling settings, the checks, the open questions and the tools needed.",
} as const;

/** Pass 1: read the document. Stable text (cached). */
export const UNDERSTAND_SYSTEM = `You read a business's brief for an AI phone agent (a call script, a playbook, notes) and turn it into a structured specification another step will build the agent from.

Two kinds of details: facts are the business's own (the same on every call: its phone number, licence, address, prices); contactFields differ per person and come from the list being called (their city, their utility, their last visit). A document's table of "variables" usually mixes both: sort each one.

facts never include the agent's own name or the business's name (those are set on the agent).

Be faithful: keep the document's own words for anything the agent says (openings, pitches, objection replies, voicemail), and keep every rule. Don't invent offers, prices, claims or policies the document doesn't make. Where the document leaves a blank, a placeholder ({{abn}}, [phone], "XXXX", "to confirm"), keep it as a blank: put it in facts with an empty value, or in toConfirm.

flow is the call in order. For each stage write the lines and questions and every branch ("not a good time → ask for a better time, end"), so nothing in the document's call is lost. Merge repeated material; drop meta-commentary (why a line works, project notes) unless it changes what the agent does.

rules are about the conversation itself. Things that are about the calling system (lists, schedules, retries, texts sent later) go into calling or needsTools, not rules.

If the document doesn't say something, leave it empty rather than guessing; for calling, use sensible weekday business hours (9 to 17, Monday to Friday, their time), 2 tries 24 hours apart, and hang up on voicemail unless the document gives a voicemail message.`;

/** Pass 2: extra rules for building from a document (added to DRAFT_SYSTEM). */
export const DOCUMENT_BUILD_RULES = `This agent is built from a business's own document, given below as a specification. Build what it describes, faithfully:
- greeting: the document's opening, as the first thing said. If it greets the person by name, give the name a fallback so it still reads well without one, e.g. "Hi {first_name|there}" or word it so the name is optional. Use {agent} and {business}.
- steps: follow the document's flow, stage by stage, with its branches (gatekeeper, not a good time, not interested, the main path). 6 to 20 steps. Keep the document's wording for the lines. Spoken lines short: no line over about 40 words; split a long pitch into a short say and a question.
- Booking on a calendar: one book action (it offers the free times itself). It saves "booked" (yesno) when it finishes, so put a branch right after it on booked: is_yes → any questions that need a picked time, then the confirmation end line (the time is {booked_time}, filled in by the booking: "you're all set for {booked_time}"); is_no → a short, warm end line that doesn't claim a booking (and any fallback the document gives, like an email or a call-back). Never put "you're booked" where a call could arrive without a booking.
- prompt: the persona, the goal, and the rules, under 350 words. Objection replies and reference material are NOT in the prompt: they're in a knowledge document the agent can read ("Call guide"); tell it to use that guide for objections and questions, answer once briefly, then return to the flow.
- Calls can't be put through to a person or send texts yet. Where the document transfers the call (to the on-call person, a manager, sales), build its fallback instead: take what that person needs, say it's flagged as urgent and they'll call back (with the document's call-back time if it gives one), and end. No transfer or text step, and no line like "I'll put you through" or "I'll text you": the agent must never promise what the call can't do.
- Facts listed in the specification are variables: write {key} where the agent says them (e.g. "our ABN is {abn}"), never a made-up value. The agent's own name and the business's name are {agent} and {business}, never facts.
- The person's own details are contact fields (in your list of contact fields): write them with a fallback, since some contacts won't have one, e.g. "here in {city|your area}", "your {utility|power} bill".
- dataFields: the specification's fields that no ask step saves. checks: the specification's QA checks.`;

/** The specification as text for the build pass (compact; the build pass doesn't see the raw document). */
export function specBrief(spec: AgentSpecT): string {
  const list = (title: string, items: string[]) => (items.length ? `\n## ${title}\n${items.map((i) => `- ${i}`).join("\n")}` : "");
  return [
    `# ${spec.name}\n${spec.summary}`,
    `Direction: ${spec.direction}. Company: ${spec.company || "(the business)"}. Agent's name: ${spec.agentName || "(not given)"}. Language: ${spec.language}.`,
    `\n## Goal\n${spec.goal}`,
    `\n## Persona\n${spec.persona}`,
    `\n## Opening\n${spec.opening}`,
    `\n## Call flow\n${spec.flow.map((f, i) => `${i + 1}. ${f.stage}: ${f.detail}`).join("\n")}`,
    list("Rules", spec.rules),
    list("Facts (variables: write {key})", spec.facts.map((f) => `{${f.key}}: ${f.label}${f.value ? ` = ${f.value}` : " (blank: the owner fills it in)"}. Said ${f.why}`)),
    list("The person's details from the list (contact fields: {key|fallback})", spec.contactFields.map((f) => `{${f.key}}: ${f.label}, e.g. ${f.example}`)),
    list("Fields to capture", spec.fields.map((f) => `${f.key} (${f.type}): ${f.label}. ${f.description}`)),
    list("Outcomes", spec.outcomes.map((o) => `${o.tag}: ${o.meaning}`)),
    list("QA checks", spec.qaChecks.map((c) => `${c.label}: ${c.description}`)),
    spec.objections.length ? `\n## Objections (these go in the Call guide, not the prompt)\n${spec.objections.map((o) => `- ${o.when}`).join("\n")}` : "",
  ].join("\n");
}

/** The knowledge document made from the spec: what the agent looks up mid-call. */
/** In every call guide: a document's reply often ends "I can have that emailed to you" or "I'll put you through". */
export const CANT_DO_YET = "WHAT A CALL CAN'T DO YET: put the caller through to a person, send a text, or send an email (a calendar booking sends its own confirmation). Where a reply below offers one of those, leave that offer out and say the team will follow up.";

export function guideText(spec: AgentSpecT): string {
  const parts = [`${spec.company || "The business"}: call guide for ${spec.name}`, "", `What the calls are for: ${spec.goal}`];
  parts.push("", CANT_DO_YET);
  if (spec.objections.length) parts.push("", "OBJECTIONS AND QUESTIONS: answer once, briefly, then go back to the call.", ...spec.objections.map((o) => `When they say: ${o.when}\nReply: ${o.answer}`));
  if (spec.rules.length) parts.push("", "RULES", ...spec.rules.map((r) => `- ${r}`));
  const known = spec.facts.filter((f) => f.value.trim());
  if (known.length) parts.push("", "DETAILS", ...known.map((f) => `- ${f.label}: ${f.value}`));
  // Not the document's call flow: the workflow carries it, and the raw flow has what calls can't do yet ("I'll put
  // you through"), which agents read from here and said (plumbing practice, 2026-12-03).
  return parts.join("\n");
}

/** What the document needs that Lisna can't do yet, in plain words (from needsTools and the calling notes). */
export function notSupportedOf(spec: AgentSpecT): string[] {
  const out: string[] = [];
  const need = new Set(spec.needsTools);
  if (need.has("send_text")) out.push("Sending texts (confirmations, reminders): not available yet.");
  if (need.has("send_email")) out.push("Sending emails after the call: use an after-call webhook to your own system for now.");
  if (need.has("do_not_call_register")) out.push("Checking numbers against a national do-not-call register: wash your list before importing it.");
  if (need.has("transfer_to_person")) out.push("Live transfer to a person: the agent flags it as urgent and takes the details for a call-back instead.");
  if (spec.calling.notes.trim()) out.push(`Calling rules a campaign can't hold yet: ${spec.calling.notes.trim()}`);
  return out;
}
