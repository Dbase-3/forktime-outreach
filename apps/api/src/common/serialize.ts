// Stored documents → the shapes the front end already uses (packages/core
// types), with string ids and a `version` for saving back.

import { draftHash } from "./draft-hash";
import { isAvailable } from "@outreach/core/integrations";
import type { Campaign, Call, DataSource, FieldDef, Flow, Integration, KnowledgeDoc, PhoneNumber } from "@outreach/core/types";
import type { Row } from "../db/models";

const s = (v: unknown) => (v == null ? undefined : String(v));
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : typeof d === "string" ? d : new Date().toISOString());

export type Versioned<T> = T & { version: number };

export function agentOut(a: Row<"Agent">): Versioned<Flow> & { publishedVersionId?: string } {
  // Live, and edited since it was published: calls and campaigns still use the published version until it's published again.
  const unpublishedChanges = a.status === "live" && Boolean(a.publishedHash) && a.publishedHash !== draftHash(a.draft);
  return { ...(a.draft as Omit<Flow, "id" | "status" | "numberId" | "updatedAt">), id: String(a._id), status: a.status as Flow["status"], numberId: s(a.numberId), publishedVersionId: s(a.publishedVersionId), updatedAt: iso(a.updatedAt), version: a.version, unpublishedChanges, publishedVersion: a.publishedN ?? undefined };
}

export function campaignOut(c: Row<"Campaign">): Versioned<Campaign> {
  return {
    ...(c.config as Omit<Campaign, "id" | "status" | "called" | "answered" | "createdAt">),
    id: String(c._id),
    status: c.status as Campaign["status"],
    called: c.called,
    answered: c.answered,
    createdAt: iso(c.createdAt),
    startedAt: c.startedAt ? iso(c.startedAt) : null,
    pausedReason: c.status === "paused" ? (c.pausedReason ?? null) : null,
    ranWith: (c.ranWith as Partial<Campaign> | null | undefined) ?? null,
    version: c.version,
  };
}

export function knowledgeOut(k: Row<"Knowledge">, withContent = false): Versioned<KnowledgeDoc> {
  return {
    id: String(k._id),
    name: k.name,
    kind: k.kind as KnowledgeDoc["kind"],
    source: k.source ?? undefined,
    content: withContent ? k.content : "",
    sizeBytes: k.sizeBytes,
    pages: k.pages ?? undefined,
    status: k.status as KnowledgeDoc["status"],
    error: k.error ?? undefined,
    availableToAll: k.availableToAll,
    autoRefresh: k.autoRefresh ?? undefined,
    createdAt: iso(k.createdAt),
    updatedAt: iso(k.updatedAt),
    version: k.version,
  };
}

/** `lineAnsweredBy`: the workspace whose agent answers the Minti line (env MINTI_LINE_ANSWERED_BY); anywhere else it only calls out. */
export function numberOut(n: Row<"PhoneNumber">, lineAnsweredBy?: string): PhoneNumber {
  return {
    id: String(n._id),
    e164: n.e164,
    display: n.display,
    country: n.country,
    kind: n.kind as PhoneNumber["kind"],
    area: n.area ?? undefined,
    addedAt: iso(n.createdAt),
    ...(n.shared ? { shared: true, ...(String(n.workspaceId) === lineAnsweredBy ? {} : { outboundOnly: true }) } : {}),
    ...(n.provider === "fake" ? { sample: true } : {}),
    ...(n.provider === "telnyx" && !n.shared ? { real: true } : {}),
    ...(n.answeredBy === undefined ? {} : { answeredBy: n.answeredBy ? String(n.answeredBy) : null }),
  };
}

export function fieldOut(f: Row<"FieldDef">): FieldDef {
  return { key: f.key, label: f.label, type: f.type as FieldDef["type"], ...(f.choices?.length ? { choices: f.choices } : {}), ...(f.source ? { source: f.source } : {}) };
}

