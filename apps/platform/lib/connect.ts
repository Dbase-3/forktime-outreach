// Connecting an AI assistant (Claude, ChatGPT) to a workspace: what the Allow page passes on, and the words for
// what an assistant did (Settings → AI assistants).

export const ASK_KEYS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "resource"] as const;
export type Ask = Partial<Record<(typeof ASK_KEYS)[number], string>>;

/** What the app sent in the page's address. */
export function askFrom(search: string): Ask {
  const q = new URLSearchParams(search);
  return Object.fromEntries(ASK_KEYS.flatMap((k) => (q.get(k) ? [[k, q.get(k)!]] : [])));
}

/** What a connected assistant can do, said before Allow. */
export const CAN = ["See your agents and what they say", "Read calls: summaries, transcripts and recordings", "See campaigns, results and your plan"];
export const CANT = "It can't change anything, make calls or spend money.";

const DID: Record<string, string> = {
  get_workspace: "Looked at the workspace",
  list_agents: "Looked at the list of agents",
  get_agent: "Read an agent",
  list_calls: "Looked through calls",
  get_call: "Read a call",
  list_campaigns: "Looked at the list of campaigns",
  get_campaign: "Read a campaign",
  get_results: "Looked at results",
};
export const didWords = (tool: string) => DID[tool] ?? tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
