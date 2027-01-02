// Connecting an AI assistant (Claude, ChatGPT) to a workspace: what the Allow page passes on, and the words for
// what an assistant did (Settings → AI assistants).

export const ASK_KEYS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "resource"] as const;
export type Ask = Partial<Record<(typeof ASK_KEYS)[number], string>>;

/** What the app sent in the page's address. */
export function askFrom(search: string): Ask {
  const q = new URLSearchParams(search);
  return Object.fromEntries(ASK_KEYS.flatMap((k) => (q.get(k) ? [[k, q.get(k)!]] : [])));
}

/** What every connected assistant can do, said before Allow. */
export const CAN = ["See your agents and what they say", "Read calls: summaries, transcripts and recordings", "See campaigns, results and your plan"];
export const CANT = "It can't buy anything or change your plan.";

/** What it may do only if the person turns it on, for that connection (the API's PERMISSIONS). */
export type Permission = "build" | "publish" | "contacts" | "call";
export const MAY: { id: Permission; label: string; hint: string; atFirst: boolean }[] = [
  { id: "build", label: "Make and change agents", hint: "Drafts only. Callers hear no change.", atFirst: true },
  { id: "publish", label: "Put agents live", hint: "Callers hear the change. Sets its number too.", atFirst: false },
  { id: "contacts", label: "Contacts and campaign setup", hint: "See and change contacts, set campaigns up. Nobody is called.", atFirst: false },
  { id: "call", label: "Start campaigns", hint: "Real calls, after it shows you who and when and you say yes. Can pause them.", atFirst: false },
];

const DID: Record<string, string> = {
  get_workspace: "Looked at the workspace",
  list_agents: "Looked at the list of agents",
  get_agent: "Read an agent",
  list_calls: "Looked through calls",
  get_call: "Read a call",
  list_campaigns: "Looked at the list of campaigns",
  get_campaign: "Read a campaign",
  get_results: "Looked at results",
  get_writing_guide: "Read how agents are written",
  set_time_zone: "Set the time zone",
  check_agent: "Checked an agent",
  create_agent: "Made an agent",
  change_agent: "Changed an agent's draft",
  copy_agent: "Copied an agent",
  list_agent_versions: "Looked at an agent's versions",
  restore_agent: "Went back to an earlier version",
  get_knowledge: "Read a knowledge document",
  add_knowledge: "Added knowledge",
  change_knowledge: "Rewrote a knowledge document",
  rehearse_agent: "Started a rehearsal",
  get_rehearsal: "Looked at a rehearsal",
  undo_rehearsal: "Undid a rehearsal's improvements",
  set_agent_number: "Set an agent's phone number",
  set_who_answers: "Chose who answers a phone number",
  publish_agent: "Put an agent live",
  unpublish_agent: "Took an agent off calls",
  list_contacts: "Looked through contacts",
  get_contact: "Read a contact",
  add_contacts: "Added contacts",
  change_contact: "Changed a contact",
  change_list: "Changed who's on a list",
  add_contact_field: "Added a contact field",
  never_call: "Put a number on do not call",
  create_campaign: "Set up a campaign",
  change_campaign: "Changed a campaign",
  preview_campaign: "Previewed a campaign's calls",
  start_campaign: "Started a campaign",
  pause_campaign: "Paused a campaign",
  list_integrations: "Looked at tools to connect",
  find_numbers: "Looked for phone numbers",
  get_plan: "Looked at the plan and prices",
};
export const didWords = (tool: string) => DID[tool] ?? tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
