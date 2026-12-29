// The step-by-step agent builder (owner 2026-12-12): direction, industry and the goal of the calls; what it should
// do; who it talks to (modes, which also cover staff picking up first); the hook and the welcome; and what it can do
// (put calls through, texts and emails, a calendar). The answers go to the same server build as a typed brief
// (one creation path, owner 2026-12-03): `setupBrief` is added to what the build reads, `setupRules` to what it's
// told when it writes the workflow, and `applySetup` puts the owner's own modes, people and messages on the agent
// word for word. Hook ideas are hand-written per kind of business and goal (`hookIdeas`); AI adds more
// (`HOOKS_SYSTEM`). Honest only (owner 2026-12-12): no pretexts. Pure.

import { z } from "zod";
import { MODE_FIELD, modesOf, newMode, peopleOf } from "./modes";
import { OwnerAnswerSchema, answersBrief } from "./owner-answers";
import { AgentModeSchema, CallerMessageSchema, TransferTargetSchema } from "./schemas";
import type { AgentMode, CallerMessage, Flow, ModeKind, Step, TransferTarget } from "./types";

// "customers" = calling people, not businesses (owner 2026-12-12: "the suggestions are mostly B2B"); offered for calls
// out only (an agent that answers calls is for a business, so the builder hides it there).
export const INDUSTRIES = ["restaurant", "clinic", "agency", "trades", "customers", "other"] as const;
/** The kinds that are people rather than businesses: never offered for an agent that only answers calls. */
export const CALLS_OUT_ONLY: readonly Industry[] = ["customers"];
export type Industry = (typeof INDUSTRIES)[number];

// ---- Businesses or people (owner 2026-12-12: the builder opens on two cards, B2B and B2C) ----

export type Audience = "b2b" | "b2c";

/** B2B: the kinds of business offered ("Who does it call?" on calls out; their own business on calls in). */
export function industriesFor(direction: Flow["direction"]): Industry[] {
  return direction === "inbound" ? ["agency", "trades", "other"] : ["restaurant", "clinic", "agency", "trades", "other"];
}

/**
 * B2C: "What's your business?" (the people called or calling are its customers). Calls out run on the customers
 * playbook; calls in on the business's own one, or "Something else" in its words.
 */
export const OWN_BUSINESSES = [
  { id: "restaurant", label: "Restaurant or café", industry: "restaurant", words: "a restaurant or café" },
  { id: "clinic", label: "Dental or medical clinic", industry: "clinic", words: "a dental or medical clinic" },
  { id: "salon", label: "Salon or spa", industry: "other", words: "a salon or spa" },
  { id: "fitness", label: "Gym or fitness", industry: "other", words: "a gym or fitness studio" },
  { id: "trades", label: "Trades or home services", industry: "trades", words: "a trade or home-service business" },
  { id: "office", label: "Law firm or office", industry: "other", words: "a law firm or professional office" },
  { id: "other", label: "Something else", industry: "other", words: "" },
] as const satisfies readonly { id: string; label: string; industry: Industry; words: string }[];
export type OwnBusiness = (typeof OWN_BUSINESSES)[number]["id"];

// ---- The goal of the calls (owner 2026-12-12, from the CEO notes: "every call has a purpose") ----

export const GOALS = {
  meeting: { label: "Book a meeting or demo", hint: "A short call or demo with the person who decides." },
  sell: { label: "Sell on the call", hint: "Get a yes on the call itself." },
  appointment: { label: "Book appointments", hint: "Get them booked in." },
  remind: { label: "Remind or confirm", hint: "Like a dentist's call the day before." },
  follow_up: { label: "Follow up leads", hint: "People who already showed interest." },
  win_back: { label: "Win back old customers", hint: "People who haven't been back in a while." },
  bookings: { label: "Take bookings", hint: "Book callers in." },
  questions: { label: "Answer questions", hint: "Hours, prices, services." },
  messages: { label: "Take messages", hint: "Who called and what about, for the team." },
  qualify: { label: "Qualify new enquiries", hint: "What they need, budget and timing." },
} as const;
export type Goal = keyof typeof GOALS;
export const GOAL_IDS = Object.keys(GOALS) as [Goal, ...Goal[]];

/** The goals offered for this direction and kind of business (calls out to people differ from calls out to businesses). */
export function goalsFor(direction: Flow["direction"], industry: Industry | null): Goal[] {
  if (direction === "inbound") return ["bookings", "questions", "messages", "qualify"];
  if (industry === "customers") return ["appointment", "remind", "follow_up", "win_back", "sell"];
  return ["meeting", "sell", "follow_up", "win_back"];
}

