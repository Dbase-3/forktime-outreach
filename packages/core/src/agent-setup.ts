// The step-by-step agent builder (owner 2026-12-12, "move to 2"): direction and industry, what it should do, who it
// talks to (modes), how it opens and gets past whoever answers (hooks and gatekeeper moves), and what it can do
// (put calls through, texts and emails, a calendar). The answers go to the same server build as a typed brief
// (one creation path, owner 2026-12-03): `setupBrief` is added to what the build reads, `setupRules` to what it's
// told when it writes the workflow, and `applySetup` puts the owner's own modes, people and messages on the agent
// word for word. Hooks and gatekeeper moves are hand-written for four industries; "Something else" asks AI for some
// (`APPROACH_SYSTEM`). Honest moves only (owner 2026-12-12): no pretexts. Pure.

import { z } from "zod";
import { MODE_FIELD, modesOf, newMode, peopleOf } from "./modes";
import { AgentModeSchema, CallerMessageSchema, TransferTargetSchema } from "./schemas";
import type { AgentMode, CallerMessage, Flow, ModeKind, Step, TransferTarget } from "./types";

// "customers" = calling people, not businesses (owner 2026-12-12: "the suggestions are mostly B2B"); offered for calls
// out only (an agent that answers calls is for a business, so the builder hides it there).
export const INDUSTRIES = ["restaurant", "clinic", "agency", "trades", "customers", "other"] as const;
/** The kinds that are people rather than businesses: never offered for an agent that only answers calls. */
export const CALLS_OUT_ONLY: readonly Industry[] = ["customers"];
export type Industry = (typeof INDUSTRIES)[number];

/** One suggestion the owner can pick and reword: a hook (said early) or a move with whoever answers (followed). */
export interface Suggestion {
  id: string;
  label: string;
  text: string;
}

interface PersonSeed {
  kind: ModeKind;
  name: string;
  recognise?: string;
  goal?: string;
}

interface Playbook {
  label: string;
  /** Calls out: who they are, as a group ("Restaurants and cafés"). */
  calling: string;
  /** Calls in: what the business is ("A restaurant or café"). */
  answering: string;
  /** What the agent might do, typed into the "What should it do?" box as an example. */
  example: { outbound: string; inbound: string };
  people: { outbound: PersonSeed[]; inbound: PersonSeed[] };
  hooks: Suggestion[];
  gatekeeper: Suggestion[];
  /** When the people called are least busy (said to the build; the draft campaign takes what it can). */
  bestTimes: string;
  /** Why people ring a business like this (calls in). */
  callers: string[];
}

// Honest gatekeeper moves shared by every industry: say who you are and why, ask for the person by role, get a time.
const HONEST_BASE: Suggestion[] = [
  { id: "why", label: "Say why, in one line", text: "If they ask what it's about, say who you are and why you're calling in one honest sentence. Never pretend to be a customer, a friend, or to be returning a call." },
  { id: "time", label: "Get a better time", text: "If the person you need isn't there, ask when they usually are, offer to call back then, and end politely." },
  { id: "name", label: "Ask their name", text: "Ask the name of the person you're talking to, use it once, and thank them for their help." },
];

