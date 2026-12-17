// The agent editor's setup tabs as groups that fold away (owner 2026-12-16: "there's no separation… in one glance it's
// confusing; group them, collapse them into an accordion"). It replaced a simple view with an
// "All settings" switch the same day: nothing is hidden now, only folded. Each group says in one line what's set when
// it's closed, and a group with something to fix says so and opens on its own. Pure, so it's tested.

import { modeIssues, peopleOf } from "@outreach/core/modes";
import { switchingIssues } from "@outreach/core/translate";
import { missingIntegrations } from "@outreach/core/connections";
import { transferIssues } from "@outreach/core/transfer";
import { messageIssues } from "@outreach/core/caller-messages";
import { dataSchema } from "@outreach/core/agent-data";
import { factKeysUsed } from "@outreach/core/agent-advice";
import { textsLanguage } from "@outreach/core/languages";
import { PROVIDER_LABEL, speaks, voiceById } from "@outreach/core/voices";
import type { Flow, PhoneNumber } from "@outreach/core/types";

/** One group: what it holds in a line, and the problem to fix there (if any). */
export type Group = { summary: string; problem?: string };

// The phone number and "About this agent" moved to the Overview tab (owner 2026-12-18: "phone number is crucial and it
// gets hidden in the setup"); the number also shows in the editor's header on every tab (`numberChip`).
export const SETUP_GROUPS = ["voice", "welcome", "instructions", "facts", "people"] as const;
export type SetupGroup = (typeof SETUP_GROUPS)[number];
export const DATA_GROUPS = ["asked", "listened", "checks", "after"] as const;
export type DataGroup = (typeof DATA_GROUPS)[number];
export const TOOL_GROUPS = ["transfers", "messages", "link", "own"] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
const notConnected = (names: string[]) => `${[...new Set(names)].join(", ")} ${new Set(names).size === 1 ? "isn't" : "aren't"} connected`;

/** How many things the Tools tab holds (its count). */
export function toolCount(flow: Pick<Flow, "tools"> & Partial<Pick<Flow, "transfers" | "messages">>): number {
  return flow.tools.length + (flow.transfers?.length ?? 0) + (flow.messages?.length ?? 0);
}

/** The Setup tab's groups. `numbers` = the workspace's, to name the agent's; `workspaceZone` to say a different zone. */
export function setupGroups(flow: Flow, ctx: { numbers: Pick<PhoneNumber, "id" | "display">[]; workspaceZone: string }): Record<SetupGroup, Group> {
  const voice = voiceById(flow.agent.voiceId);
  const language = flow.agent.language;
  const also = flow.agent.alsoSpeaks ?? [];
  const voiceProblem =
    textsLanguage(flow) !== language
      ? `Its lines aren't in ${language} yet`
      : !speaks(voice, language)
        ? `The voice doesn't speak ${language}`
        : switchingIssues(flow)[0];

  const facts = flow.facts ?? [];
  const used = factKeysUsed(flow);
  const blank = facts.filter((f) => used.has(f.key) && !f.value.trim()).length;

  const people = peopleOf(flow);

  return {
    voice: {
      summary: [`${flow.agent.name} · ${voice.name} (${PROVIDER_LABEL[voice.provider]})`, language, also.length ? `also ${also.join(", ")}` : null].filter(Boolean).join(" · "),
      problem: voiceProblem || undefined,
    },
    welcome: { summary: flow.greeting.trim() ? `“${flow.greeting.trim()}”` : "Not written yet", problem: flow.greeting.trim() ? undefined : "Needs a welcome message" },
    instructions: { summary: flow.prompt.trim() ? count(words(flow.prompt), "word", "words") : "Not written yet" },
    facts: {
      summary: facts.length ? count(facts.length, "fact", "facts") : "None yet",
      problem: blank ? `${count(blank, "fact needs", "facts need")} a value` : undefined,
    },
    people: {
      summary: people.length ? people.map((p) => p.name.trim()).join(", then ") : "Anyone who picks up",
      problem: modeIssues(flow)[0],
    },
  };
}

