// The reference agents of the base bench: what real customers build with the step-by-step builder, weighted the way
// the owner expects use to fall (mostly calls out, selling to businesses, staff often picking up first). Each one is
// built by the real builder (build.ts) from the same inputs the screen sends: the goal's example as the brief, the
// builder's first hook idea (or the owner's own words), the people the builder offers, and the tools picked.

import { exampleBriefs, hookIdeas, simplestPeople, startingPeople, type BuildSetup, type Goal, type Industry } from "@outreach/core/agent-setup";
import type { AgentMode, CallerMessage, TransferTarget } from "@outreach/core/types";

/** Who the agent's calls reach: the business or person on the list, and the people there. */
export interface World {
  /** B2B: the business called (or calling). B2C: unused. */
  place: string;
  /** What the place is, in a few words ("an Italian restaurant"). */
  kind: string;
  city: string;
  /** B2B: the owner / decision maker. B2C: the customer. */
  person: string;
  /** B2B: whoever usually picks up (staff, reception). B2C: someone else in the house. */
  other: string;
  /** The business has the person's name on file (it rings them by name). */
  nameOnFile: boolean;
  /** A web domain for emails ("luigis.com.au"). */
  domain: string;
}

export interface BenchAgent {
  id: string;
  /** One line for the report. */
  label: string;
  /** The workspace: its name is the business the agent speaks for. */
  business: string;
  timezone: string;
  audience: "b2b" | "b2c";
  setup: BuildSetup;
  /** What the owner typed in "What should this agent do?" (the goal's example, as most people pick it). */
  brief: string;
  world: World;
}

const transfer = (name: string, when: string): TransferTarget => ({ id: `t_${name.toLowerCase().replace(/\W+/g, "")}`, name, phone: "+61400111222", when, hours: null });
const text = (name: string, when: string, body: string): CallerMessage => ({ id: `m_${name.toLowerCase().replace(/\W+/g, "")}`, name, channel: "text", when, body });

function make(o: {
  id: string;
  label: string;
  business: string;
  timezone: string;
  audience: "b2b" | "b2c";
  direction: "outbound" | "inbound";
  industry: Industry;
  industryText?: string;
  ownBusiness?: string;
  goal: Goal;
  people: "simplest" | "starting";
  /** The owner's own hook; default = the builder's first idea. null = no hook. */
  hook?: string | null;
  /** The Offer step's other boxes (the CEO's campaign sheet): result they want, pricing, proof to name. */
  result?: string;
  price?: string;
  proof?: string;
  calendar?: boolean;
  transfers?: TransferTarget[];
  messages?: CallerMessage[];
  world: World;
}): BenchAgent {
  const modes: AgentMode[] = o.people === "simplest" ? simplestPeople(o.industry, o.direction) : startingPeople(o.industry, o.direction);
  const idea = hookIdeas(o.industry, o.direction, o.goal)[0]?.text;
  const hook = o.hook === null ? undefined : (o.hook ?? idea);
  const brief = exampleBriefs(o.industry, o.direction, o.industryText ?? "", o.goal)[0].text;
  const setup: BuildSetup = {
    direction: o.direction,
    industry: o.industry,
    ...(o.industryText ? { industryText: o.industryText } : {}),
    audience: o.audience,
    ...(o.ownBusiness ? { business: o.ownBusiness } : {}),
    goal: o.goal,
    ...(hook ? { hook } : {}),
    ...(o.result ? { result: o.result } : {}),
    ...(o.price ? { price: o.price } : {}),
    ...(o.proof ? { proof: o.proof } : {}),
    modes,
    hooks: [],
    gatekeeper: [],
    transfers: o.transfers ?? [],
    messages: o.messages ?? [],
    ...(o.calendar ? { calendar: "calcom" } : {}),
  };
  return { id: o.id, label: o.label, business: o.business, timezone: o.timezone, audience: o.audience, setup, brief, world: o.world };
}