export const PLAYBOOKS: Record<Industry, Playbook> = {
  restaurant: {
    label: "Restaurants and cafés",
    calling: "restaurants and cafés",
    answering: "a restaurant or café",
    example: {
      outbound: "Call restaurants on my list, ask for the owner or manager, explain our service in a sentence, and book a 15-minute call with the ones who are interested.",
      inbound: "Answer calls for my restaurant: take table bookings, answer questions about our hours and menu, and take a message for the manager when it's anything else.",
    },
    people: {
      outbound: [
        { kind: "gatekeeper", name: "Staff", recognise: "Whoever picks up, until they say they're the owner or the manager.", goal: "Ask for the owner or manager. Don't explain the offer to staff beyond one sentence. If it's a busy service, ask when's a quieter time and end." },
        { kind: "decision_maker", name: "Owner or manager", recognise: "They say they're the owner, the manager, or the person who decides.", goal: "Say why you're calling in a sentence, then follow the workflow." },
      ],
      inbound: [
        { kind: "customer", name: "Guest", recognise: "Someone booking, asking about the menu, hours or a booking they have.", goal: "Help them with their booking or question, following the workflow." },
        { kind: "custom", name: "Supplier or sales call", recognise: "They're selling something to the restaurant, or calling about a delivery or an invoice.", goal: "Take their name, company and what it's about for the manager, and end politely. Never take a booking for them." },
      ],
    },
    hooks: [
      { id: "rush", label: "Respect the rush", text: "I know service gets busy, so I'll keep this to thirty seconds." },
      { id: "quick", label: "Ask for a moment", text: "Have you got a quick moment, or is it the middle of service?" },
      { id: "local", label: "Local and specific", text: "I'm calling a few restaurants around {city|your area} this week." },
    ],
    gatekeeper: [...HONEST_BASE, { id: "service", label: "Avoid service times", text: "Never keep them on the line during a rush: if it sounds busy, ask when's quieter (usually between lunch and dinner) and end." }],
    bestTimes: "Tuesday to Friday, 2:30 to 5 pm their time (between lunch and dinner service). Never Friday or Saturday evening.",
    callers: ["table bookings", "large groups and functions", "opening hours and the menu", "takeaway orders", "changing or cancelling a booking"],
  },
  clinic: {
    label: "Dental and medical clinics",
    calling: "dental and medical clinics",
    answering: "a dental or medical clinic",
    example: {
      outbound: "Call dental clinics, ask for the practice manager, explain our service in a sentence, and book a short demo with the ones who are interested.",
      inbound: "Answer calls for my dental clinic: book check-ups, move appointments, and flag anyone in pain so we call them back first.",
    },
    people: {
      outbound: [
        { kind: "gatekeeper", name: "Reception", recognise: "Whoever picks up, until they say they're the practice manager, the owner or a dentist.", goal: "Ask for the practice manager. Reception is busy with patients: be brief, and if they're with a patient ask when's a good time and end." },
        { kind: "decision_maker", name: "Practice manager", recognise: "They say they're the practice manager, the owner, the principal dentist or doctor.", goal: "Say why you're calling in a sentence, then follow the workflow." },
      ],
      inbound: [
        { kind: "customer", name: "Patient", recognise: "Someone booking, changing an appointment, or asking about treatment or fees.", goal: "Help them book or change their appointment, following the workflow. Never give medical advice." },
        { kind: "custom", name: "Other clinic or supplier", recognise: "A lab, another clinic, a supplier or a sales call.", goal: "Take their name, where they're from and what it's about for the practice manager, and end politely." },
      ],
    },
    hooks: [
      { id: "brief", label: "Be brief", text: "I know reception is busy, so I'll be quick." },
      { id: "role", label: "Ask by role", text: "Is the practice manager in today?" },
      { id: "local", label: "Local and specific", text: "I'm calling a few clinics around {city|your area} this week." },
    ],
    gatekeeper: [...HONEST_BASE, { id: "patients", label: "Mind the patients", text: "If they're with a patient or the waiting room is busy, ask when's quieter (often late morning or mid-afternoon) and end." }],
    bestTimes: "Monday to Friday, 10 am to 12 pm and 2 to 4 pm their time. Not first thing (they're opening) or lunchtime.",
    callers: ["booking a check-up", "moving or cancelling an appointment", "pain or an emergency", "fees and health insurance", "new patients"],
  },
  agency: {
    label: "Marketing and SEO agencies",
    calling: "marketing and SEO agencies",
    answering: "a marketing or SEO agency",
    example: {
      outbound: "Call local businesses about our SEO service, find the owner, ask how they get new customers today, and book a free audit call with the ones who are interested.",
      inbound: "Answer calls for my agency: qualify new enquiries (budget, what they need, when), book a discovery call, and take messages for existing clients.",
    },
    people: {
      outbound: [
        { kind: "gatekeeper", name: "Reception", recognise: "Whoever picks up, until they say they're the owner, a director or the person who handles marketing.", goal: "Ask who looks after marketing or the website, and ask for them. If they're out, ask when's a good time and their name." },
        { kind: "decision_maker", name: "Owner or director", recognise: "They say they're the owner, a director, or they handle the marketing.", goal: "Say why you're calling in a sentence, then follow the workflow." },
      ],
      inbound: [
        { kind: "customer", name: "New enquiry", recognise: "Someone asking about the agency's services for their business.", goal: "Find out what they need, their budget and timing, following the workflow." },
        { kind: "custom", name: "Existing client", recognise: "They mention a project, campaign or account they already have with the agency.", goal: "Take their name, company and what it's about for their account manager." },
        { kind: "custom", name: "Sales call", recognise: "They're selling something to the agency.", goal: "Take their name, company and what it's about, and end politely." },
      ],
    },
    hooks: [
      { id: "google", label: "About being found", text: "It's about how {business_name|your business} shows up when people search on Google." },
      { id: "question", label: "Open with a question", text: "Quick question: how do most of your new customers find you at the moment?" },
      { id: "permission", label: "Ask permission", text: "It's a sales call, so I'll be upfront: have you got thirty seconds?" },
    ],
    gatekeeper: [...HONEST_BASE, { id: "who", label: "Ask who handles it", text: "Ask who looks after marketing or the website rather than for 'the owner': it's often someone else, and they'll put you through." }],
    bestTimes: "Tuesday to Thursday, 9 to 11:30 am their time.",
    callers: ["new enquiries about services", "existing clients about their project", "sales calls"],
  },
  trades: {
    label: "Trades and home services",
    calling: "tradies and home-service businesses",
    answering: "a trade or home-service business",
    example: {
      outbound: "Call tradies on my list, check they're the owner, ask how they handle calls while they're on a job, and book a quick call with the ones who are interested.",
      inbound: "Answer calls for my plumbing business: take quote requests with the address and the job, flag emergencies for a call back straight away, and answer questions about our service area.",
    },
    people: {
      outbound: [
        { kind: "gatekeeper", name: "Whoever answers", recognise: "Whoever picks up: often the owner themselves, sometimes an office manager or a partner.", goal: "Ask if they're the owner. If they are, they're the decision maker. If not, ask when the owner is free (they're often on site) and end." },
        { kind: "decision_maker", name: "Owner", recognise: "They say it's their business, or they're the boss.", goal: "Say why you're calling in a sentence (they may be on a job: keep it short), then follow the workflow." },
      ],
      inbound: [
        { kind: "customer", name: "Customer", recognise: "Someone who needs a job done, a quote, or an update on a job.", goal: "Find out the job, the address and how urgent it is, following the workflow." },
        { kind: "custom", name: "Supplier or sales call", recognise: "A supplier, a builder they work for, or someone selling something.", goal: "Take their name, company and what it's about for the owner, and end politely." },
      ],
    },
    hooks: [
      { id: "onsite", label: "They may be on a job", text: "I'll be quick in case you're on a job." },
      { id: "owner", label: "Check it's the owner", text: "Am I speaking with the owner?" },
      { id: "local", label: "Local and specific", text: "I'm calling a few trades around {city|your area} this week." },
    ],
    gatekeeper: [...HONEST_BASE, { id: "onsite", label: "Respect the job site", text: "If they're on a job or driving, don't pitch: ask when's better (early morning or after 4 pm) and end." }],
    bestTimes: "Monday to Friday, 7 to 8:30 am or 4 to 6 pm their time (before and after jobs).",
    callers: ["a quote", "an emergency call-out", "an update on a job", "their service area and prices"],
  },
  customers: {
    label: "Customers",
    calling: "customers (people, not businesses)",
    answering: "a business's customers",
    example: {
      outbound: "Call our customers the day before their appointment to confirm it, and move it to a new time if they can't make it.",
      inbound: "Answer calls from our customers about their bookings, and take a message for anything else.",
    },
    people: {
      // Someone else first (owner 2026-12-12): until they say they're the person on the list, nothing private is said.
      outbound: [
        { kind: "custom", name: "Someone else", recognise: "Whoever picks up, until they say they're the person you're calling: a family member, a housemate, a colleague.", goal: "Ask for the person by name. Share nothing about why you're calling. If they're not there, ask when's a good time and end politely." },
        { kind: "customer", name: "Customer", recognise: "They say they're the person on your list, or answer to their name.", goal: "Say who you are, the business, and why you're calling in a sentence, then follow the workflow." },
      ],
      inbound: [{ kind: "customer", name: "Customer", recognise: "Someone calling about their own booking, order or question.", goal: "Help them with what they need, following the workflow." }],
    },
    hooks: [
      { id: "check", label: "Check it's them", text: "Am I speaking with {first_name|the right person}?" },
      { id: "quick", label: "Say it's quick", text: "This will only take a minute." },
      { id: "from", label: "Say who it's from", text: "I'm calling from {business_name|us} about your booking." },
    ],
    gatekeeper: [
      { id: "private", label: "Keep it private", text: "If someone else answers, ask for the person by name and don't say what it's about: it's their business." },
      { id: "time", label: "Get a better time", text: "If they're not there, ask when's a good time to reach them, offer to call back then, and end politely." },
      { id: "why", label: "Say why, in one line", text: "If the person asks what it's about, say who you are and why you're calling in one honest sentence." },
    ],
    bestTimes: "Weekdays 10 am to 7 pm, or Saturday 10 am to 2 pm, their time. Not early mornings, late evenings or Sundays.",
    callers: ["their booking or appointment", "a call they missed from you", "a question about their order or account"],
  },
  other: {
    label: "Something else",
    calling: "businesses",
    answering: "a business",
    example: {
      outbound: "Call people on my list, find the right person, explain why we're calling in a sentence, and book a call with the ones who are interested.",
      inbound: "Answer calls for my business: answer questions, take bookings or messages, and pass on anything urgent.",
    },
    people: {
      outbound: [
        { kind: "gatekeeper", name: "Staff" },
        { kind: "decision_maker", name: "Owner" },
      ],
      inbound: [
        { kind: "customer", name: "Customer" },
        { kind: "custom", name: "Someone else", recognise: "A supplier, a sales call, or anyone who isn't a customer.", goal: "Take their name and what it's about for the team, and end politely." },
      ],
    },
    hooks: [],
    gatekeeper: HONEST_BASE,
    bestTimes: "",
    callers: [],
  },
};

