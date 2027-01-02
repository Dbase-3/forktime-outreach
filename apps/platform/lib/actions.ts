"use client";

// Operations that aren't "type and it saves": creating, deleting, publishing,
// starting, numbers, integrations, fields. Each calls the API, then puts the
// server's answer into the store, so the screen shows the truth. Errors are
// thrown as ApiError with a message ready to show.

import type { AgentFact, FieldDef, FieldType, Flow, KnowledgeDoc, PhoneNumber, Campaign, Integration } from "@outreach/core/types";
import type { Offer } from "@outreach/core/numbers";
import { ApiError, currentWorkspace, ws } from "./api";
import type { ChosenLinesT, LineKind, LineSetT, LinesOnly, LineTweak } from "@outreach/core/call-lines";
import { setupBrief, type BuildSetup, type Goal, type Suggestion } from "@outreach/core/agent-setup";

/** What /agent-lines returns. */
export type LineSuggestions = LineSetT & { rewritten: string[] };
import { flush, getState, patchState, type Loaded } from "./store";

type V<T> = T & { version: number };
const replaceById = <T extends { id: string }>(list: T[], item: T) => (list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [item, ...list]);

// ---- Agents ----

export async function createAgent(input: { templateId: string | null; name: string; numberId?: string }): Promise<Flow> {
  const a = await ws<V<Flow>>("/agents", { body: input });
  patchState((s) => ({ ...s, flows: [a, ...s.flows] }));
  if (input.numberId) await refreshNumbers().catch(() => undefined);
  return a;
}

export async function duplicateAgent(id: string): Promise<Flow> {
  const a = await ws<V<Flow>>(`/agents/${id}/duplicate`, { method: "POST" });
  patchState((s) => ({ ...s, flows: [a, ...s.flows] }));
  return a;
}

export async function deleteAgent(id: string): Promise<void> {
  await ws(`/agents/${id}`, { method: "DELETE" });
  const had = read()?.flows.find((f) => f.id === id)?.numberId;
  patchState((s) => ({ ...s, flows: s.flows.filter((f) => f.id !== id) }));
  if (had) await refreshNumbers().catch(() => undefined);
}

async function agentCall(id: string, path: string, body: Record<string, unknown> = {}, method = "POST"): Promise<Flow> {
  await flush(); // send any draft edits first, so the version matches
  const current = (await currentFlow(id)) as V<Flow>;
  const a = await ws<V<Flow>>(`/agents/${id}${path}`, { method, body: { version: current.version, ...body } });
  patchState((s) => ({ ...s, flows: replaceById(s.flows, a) }));
  return a;
}

const read = (): Loaded | null => getState();
async function currentFlow(id: string): Promise<Flow | undefined> {
  return read()?.flows.find((f) => f.id === id);
}

export const publishAgent = (id: string, note?: string) => agentCall(id, "/publish", note?.trim() ? { note: note.trim() } : {});
/** Discard changes: the draft goes back to the version calls use (History, owner 2026-12-18). */
export const discardAgentChanges = (id: string) => agentCall(id, "/discard");
/** An earlier version becomes the draft; nothing reaches calls until it's published. */
export const restoreAgentVersion = (id: string, versionId: string) => agentCall(id, `/versions/${versionId}/restore`);

export interface AgentVersionRow {
  id: string;
  n: number;
  publishedAt: string;
  by: string | null;
  note: string;
  /** What changed from the version before; null on versions published before 2026-12-18. */
  changes: string[] | null;
  live: boolean;
  calls: { total: number; answered: number; wins: number };
}
/** History: the published versions, newest first, and what the saved draft changes from the live one (null: never published). */
export async function agentVersions(id: string): Promise<{ versions: AgentVersionRow[]; pending: string[] | null }> {
  await flush(); // what's typed counts as the draft
  return ws(`/agents/${id}/versions`);
}
export const unpublishAgent = (id: string) => agentCall(id, "/unpublish");
/** Who answers each number can change with it (the first agent on a number answers it), so the numbers are read again. */
export async function setAgentNumber(id: string, numberId: string | null): Promise<Flow> {
  const a = await agentCall(id, "/number", { numberId }, "PUT");
  await refreshNumbers().catch(() => undefined);
  return a;
}

