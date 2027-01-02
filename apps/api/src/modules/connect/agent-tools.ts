// The tools that make, change, rehearse and publish agents. The assistant writes the agent itself, by Minti's own
// guide (@outreach/core/written-agent); the routes check it. `build` tools only ever touch a draft; `publish` ones
// change what real callers hear.

import type { AgentBuildOut } from "@outreach/core/agent-build";
import { connectLink, numberLink } from "@outreach/core/app-links";
import { integrationName } from "@outreach/core/connections";
import { readTimezone } from "@outreach/core/timezones";
import type { Flow, KnowledgeDoc, PhoneNumber } from "@outreach/core/types";
import { WrittenAgent } from "@outreach/core/written-agent";
import { z } from "zod";
import { AssistantEdit } from "../builder/edits";
import { EDITS_MAX } from "../builder/written.controller";
import { boot, numberLine, outline } from "./read-tools";
import { ToolError, id, localTime, mustBeAllowed, tool, type Tool, type ToolContext } from "./tool";

type Agent = Flow & { version: number };
interface Check {
  version: number;
  status: string;
  fix: { stepId?: string; message: string }[];
  better: { stepId?: string; message: string }[];
  blank: { key: string; label: string }[];
  changes: string[] | null;
  /** What it still waits for from the person: tools to connect (ids), any calendar at all, a number. */
  needs: { connect: string[]; calendar: boolean; number: boolean };
}
/** The time zone of a place, or null: an offset or UTC says nothing about where a business is. */
function placeZone(raw: string): string | null {
  const zone = readTimezone(raw);
  return zone?.includes("/") && !zone.startsWith("Etc/") ? zone : null;
}
const agentId = id("From list_agents");
const version = z.number().int().describe("The version you last read. If it has moved on, nothing is changed");
const at = (x: { stepId?: string; message: string }) => (x.stepId ? `[${x.stepId}] ${x.message}` : x.message);

/** How ready an agent is, said after every change so nothing is left broken unnoticed. */
async function readiness(agent_id: string, t: ToolContext) {
  const c = await t.api<Check>("GET", `/agents/${agent_id}/check`);
  return {
    version: c.version,
    fix_before_it_goes_live: c.fix.map(at),
    could_be_better: c.better.map(at),
    ...(c.blank.length ? { ask_the_person_for: c.blank.map((f) => `${f.label} ({${f.key}})`) } : {}),
    ...(c.needs.connect.length || c.needs.calendar ? { the_person_connects: [...c.needs.connect.map((i) => `${integrationName(i)}: ${t.page(connectLink(i))}`), ...(c.needs.calendar ? [`A calendar to book into: ${t.page("/integrations")}`] : [])] } : {}),
    ...(c.needs.number ? { has_no_phone_number: `It needs one to go live: give it one with set_agent_number, or they get a new one here: ${t.page(numberLink())}` } : {}),
    ...(c.changes ? { publishing_would_change: c.changes } : {}),
  };
}

const SECONDS = 1000;
/** A rehearsal takes minutes: each look waits a little for news, inside what every assistant allows a tool. */
const LOOK_MS = 40 * SECONDS;
const LOOK_EVERY_MS = 4 * SECONDS;
const finished = (b: AgentBuildOut) => b.status === "done" || b.status === "failed";
const rehearsals = async (agent_id: string, t: ToolContext) => (await t.api<AgentBuildOut[]>("GET", `/agent-builds?agentId=${agent_id}`)).filter((b) => b.kind === "practice");

function rehearsalOut(b: AgentBuildOut, transcripts: boolean) {
  const p = b.report?.practice;
  const r = b.report?.rehearsal;
  if (b.status === "failed") return { status: "It stopped before the end", why: b.error };
  return {
    status: finished(b) ? "finished" : "still going: look again for the rest",
    ...(finished(b) ? {} : { now: b.progress, callers: b.callers ?? [] }),
    ...(r ? { calls_handled_well_before: `${r.before}%`, calls_handled_well_after: `${r.after}%`, good_to_go: r.good, ...(r.undone ? { undone: "Its improvements were undone" } : {}) } : {}),
    ...(b.report?.fixed.length ? { minti_improved: b.report.fixed } : {}),
    ...(b.agentChanged ? { note: "The agent was changed after this rehearsal" } : {}),
    calls: (p?.results ?? []).map((c) => ({ caller: c.title, went_well: c.passed, ...(c.problems.length ? { problems: c.problems } : {}), ...(c.notes?.length ? { worth_a_look: c.notes } : {}), ...(transcripts ? { transcript: c.transcript.map((l) => `${l.who === "agent" ? "Agent" : l.who === "caller" ? "Caller" : "(Agent did)"}: ${l.text}`) } : {}) })),
  };
}