/**
 * The one person a new agent starts with (owner 2026-12-12: "the simple one should be selected first"): the owner or
 * decision maker on calls out, the customer on calls in. The fuller path (staff first, then the owner) is one click.
 */
export function simplestPeople(industry: Industry, direction: Flow["direction"]): AgentMode[] {
  const all = startingPeople(industry, direction);
  const main = all.find((m) => m.kind === "decision_maker") ?? all.find((m) => m.kind === "customer") ?? all[all.length - 1];
  return main ? [main] : [];
}

/** The modes a setup starts with, for this industry and direction ("both" = the calls-out people). */
export function startingPeople(industry: Industry, direction: Flow["direction"]): AgentMode[] {
  const seeds = PLAYBOOKS[industry].people[direction === "inbound" ? "inbound" : "outbound"];
  return seeds.map((s) => {
    const m = newMode(s.kind, s.name);
    return { ...m, recognise: s.recognise ?? m.recognise, goal: s.goal ?? m.goal };
  });
}

// ---- What the wizard sends ----

const line = (n: number) => z.string().trim().max(n);
const SuggestionSchema = z.object({ id: line(40), label: line(80), text: line(400) });

export const BuildSetupSchema = z.object({
  direction: z.enum(["outbound", "inbound", "both"]),
  industry: z.enum(INDUSTRIES),
  /** "Something else": what kind of business, in their words. */
  industryText: line(120).optional(),
  modes: z.array(AgentModeSchema).max(6).default([]),
  hooks: z.array(SuggestionSchema).max(6).default([]),
  gatekeeper: z.array(SuggestionSchema).max(8).default([]),
  transfers: z.array(TransferTargetSchema).max(10).default([]),
  messages: z.array(CallerMessageSchema).max(10).default([]),
  /** The calendar it books into (an integration id), if one is connected and picked. */
  calendar: line(40).optional(),
  notes: line(2000).optional(),
});
export type BuildSetup = z.infer<typeof BuildSetupSchema>;

