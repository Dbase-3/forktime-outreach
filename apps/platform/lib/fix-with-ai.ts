// "Fix with AI" on the build report (owner 2026-12-03): opens the agent with the practice call's problem already in
// the Change with AI box, ready to send. Carried in memory, not in the address: "Fix all" is up to 7,000 characters
// (several times that once encoded, for an agent in Hindi or Arabic), more than a link can safely hold.

let waiting: { agentId: string; text: string } | null = null;

export function askToFix(agentId: string, text: string): void {
  waiting = { agentId, text };
}

/** Once, on that agent's page: the request to put in the Change with AI box. */
export function takeFix(agentId: string): string | null {
  if (!waiting || waiting.agentId !== agentId) return null;
  const { text } = waiting;
  waiting = null;
  return text;
}
