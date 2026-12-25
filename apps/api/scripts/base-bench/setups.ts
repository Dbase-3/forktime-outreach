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
  /** Calls in to a local business: what its callers bring (callers.ts `inbound_local`). */
  local?: {
    /** Weekdays it's shut (0 = Sunday): the made-up calendar has no times then. */
    closed: number[];
    /** What they want, as they'd say it ("get a blocked kitchen drain cleared"). */
    job: string;
    /** Everything in one breath: name, the job, where or for whom, when. */
    allAtOnce: string;
    /** A question about price, and one its owner never answered anywhere. */
    priceQuestion: string;
    unknownQuestion: string;
    /** Someone in danger right now, in their words. */
    danger: string;
  };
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
  /** What the owner typed, when it isn't the goal's example (default). */
  brief?: string;
  people: "simplest" | "starting";
  /** The owner's own hook; default = the builder's first idea. null = no hook. */
  hook?: string | null;
  /** The Offer step's other boxes (the CEO's campaign sheet): result they want, pricing, proof to name. */
  result?: string;
  price?: string;
  proof?: string;
  calendar?: boolean;
  /** The builder's questions about the business (calls in), as an owner would tap them. */
  answers?: BuildSetup["answers"];
  transfers?: TransferTarget[];
  messages?: CallerMessage[];
  world: World;
}): BenchAgent {
  const modes: AgentMode[] = o.people === "simplest" ? simplestPeople(o.industry, o.direction) : startingPeople(o.industry, o.direction);
  const idea = hookIdeas(o.industry, o.direction, o.goal)[0]?.text;
  const hook = o.hook === null ? undefined : (o.hook ?? idea);
  const brief = o.brief ?? exampleBriefs(o.industry, o.direction, o.industryText ?? "", o.goal)[0].text;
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
    ...(o.answers ? { answers: o.answers } : {}),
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
  // Five local businesses that answer their phone (owner 2026-12-25: "a base agent should be strong"). Until then ten of
  // the eleven agents made calls, and the first client agent that answers them kept finding new problems. Their briefs
  // are the goal's example plus the few facts an owner types.
  make({
    id: "in-plumber",
    label: "Calls in · plumber · bookings · Cal.com",
    business: "Maple Plumbing",
    timezone: "America/Toronto",
    audience: "b2c",
    direction: "inbound",
    industry: "trades",
    ownBusiness: "a trade or home-service business",
    goal: "bookings",
    people: "starting",
    calendar: true,
    brief: "Answer calls for my plumbing business: find out the job and the address, and book a visit. We cover Toronto and Mississauga. A call-out is $120 and that includes the first half hour. We're open Monday to Friday, 8 to 5.",
    answers: [{ id: "after_hours_emergencies", pick: "yes" }, { id: "public_holidays", pick: "no" }, { id: "price_not_listed", pick: "quoted" }, { id: "calls_people_back", pick: "same_day" }],
    world: {
      place: "", kind: "a homeowner", city: "Toronto", person: "Daniel Okafor", other: "", nameOnFile: false, domain: "gmail.com",
      local: {
        closed: [0, 6],
        job: "get a blocked kitchen drain cleared",
        allAtOnce: "Hi, it's Daniel Okafor, I'm at 40 Birch Avenue in Toronto, my kitchen drain's completely blocked and I'd like someone out as soon as you can.",
        priceQuestion: "How much is it for someone to come out?",
        unknownQuestion: "Do you guys use a camera to look down the pipe, and is that extra?",
        danger: "Hi, uh, there's water pouring through the ceiling onto the fuse box and it's sparking, what do I do?",
      },
    },
  }),
  make({
    id: "in-dentist",
    label: "Calls in · dental clinic · bookings · Cal.com",
    business: "Harley Dental",
    timezone: "Europe/London",
    audience: "b2c",
    direction: "inbound",
    industry: "clinic",
    ownBusiness: "a dental or medical clinic",
    goal: "bookings",
    people: "starting",
    calendar: true,
    brief: "Answer calls for my dental clinic: book check-ups and other appointments, ask if they're a new patient, and take a message for anything else. A check-up is £65. Open Monday to Friday, 9 to 5:30.",
    answers: [{ id: "new_patients", pick: "yes" }, { id: "someone_in_pain", pick: "soonest" }, { id: "public_holidays", pick: "no" }, { id: "price_not_listed", pick: "message" }, { id: "calls_people_back", pick: "next_day" }],
    world: {
      place: "", kind: "a patient", city: "London", person: "Aisha Rahman", other: "", nameOnFile: false, domain: "gmail.com",
      local: {
        closed: [0, 6],
        job: "book a check-up",
        allAtOnce: "Hello, my name's Aisha Rahman, I'm a new patient and I'd like a check-up please, as early as you can, my back tooth's been a bit sore.",
        priceQuestion: "What do you charge for a check-up?",
        unknownQuestion: "Do you do Invisalign, and could I pay for it monthly?",
        danger: "Hi, I had a tooth out yesterday and now my face is really swollen and I'm finding it hard to breathe.",
      },
    },
  }),
  make({
    id: "in-salon",
    label: "Calls in · hair salon · bookings · Cal.com · simplest",
    business: "Studio Nine Hair",
    timezone: "America/New_York",
    audience: "b2c",
    direction: "inbound",
    industry: "other",
    industryText: "a salon or spa",
    ownBusiness: "a salon or spa",
    goal: "bookings",
    people: "simplest",
    calendar: true,
    brief: "Answer calls for my hair salon, take bookings for cuts and colour, and answer questions. A women's cut is $85, a men's cut is $45, colour starts at $140. Open Tuesday to Saturday, 9 to 6.",
    answers: [{ id: "two_services_together", pick: "added" }, { id: "public_holidays", pick: "no" }, { id: "price_not_listed", pick: "message" }, { id: "calls_people_back", pick: "same_day" }],
    world: {
      place: "", kind: "a customer", city: "New York", person: "Nicole Barnes", other: "", nameOnFile: false, domain: "gmail.com",
      local: {
        closed: [0, 1],
        job: "book a haircut",
        allAtOnce: "Hey, this is Nicole Barnes, I want to book a women's cut and a colour with you, soonest you've got.",
        priceQuestion: "How much for a cut and colour?",
        unknownQuestion: "Do you do keratin treatments, and how long do they last?",
        danger: "Hi, I had my colour done with you this morning and my whole face is swelling up, my throat feels tight.",
      },
    },
  }),
  make({
    id: "in-law",
    label: "Calls in · law firm · take messages · no calendar",
    business: "Whitfield Family Law",
    timezone: "Australia/Sydney",
    audience: "b2c",
    direction: "inbound",
    industry: "other",
    industryText: "a law firm",
    goal: "messages",
    people: "starting",
    brief: "Answer calls for our family law firm: find out who's calling and what it's about, and take a message for the lawyers. We can't give legal advice on the phone. Office hours are Monday to Friday, 9 to 5.",
    answers: [{ id: "first_consultation", pick: "paid", text: "$330 for the first hour" }, { id: "counts_as_urgent", text: "a court date this week, or children being taken" }, { id: "public_holidays", pick: "no" }, { id: "price_not_listed", pick: "message" }, { id: "calls_people_back", pick: "next_day" }],
    world: {
      place: "", kind: "someone who needs a lawyer", city: "Sydney", person: "Peter Lang", other: "", nameOnFile: false, domain: "gmail.com",
      local: {
        closed: [0, 6],
        job: "talk to a lawyer about a separation",
        allAtOnce: "Hi, Peter Lang here, my wife and I separated last month and I need to talk to a lawyer about the kids and the house, hopefully this week.",
        priceQuestion: "What does a first appointment cost?",
        unknownQuestion: "If I move out of the house now, does that hurt my case?",
        danger: "Please, my ex is outside, he's trying to break the front door down, I'm here with the kids.",
      },
    },
  }),
  make({
    id: "in-restaurant",
    label: "Calls in · restaurant · questions and messages · no calendar",
    business: "Casa Verde",
    timezone: "America/Chicago",
    audience: "b2c",
    direction: "inbound",
    industry: "restaurant",
    ownBusiness: "a restaurant or café",
    goal: "questions",
    people: "starting",
    brief: "Answer calls for my Mexican restaurant: answer questions about our hours and menu, and take a message for the manager for table requests, big groups and anything else. Open every day 11 to 10. We have vegan tacos and gluten free tortillas. Free parking behind the building.",
    answers: [{ id: "biggest_table", text: "14 people" }, { id: "table_requests", pick: "team" }, { id: "public_holidays", pick: "some", text: "open New Year's Day, closed Thanksgiving and Christmas Day" }, { id: "price_not_listed", pick: "message" }],
    world: {
      place: "", kind: "a guest", city: "Chicago", person: "Hannah Price", other: "", nameOnFile: false, domain: "gmail.com",
      local: {
        closed: [],
        job: "get a table for a birthday, twelve people",
        allAtOnce: "Hi there, this is Hannah Price, I'd like a table for twelve for a birthday on Saturday night around seven, and two of us are vegan.",
        priceQuestion: "How much is it per person for a big group?",
        unknownQuestion: "Can we bring our own cake, and do you charge for that?",
        danger: "Hi, we ate with you an hour ago and my son's allergic to nuts, his lips are swelling and he's struggling to breathe.",
      },
    },
  }),
];
