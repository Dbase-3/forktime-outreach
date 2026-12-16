// The agent editor's two views (owner 2026-12-16): simple shows what every agent needs to go live or says on every
// call; "all settings" adds what the builder already filled in. Pure, so it's tested.

import { modeIssues, peopleOf } from "@outreach/core/modes";
import { switchingIssues } from "@outreach/core/translate";
import { missingIntegrations } from "@outreach/core/connections";
import { transferIssues } from "@outreach/core/transfer";
import { messageIssues } from "@outreach/core/caller-messages";
import { dataSchema } from "@outreach/core/agent-data";
import { zoneName } from "@outreach/core/timezones";
import type { Flow } from "@outreach/core/types";

/** localStorage key: the person's choice, kept per browser. */
export const ALL_SETTINGS_KEY = "minti.editor.allSettings";

/** How many things the Tools tab holds (its count). */
export function toolCount(flow: Pick<Flow, "tools"> & Partial<Pick<Flow, "transfers" | "messages">>): number {
  return flow.tools.length + (flow.transfers?.length ?? 0) + (flow.messages?.length ?? 0);
}

/**
 * The parts of all settings that have a problem: these show in the simple view too, so nothing that stops the
 * agent going live is ever hidden.
 */
export function needsAttention(flow: Flow, connected: string[]): { people: boolean; languages: boolean; tools: boolean } {
  return {
    people: modeIssues(flow).length > 0,
    languages: switchingIssues(flow).length > 0,
    tools: missingIntegrations(flow, connected).length > 0 || transferIssues(flow).length > 0 || messageIssues(flow).length > 0,
  };
}

/**
 * One line at the end of the simple view saying what else is set up, so nothing is hidden silently:
 * ["Makes calls", "Speaks for Fork Time", "2 people", "Also speaks Hindi", "Sydney time", "3 data fields", "1 tool"].
 * The time zone only when it isn't the workspace's.
 */
export function alsoSetUp(flow: Flow, workspaceZone: string): string[] {
  const out: string[] = [flow.direction === "outbound" ? "Makes calls" : flow.direction === "inbound" ? "Answers calls" : "Makes and answers calls"];
  if (flow.business?.trim()) out.push(`Speaks for ${flow.business.trim()}`);
  const people = peopleOf(flow).length;
  if (people > 0) out.push(people === 1 ? "1 person it talks to" : `${people} people it talks to`);
  const also = flow.agent.alsoSpeaks ?? [];
  if (also.length > 0) out.push(`Also speaks ${also.join(", ")}`);
  if (flow.timezone && flow.timezone !== workspaceZone) out.push(`${zoneName(flow.timezone).replace(/ \(.*\)$/, "")} time`);
  const fields = dataSchema(flow).length;
  if (fields > 0) out.push(fields === 1 ? "1 data field" : `${fields} data fields`);
  const tools = toolCount(flow);
  if (tools > 0) out.push(tools === 1 ? "1 tool" : `${tools} tools`);
  return out;
}