// ---- Creating an agent, rehearsing it (owner 2026-12-03, one path and Rehearsal 2026-12-05) ----

/** What an agent is built from: what they typed, a document, or both (the document, with what they typed as notes). */
export type BuildInput = { text: string; file?: File; /** The step-by-step builder's answers (owner 2026-12-12). */ setup?: BuildSetup };

/** What the line suggestions read: the text, and the setup's who and how. */
const briefOf = (i: BuildInput) => (i.setup ? `${i.text}\n${setupBrief(i.setup)}` : i.text);

/** What each build was started from, so "Try again" can send it again (this tab only, never stored). */
const sentInputs = new Map<string, BuildInput>();

const asForm = (input: BuildInput, field: "text" | "brief", lines?: ChosenLinesT | null): FormData => {
  const form = new FormData();
  form.append("file", input.file!);
  const text = field === "brief" ? briefOf(input).trim() : input.text.trim();
  if (text) form.append(field, text);
  if (lines) form.append("lines", JSON.stringify(lines));
  if (field === "text" && input.setup) form.append("setup", JSON.stringify(input.setup));
  return form;
};

/** Builds a new agent from what they gave (typed or a document). Answers the build's id; the build page follows it. */
export async function buildAgent(input: BuildInput, lines?: ChosenLinesT | null): Promise<string> {
  const body = input.file ? asForm(input, "text", lines) : { text: input.text, ...(lines ? { lines } : {}), ...(input.setup ? { setup: input.setup } : {}) };
  const { buildId } = await ws<{ buildId: string }>("/agents/from-document", { body });
  sentInputs.set(buildId, input);
  return buildId;
}

export function inputOf(buildId: string): BuildInput | null {
  return sentInputs.get(buildId) ?? null;
}

/** What the opening and closings are written for: the same input the build gets. */
export type LinesSource = BuildInput;

/**
 * Three openings and three of each closing for what the agent will do, one of each recommended (owner 2026-12-05).
 * `only`: the builder's Hook & welcome step writes the openings, the picker after Review only the closings.
 */
export async function suggestLines(source: LinesSource, only?: LinesOnly): Promise<LineSuggestions> {
  if (source.file) {
    const form = asForm(source, "brief");
    if (only) form.append("only", only);
    return ws<LineSuggestions>("/agent-lines", { body: form });
  }
  return ws<LineSuggestions>("/agent-lines", { body: { brief: briefOf(source), ...(only ? { only } : {}) } });
}

/** Which of the builder's questions about the business the script (or a document every agent reads) already answers. */
export async function knownAnswers(source: BuildInput, ask: string[]): Promise<string[]> {
  const typed = { text: source.text, ask: ask.join(",") };
  if (!source.file) return (await ws<{ known: string[] }>("/agent-lines/known", { body: typed })).known;
  const form = new FormData();
  form.append("file", source.file);
  form.append("text", typed.text);
  form.append("ask", typed.ask);
  return (await ws<{ known: string[] }>("/agent-lines/known", { body: form })).known;
}

/** More hook ideas from everything set up so far (the builder's Hook & welcome step). */
export async function suggestHooks(o: { who: string; direction: Flow["direction"]; goal: Goal | null; brief: string; people: string[]; have: string[]; round: number }): Promise<Suggestion[]> {
  return (await ws<{ hooks: Suggestion[] }>("/agent-lines/hooks", { body: o })).hooks;
}

/** One picked line, changed one way. `brief` is what the agent does (a document's text is cut on the server). */
export async function tweakLine(brief: string, kind: LineKind, text: string, how: LineTweak): Promise<string> {
  return (await ws<{ text: string }>("/agent-lines/tweak", { body: { brief, kind, text, how } })).text;
}

