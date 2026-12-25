// The questions the builder asks about the business before an agent that answers calls is built (owner 2026-12-25: "yes…
// add the builder questions"). A third of the answering bench's failures were facts nobody had given: open on a public
// holiday, how far they travel, what a price is, when they ring back. Quick taps; one that's skipped stays unknown, and
// the base says it isn't sure and passes the question on (calls-in.ts NOT_TOLD).
//
// The answers become business facts on the agent (`ownerFacts`), word for word from here: no model rewrites them, they
// ride in the call guide on every call, and the owner changes them in Setup → Business facts.
// Pure: the builder shows them, the API checks which ones the script already answers and builds with the rest.

import { z } from "zod";
import type { Industry, OwnBusiness } from "./agent-setup";
import type { Flow } from "./types";

export interface OwnerQuestion {
  /** Also the fact's key on the agent. */
  id: string;
  ask: string;
  /** The fact's name in Setup → Business facts, and what the agent reads before the value. */
  label: string;
  /** What a script has to say for the question not to be asked (read by Jev). */
  covers: string;
  choices?: { id: string; label: string; says: string; /** Picking it asks for a few words more. */ more?: string }[];
  /** Typed instead of (or as well as) a tap: the placeholder. */
  text?: string;
  long?: boolean;
}

export type BusinessKind = "trades" | "clinic" | "restaurant" | "salon" | "office";

const EVERYONE: OwnerQuestion[] = [
  {
    id: "public_holidays",
    ask: "Are you open on public holidays?",
    label: "Public holidays",
    covers: "whether the business is open on public holidays",
    choices: [
      { id: "no", label: "No", says: "Closed on public holidays." },
      { id: "yes", label: "Yes", says: "Open on public holidays, at the usual hours." },
      { id: "some", label: "Some", says: "Open on some public holidays only", more: "Which? e.g. closed Christmas Day" },
    ],
  },
  {
    id: "price_not_listed",
    ask: "What should it say when it doesn't have a price?",
    label: "Asked for a price that isn't given",
    covers: "what to tell a caller who asks for a price the business hasn't listed",
    choices: [
      { id: "message", label: "Take a message", says: "Say you don't have that price, and offer to take a message so the team can tell them." },
      { id: "quoted", label: "Say it's quoted later", says: "Say the team gives a quote once they know what's needed." },
    ],
  },
  {
    id: "calls_people_back",
    ask: "How soon do you usually call people back?",
    label: "How soon the team calls people back",
    covers: "how soon the business calls people back",
    choices: [
      { id: "same_day", label: "Same day", says: "Usually the same day." },
      { id: "next_day", label: "Next working day", says: "Usually by the next working day." },
      { id: "unsaid", label: "Don't say", says: "Never say when: only that they'll get the message." },
    ],
  },
];

const BY_KIND: Record<BusinessKind, OwnerQuestion[]> = {
  trades: [
    { id: "areas_covered", ask: "Which areas do you cover?", label: "Areas covered", covers: "which areas the business covers or travels to", text: "e.g. Toronto and Mississauga" },
    { id: "call_out_fee", ask: "What's your call-out fee?", label: "Call-out fee", covers: "what a call-out or a first visit costs", choices: [{ id: "none", label: "No fee", says: "There's no call-out fee." }], text: "e.g. $120, first half hour included" },
    {
      id: "after_hours_emergencies",
      ask: "Do you take emergencies after hours?",
      label: "Emergencies after hours",
      covers: "whether the business takes emergency jobs outside its opening hours",
      choices: [
        { id: "yes", label: "Yes", says: "Yes: take the job, the address and their number, and mark it urgent for the team." },
        { id: "no", label: "No", says: "No: urgent jobs wait until opening hours." },
      ],
    },
  ],
  clinic: [
    {
      id: "new_patients",
      ask: "Do you take new patients?",
      label: "New patients",
      covers: "whether the clinic takes new patients",
      choices: [
        { id: "yes", label: "Yes", says: "Yes, new patients are welcome." },
        { id: "no", label: "Not right now", says: "Not taking new patients right now." },
      ],
    },
    {
      id: "someone_in_pain",
      ask: "What if a caller is in pain?",
      label: "Someone in pain",
      covers: "what to do for a caller who is in pain",
      choices: [
        { id: "soonest", label: "Offer the soonest time", says: "Offer the soonest free time. No medical advice." },
        { id: "urgent", label: "Take an urgent message", says: "Take their name, their number and what's wrong, and mark it urgent for the team. No medical advice." },
      ],
    },
  ],
  restaurant: [
    { id: "biggest_table", ask: "What's the biggest table you take?", label: "Biggest table", covers: "the largest group or table the restaurant takes", text: "e.g. 10 people" },
    {
      id: "table_requests",
      ask: "Someone asks for a table. What happens next?",
      label: "Table requests",
      covers: "whether a table asked for on the phone is theirs straight away or waits for the team to confirm",
      choices: [
        { id: "team", label: "The team confirms it", says: "Take the details and say the team will confirm it. It isn't booked until they do." },
        { id: "held", label: "It's theirs unless you ring back", says: "Take the details and say the table is theirs unless the team rings back." },
      ],
    },
  ],
  salon: [
    { id: "services_and_prices", ask: "What are your main services and prices?", label: "Services and prices", covers: "the main services and what they cost", text: "e.g. Women's cut $85, men's cut $45, colour from $140", long: true },
    {
      id: "two_services_together",
      ask: "Two services together, like a cut and colour?",
      label: "Two services together",
      covers: "how two services booked together, such as a cut and colour, are priced",
      choices: [
        { id: "added", label: "Add the prices up", says: "Add their prices together and say the total." },
        { id: "own", label: "It has its own price", says: "It has its own price: say it only if it's listed, and never add prices together." },
      ],
    },
  ],
  office: [
    {
      id: "first_consultation",
      ask: "Do you offer a first consultation?",
      label: "First consultation",
      covers: "whether a first consultation is offered and whether it's free",
      choices: [
        { id: "free", label: "Yes, free", says: "Yes, and it's free." },
        { id: "paid", label: "Yes, paid", says: "Yes, and there's a fee", more: "How much? e.g. $250 for 30 minutes" },
        { id: "no", label: "No", says: "There's no separate first consultation." },
      ],
    },
    { id: "counts_as_urgent", ask: "What counts as urgent?", label: "What counts as urgent", covers: "what counts as urgent for the business", text: "e.g. a court date this week" },
  ],
};

