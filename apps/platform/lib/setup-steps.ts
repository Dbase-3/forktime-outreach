// Home's "Get set up" steps (review 2026-12-16: a new workspace landed on a dashboard of zeros and was never shown
// the order of things). Pure: what's done is read from what the workspace already has, never from a saved flag, so
// it's right on every device and for every teammate. The Help panel shows the same steps as a plain list.

export interface SetupInput {
  agents: { id: string; name?: string; status: "draft" | "live"; direction: "inbound" | "outbound" | "both" }[];
  /** Any call at all, test calls included (the workspace's call count). */
  anyCall: boolean;
  /** Calls that weren't tests (Home's figures). */
  realCalls: number;
  contacts: number;
  campaigns: { status: string }[];
  /** On the free plan: going live means taking the Minti plan. */
  free: boolean;
}

export type SetupStepId = "agent" | "try" | "live" | "contacts" | "campaign" | "first_call";

export interface SetupStep {
  id: SetupStepId;
  title: string;
  detail: string;
  /** Where its button goes. */
  href: string;
  /** The button's words. */
  action: string;
  done: boolean;
  /** A done step's own fact ("Gift Card Demos", "148 people"): only ever something true, else nothing. */
  summary?: string;
}

export function setupSteps(input: SetupInput): { steps: SetupStep[]; next: SetupStep | null; allDone: boolean } {
  const { agents } = input;
  const anyLive = agents.some((a) => a.status === "live");
  // The agent the next steps are about: the one still to go live, else the first.
  const agent = agents.find((a) => a.status !== "live") ?? agents[0];
  const makesCalls = agents.some((a) => a.direction !== "inbound");

  const steps: SetupStep[] = [
    {
      id: "agent",
      title: "Build your first agent",
      detail: "Say what it should do in a sentence or two, and Minti writes it for you.",
      href: "/agents?new=1",
      action: "Create an agent",
      done: agents.length > 0,
    },
    {
      id: "try",
      title: "Talk to it",
      detail: "Call it from your browser to hear how it sounds. It's free, and nobody's phone rings.",
      href: agent ? `/agents/${agent.id}?preview=1` : "/agents",
      action: "Talk to it",
      done: input.anyCall || anyLive,
    },
    {
      id: "live",
      title: "Go live",
      detail: input.free ? "Going live takes the Minti plan: it comes with a phone number and call minutes." : "Give it a phone number and switch it on, so it can take real calls.",
      href: agent ? `/agents/${agent.id}` : "/agents",
      action: "Open the agent",
      done: anyLive,
    },
  ];

  // What comes after depends on what the agents do, so it waits for the first one.
  if (agents.length > 0 && makesCalls) {
    steps.push(
      {
        id: "contacts",
        title: "Add the people to call",
        detail: "Import a CSV, sync your CRM, or add them one at a time. Each person only needs a phone number.",
        href: "/contacts",
        action: "Add contacts",
        done: input.contacts > 0,
      },
      {
        id: "campaign",
        title: "Start a campaign",
        detail: "Pick the agent, the list and the hours. It rings them for you and you watch the results come in.",
        href: "/campaigns",
        action: "Set up a campaign",
        done: input.campaigns.some((c) => c.status !== "draft"),
      },
    );
  } else if (agents.length > 0) {
    steps.push({
      id: "first_call",
      title: "Take your first call",
      detail: "Ring its number yourself to hear it answer. Every call shows up under Calls, with its recording.",
      href: "/calls",
      action: "Open Calls",
      done: input.realCalls > 0,
    });
  }

  // What each finished step can truthfully say about itself (the idea is Forktime's onboarding rail: the list is
  // feedback, not a row of ticks).
  const live = agents.filter((a) => a.status === "live").length;
  const started = input.campaigns.filter((c) => c.status !== "draft").length;
  const said: Partial<Record<SetupStepId, string | undefined>> = {
    agent: agents.length === 1 ? agents[0]?.name?.trim() || undefined : `${agents.length} agents`,
    live: `${live} live`,
    contacts: `${input.contacts.toLocaleString("en")} ${input.contacts === 1 ? "person" : "people"}`,
    campaign: `${started} started`,
    first_call: `${input.realCalls.toLocaleString("en")} ${input.realCalls === 1 ? "call" : "calls"}`,
  };
  for (const step of steps) if (step.done && said[step.id]) step.summary = said[step.id];

  const next = steps.find((s) => !s.done) ?? null;
  return { steps, next, allDone: next === null };
}

/** The same path in plain words, for the Help panel (nothing here depends on the workspace). */
export const HOW_IT_WORKS: { title: string; detail: string; href: string }[] = [
  { title: "Build an agent", detail: "Say what it should do in a sentence or two, and Minti writes it: its voice, what it says first and the steps it follows.", href: "/agents" },
  { title: "Talk to it", detail: "On the agent's page, Preview lets you call it from your browser. Ask for changes in plain words with Change with AI.", href: "/agents" },
  { title: "Go live", detail: "Going live gives the agent a phone number, so it can answer and make real calls.", href: "/agents" },
  { title: "Add the people to call", detail: "For agents that make calls: import a CSV, sync your CRM, or add people one at a time.", href: "/contacts" },
  { title: "Start a campaign", detail: "A campaign is one agent calling one list, in the days and hours you set.", href: "/campaigns" },
  { title: "Read the calls", detail: "Every call is kept with its recording, transcript and what was collected.", href: "/calls" },
];