/** A line said in a voice, as an object URL for an <audio> (the caller revokes it). */
export async function sayLine(o: { voiceId: string; text: string; agent: string; business: string; speed?: number }): Promise<string> {
  const id = currentWorkspace();
  if (!id) throw new ApiError(0, "no_workspace", "Pick a workspace first.");
  let res: Response;
  try {
    res = await fetch(`/api/v1/w/${id}/agent-lines/say`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(o), credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "offline", "Can't reach the server. Check your connection.");
  }
  if (!res.ok) {
    const e = ((await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? "error", e?.message ?? "That line couldn't be played. Try again.");
  }
  return URL.createObjectURL(await res.blob());
}

/** Rehearse an agent: draft edits are sent first, so the version on screen is the one rehearsed. Answers the id. */
export async function rehearseAgent(id: string): Promise<string> {
  await flush();
  const { buildId } = await ws<{ buildId: string }>(`/agents/${id}/practice`, { method: "POST", body: {} });
  return buildId;
}

/** Put the agent back as it was before a rehearsal's improvements, then take the server's copy. */
export async function undoRehearsal(buildId: string, agentId: string): Promise<void> {
  await flush();
  await ws(`/agent-builds/${buildId}/undo`, { method: "POST", body: {} });
  await refreshAgent(agentId);
}

/** The agent as the server has it now (a build made it, or its fixes changed the draft). */
export async function refreshAgent(id: string): Promise<Flow> {
  const a = await ws<V<Flow>>(`/agents/${id}`);
  patchState((s) => ({ ...s, flows: replaceById(s.flows, a) }));
  return a;
}

/**
 * Business facts' values (the blanks a document leaves, like the ABN), saved on their own route: the ONE edit the
 * API takes while the agent is being built. Only facts the agent already has; other keys are ignored by the server.
 */
export async function saveFacts(id: string, values: Record<string, string>): Promise<AgentFact[]> {
  const out = await ws<{ facts: AgentFact[]; version: number }>(`/agents/${id}/facts`, { method: "PUT", body: { values } });
  patchState((s) => ({ ...s, flows: s.flows.map((f) => (f.id === id ? ({ ...f, facts: out.facts, version: out.version } as Flow) : f)) }));
  return out.facts;
}

/** A finished build's agent, campaign and knowledge into the workspace, so the editor and links find them. */
export async function takeBuild(report: { agentId: string | null; campaignId: string | null; knowledgeId: string | null }): Promise<void> {
  await Promise.all([
    report.agentId ? refreshAgent(report.agentId) : null,
    report.campaignId ? ws<V<Campaign>>(`/campaigns/${report.campaignId}`).then((c) => syncCampaign(c)) : null,
    report.knowledgeId ? refreshReading() : null,
  ]);
}

// ---- Campaigns ----

export async function createCampaign(agentId: string, name?: string): Promise<Campaign> {
  const c = await ws<V<Campaign>>("/campaigns", { body: { agentId, name } });
  patchState((s) => ({ ...s, campaigns: [c, ...s.campaigns] }));
  return c;
}

async function campaignCall(id: string, path: string): Promise<Campaign> {
  await flush();
  const current = read()?.campaigns.find((c) => c.id === id) as V<Campaign> | undefined;
  const c = await ws<V<Campaign>>(`/campaigns/${id}${path}`, { body: { version: current?.version ?? 1 } });
  patchState((s) => ({ ...s, campaigns: replaceById(s.campaigns, c) }));
  return c;
}
export const startCampaign = (id: string) => campaignCall(id, "/start");

/**
 * The campaign as the server has it now. The engine pauses or finishes a campaign by itself
 * (and bumps its version), so the page takes the newer copy before anyone edits it.
 */
export function syncCampaign(server: V<Campaign>): void {
  const current = read()?.campaigns.find((c) => c.id === server.id) as V<Campaign> | undefined;
  if (current && (current.version ?? 0) >= server.version) return;
  const { audienceCount: _a, firstIssue: _f, skipped: _s, issues: _i, ...campaign } = server as V<Campaign> & Record<string, unknown>;
  patchState((s) => ({ ...s, campaigns: replaceById(s.campaigns, campaign as V<Campaign>) }));
}
export const pauseCampaign = (id: string) => campaignCall(id, "/pause");

/** A campaign the server made (an agent's call link): load it into the workspace so its page and Start know it. */
export async function adoptCampaign(id: string): Promise<void> {
  const server = await ws<V<Campaign>>(`/campaigns/${id}`);
  const { audienceCount: _a, firstIssue: _f, skipped: _s, issues: _i, zones: _z, ...campaign } = server as V<Campaign> & Record<string, unknown>;
  patchState((s) => ({ ...s, campaigns: replaceById(s.campaigns, campaign as V<Campaign>) }));
}

export async function deleteCampaign(id: string): Promise<void> {
  await ws(`/campaigns/${id}`, { method: "DELETE" });
  patchState((s) => ({ ...s, campaigns: s.campaigns.filter((c) => c.id !== id) }));
}

// ---- Knowledge ----

export async function addKnowledge(input: { kind: KnowledgeDoc["kind"]; name?: string; source?: string; content?: string; availableToAll: boolean; attachTo?: string }): Promise<KnowledgeDoc> {
  const doc = await ws<V<KnowledgeDoc>>("/knowledge", { body: input });
  patchState((s) => ({
    ...s,
    knowledge: replaceById(s.knowledge, { ...doc, content: "" }),
    flows: input.attachTo ? s.flows.map((f) => (f.id === input.attachTo && !f.knowledgeIds.includes(doc.id) ? { ...f, knowledgeIds: [...f.knowledgeIds, doc.id], version: (f as V<Flow>).version + 1 } : f)) : s.flows,
  }));
  return doc;
}

/** A file (PDF, Word .docx or text): sent as it is, read on the server. */
export async function uploadKnowledge(file: File, opts: { availableToAll: boolean; attachTo?: string }): Promise<KnowledgeDoc> {
  const form = new FormData();
  form.append("availableToAll", String(opts.availableToAll));
  if (opts.attachTo) form.append("attachTo", opts.attachTo);
  form.append("file", file);
  const doc = await ws<V<KnowledgeDoc>>("/knowledge/upload", { body: form });
  patchState((s) => ({
    ...s,
    knowledge: replaceById(s.knowledge, { ...doc, content: "" }),
    flows: opts.attachTo ? s.flows.map((f) => (f.id === opts.attachTo && !f.knowledgeIds.includes(doc.id) ? { ...f, knowledgeIds: [...f.knowledgeIds, doc.id], version: (f as V<Flow>).version + 1 } : f)) : s.flows,
  }));
  return doc;
}

export async function refreshKnowledge(id: string): Promise<void> {
  const doc = await ws<V<KnowledgeDoc>>(`/knowledge/${id}/refresh`, { method: "POST" });
  patchState((s) => ({ ...s, knowledge: replaceById(s.knowledge, { ...doc, content: "" }) }));
}

export async function deleteKnowledge(id: string): Promise<void> {
  await ws(`/knowledge/${id}`, { method: "DELETE" });
  patchState((s) => ({ ...s, knowledge: s.knowledge.filter((k) => k.id !== id) }));
}

export const knowledgeContent = (id: string) => ws<V<KnowledgeDoc>>(`/knowledge/${id}`);

/** While a web document is being read on the server, check back for its result. */
export async function refreshReading(): Promise<void> {
  const list = await ws<V<KnowledgeDoc>[]>("/knowledge");
  patchState((s) => ({ ...s, knowledge: list }));
}

export async function saveKnowledgeText(id: string, version: number, content: string): Promise<V<KnowledgeDoc>> {
  const doc = await ws<V<KnowledgeDoc>>(`/knowledge/${id}`, { method: "PATCH", body: { version, content } });
  patchState((s) => ({ ...s, knowledge: replaceById(s.knowledge, { ...doc, content: "" }) }));
  return doc;
}

// ---- Fields ----

export async function addField(def: FieldDef): Promise<void> {
  const f = await ws<FieldDef>("/fields", { body: def });
  patchState((s) => ({ ...s, fieldDefs: [...s.fieldDefs, f] }));
}

export async function retypeField(key: string, type: FieldType, confirm = false): Promise<void> {
  const f = await ws<FieldDef>(`/fields/${key}`, { method: "PATCH", body: { type, confirm } });
  patchState((s) => ({ ...s, fieldDefs: s.fieldDefs.map((d) => (d.key === key ? f : d)) }));
}

export async function removeField(key: string): Promise<void> {
  await ws(`/fields/${key}`, { method: "DELETE" });
  patchState((s) => ({ ...s, fieldDefs: s.fieldDefs.filter((d) => d.key !== key) }));
}

// ---- Numbers ----

export const searchNumbers = (country: string, kind: string, area: string) => ws<Offer[]>("/numbers/search", { body: { country, kind, area } });

export async function addNumber(offer: Offer): Promise<PhoneNumber> {
  const n = await ws<PhoneNumber>("/numbers", { body: { country: offer.country, kind: offer.kind, area: offer.area ?? "", e164: offer.e164 } });
  patchState((s) => ({ ...s, numbers: [...s.numbers, n] }));
  return n;
}

/** Who answers calls to a number: one of the agents that use it, or nobody. */
export async function setWhoAnswers(id: string, agentId: string | null): Promise<void> {
  const n = await ws<PhoneNumber>(`/numbers/${id}/answer`, { method: "PUT", body: { agentId } });
  patchState((s) => ({ ...s, numbers: replaceById(s.numbers, n) }));
}

/** The numbers again (one the Minti team set up for a request arrives this way). */
export async function refreshNumbers(): Promise<void> {
  const list = await ws<PhoneNumber[]>("/numbers");
  patchState((s) => ({ ...s, numbers: list }));
}

export async function releaseNumber(id: string): Promise<void> {
  await ws(`/numbers/${id}`, { method: "DELETE" });
  patchState((s) => ({ ...s, numbers: s.numbers.filter((n) => n.id !== id) }));
}

// ---- Integrations ----

export async function connectIntegration(provider: string, account: string): Promise<void> {
  const i = await ws<Integration>(`/integrations/${provider}`, { method: "PUT", body: { account } });
  patchState((s) => ({ ...s, integrations: [...s.integrations.filter((x) => x.id !== provider), i] }));
}

/** Connect with an API key (checked with the provider first; a refusal comes back as ApiError). */
export async function connectWithKey(provider: string, apiKey: string, accountId?: string): Promise<Integration> {
  const i = await ws<Integration>(`/integrations/${provider}`, { method: "PUT", body: { apiKey, ...(accountId ? { accountId } : {}) } });
  patchState((s) => ({ ...s, integrations: [...s.integrations.filter((x) => x.id !== provider), i] }));
  return i;
}

export type EventTypeOption = { id: string | number; name: string; minutes: number };

export function eventTypesOf(provider: string): Promise<EventTypeOption[]> {
  return ws<EventTypeOption[]>(`/integrations/${provider}/event-types`);
}

export async function setEventType(provider: string, id: string | number): Promise<void> {
  const i = await ws<Integration>(`/integrations/${provider}/event-type`, { method: "PUT", body: { id } });
  patchState((s) => ({ ...s, integrations: [...s.integrations.filter((x) => x.id !== provider), i] }));
}

/** The calendars this server can connect by signing in (Google Calendar, Outlook). */
export async function signInProviders(): Promise<string[]> {
  return (await ws<{ providers: string[] }>("/integrations/sign-in")).providers;
}

/** Off to Google or Microsoft to sign in; they send the owner back to Integrations. */
export async function startSignIn(provider: string): Promise<void> {
  const { url } = await ws<{ url: string }>(`/integrations/${provider}/sign-in`, { method: "POST" });
  window.location.assign(url);
}

export async function setBookingHours(provider: string, hours: { minutes: number; days: number[]; from: string; to: string; noticeMinutes: number }): Promise<void> {
  const i = await ws<Integration>(`/integrations/${provider}/booking`, { method: "PUT", body: hours });
  patchState((s) => ({ ...s, integrations: [...s.integrations.filter((x) => x.id !== provider), i] }));
}

/** What this server can send callers: texts need Minti's messaging set up, emails the mail service. */
/** texts = any number (from the agent's own number); textsAustralia = Australian mobiles, no number needed. */
export function callerMessagesReady(): Promise<{ texts: boolean; textsAustralia: boolean; emails: boolean }> {
  return ws<{ texts: boolean; textsAustralia: boolean; emails: boolean }>("/caller-messages");
}

export async function disconnectIntegration(provider: string): Promise<void> {
  await ws(`/integrations/${provider}`, { method: "DELETE" });
  patchState((s) => ({ ...s, integrations: s.integrations.filter((x) => x.id !== provider) }));
}