/** A setup from untrusted input (a multipart field is a JSON string); null when absent or not a setup. */
export function setupOf(raw: unknown): BuildSetup | null {
  if (raw == null || raw === "") return null;
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const parsed = BuildSetupSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** One example for "What should it do?": a short label and the sentence it types into the box. */
export interface ExampleBrief { label: string; text: string }

/**
 * The examples behind "See examples" (owner 2026-12-12: "show them examples with the integrations we give them, so
 * they know they can write that part freely"). The kind of business's own example first, then ones that use what
 * really works on a call today: booking in Cal.com, saving to GoHighLevel or Twenty, putting calls through, texts.
 * Never a tool that isn't available (Google Calendar and Outlook need the server's sign-in apps).
 */
export function exampleBriefs(industry: Industry | null, direction: Flow["direction"], industryText = ""): ExampleBrief[] {
  const book = industry ? PLAYBOOKS[industry] : null;
  const typed = industryText.trim();
  if (direction === "inbound") {
    const biz = industry === "other" || !book ? "my business" : book.answering;
    return [
      ...(book && industry !== "other" ? [{ label: "A good start", text: book.example.inbound }] : []),
      { label: "Book into Cal.com", text: `Answer calls for ${biz}, answer questions about our prices and hours, and book appointments in my Cal.com calendar. Text them a confirmation after they book.` },
      { label: "Save to GoHighLevel", text: `Take enquiries for ${biz}: get their name, phone, email and what they need, and save them to GoHighLevel.` },
      { label: "Put urgent calls through", text: `Answer calls after hours for ${biz}, take a message, and put anything urgent through to the owner's mobile.` },
      { label: "Save to Twenty", text: `Answer questions from our website and documents, and save every new caller to Twenty with a note of what they asked.` },
    ];
  }
  const people = industry === "customers" || !book ? "" : industry === "other" ? typed || "businesses" : book.calling;
  if (industry === "customers") {
    return [
      { label: "A good start", text: PLAYBOOKS.customers.example.outbound },
      { label: "Book into Cal.com", text: "Call people who enquired on our website, answer their questions, and book the ones who are ready into my Cal.com calendar." },
      { label: "From GoHighLevel", text: "Call new leads from GoHighLevel within minutes of them signing up, ask what they need and when, and save the answers back to GoHighLevel." },
      { label: "Text after the call", text: "Call customers who haven't been in for six months, offer them a time to come back, and text them our booking link if they'd rather book themselves." },
    ];
  }
  return [
    ...(book && industry !== "other" ? [{ label: "A good start", text: book.example.outbound }] : []),
    { label: "Book into Cal.com", text: `Call ${people} on my list, find the person who decides, say why we're calling in a sentence, and book a 15-minute call in my Cal.com calendar with the ones who are interested.` },
    { label: "Save to GoHighLevel", text: `Call ${people} from my list, ask if they're open to a quick chat about what we do, and save every answer and outcome to GoHighLevel.` },
    { label: "Put them through", text: `Call ${people}, ask for the owner, and if they want to talk now, put them through to me. Otherwise ask when's a good time and call back then.` },
    { label: "Text the details", text: `Call ${people} on my list, explain our offer in a sentence, and text the interested ones a link to our prices.` },
  ];
}

const who = (s: BuildSetup) => (s.industry === "other" ? s.industryText?.trim() || "businesses" : s.direction === "inbound" ? PLAYBOOKS[s.industry].answering : PLAYBOOKS[s.industry].calling);

/** What the owner set up, as text added to what the build reads. It wins over the brief where they differ. */
export function setupBrief(s: BuildSetup): string {
  const out = ["", "# From the owner's step-by-step setup (where it differs from the text above, this wins)"];
  out.push(s.direction === "inbound" ? `Calls: it answers calls for ${who(s)}.` : `Calls: it ${s.direction === "both" ? "answers calls and also makes them" : "makes calls"}; the people called are ${who(s)}.`);
  const people = peopleOf(s);
  const modes = modesOf(s);
  if (people.length === 1) out.push("", `Every call is with: ${people[0].name}. What to do: ${people[0].goal} (no one else to switch to: no decision on who they are).`);
  if (modes.length) {
    out.push("", `Who it may be talking to (the call notes it in ${MODE_FIELD}; it starts as ${modes[0].name}):`);
    for (const m of modes) out.push(`- ${m.name}: how to tell: ${m.recognise} What to do: ${m.goal}`);
  }
  if (s.hooks.length) out.push("", "How it opens (the owner picked these; use their words early in the call):", ...s.hooks.map((h) => `- ${h.text}`));
  if (s.gatekeeper.length) out.push("", "With whoever answers before the right person (honest moves only):", ...s.gatekeeper.map((g) => `- ${g.text}`));
  if (s.direction !== "inbound" && s.industry !== "other" && PLAYBOOKS[s.industry].bestTimes) out.push("", `Best times to call: ${PLAYBOOKS[s.industry].bestTimes}`);
  if (s.direction !== "outbound" && PLAYBOOKS[s.industry].callers.length) out.push("", `People usually ring about: ${PLAYBOOKS[s.industry].callers.join(", ")}.`);
  if (s.transfers.length) out.push("", "It can put calls through to:", ...s.transfers.map((t) => `- ${t.name}: when ${t.when}`));
  const sent = s.messages.filter((m) => !m.afterBooking);
  const after = s.messages.filter((m) => m.afterBooking);
  if (sent.length) out.push("", "Texts and emails it can send the caller:", ...sent.map((m) => `- "${m.name}" (${m.channel}): when ${m.when}`));
  if (after.length) out.push("", `Sent by itself after every booking: ${after.map((m) => `"${m.name}" (${m.channel})`).join(", ")}.`);
  if (s.calendar) out.push("", `It books into the calendar: ${s.calendar}.`);
  if (s.notes?.trim()) out.push("", "The owner's notes:", s.notes.trim());
  return out.join("\n");
}

/** What a build with this setup is told when it writes the workflow (added after DOCUMENT_BUILD_RULES). */
export function setupRules(s: BuildSetup): string {
  const out: string[] = ["", "From the owner's setup (these replace any rule above they contradict):"];
  const modes = modesOf(s);
  if (modes.length) {
    const names = modes.map((m) => m.name);
    out.push(
      `- Who it's talking to is noted on the call by itself, in ${MODE_FIELD} (a choice: ${names.join(", ")}); a call starts as ${names[0]}. Never an Ask for who they are. The steps START with a decision on ${MODE_FIELD} (op any_of, value "${names[0]}"): yes = the steps for ${names[0]}; no = ${names.length === 2 ? `the steps for ${names[1]}` : `a decision on ${MODE_FIELD} for "${names[1]}", and so on (the last one's steps on the last no)`}. Each side ends with its own End.`,
      `- When someone is put on mid-call (staff fetch the owner), ${MODE_FIELD} changes and the workflow follows the new person's side by itself: the first side ends only when they can't or won't put you through (ask when's better, end with outcome call_back_later).`,
    );
  }
  if (s.transfers.length) out.push(`- It CAN put calls through to: ${s.transfers.map((t) => `${t.name} (when ${t.when})`).join("; ")}. Where the flow does that, a transfer action step with detail = the person's name exactly. The steps after it run only when they couldn't be reached: a short End that takes a message.`);
  const sent = s.messages.filter((m) => !m.afterBooking);
  if (sent.length) out.push(`- It CAN send: ${sent.map((m) => `"${m.name}" (${m.channel}, when ${m.when})`).join("; ")}. Where the flow sends one, a text action step with detail = the message's name exactly; never write the message itself in a line. It may offer these, and only these.`);
  if (s.messages.some((m) => m.afterBooking)) out.push("- A confirmation goes by itself after every booking: no step and no line for it beyond saying they'll get it.");
  return out.length > 2 ? out.join("\n") : "";
}

/** What the call guide's "can't do yet" line still covers once the setup has added people and messages. */
export function cantDoWith(s: Pick<BuildSetup, "transfers" | "messages"> | null): { transfer: boolean; text: boolean; email: boolean } {
  const ch = new Set((s?.messages ?? []).map((m) => m.channel));
  return { transfer: !s?.transfers.length, text: !ch.has("text"), email: !ch.has("email") };
}

const norm = (t: string) => t.trim().toLowerCase();

/** The person (or message) a step's detail names, else the only one there is. */
function pick<T extends { id: string; name: string }>(list: T[], detail: string): T | undefined {
  const d = norm(detail);
  return list.find((x) => d.includes(norm(x.name))) ?? (list.length === 1 ? list[0] : undefined);
}

function link(steps: Step[], transfers: TransferTarget[], messages: CallerMessage[]): Step[] {
  return steps.map((st) => {
    if (st.kind === "branch") return { ...st, yes: link(st.yes, transfers, messages), no: link(st.no, transfers, messages) };
    if (st.kind !== "action") return st;
    if (st.action === "transfer" && !st.transferId) {
      const t = pick(transfers, st.detail);
      return t ? { ...st, transferId: t.id } : st;
    }
    if (st.action === "text" && !st.messageId) {
      const m = pick(messages, st.detail);
      return m ? { ...st, messageId: m.id } : st;
    }
    return st;
  });
}

/** The owner's modes, people and messages on the built agent, word for word, and its steps linked to them. */
export function applySetup<F extends Pick<Flow, "steps"> & Partial<Pick<Flow, "modes" | "transfers" | "messages">>>(flow: F, s: BuildSetup | null): F {
  if (!s) return flow;
  const sendable = s.messages.filter((m) => !m.afterBooking);
  return {
    ...flow,
    ...(peopleOf(s).length ? { modes: peopleOf(s) } : {}),
    ...(s.transfers.length ? { transfers: s.transfers } : {}),
    ...(s.messages.length ? { messages: s.messages } : {}),
    steps: link(flow.steps, s.transfers, sendable),
  };
}

// ---- "Something else": hooks and gatekeeper moves from AI ----

export const ApproachShape = z.object({
  hooks: z.array(z.object({ label: z.string().describe("2 to 4 words"), text: z.string().describe("one short spoken line, under 20 words") })).describe("3 openers"),
  gatekeeper: z.array(z.object({ label: z.string().describe("2 to 4 words"), text: z.string().describe("one instruction for the agent, one or two sentences") })).describe("2 or 3 moves for whoever answers first"),
  bestTimes: z.string().describe("when these people are least busy, one short sentence; empty if unsure"),
});

export const APPROACH_SYSTEM = `You suggest how an AI phone agent opens its calls and gets past whoever answers first, for one kind of business. The owner picks what fits and rewords it.

Honest only. Never suggest a pretext: pretending to be a customer, a friend, someone they know, returning a call that never happened, an "urgent" or "personal" matter, or anything that hides that it's a sales call when asked. Good moves are respectful and plain: say who you are and why in one line, ask for the right person by role, ask when they're free and call back then, respect their busy times.

Hooks are one short line each, said early, about the people being called (their busy times, their world), never a claim about the caller's product, a price or a result. Spoken English, no exclamation marks. You may use {city|your area} or {business_name|your business}.`;

/** The AI's suggestions as the wizard's list (ids added, empty lines dropped). */
export function approachOut(raw: z.infer<typeof ApproachShape>): { hooks: Suggestion[]; gatekeeper: Suggestion[]; bestTimes: string } {
  const clean = (list: { label: string; text: string }[], prefix: string) =>
    list.filter((x) => x.text.trim()).slice(0, 4).map((x, i) => ({ id: `${prefix}${i}`, label: x.label.trim().slice(0, 80) || "Suggestion", text: x.text.trim().slice(0, 400) }));
  return { hooks: clean(raw.hooks, "ai_h"), gatekeeper: [...HONEST_BASE, ...clean(raw.gatekeeper, "ai_g")], bestTimes: raw.bestTimes.trim().slice(0, 200) };
}