/** Goals where a hook (an offer) has no place: a reminder call has nothing to sell. Calls in never have one. */
export function wantsHook(direction: Flow["direction"], goal: Goal | null): boolean {
  return direction !== "inbound" && goal !== "remind";
}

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
  /** Hook ideas when calling them to sell something: offers like this business's sellers make. The owner rewords. */
  offers: Suggestion[];
  /** When the people called are least busy (said to the build; the draft campaign takes what it can). */
  bestTimes: string;
  /** Why people ring a business like this (calls in). */
  callers: string[];
}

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
        { kind: "gatekeeper", name: "Staff", recognise: "Whoever picks up, until they say they're the owner or the manager.", goal: "Ask for the owner or manager. Don't pitch to staff, but if they ask what it's about, tell them plainly in a sentence. If it's a busy service, ask when's a quieter time and end." },
        { kind: "decision_maker", name: "Owner or manager", recognise: "They say they're the owner, the manager, or the person who decides.", goal: "Say why you're calling in a sentence, then follow the workflow." },
      ],
      inbound: [
        { kind: "customer", name: "Guest", recognise: "Someone booking, asking about the menu, hours or a booking they have.", goal: "Help them with their booking or question, following the workflow." },
        { kind: "custom", name: "Supplier or sales call", recognise: "They're selling something to the restaurant, or calling about a delivery or an invoice.", goal: "Take their name, company and what it's about for the manager, and end politely. Never take a booking for them." },
      ],
    },
    offers: [
      { id: "diners", label: "More diners", text: "We help restaurants like yours fill more tables on the quiet nights." },
      { id: "gift_cards", label: "Free gift cards", text: "We'll set you up to sell gift cards, at no cost to you." },
      { id: "free_start", label: "Free to start", text: "You can try it free for the first three months, no contract." },
    ],
    bestTimes: "Tuesday to Friday, 2:30 to 5 pm their time (between lunch and dinner service). Never Friday or Saturday evening.",
    callers: ["table bookings", "large groups and functions", "opening hours and the menu", "takeaway orders", "changing or cancelling a booking"],
  },
  clinic: {
    label: "Dental and medical clinics",
    calling: "dental and medical clinics",
    answering: "a dental or medical clinic",
    example: {
      outbound: "Call dental clinics, ask for the practice manager, explain our service in a sentence, and book a short demo with the ones who are interested.",
      inbound: "Answer calls for my dental clinic: book check-ups, move appointments, and note anyone in pain as urgent.",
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
    offers: [
      { id: "patients", label: "More new patients", text: "We help clinics like yours book more new patients without adding to reception's load." },
      { id: "no_shows", label: "Fewer no-shows", text: "We cut no-shows by reminding patients before every appointment." },
      { id: "trial", label: "Free trial", text: "You can try it free for the first month." },
    ],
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
    offers: [
      { id: "audit", label: "A free audit", text: "We'll do a free audit of how {business_name|your business} shows up on Google, no strings attached." },
      { id: "strategy", label: "A free strategy call", text: "We're offering a free 20-minute strategy call to a few businesses in {city|your area} this month." },
      { id: "first_month", label: "First month free", text: "Your first month is on us, so you can see the results before you pay." },
    ],
    bestTimes: "Tuesday to Thursday, 9 to 11:30 am their time.",
    callers: ["new enquiries about services", "existing clients about their project", "sales calls"],
  },
  trades: {
    label: "Trades and home services",
    calling: "tradies and home-service businesses",
    answering: "a trade or home-service business",
    example: {
      outbound: "Call tradies on my list, check they're the owner, ask how they handle calls while they're on a job, and book a quick call with the ones who are interested.",
      inbound: "Answer calls for my plumbing business: take quote requests with the address and the job, note emergencies as urgent, and answer questions about our service area.",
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
    offers: [
      { id: "missed", label: "Never miss a job", text: "We answer your calls while you're on the tools, so you never miss a job." },
      { id: "more_jobs", label: "More jobs booked", text: "We help tradies like you book more jobs without more time on the phone." },
      { id: "free_month", label: "Free to try", text: "You can try it free for the first month, no contract." },
    ],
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
    offers: [], // by goal: CUSTOMER_OFFERS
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
    offers: [],
    bestTimes: "",
    callers: [],
  },
};

// Calling people (not businesses): the hook depends on the goal, not the kind of business.
const CUSTOMER_OFFERS: Partial<Record<Goal, Suggestion[]>> = {
  appointment: [
    { id: "first_visit", label: "A first-visit offer", text: "Your first visit comes with 20% off." },
    { id: "spots", label: "Spots this week", text: "We've got a few spots open this week." },
  ],
  follow_up: [
    { id: "kept", label: "A spot kept for them", text: "You asked about us a little while ago, and we've kept a spot for you this week." },
    { id: "special", label: "A special price", text: "We've got a special price this month for people who enquired." },
  ],
  win_back: [
    { id: "miss", label: "We'd love you back", text: "It's been a while, so your next visit comes with 20% off." },
    { id: "new", label: "Something new", text: "We've added a few new things since your last visit." },
  ],
  sell: [{ id: "existing", label: "For customers only", text: "We've got an offer just for our existing customers this month." }],
};

// Calling businesses back: one idea that fits the goal, before the kind of business's own.
const GOAL_OFFERS: Partial<Record<Goal, Suggestion>> = {
  follow_up: { id: "better", label: "A better offer now", text: "You asked about us a while back, and we've got a better offer for you now." },
  win_back: { id: "back", label: "A come-back offer", text: "We'd love to have you back, so your first month back is on us." },
};

/**
 * Hook ideas for the builder's Hook & welcome step (owner 2026-12-12, CEO notes: "free diners, gift cards, free for
 * six months, SEO: a free audit"): what makes them want to listen. Ideas only: the owner picks one and makes it true
 * for them, since the agent says it as written. None for calls in or reminders; "Something else" asks AI.
 */
export function hookIdeas(industry: Industry | null, direction: Flow["direction"], goal: Goal | null): Suggestion[] {
  if (!industry || !wantsHook(direction, goal)) return [];
  if (industry === "customers") return goal ? CUSTOMER_OFFERS[goal] ?? [] : [];
  const lead = goal ? GOAL_OFFERS[goal] : undefined;
  return [...(lead ? [lead] : []), ...PLAYBOOKS[industry].offers];
}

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
  /** Businesses or people (the builder's first screen). */
  audience: z.enum(["b2b", "b2c"]).optional(),
  /** B2C: the business making or taking the calls, in words ("a salon or spa"). */
  business: line(120).optional(),
  /** What every call is for (step 1). */
  goal: z.enum(GOAL_IDS).optional(),
  /** The offer that makes them listen (calls out), in the owner's words: said as written. */
  hook: line(400).optional(),
  /**
   * Three more from the CEO's campaign sheet (owner 2026-12-15): the result the people called want ("Primary
   * outcome": more repeat customers), what to say about price, and a client to name as proof. Calls out only.
   */
  result: line(200).optional(),
  price: line(300).optional(),
  proof: line(300).optional(),
  modes: z.array(AgentModeSchema).max(6).default([]),
  /** Older builders' openers and gatekeeper moves (the builder sends neither since 2026-12-12; still read). */
  hooks: z.array(SuggestionSchema).max(6).default([]),
  gatekeeper: z.array(SuggestionSchema).max(8).default([]),
  transfers: z.array(TransferTargetSchema).max(10).default([]),
  messages: z.array(CallerMessageSchema).max(10).default([]),
  /** The calendar it books into (an integration id), if one is connected and picked. */
  calendar: line(40).optional(),
  notes: line(2000).optional(),
  /** What they answered about the business (calls in): owner-answers.ts, on the agent as business facts. */
  answers: z.array(OwnerAnswerSchema).max(20).optional(),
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
export function exampleBriefs(industry: Industry | null, direction: Flow["direction"], industryText = "", goal: Goal | null = null): ExampleBrief[] {
  const own = goal ? goalExample(industry, direction, industryText, goal) : null;
  const rest = baseExamples(industry, direction, industryText);
  return own ? [{ label: "For your goal", text: own }, ...rest] : rest;
}

/** The example for the goal picked in step 1 (owner 2026-12-12): listed first and used as the box's placeholder. */
function goalExample(industry: Industry | null, direction: Flow["direction"], industryText: string, goal: Goal): string | null {
  const book = industry ? PLAYBOOKS[industry] : null;
  if (direction === "inbound") {
    const biz = industry === "other" || !book ? "my business" : book.answering;
    const lines: Partial<Record<Goal, string>> = {
      bookings: `Answer calls for ${biz}, take bookings with their name, time and number, and answer questions about our hours.`,
      questions: `Answer calls for ${biz}: answer questions about our hours, prices and services, and take a message for anything else.`,
      messages: `Answer calls for ${biz}: take the caller's name, number and what it's about for the team, and flag anything urgent.`,
      qualify: `Answer calls for ${biz}: find out what new callers need, their budget and timing, and book a call with the good fits.`,
    };
    return lines[goal] ?? null;
  }
  if (industry === "customers") {
    const lines: Partial<Record<Goal, string>> = {
      appointment: "Call people who enquired, answer their questions, and book them in for an appointment.",
      remind: PLAYBOOKS.customers.example.outbound,
      follow_up: "Call people who enquired but didn't book, remind them who we are, share this month's offer, and book the ones who are ready.",
      win_back: "Call customers who haven't been in for six months, offer them a deal to come back, and book them in.",
      sell: "Call our existing customers about our new offer, answer their questions, and take their details when they want it.",
    };
    return lines[goal] ?? null;
  }
  const people = industry === "other" || !book ? industryText.trim() || "businesses" : book.calling;
  const lines: Partial<Record<Goal, string>> = {
    meeting: `Call ${people}, find the person who decides, say why we're calling in a sentence, and book a 15-minute meeting with the ones who are interested.`,
    sell: `Call ${people}, explain our offer in a sentence, answer their questions, and take their details to sign them up when they say yes.`,
    follow_up: `Call ${people} who enquired with us before, remind them who we are, share our current offer, and book a call with the ones still interested.`,
    win_back: `Call ${people} who used to work with us, ask how things are going, offer them a come-back deal, and book a call with the interested ones.`,
  };
  return lines[goal] ?? null;
}

function baseExamples(industry: Industry | null, direction: Flow["direction"], industryText: string): ExampleBrief[] {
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
  if (s.audience === "b2c" && s.business?.trim() && s.direction !== "inbound") out.push(`The business making the calls: ${s.business.trim()}; the people called are its customers.`);
  if (s.goal) out.push("", `The goal of every call: ${GOALS[s.goal].label.toLowerCase()}. Success means reaching it; the workflow leads there.`);
  // Two layers (CEO's gatekeeper framework, owner 2026-12-15): "as written; never add" left the agent two moves when
  // asked "what's this about?" or "what do you do?": say the hook again word for word, or dodge (bench: 89 and 75 of
  // 266 calls). The hook is for the person who decides; anything else about it is a sentence of the agent's own.
  // A hook typed like a headline ("Free gift cards for your restaurant, plus automatic follow-ups…") was built into a
  // line said word for word, straight after "Have you got thirty seconds?": "a random sentence, I didn't get what she's
  // saying" (owner's test call 2026-12-16). The words stay the owner's; the line around them is speech.
  if (s.hook?.trim())
    out.push("", `The hook (the reason for the call, for the person who decides: say it to them once, close to these words, as one spoken sentence with a short lead-in ("So here's the idea: …") and a subject and verb ("we give you…", "you get…"): a hook written like a headline ("Free X, plus Y") becomes that sentence, its words kept and nothing added; never add a number, price, result or promise it doesn't have. Asked again, or asked what you do, answer in one short sentence of your own from this setup and the text above, in different words from the hook (never its own words again; the answer is always there, so never "I don't know what we do"). Anything they don't say (${s.price?.trim() ? "" : "a price, "}how long it takes, what it covers) gets one plain sentence saying you don't have that, and if a meeting is on offer, that they can ask it there; never a guess. Pressed again on it, don't repeat yourself: say it's a fair thing to want and let them choose): ${s.hook.trim()}`);
  // The result is what the welcome's question to staff is about; price and proof are the owner's own answers, so they
  // replace "I don't have that" for those two questions (owners who wanted a price wouldn't book: bench round 3).
  if (s.result?.trim()) out.push("", `The result the people called want (what the call is about for them; the welcome's question to whoever picks up asks about it in their words): ${s.result.trim()}`);
  if (s.price?.trim()) out.push("", `What to say about price, when they ask (the owner's own answer: say it close to these words; it's the whole answer, so never add a number, plan or discount to it): ${s.price.trim()}`);
  if (s.proof?.trim()) out.push("", `Proof the owner approved (say it once, to the person who decides, when they hesitate or ask who uses it; never more than this): ${s.proof.trim()}`);
  const people = peopleOf(s);
  const modes = modesOf(s);
  if (people.length === 1) out.push("", `Every call is with: ${people[0].name}. What to do: ${people[0].goal} (no one else to switch to: no decision on who they are).`);
  if (modes.length) {
    out.push("", `Who it may be talking to (the call notes it in ${MODE_FIELD}; it starts as ${modes[0].name}):`);
    for (const m of modes) out.push(`- ${m.name}: how to tell: ${m.recognise} What to do: ${m.goal}`);
    const first = modes[0];
    const target = modes.find((m) => m.kind === "decision_maker" || m.kind === "customer");
    if (s.direction !== "inbound" && target && first.kind !== target.kind)
      out.push(
        s.hook?.trim()
          ? `The welcome is heard by whoever picks up first (usually ${first.name}): it says who's calling, then asks one short question about ${s.result?.trim() ? `the result they want (${s.result.trim()})` : "the result the hook offers"}, in their world ("Just wondering, are you guys looking to get more repeat customers?"), with no offer details. A yes, or "what's it about?", gets the reason in a sentence and "Can I speak to ${target.name} about that?". When ${target.name} comes on, they haven't heard any of it: introduce yourself again in a sentence, ask "Have you got thirty seconds?", then say the hook.`
          : `The welcome is heard by whoever picks up first (usually ${first.name}): it says who's calling in a line, then asks for ${target.name}, not for their time.`,
      );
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
  const answers = answersBrief(s.answers);
  if (answers) out.push("", answers);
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
      `- When someone is put on mid-call (staff fetch the owner), ${MODE_FIELD} changes and the workflow follows the new person's side by itself: the first side ends only when they can't or won't put you through (ask when's better, end with outcome call_back_later). So the ask for the person is followed by a decision: when they'll fetch them, the next step is an Ask whose line is only a few words, like "Sure, thanks, I'll hold." (a Text field e.g. while_holding, never Yes/No: the person coming on switches sides by itself, so only staff coming back without them ever answer it). The call waits there. No decision on it: the steps after it are an Ask "No worries. When's a better time to catch them?" (field e.g. owner_available_time), then an End with outcome call_back_later. Never an End or a call-back question in place of "I'll hold".`,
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

/** Put-through and send steps tied to the person or message their detail names (steps already tied are left). */
export function linkSteps(steps: Step[], transfers: TransferTarget[], messages: CallerMessage[]): Step[] {
  return steps.map((st) => {
    if (st.kind === "branch") return { ...st, yes: linkSteps(st.yes, transfers, messages), no: linkSteps(st.no, transfers, messages) };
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
    steps: linkSteps(flow.steps, s.transfers, sendable),
  };
}

// ---- More hook ideas from AI (the Hook & welcome step's "More ideas", any kind of business) ----

export const HookIdeasShape = z.object({
  hooks: z.array(z.object({ label: z.string().describe("2 to 4 words"), text: z.string().describe("one spoken sentence, under 25 words") })).describe("3 hooks, each a different kind"),
});

export const HOOKS_SYSTEM = `You suggest hooks for an AI phone agent's calls: the one thing, said early, that makes the person want to keep listening. Usually an offer (a free trial, a free audit, free gift cards, the first month free, a come-back discount) or a concrete thing the business does for them. The owner picks one and makes it true for their business; the agent says it as written.

- Three ideas, each a different kind (an offer, what they get, why it's worth hearing now).
- Fit the goal of the calls, who is called, and what the owner said the agent does. Build on what they wrote. An offer's own terms are fine ("the first month free"); never a result with a number the owner didn't give ("double your bookings").
- One spoken sentence each, under 25 words, plain words: no hype (amazing, exclusive, incredible), no exclamation marks. You may use {city|your area} or {business_name|your business} (the called person's business).
- Honest only. Never a pretext: pretending to be a customer, a friend, someone they know, returning a call that never happened, an "urgent" or "personal" matter, or hiding that it's a sales call when asked.`;

/** What the hook writer is told: everything the owner set up so far. */
export function hooksMessage(o: { who: string; direction: Flow["direction"]; goal: Goal | null; brief: string; people: string[]; business: string; have: string[] }): string {
  return [
    `Business: ${o.business || "(not named)"}`,
    `The agent ${o.direction === "inbound" ? "answers calls" : "makes calls"}; the people called: ${o.who}.`,
    `The goal of the calls: ${o.goal ? GOALS[o.goal].label.toLowerCase() : "(not said)"}.`,
    o.people.length ? `Who picks up: ${o.people.join(", then ")}.` : "",
    `What the owner wants the agent to do:\n${o.brief || "(not said yet)"}`,
    o.have.length ? `Ideas they already have (suggest different ones):\n${o.have.map((h) => `- ${h}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
}

/** The AI's ideas as the step's list (ids added, empty ones dropped). */
export function hookIdeasOut(raw: z.infer<typeof HookIdeasShape>, round = 0): Suggestion[] {
  return raw.hooks.filter((x) => x.text.trim()).slice(0, 4).map((x, i) => ({ id: `ai${round}_${i}`, label: x.label.trim().slice(0, 80) || "Idea", text: x.text.trim().slice(0, 400) }));
}