export const AGENT_TOOLS: Tool[] = [
  tool({
    name: "get_writing_guide",
    title: "Read how agents are written",
    description: "How to write a good Minti phone agent: what to ask the person first, what goes where, the rules every line keeps, and this workspace's contact fields, connected tools and voices. Read it once before create_agent or change_agent.",
    input: z.strictObject({}),
    reads: true,
    run: async (_a, t) => t.api("GET", "/agent-guide"),
  }),
  tool({
    name: "set_time_zone",
    title: "Set the business's time zone",
    description: "The workspace's clock, and so every agent's: what they call today, whether it's open now, the times they offer, and the days and hours campaigns call people whose own time zone isn't known. Agents have none of their own. When the business is somewhere else, tell the person it changes for the whole workspace, and set it on their yes.",
    input: z.strictObject({ time_zone: z.string().max(64).describe("Of the business's city, like Australia/Brisbane") }),
    reads: false,
    needs: "build",
    replaces: true,
    run: async ({ time_zone }, t) => {
      const zone = placeZone(time_zone);
      if (!zone) throw new ToolError("That isn't a time zone. Give one with its region and city, like Australia/Brisbane.");
      const b = await boot(t);
      const { settings, version: v } = b.workspace;
      if (settings.timezone !== zone) {
        // Live agents speak by it from their next call.
        if (b.flows.some((f) => f.status === "live")) mustBeAllowed("publish", t);
        await t.api("PATCH", "/settings", { version: v, settings: { ...settings, timezone: zone } });
      }
      return { time_zone: zone, was: settings.timezone, time_there_now: localTime(new Date(), zone) };
    },
  }),
  tool({
    name: "check_agent",
    title: "Check an agent",
    description: "What stops an agent going live, what would make its calls better, and what publishing would change from the version callers hear now. The answer's version is the one to publish.",
    input: z.strictObject({ agent_id: agentId }),
    reads: true,
    run: ({ agent_id }, t) => readiness(agent_id, t),
  }),
  tool({
    name: "create_agent",
    title: "Create an agent",
    description: "Make a new phone agent, as a draft that takes and makes no calls. Write it by get_writing_guide, from what the person told you. The answer says what is left to fix.",
    input: WrittenAgent,
    reads: false,
    needs: "build",
    run: async (a, t) => {
      const f = await t.api<Agent>("POST", "/agents/written", a);
      return { id: f.id, name: f.name, status: "draft", workflow: outline(f.steps).join("\n"), ...(await readiness(f.id, t)), open: t.page(`/agents/${f.id}`) };
    },
  }),
  tool({
    name: "change_agent",
    title: "Change an agent",
    description: "Change an agent's draft with a list of edits, done in order, all or none. Read it with get_agent first (step ids and version), change only what was asked, and keep the rest word for word. Real calls keep using the published version until publish_agent.",
    input: z.strictObject({ agent_id: agentId, version, edits: z.array(AssistantEdit).min(1).max(EDITS_MAX) }),
    reads: false,
    needs: "build",
    replaces: true,
    run: async ({ agent_id, ...body }, t) => {
      const { agent, changes } = await t.api<{ agent: Agent; changes: string[] }>("POST", `/agents/${agent_id}/edits`, body);
      return { done: changes, workflow: outline(agent.steps).join("\n"), ...(await readiness(agent_id, t)), open: t.page(`/agents/${agent_id}`) };
    },
  }),
  tool({
    name: "copy_agent",
    title: "Copy an agent",
    description: "Make a copy of an agent as a new draft with no phone number, to try something without touching the original.",
    input: z.strictObject({ agent_id: agentId }),
    reads: false,
    needs: "build",
    run: async ({ agent_id }, t) => {
      const f = await t.api<Agent>("POST", `/agents/${agent_id}/duplicate`);
      return { id: f.id, version: f.version, name: f.name, status: f.status, open: t.page(`/agents/${f.id}`) };
    },
  }),
  tool({
    name: "list_agent_versions",
    title: "See an agent's versions",
    description: "Every published version of an agent, newest first: when, who published it, what changed and how its calls went.",
    input: z.strictObject({ agent_id: agentId }),
    reads: true,
    run: async ({ agent_id }, t) => {
      type V = { id: string; n: number; publishedAt: string; by: string | null; note: string; changes: string[] | null; live: boolean; calls: { total: number; answered: number; wins: number } };
      const [{ versions }, b] = await Promise.all([t.api<{ versions: V[] }>("GET", `/agents/${agent_id}/versions`), boot(t)]);
      return { versions: versions.map((v) => ({ id: v.id, number: v.n, published: localTime(v.publishedAt, b.workspace.settings.timezone), by: v.by, ...(v.note ? { note: v.note } : {}), changed: v.changes, ...(v.live ? { live_now: true } : {}), calls: { made_or_taken: v.calls.total, answered: v.calls.answered, did_their_job: v.calls.wins } })) };
    },
  }),
  tool({
    name: "restore_agent",
    title: "Go back to an earlier version",
    description: "Put an earlier published version back as the agent's draft, replacing the draft it has now. Restoring the one that's live throws away unpublished changes. Callers hear no difference until it's published.",
    input: z.strictObject({ agent_id: agentId, version, version_id: id("From list_agent_versions") }),
    reads: false,
    needs: "build",
    replaces: true,
    run: async ({ agent_id, version: v, version_id }, t) => {
      await t.api("POST", `/agents/${agent_id}/versions/${version_id}/restore`, { version: v });
      return { restored: true, ...(await readiness(agent_id, t)) };
    },
  }),
  tool({
    name: "get_knowledge",
    title: "Read a knowledge document",
    description: "The text of something agents answer from: a call guide, a price list, a page of a website.",
    input: z.strictObject({ knowledge_id: id("From get_agent or get_workspace") }),
    reads: true,
    run: async ({ knowledge_id }, t) => {
      const k = await t.api<KnowledgeDoc & { version: number }>("GET", `/knowledge/${knowledge_id}`);
      return { id: k.id, version: k.version, name: k.name, status: k.status, every_agent: k.availableToAll, ...(k.source ? { from: k.source } : {}), text: k.content };
    },
  }),
  tool({
    name: "add_knowledge",
    title: "Add knowledge",
    description: "Give an agent something to answer from: text you write, or one web page Minti reads. For detail callers ask about, not for how it behaves (its instructions) or what it always says (its workflow).",
    input: z.strictObject({ agent_id: agentId, name: z.string().trim().min(1).max(200), text: z.string().max(200_000).optional(), page: z.string().url().max(500).optional().describe("A public web address, instead of text") }),
    reads: false,
    needs: "build",
    run: async ({ agent_id, name, text, page }, t) => {
      if (!text?.trim() === !page) throw new ToolError("Give text or a page, one of them.");
      const k = await t.api<KnowledgeDoc>("POST", "/knowledge", { ...(page ? { kind: "url", source: page } : { kind: "text", content: text }), name, availableToAll: false, attachTo: agent_id });
      return { id: k.id, name: k.name, status: k.status, ...(await readiness(agent_id, t)) };
    },
  }),
  tool({
    name: "change_knowledge",
    title: "Rewrite a knowledge document",
    description: "Replace the text of a knowledge document with a new one. Live agents that use it answer from the new text straight away, so say so first. Read it with get_knowledge and keep what wasn't asked about.",
    input: z.strictObject({ knowledge_id: id("From get_knowledge"), version, text: z.string().trim().min(1).max(200_000) }),
    reads: false,
    needs: "build",
    replaces: true,
    run: async ({ knowledge_id, version: v, text }, t) => {
      const b = await boot(t);
      const everyone = b.knowledge.find((k) => k.id === knowledge_id)?.availableToAll;
      // An edited live agent may still answer from it in its published version, so it counts too.
      if (b.flows.some((f) => f.status === "live" && (everyone || f.unpublishedChanges || f.knowledgeIds.includes(knowledge_id)))) mustBeAllowed("publish", t);
      const k = await t.api<KnowledgeDoc & { version: number }>("PATCH", `/knowledge/${knowledge_id}`, { version: v, content: text });
      return { id: k.id, version: k.version, name: k.name };
    },
  }),
  tool({
    name: "rehearse_agent",
    title: "Rehearse an agent",
    description: "Have realistic AI callers ring the draft, improve what went wrong and play them again, a few rounds at most. No real calls. It takes several minutes, changes the draft, and there are only a few a day, so finish your edits first. Then follow it with get_rehearsal; the agent can't be changed until it ends.",
    input: z.strictObject({ agent_id: agentId }),
    reads: false,
    needs: "build",
    replaces: true,
    run: async ({ agent_id }, t) => {
      await t.api("POST", `/agents/${agent_id}/practice`);
      return { started: true, next: "get_rehearsal", watch: t.page(`/agents/${agent_id}`) };
    },
  }),
  tool({
    name: "get_rehearsal",
    title: "See a rehearsal",
    description: "An agent's latest rehearsal: how far it is, how its calls went before and after, what was improved and what still goes wrong. While one is running it waits up to 40 seconds for news, so call it again until it's finished.",
    input: z.strictObject({ agent_id: agentId, transcripts: z.boolean().default(false).describe("Also what was said on each call") }),
    reads: true,
    run: async ({ agent_id, transcripts }, t) => {
      const until = Date.now() + LOOK_MS;
      const [first] = await rehearsals(agent_id, t);
      if (!first) return { status: "never rehearsed" };
      let b = first;
      while (!finished(b) && Date.now() < until) {
        await new Promise((r) => setTimeout(r, LOOK_EVERY_MS));
        b = await t.api<AgentBuildOut>("GET", `/agent-builds/${b.id}`);
      }
      return rehearsalOut(b, transcripts);
    },
  }),
  tool({
    name: "undo_rehearsal",
    title: "Undo a rehearsal's improvements",
    description: "Put the draft back as it was before its latest rehearsal improved it. Only while nothing has changed since.",
    input: z.strictObject({ agent_id: agentId }),
    reads: false,
    needs: "build",
    replaces: true,
    run: async ({ agent_id }, t) => {
      const [b] = await rehearsals(agent_id, t);
      if (!b) throw new ToolError("It has never been rehearsed.");
      await t.api("POST", `/agent-builds/${b.id}/undo`);
      return { undone: true, ...(await readiness(agent_id, t)) };
    },
  }),
  tool({
    name: "set_agent_number",
    title: "Set an agent's phone number",
    description: "Give an agent one of the workspace's phone numbers (get_workspace lists them): it calls from it. Agents can share a number, so a second agent that makes calls doesn't need a second one. Calls to a number are answered by one agent: the first that got it, until set_who_answers says otherwise. Someone who rings back within a week of a call from another agent on that number gets the agent that called them. find_numbers gives the page to get a new one.",
    input: z.strictObject({ agent_id: agentId, version, number_id: id("From get_workspace").nullable().describe("null takes its number away") }),
    reads: false,
    needs: "publish",
    replaces: true,
    run: async ({ agent_id, version: v, number_id }, t) => {
      await t.api("PUT", `/agents/${agent_id}/number`, { version: v, numberId: number_id });
      return { done: true, ...(await readiness(agent_id, t)) };
    },
  }),
  tool({
    name: "set_who_answers",
    title: "Choose who answers a phone number",
    description: "Pick which of the agents that use a number answers calls to it, or nobody: callers then hear that the number isn't taking calls. get_workspace shows who answers each number now. It changes what real callers reach straight away, so confirm with the person first.",
    input: z.strictObject({ number_id: id("From get_workspace"), agent_id: agentId.nullable().describe("One of the agents using this number. null: nobody answers") }),
    reads: false,
    needs: "publish",
    replaces: true,
    run: async ({ number_id, agent_id }, t) => {
      const n = await t.api<PhoneNumber>("PUT", `/numbers/${number_id}/answer`, { agentId: agent_id });
      return { done: true, ...numberLine(n, (await boot(t)).flows) };
    },
  }),
  tool({
    name: "publish_agent",
    title: "Put an agent live",
    description: "Publish the draft: from now on real callers and campaigns get this version. Run check_agent first, tell the person what will change and which number it answers, and publish only on their yes, with the version from that check. It needs the Minti plan and a phone number.",
    input: z.strictObject({ agent_id: agentId, version: z.number().int().describe("From check_agent"), note: z.string().max(300).optional().describe("What changed, for the version history") }),
    reads: false,
    needs: "publish",
    replaces: true,
    run: async ({ agent_id, ...body }, t) => {
      const [f, b] = [await t.api<Agent>("POST", `/agents/${agent_id}/publish`, body), await boot(t)];
      return { live: true, version_number: f.publishedVersion, number: b.numbers.find((n) => n.id === f.numberId)?.display ?? null, open: t.page(`/agents/${f.id}`) };
    },
  }),
  tool({
    name: "unpublish_agent",
    title: "Take an agent off calls",
    description: "Switch a live agent back to a draft: its number stops being answered by it. Refused while a campaign is calling with it. Confirm with the person first.",
    input: z.strictObject({ agent_id: agentId, version }),
    reads: false,
    needs: "publish",
    replaces: true,
    run: async ({ agent_id, version: v }, t) => {
      const f = await t.api<Agent>("POST", `/agents/${agent_id}/unpublish`, { version: v });
      return { status: f.status, version: f.version };
    },
  }),
];