/** The number in the editor's header, on every tab: its own display, or that there isn't one (amber; it can't go live). */
export function numberChip(flow: Pick<Flow, "numberId">, numbers: Pick<PhoneNumber, "id" | "display">[]): { text: string; missing: boolean } {
  const number = numbers.find((n) => n.id === flow.numberId);
  return number ? { text: number.display, missing: false } : { text: "No number", missing: true };
}

/** Where the agent stands, in a line under the Overview's "Live" / "Draft" title: which version calls use, and whether edits wait for Publish. */
export function liveState(flow: Pick<Flow, "status" | "publishedVersion" | "unpublishedChanges">): string {
  if (flow.status !== "live") return flow.publishedVersion ? `Not taking calls. It was live as version ${flow.publishedVersion}; Go live puts it back.` : "Not live yet. Test calls use what you see here.";
  const version = flow.publishedVersion ? `version ${flow.publishedVersion}` : "the published version";
  return flow.unpublishedChanges ? `Calls use ${version}. Your edits since then wait for Publish changes.` : `Calls use ${version}, the same as you see here.`;
}

/** What the agent does, in a line (the Overview's "About" card when it's closed, and the agents list's wording). */
export function aboutLine(flow: Pick<Flow, "direction" | "business">): string {
  // No time zone of its own (owner 2026-12-18): calls go by the person's clock, else the workspace's.
  const direction = flow.direction === "outbound" ? "Makes calls" : flow.direction === "inbound" ? "Answers calls" : "Makes and answers calls";
  return [direction, flow.business?.trim() ? `speaks for ${flow.business.trim()}` : null].filter(Boolean).join(" · ");
}

/** The Data tab's groups. */
export function dataGroups(flow: Flow, connected: string[]): Record<DataGroup, Group> {
  const schema = dataSchema(flow);
  const asked = schema.filter((f) => f.from === "step").length;
  const after = flow.afterCall ?? [];
  const missing = missingIntegrations({ steps: [], tools: [], afterCall: after }, connected);
  return {
    asked: { summary: asked ? count(asked, "answer", "answers") : "No Ask steps yet" },
    listened: { summary: flow.dataFields.length ? count(flow.dataFields.length, "field", "fields") : "None yet" },
    checks: { summary: flow.checks.length ? count(flow.checks.length, "check", "checks") : "None yet" },
    after: { summary: after.length ? count(after.length, "action", "actions") : "Nothing yet", problem: missing.length ? notConnected(missing.map((m) => m.name)) : undefined },
  };
}

/** Where the agent's call link stands: no link made, or its campaign's status; undefined while it loads. */
export type LinkState = "none" | "draft" | "running" | "paused" | "done";
const LINK_WORDS: Record<LinkState, string> = { none: "Not made yet", draft: "Off", running: "On", paused: "Paused", done: "Off" };

/**
 * The Tools tab's groups. "Used by the workflow" isn't one: it only reports what the steps use, so it's a plain list
 * under the cards, with its "Connect …" links in plain sight.
 */
export function toolGroups(flow: Flow, link?: LinkState): Record<ToolGroup, Group> {
  const transfers = flow.transfers ?? [];
  const messages = flow.messages ?? [];
  return {
    transfers: { summary: transfers.length ? transfers.map((t) => t.name).join(", ") : "Nobody yet", problem: transferIssues(flow)[0]?.message },
    messages: { summary: messages.length ? count(messages.length, "message", "messages") : "None yet", problem: messageIssues(flow)[0]?.message },
    link: { summary: flow.direction === "inbound" ? "Only for agents that make calls" : link ? LINK_WORDS[link] : "" },
    own: { summary: flow.tools.length ? count(flow.tools.length, "tool", "tools") : "Coming soon" },
  };
}

/**
 * Which groups start open: only those with something to fix (owner 2026-12-16: every card closed, so all the
 * titles fit on one screen; it first opened the first card too, and Voice alone filled a laptop screen).
 */
export function startOpen<K extends string>(order: readonly K[], groups: Record<K, Group>): K[] {
  return order.filter((k) => groups[k].problem);
}