export function sourceOut(x: Row<"Source">): DataSource {
  return { id: String(x._id), kind: x.kind as DataSource["kind"], integrationId: x.integrationId ?? undefined, name: x.name ?? "", object: x.object ?? undefined, list: x.list ?? "", fieldKeys: x.fieldKeys ?? [], rows: x.rows, syncEvery: (x.syncEvery ?? undefined) as DataSource["syncEvery"], lastSyncAt: iso(x.lastSyncAt), status: x.status as DataSource["status"], skipped: x.skipped ?? 0, error: x.lastError ?? undefined };
}

export function integrationOut(i: Row<"Integration">): Integration {
  // Only a tool that really connects, with its key stored, is connected (old name-only records aren't).
  return { id: i.providerId, connected: i.connected && isAvailable(i.providerId) && Boolean(i.hasKey), account: i.account ?? undefined, connectedAt: iso(i.createdAt), eventType: (i.eventType as Integration["eventType"]) ?? null, ...(i.booking ? { booking: i.booking as Integration["booking"] } : {}) };
}

/**
 * A call's recording for the screens: where it plays and how long it runs. Line times are seconds from
 * pickup; the recording starts before the phone rings, so `offsetSec` (ring time) moves each line onto it.
 */
function recordingOf(c: Row<"Call">): { recording: Call["recording"]; offset: number } {
  const r = c.recording as { url?: string; durationSec?: number; offsetSec?: number } | null | undefined;
  if (!r) return { recording: undefined, offset: 0 };
  const offset = typeof r.offsetSec === "number" && Number.isFinite(r.offsetSec) ? r.offsetSec : 0;
  return { recording: { ...(r.url ? { url: r.url } : {}), durationSec: r.durationSec ?? offset + (c.durationSec ?? 0) }, offset };
}

/**
 * Lines in the order they started. They're stored as they're reported, when they FINISH, but stamped
 * with when they started (since 2026-12-01), so a caller speaking over a long agent line came before
 * it (owner's Hindi test call: 20.8 s shown above 10.7 s). A line with no time keeps its place after
 * the line before it. Stable, so lines that started together keep their order.
 */
export function inTimeOrder<T extends { at?: number }>(lines: T[]): T[] {
  let last = 0;
  return lines
    .map((l, i) => ({ l, i, at: typeof l.at === "number" ? (last = l.at) : last }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map((x) => x.l);
}

export function callOut(c: Row<"Call">): Call {
  const { recording, offset } = recordingOf(c);
  const transcript = (c.transcript ?? []) as Call["transcript"];
  return {
    id: String(c._id),
    contactId: s(c.contactId) ?? "",
    flowId: String(c.agentId),
    direction: c.direction as Call["direction"],
    // Only the other side: on a call we place, `fromNumber` is our own line.
    theirNumber: s(c.direction === "inbound" ? c.fromNumber : c.toNumber) || undefined,
    ...(c.fromRaw ? { theirNumberRaw: c.fromRaw } : {}),
    startedAt: iso(c.startedAt),
    durationSec: c.durationSec,
    outcome: c.outcome,
    summary: c.summary,
    saved: (c.saved ?? {}) as Record<string, string>,
    transcript: inTimeOrder(offset ? transcript.map((l) => (typeof l.at === "number" ? { ...l, at: Math.max(0, Math.round((l.at + offset) * 10) / 10) } : l)) : transcript),
    recording,
    endReason: (c.endReason ?? undefined) as Call["endReason"],
    actions: c.actions ?? [],
    mood: c.mood ?? undefined,
    feedback: (c.feedback ?? null) as Call["feedback"],
    checkResults: (c.checkResults ?? undefined) as Call["checkResults"],
    live: c.live || undefined,
    lead: (c.lead ?? undefined) as Call["lead"],
    engagement: (c.engagement ?? undefined) as Call["engagement"],
    transferTo: (c.transferTo ?? undefined) as Call["transferTo"],
    test: c.test || undefined,
    agentVersion: c.agentVersionN ?? undefined,
    campaignId: c.campaignId ? String(c.campaignId) : undefined,
    attempt: c.attempt ?? undefined,
    path: c.path?.length ? c.path : undefined,
    missing: c.missing?.length ? c.missing : undefined,
    callBackAt: c.callBackAt ? iso(c.callBackAt) : undefined,
  };
}