export const BENCH_AGENTS: BenchAgent[] = [
  make({
    id: "rest-staff-cal",
    label: "Restaurants · meeting · staff then owner · hook · Cal.com",
    business: "TableFill",
    timezone: "Australia/Sydney",
    audience: "b2b",
    direction: "outbound",
    industry: "restaurant",
    goal: "meeting",
    people: "starting",
    calendar: true,
    world: { place: "Luigi's Trattoria", kind: "an Italian restaurant", city: "Sydney", person: "Marco Rossi", other: "Jess", nameOnFile: false, domain: "luigis.com.au" },
  }),
  // The owner's own test agent (2026-12-16): the primary offer typed as a headline, which the build said word for word
  // ("Free gift cards for your restaurant, plus automatic follow-ups…": "a random sentence, I didn't get what she's saying").
  make({
    id: "rest-headline-cal",
    label: "Restaurants · meeting · staff then owner · headline offer · Cal.com",
    business: "Fork Time",
    timezone: "Asia/Karachi",
    audience: "b2b",
    direction: "outbound",
    industry: "restaurant",
    goal: "meeting",
    people: "starting",
    hook: "Free gift cards for your restaurant, plus automatic follow-ups that bring buyers back",
    result: "more repeat customers",
    price: "There's no separate charge for gift cards, and no lock-in.",
    proof: "CHOW in Darwin uses it for their regulars.",
    calendar: true,
    world: { place: "Luigi's Trattoria", kind: "an Italian restaurant", city: "Sydney", person: "Marco Rossi", other: "Jess", nameOnFile: false, domain: "luigis.com.au" },
  }),
  make({
    id: "rest-owner-cal",
    label: "Restaurants · meeting · owner only · hook · Cal.com · name on file",
    business: "Bookd",
    timezone: "Australia/Melbourne",
    audience: "b2b",
    direction: "outbound",
    industry: "restaurant",
    goal: "meeting",
    people: "simplest",
    calendar: true,
    world: { place: "The Lantern Kitchen", kind: "a modern Asian restaurant", city: "Melbourne", person: "Grace Nguyen", other: "Tom", nameOnFile: true, domain: "lanternkitchen.com.au" },
  }),
  make({
    id: "clinic-staff-cal",
    label: "Dental clinics · meeting · reception then manager · hook · Cal.com",
    business: "SmileGrowth",
    timezone: "America/Chicago",
    audience: "b2b",
    direction: "outbound",
    industry: "clinic",
    goal: "meeting",
    people: "starting",
    calendar: true,
    world: { place: "Lakeview Family Dental", kind: "a family dental practice", city: "Chicago", person: "Dana Kowalski", other: "Brittany", nameOnFile: false, domain: "lakeviewfamilydental.com" },
  }),
  make({
    id: "agency-staff-transfer",
    label: "Marketing agencies · sell · reception then owner · hook · put through",
    business: "LeadLadder",
    timezone: "America/New_York",
    audience: "b2b",
    direction: "outbound",
    industry: "agency",
    goal: "sell",
    people: "starting",
    transfers: [transfer("Dan", "they want to talk to a person about pricing or a trial right now")],
    world: { place: "Brightside Media", kind: "a small digital marketing agency", city: "New York", person: "Rachel Stein", other: "Kevin", nameOnFile: false, domain: "brightsidemedia.co" },
  }),
  make({
    id: "trades-owner-text",
    label: "Trades · follow up · owner only · hook · text the prices",
    business: "JobFlow",
    timezone: "Australia/Perth",
    audience: "b2b",
    direction: "outbound",
    industry: "trades",
    goal: "follow_up",
    people: "simplest",
    messages: [text("Pricing link", "they want the prices or a link to look at", "Hi, it's JobFlow. Here are our plans and prices: jobflow.example/pricing. Reply or call us any time.")],
    world: { place: "Coastline Plumbing", kind: "a two-van plumbing business", city: "Perth", person: "Shane Doyle", other: "Kylie", nameOnFile: true, domain: "coastlineplumbing.com.au" },
  }),
  make({
    id: "cyber-staff-cal",
    label: "Something else (law firms, cyber security) · meeting · staff then owner · owner's own hook · Cal.com",
    business: "Sentinel Shield",
    timezone: "America/New_York",
    audience: "b2b",
    direction: "outbound",
    industry: "other",
    industryText: "small law firms",
    goal: "meeting",
    people: "starting",
    hook: "We ran a free outside check on your firm's website last week and found two login pages anyone can reach. We'd like to walk you through them in 15 minutes, no charge.",
    calendar: true,
    world: { place: "Hartley & Moss LLP", kind: "a six-lawyer law firm", city: "Boston", person: "Elaine Hartley", other: "Maria", nameOnFile: false, domain: "hartleymoss.com" },
  }),
  make({
    id: "rest-winback-none",
    label: "Restaurants · win back · staff then owner · hook · no tools",
    business: "Eatwise",
    timezone: "Australia/Sydney",
    audience: "b2b",
    direction: "outbound",
    industry: "restaurant",
    goal: "win_back",
    people: "starting",
    world: { place: "Saffron House", kind: "an Indian restaurant", city: "Parramatta", person: "Raj Mehta", other: "Priya", nameOnFile: true, domain: "saffronhouse.com.au" },
  }),
  make({
    id: "b2c-salon-winback-cal",
    label: "B2C salon · win back customers · someone else, then the customer · hook · Cal.com",
    business: "Glow Hair Studio",
    timezone: "Australia/Sydney",
    audience: "b2c",
    direction: "outbound",
    industry: "customers",
    ownBusiness: "a salon or spa",
    goal: "win_back",
    people: "starting",
    calendar: true,
    world: { place: "", kind: "a past customer", city: "Bondi", person: "Sarah Mitchell", other: "Ben", nameOnFile: true, domain: "gmail.com" },
  }),
  make({
    id: "b2c-dental-remind",
    label: "B2C dental · remind tomorrow's appointment · customer only · no hook · Cal.com",
    business: "Bright Dental",
    timezone: "America/Chicago",
    audience: "b2c",
    direction: "outbound",
    industry: "customers",
    ownBusiness: "a dental or medical clinic",
    goal: "remind",
    people: "simplest",
    calendar: true,
    world: { place: "", kind: "a patient", city: "Evanston", person: "Robert Chen", other: "Linda", nameOnFile: true, domain: "yahoo.com" },
  }),
  make({
    id: "inbound-agency-qualify",
    label: "Calls in · marketing agency · qualify enquiries · Cal.com · put urgent clients through",
    business: "Northside Digital",
    timezone: "Australia/Brisbane",
    audience: "b2b",
    direction: "inbound",
    industry: "agency",
    goal: "qualify",
    people: "simplest",
    calendar: true,
    transfers: [transfer("Priya", "an existing client has something urgent (their site or ads are down)")],
    world: { place: "Harbour Physio", kind: "a physiotherapy clinic", city: "Brisbane", person: "Tom Fraser", other: "", nameOnFile: false, domain: "harbourphysio.com.au" },
  }),
];
