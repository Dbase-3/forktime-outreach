// What a call saved, as the emails list it: each answer under the name the agent's owner gave it.

import { dataSchema } from "@outreach/core/agent-data";
import { humanize } from "@outreach/core/format";
import type { AgentDraft } from "@outreach/core/schemas";

export function savedAnswers(saved: Record<string, unknown>, draft: AgentDraft | undefined): { label: string; value: string }[] {
  const fields = draft ? dataSchema(draft) : [];
  return Object.entries(saved)
    .filter(([, v]) => v !== "" && v !== null && v !== undefined)
    .slice(0, 30)
    .map(([k, v]) => ({ label: fields.find((f) => f.key === k)?.label ?? humanize(k), value: String(v).slice(0, 500) }));
}