/** Which questions fit the business (null = only the ones for everyone). */
export function businessKind(industry: Industry | null, own: OwnBusiness | null): BusinessKind | null {
  if (own === "salon" || own === "office") return own;
  if (industry === "trades" || industry === "clinic" || industry === "restaurant") return industry;
  return industry === "agency" ? "office" : null;
}

/** The questions for this agent: none when it only makes calls. */
export function ownerQuestions(direction: Flow["direction"], kind: BusinessKind | null): OwnerQuestion[] {
  if (direction === "outbound") return [];
  return [...(kind ? BY_KIND[kind] : []), ...EVERYONE];
}

const ALL: OwnerQuestion[] = [...EVERYONE, ...Object.values(BY_KIND).flat()];
export const ownerQuestion = (id: string): OwnerQuestion | undefined => ALL.find((q) => q.id === id);

export const OwnerAnswerSchema = z.object({ id: z.string().max(40), pick: z.string().max(40).optional(), text: z.string().trim().max(600).optional() });
export type OwnerAnswer = z.infer<typeof OwnerAnswerSchema>;

/** What the agent is told for one answer; "" when it says nothing (skipped, or an answer that isn't offered). */
export function answerSays(a: OwnerAnswer): string {
  const q = ownerQuestion(a.id);
  if (!q) return "";
  const typed = a.text?.trim() ?? "";
  const choice = q.choices?.find((c) => c.id === a.pick);
  if (!choice) return q.text ? typed : "";
  if (!choice.more) return choice.says;
  return typed ? `${choice.says}: ${typed}` : `${choice.says}. You don't have the details.`;
}

/** What the owner sees back in Review: their tap or their words. */
export function answerShown(a: OwnerAnswer): string {
  const q = ownerQuestion(a.id);
  if (!q || !answerSays(a)) return "";
  const choice = q.choices?.find((c) => c.id === a.pick);
  return [choice?.label, !choice || choice.more ? a.text?.trim() : ""].filter(Boolean).join(": ");
}

/** The answers as business facts on the agent. */
export function ownerFacts(answers: OwnerAnswer[] | undefined): { key: string; label: string; value: string }[] {
  return (answers ?? []).flatMap((a) => {
    const value = answerSays(a);
    return value ? [{ key: a.id, label: ownerQuestion(a.id)!.label, value }] : [];
  });
}

/** The answers for whatever writes the agent, so its steps and lines follow them. */
export function answersBrief(answers: OwnerAnswer[] | undefined): string {
  const facts = ownerFacts(answers);
  if (!facts.length) return "";
  return ["The owner's answers about the business (already added to the agent's facts, so don't list them again; no step, line or rule may contradict them):", ...facts.map((f) => `- ${f.label}: ${f.value}`)].join("\n");
}

// ---- Which ones the script or the website already answers (Jev reads the text once) ----

export const KNOWN_MIN = 0.7;

export function knownQuestions(questions: OwnerQuestion[]): Record<string, { type: "choice"; instructions: string; criteria: Record<string, string> }> {
  return Object.fromEntries(
    questions.map((q) => [
      q.id,
      {
        type: "choice" as const,
        instructions: `This text describes a business. Does it say ${q.covers}?`,
        criteria: { says: `The text itself says it: ${q.covers}.`, missing: "The text doesn't say it, or only something near it (opening hours say nothing about public holidays; one price says nothing about other prices)." },
      },
    ]),
  );
}

export function alreadyKnown(answers: Record<string, { choice: string; probabilities?: Record<string, number> }> | undefined): string[] {
  return Object.entries(answers ?? {}).flatMap(([id, a]) => (a.choice === "says" && Number(a.probabilities?.says) >= KNOWN_MIN ? [id] : []));
}
