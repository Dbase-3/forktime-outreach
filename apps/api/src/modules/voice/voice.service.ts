// Calls with a real voice. The API files the call, opens a LiveKit room and
// sends the agent in; the agent fetches what it needs (signed) and reports
// back as the call goes: lines, saved answers, the path, actions, the end.

import { randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { businessOf } from "@outreach/core/variables";
import { choiceLists, dataSchema, structuredResult } from "@outreach/core/agent-data";
import { INLINE_KNOWLEDGE_CHARS, NO_BOOKING_FOUND, callOutcomes, type CallHistory, type CallSetup } from "@outreach/core/call-instructions";
import { AFTER_CALL_LABELS, integrationName, needsConnection } from "@outreach/core/connections";
import { CRMS, addDays, bookedWords, bookingCalendarOf, dateIn, describeSlots, whenLabel } from "@outreach/core/calendar";
import { lineOf, riskyDestination } from "@outreach/core/phone-risk";
import { bytesPerChar, callCost, type CallUsage } from "@outreach/core/call-cost";
import { callNote, personOf } from "@outreach/core/crm";
import type { AgentDraft } from "@outreach/core/schemas";
import { fill, fillKnown } from "@outreach/core/variables";
import { Types } from "mongoose";
import { z } from "zod";
import { addToDoNotCall } from "../../common/opt-out";
import { KnowledgeIndex } from "../../common/knowledge-index";
import { LiveEvents } from "../../common/live-events";
import { ApiError, conflict, notFound, unprocessable } from "../../common/errors";
import { RING_BACK_DAYS } from "@outreach/core/numbers";
import { countryOfZone, dncSet, toE164, unreadDigits } from "@outreach/core/phone";
import { SKIP_UNKNOWN_ZONE, callBackLabel, callBackTime, contactZone } from "@outreach/core/dialing";
import { readsSpeechTags, withoutSpeechTags } from "@outreach/core/speech-tags";
import { withSaidAs } from "@outreach/core/said-as";
import { withoutEmailAsks } from "@outreach/core/agent-data";
import { voiceById } from "@outreach/core/voices";
import { TRANSFER_RING_SEC, dtmfOf, nextOpenWords, transferOpen } from "@outreach/core/transfer";
import { ENV, type Env } from "../../config/env";
import { SharedLine } from "../numbers/shared-line.service";
import { WorkspaceData } from "../../common/workspace-data";
import { parse } from "../../common/zod";
import type { M, Row } from "../../db/models";
import { contactOut } from "../contacts/contacts.service";
import { ConnectionsService } from "../integrations/connections.service";
import { ProviderError } from "../integrations/providers";
import { CalendarSetupError } from "../integrations/calcom";
import { LiveKitService } from "./livekit.service";
import { SonioxAlert } from "./soniox-alert";
import { BillingService } from "../billing/billing.service";

/** What the agent gets for a call: everything to run it, nothing else of the workspace. */
export interface RuntimeConfig extends CallSetup {
  callId: string;
  agentId: string;
  /** Who calls them back when they ask: a campaign books the call itself; otherwise the team is told (an email). */
  callBackBy: "campaign" | "team";
  /** The time zone the call's dates are in (`today`, the day list): the agent's, else the workspace's. */
  zone: string;
  greeting: string;
  outcomes: string[];
  voice: { voiceId: string; speed: number; language: string; name: string };
  choices: Record<string, string[]>; // per field key, when its answer is one of a list
  connected: string[]; // integrations the workspace has connected: a step needing another is skipped
  /** The calendar this call books into (connected, with an event type picked), or null. */
  calendar: { provider: string; name: string; eventType: string } | null;
  /** Connected CRMs a workflow step can save the caller to (GoHighLevel, Twenty). */
  crms: string[];
  maxCallMinutes: number;
  /**
   * A phone call we placed: what to do when a recording answers. A campaign leaves its message on
   * the last try only (earlier tries hang up and are tried again); a test call hangs up. Null: not a phone call.
   */
  voicemail: { action: "hang_up" | "leave_message"; text: string } | null;
}

const Line = z.object({ who: z.enum(["agent", "caller", "action"]), text: z.string().min(1).max(4000), at: z.number().min(0).max(36000).optional() });
const count = z.number().min(0).max(1e9);
const Usage = z.object({
  llm: z.object({ model: z.string().max(80), input: count, cachedInput: count, cacheWrite: count.optional(), output: count, requests: count }).optional(),
  tts: z.object({ provider: z.string().max(40), chars: count }).optional(),
  sttSeconds: count.optional(),
});
const Event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("answered"), atMs: z.number().optional() }),
  z.object({ type: z.literal("line"), line: Line }),
  z.object({ type: z.literal("saved"), field: z.string().max(64), value: z.string().max(500) }),
  z.object({ type: z.literal("step"), path: z.array(z.string().max(64)).max(500) }),
  z.object({ type: z.literal("action"), action: z.string().max(40) }),
  /** Soniox stopped on this call and ElevenLabs is hearing it: Soniox's status and words. Emails the team. */
  z.object({ type: z.literal("backup_hearing"), status: z.number().int().optional(), why: z.string().max(300).default("") }),
  z.object({
    type: z.literal("ended"),
    outcome: z.string().max(64),
    summary: z.string().max(2000).default(""),
    endReason: z.enum(["caller_hung_up", "agent_ended", "transferred", "no_answer", "voicemail", "busy", "failed"]),
    durationSec: z.number().min(0).max(36000),
    /** They asked not to be called again: their number goes on the do-not-call list. */
    doNotCall: z.boolean().optional(),
    /** A voicemail answered and the agent left a message. */
    messageLeft: z.boolean().optional(),
    /** They asked to be called back: after a length of time, or at a day and time (theirs). */
    callBack: z.object({ inMinutes: z.number().positive().max(60 * 24 * 60).optional(), at: z.string().max(40).optional() }).optional(),
    /** What the call used (apps/platform-agent/src/usage.js): priced into `Call.cost`, team-only. */
    usage: Usage.optional(),
    /** The frustration watch's summary (core frustration.ts), team-only. */
    frustration: z.object({ reads: z.number().int().min(0).max(1000), peak: z.number().min(0).max(1), mean: z.number().min(0).max(1), turns: z.number().int().min(0).max(1000), armed: z.boolean(), vetoes: z.number().int().min(0).max(100), acted: z.enum(["transfer", "call_back"]).nullable() }).optional(),
  }),
]);
export const EventsBody = z.object({ events: z.array(Event).min(1).max(200) });

const roomOf = (callId: string) => `pf-${callId}`;
/**
 * The clock a call talks in ("today", the coming days, free times, the booked time): on a call we placed, the
 * person's own (`personZone`); on a call to us, the workspace's (a business taking calls talks in its own hours).
 * Agents have no time zone of their own since 2026-12-18 (owner: "agent is stateless").
 */
export function meetingZone(
  call: { direction?: string | null; toNumber?: string | null; fromNumber?: string | null },
  settings: { timezone: string },
  contactTimezone?: string | null,
  unknown?: string | null,
): string {
  const own = validZone(settings.timezone) || "UTC";
  if (call.direction !== "outbound") return own;
  return personZone(call, settings, contactTimezone, unknown);
}

/**
 * The other side's clock (owner 2026-12-18: agents have no time zone of their own; the campaign decides): core
 * contactZone (their number, else a time zone set on them), else the campaign's "If we can't tell where they are"
 * zone, else the workspace's.
 */
export function personZone(
  call: { direction?: string | null; toNumber?: string | null; fromNumber?: string | null },
  settings: { timezone: string },
  contactTimezone?: string | null,
  unknown?: string | null,
): string {
  const fallback = (unknown && unknown !== SKIP_UNKNOWN_ZONE && validZone(unknown)) || validZone(settings.timezone) || "UTC";
  return contactZone({ timezone: contactTimezone, phoneE164: theirNumber(call) }, fallback).zone ?? fallback;
}

/** A test call this old whose room is gone was left live by a call agent that stopped. */
const DEAD_AFTER_MS = 45_000;
/** After End is pressed, how long the agent has to file the call before the API does. */
const HANG_UP_GRACE_MS = 20_000;
/** No number and no email for them (a hidden number): the calendar can't book, and calls never ask for an email (owner 2026-12-16). */
/**
 * A booking no time would get through (the calendar's setup, a required email): the booking step ends as not booked
 * (`final`), so the workflow takes its not-booked path. Owner's test call 2026-12-18: the step stayed open, the agent
 * told the caller "the system needs an email", turned down the email they offered, then said "You're all set".
 */
const CANT_BOOK = "Nothing is booked, and it can't be booked on this call (not because of this time): don't call book_time again or offer other times. Never say it's booked or that they're all set. Don't explain why, and don't mention the calendar, the system or an email: the team will confirm the time with them.";
const NO_CONTACT = "This call has no number or email for them, so the calendar can't book it. Don't offer times or ask for their email: say the team will confirm a time with them.";

/** The other side's number on a phone call: the number dialled when we call out, the caller's when they call in. */
export const theirNumber = (call: { direction?: string | null; fromNumber?: string | null; toNumber?: string | null }) => (call.direction === "outbound" ? call.toNumber : call.fromNumber) ?? null;

/** Told when a call has been filed as ended (the campaign runner moves the person on). */
export type EndedListener = (callId: Types.ObjectId) => Promise<void>;

@Injectable()
export class VoiceService {
  private readonly log = new Logger("Voice");
  private readonly ended: EndedListener[] = [];

  constructor(
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("AgentVersion") private readonly versions: M<"AgentVersion">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Knowledge") private readonly knowledge: M<"Knowledge">,
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("Enrollment") private readonly enrollments: M<"Enrollment">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("OptOut") private readonly optOuts: M<"OptOut">,
    private readonly data: WorkspaceData,
    private readonly index: KnowledgeIndex,
    private readonly livekit: LiveKitService,
    private readonly connections: ConnectionsService,
    private readonly line: SharedLine,
    private readonly live: LiveEvents,
    private readonly billing: BillingService,
    private readonly sonioxAlert: SonioxAlert,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * The owner has the agent's draft ring a real phone from the Minti line (owner 2026-11-28: outbound
   * only, a demo line). A test call like the browser one (draft, `test`), but over the phone; the
   * owner can listen in from the browser. One at a time per workspace; PHONE_CALLS_MAX across Minti.
   */
  async startPhone(ws: Types.ObjectId, agentId: Types.ObjectId, user: { id: Types.ObjectId; email: string }, o: { to: string; contactId: string | null }) {
    this.livekit.ready();
    if (!this.line.ready) throw new ApiError(503, "phone_off", "Phone calls aren't set up on this server yet.");
    await this.billing.assertCanCall(ws); // a subscription with minutes left
    const agent = await this.agents.findOne({ _id: agentId, workspaceId: ws, deletedAt: null }).lean();
    if (!agent) throw notFound("That agent");
    const from = agent.numberId ? await this.numbers.findOne({ _id: agent.numberId, workspaceId: ws, status: "active" }).lean() : null;
    if (!from?.shared && from?.provider !== "telnyx") throw unprocessable("Give this agent a real number first: Overview → Phone number (get one on Numbers).");
    const settings = await this.data.settings(ws);
    const to = toE164(o.to, countryOfZone(settings.timezone));
    if (!to) throw unprocessable("That isn't a phone number we can call. Include the country code, like +1 or +61.");
    if (to === from.e164) throw unprocessable("That's the agent's own number.");
    const risky = riskyDestination(to);
    if (risky) throw unprocessable(risky);
    if (dncSet(settings.doNotCall ?? [], countryOfZone(settings.timezone)).has(to)) throw unprocessable("That number is on your do-not-call list.");
    await this.closeDeadTestCalls(ws);
    const recent = { live: true, toNumber: { $exists: true }, startedAt: { $gte: new Date(Date.now() - 15 * 60_000) } };
    // One test phone call per workspace (a running campaign's calls don't block it); the line's limit counts every call.
    if (await this.calls.exists({ ...recent, workspaceId: ws, test: true })) throw conflict("A phone call is going already. End it first.");
    if ((await this.calls.countDocuments(recent)) >= this.env.PHONE_CALLS_MAX) throw conflict("Minti is placing a lot of calls right now. Try again in a minute.");
    // The contact picked in Preview, else whoever in Contacts has this number (their details fill the variables).
    const contact =
      (o.contactId && Types.ObjectId.isValid(o.contactId) ? await this.contacts.findOne({ _id: new Types.ObjectId(o.contactId), workspaceId: ws, deletedAt: null }, { _id: 1 }).lean() : null) ??
      (await this.contacts.findOne({ workspaceId: ws, phoneE164: to, deletedAt: null }, { _id: 1 }).lean());
    const draft = agent.draft as AgentDraft;
    const call = await this.calls.create({ workspaceId: ws, agentId, contactId: contact?._id ?? null, direction: "outbound", fromNumber: from.e164, toNumber: to, startedAt: new Date(), live: true, test: true, config: draft });
    const callId = String(call._id);
    try {
      await this.livekit.startRoom(roomOf(callId), callId, { phone: true });
      await this.record(callId);
      await this.livekit.dial(roomOf(callId), { to, from: from.e164, trunk: this.env.MINTI_OUTBOUND_TRUNK!, name: draft.name });
      const pass = await this.livekit.listenerPass(roomOf(callId), `listen-${String(user.id)}`, user.email);
      this.log.log(`call ${callId}: ringing ${to.slice(0, -4)}•••• from ${from.shared ? "the Minti line" : "its own number"}`);
      return { callId, room: roomOf(callId), to, ...pass };
    } catch (err) {
      await this.calls.updateOne({ _id: call._id }, { $set: { live: false, endReason: "failed", outcome: "failed" } });
      await this.livekit.closeRoom(roomOf(callId)).catch(() => undefined);
      this.log.warn(`call ${callId}: couldn't place the phone call: ${err instanceof Error ? err.message : err}`);
      throw new ApiError(502, "phone_failed", "The phone call couldn't be placed. Try again in a minute.");
    }
  }

  /**
   * A call TO a bought number (owner 2026-12-02): LiveKit's "lisna" dispatch rule put it in its own room
   * and sent the agent, which asks here which call it is. It's filed for the agent that answers the number
   * (`whoAnswers`), running its published version, and recorded. `refuse` (the agent hangs up) when the number isn't
   * ours, no live agent answers it, or the workspace can't take calls (no subscription, minutes used up).
   */
  async startInbound(o: { to: string; from: string; room: string }): Promise<{ callId: string } | { refuse: string }> {
    // LiveKit may send the number we own without its "+" (like the caller's, below): read it as international
    // first, so an Australian or UK number isn't misread with a US default (review 2026-12-02).
    const toDigits = o.to.replace(/[^\d+]/g, "");
    const to = (toDigits && !toDigits.startsWith("+") ? toE164(`+${toDigits}`, "US") : null) ?? toE164(o.to, "US");
    // Every workspace that has the Minti line has its own copy: only the one named to answer it takes its calls.
    const line = to && to === this.env.MINTI_LINE ? this.env.MINTI_LINE_ANSWERED_BY : undefined;
    const holder = line ? { shared: true, workspaceId: new Types.ObjectId(line) } : { shared: { $ne: true } };
    const num = to ? await this.numbers.findOne({ e164: to, provider: "telnyx", status: "active", ...holder }).lean() : null;
    if (!num) return { refuse: "unknown_number" };
    const ws = num.workspaceId as Types.ObjectId;
    const settings = await this.data.settings(ws);
    // The caller's number comes without its "+" and, from the same country, without its country code too: read it as a
    // number of the called line's country first, then as international (2026-12-25: "2042592432" on the Canadian line
    // of an Australian workspace was taken for a hidden number, so nothing could be booked).
    const digits = o.from.replace(/[^\d+]/g, "");
    const from = (digits && !digits.startsWith("+") ? toE164(digits, num.country as Parameters<typeof toE164>[1]) ?? toE164(`+${digits}`, "US") : null) ?? toE164(o.from, countryOfZone(settings.timezone)); // null: hidden, or not a number we can read
    const fromRaw = from ? null : unreadDigits(o.from);
    const agent = await this.whoAnswers(num, from);
    if (!agent) {
      this.log.warn(`call to ${num.e164}: no live agent answers this number; hung up`);
      return { refuse: "no_agent" };
    }
    const blocked = await this.billing.callBlock(ws);
    if (blocked) {
      this.log.warn(`call to ${num.e164}: ${blocked}`);
      return { refuse: "billing" };
    }
    const contact = from ? await this.contacts.findOne({ workspaceId: ws, phoneE164: from, deletedAt: null }, { _id: 1 }).lean() : null;
    const now = new Date();
    const call = await this.calls.create({ workspaceId: ws, agentId: agent._id, agentVersionId: agent.publishedVersionId, ...(agent.publishedN ? { agentVersionN: agent.publishedN } : {}), contactId: contact?._id ?? null, direction: "inbound", ...(from ? { fromNumber: from } : {}), ...(fromRaw ? { fromRaw } : {}), toNumber: num.e164, room: o.room, startedAt: now, answeredAt: now, live: true, test: false });
    const callId = String(call._id);
    await this.record(callId, o.room);
    this.live.emit(ws, { type: "call", id: callId });
    this.log.log(`call ${callId}: ${from ? `${from.slice(0, -4)}••••` : fromRaw ? `a number we couldn't read (${fromRaw.length} digits)` : "a hidden number"} called ${num.e164}`);
    return { callId };
  }

  /**
   * The live agent a call to this number goes to (owner 2027-01-02: agents share a number). Nobody, if the owner picked
   * nobody. Someone one of its agents called in the last RING_BACK_DAYS gets that agent: they're ringing back about that
   * call. Anyone else gets the one picked to answer it.
   */
  private async whoAnswers(num: Row<"PhoneNumber">, from: string | null) {
    if (num.answeredBy === null) return null;
    const on = (await this.agents.find({ workspaceId: num.workspaceId, numberId: num._id, deletedAt: null }).sort({ createdAt: 1 }).lean()) as Row<"Agent">[];
    const live = (a: Row<"Agent"> | undefined) => (a?.status === "live" && a.publishedVersionId ? a : null);
    if (from && on.length > 1) {
      const last = await this.calls
        .findOne({ workspaceId: num.workspaceId, toNumber: from, fromNumber: num.e164, direction: "outbound", test: { $ne: true }, startedAt: { $gte: new Date(Date.now() - RING_BACK_DAYS * 86_400_000) } }, { agentId: 1 })
        .sort({ startedAt: -1 })
        .lean();
      const rang = last && live(on.find((a) => String(a._id) === String(last.agentId)));
      if (rang) return rang;
    }
    return live(num.answeredBy ? on.find((a) => String(a._id) === String(num.answeredBy)) : on[0]);
  }

  /** Run `fn` after every call is filed as ended (awaited, so a test sees its effect at once; errors are logged, never thrown at the agent). */
  onEnded(fn: EndedListener): void {
    this.ended.push(fn);
  }

  /** Tell the listeners a call has ended (the agent's report, a failed dial, or a call that never reported). */
  async notifyEnded(callId: Types.ObjectId): Promise<void> {
    for (const fn of this.ended) await fn(callId).catch((err) => this.log.warn(`after call ${String(callId)}: ${err instanceof Error ? err.message : err}`));
  }

  /** Ring a campaign call's phone (its call record exists): the room with the agent, then the phone. Throws if it can't be placed. */
  async ring(o: { callId: string; to: string; from: string; name: string }): Promise<void> {
    this.livekit.ready();
    if (!this.line.ready) throw new Error("the Minti line isn't set up on this server");
    await this.livekit.startRoom(roomOf(o.callId), o.callId, { phone: true });
    await this.record(o.callId);
    try {
      await this.livekit.dial(roomOf(o.callId), { to: o.to, from: o.from, trunk: this.env.MINTI_OUTBOUND_TRUNK!, name: o.name });
    } catch (err) {
      await this.livekit.closeRoom(roomOf(o.callId)).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Record the call (owner 2026-12-01: "why can't I hear the recording?"; every welcome says it's recorded).
   * Started with the room, before the phone rings, so the welcome is never cut off; the file's name has a
   * random part, so its public address can't be guessed. Never stops a call: a failure is logged.
   */
  private async record(callId: string, room = roomOf(callId)): Promise<void> {
    try {
      const rec = await this.livekit.startRecording(room, `minti/${callId}-${randomBytes(12).toString("hex")}.mp3`);
      if (rec) await this.calls.updateOne({ _id: new Types.ObjectId(callId) }, { $set: { recording: { url: rec.url, egressId: rec.egressId, durationSec: 0 } } });
    } catch (err) {
      this.log.warn(`call ${callId}: recording didn't start: ${err instanceof Error ? err.message : err}`);
    }
  }

  /**
   * The call is over: stop its recording and line it up with the transcript (line times count from the
   * pickup; the recording began earlier, while it rang). A call nobody answered keeps no recording.
   */
  private async finishRecording(callId: Types.ObjectId, answered: boolean, durationSec: number): Promise<void> {
    const call = await this.calls.findById(callId, { recording: 1, answeredAt: 1 }).lean();
    const rec = call?.recording as { url?: string; egressId?: string } | null | undefined;
    if (!rec?.egressId) return;
    await this.livekit.stopRecording(rec.egressId);
    if (!answered) {
      await this.calls.updateOne({ _id: callId }, { $unset: { recording: 1 } });
      return;
    }
    const times = await this.livekit.recordingTimes(rec.egressId).catch(() => null);
    // Seconds from the recording's first sample to the pickup: positive on a phone call (it rang first),
    // a little negative on a browser test call (the recording begins just after the agent joins).
    const offsetSec = times && call?.answeredAt ? Math.round((call.answeredAt.getTime() - times.startedMs) / 100) / 10 : 0;
    await this.calls.updateOne({ _id: callId }, { $set: { "recording.offsetSec": offsetSec, "recording.durationSec": times?.durationSec ?? Math.max(0, Math.round(offsetSec + durationSec)) } });
    this.live.emit(call!.workspaceId as Types.ObjectId, { type: "call", id: String(callId) });
  }

  /** Hang a call's phone up (the room closes). */
  async closeCallRoom(callId: string): Promise<void> {
    const call = Types.ObjectId.isValid(callId) ? await this.calls.findById(callId, { room: 1 }).lean() : null;
    await this.livekit.closeRoom(call?.room || roomOf(callId)).catch(() => undefined);
  }

  /** The owner talks to the agent's current draft from the browser. */
  async startTest(ws: Types.ObjectId, agentId: Types.ObjectId, user: { id: Types.ObjectId; email: string }, contactId: string | null) {
    this.livekit.ready();
    // Browser calls use no plan minutes but cost us (voice, AI): free on the free plan up to its allowance
    // (owner 2026-12-03), and a free call can't run past what's left of it.
    await this.billing.assertFree(ws, "test_call");
    const left = await this.billing.testSecondsLeft(ws);
    const agent = await this.agents.findOne({ _id: agentId, workspaceId: ws, deletedAt: null }).lean();
    if (!agent) throw notFound("That agent");
    await this.closeDeadTestCalls(ws);
    const busy = await this.calls.countDocuments({ workspaceId: ws, test: true, live: true, startedAt: { $gte: new Date(Date.now() - 15 * 60_000) } });
    if (busy >= (left === null ? 3 : 1)) throw conflict(left === null ? "Three test calls are going already. End one first." : "A test call is going already. End it first.");
    const contact = contactId && Types.ObjectId.isValid(contactId) ? await this.contacts.findOne({ _id: new Types.ObjectId(contactId), workspaceId: ws, deletedAt: null }, { _id: 1 }).lean() : null;
    const draft = agent.draft as AgentDraft;
    const call = await this.calls.create({
      workspaceId: ws,
      agentId,
      contactId: contact?._id ?? null,
      direction: draft.direction === "inbound" ? "inbound" : "outbound",
      startedAt: new Date(),
      live: true,
      test: true,
      testerEmail: user.email,
      config: draft,
      ...(left !== null ? { maxMinutes: Math.max(1, Math.min(10, Math.ceil(left / 60))) } : {}),
    });
    const callId = String(call._id);
    try {
      await this.livekit.startRoom(roomOf(callId), callId);
      await this.record(callId);
      const pass = await this.livekit.browserPass(roomOf(callId), `owner-${String(user.id)}`, user.email);
      return { callId, room: roomOf(callId), ...pass };
    } catch (err) {
      await this.calls.updateOne({ _id: call._id }, { $set: { live: false, endReason: "failed", outcome: "failed" } });
      throw err;
    }
  }

  async hangUp(ws: Types.ObjectId, callId: Types.ObjectId) {
    const c = await this.calls.findOne({ _id: callId, workspaceId: ws }, { _id: 1, test: 1 }).lean();
    if (!c) throw notFound("That call");
    await this.livekit.closeRoom(roomOf(String(callId)));
    // The agent files the call when its room closes. If it can't (it stopped), the call is closed here, so a
    // stuck "live" call never blocks the next one (owner 2026-12-04, after two crashed test calls).
    if (c.test) setTimeout(() => void this.closeDead(callId, "Ended, and the call agent didn't file it").catch(() => undefined), HANG_UP_GRACE_MS);
    return { ok: true };
  }

  /**
   * Test calls marked live whose room is gone: the call agent stopped without filing them (a crash). They'd hold
   * "a test call is going already" for 15 minutes; checked before a new test or phone call starts, and closed.
   */
  async closeDeadTestCalls(ws: Types.ObjectId): Promise<number> {
    const stale = await this.calls.find({ workspaceId: ws, test: true, live: true, startedAt: { $lte: new Date(Date.now() - DEAD_AFTER_MS) } }, { _id: 1 }).limit(10).lean();
    if (!stale.length) return 0;
    const alive = await this.livekit.roomsAlive(stale.map((c) => roomOf(String(c._id))));
    if (!alive) return 0; // LiveKit can't say: leave them
    let closed = 0;
    for (const c of stale) if (!alive.has(roomOf(String(c._id))) && (await this.closeDead(c._id, "The call agent stopped without ending the call"))) closed++;
    return closed;
  }

  /** Files a still-live call as failed, through the same path the agent's "ended" takes. False if it had ended. */
  private async closeDead(callId: Types.ObjectId, why: string): Promise<boolean> {
    if (!(await this.calls.exists({ _id: callId, live: true }))) return false;
    this.log.warn(`call ${String(callId)}: ${why}; closed`);
    try {
      await this.applyEvents(callId, { events: [{ type: "line", line: { who: "action", text: why } }, { type: "ended", outcome: "other", summary: `${why}, so it was closed.`, endReason: "failed", durationSec: 0 }] });
      return true;
    } catch {
      return false; // it ended meanwhile
    }
  }

  /** Everything the agent needs for one call (it asks once, at the start). */
  async runtimeConfig(callId: Types.ObjectId): Promise<RuntimeConfig> {
    const call = await this.calls.findById(callId).lean();
    if (!call || !call.live) throw notFound("That call");
    const ws = call.workspaceId;
    let draft = call.config as AgentDraft | undefined;
    if (!draft && call.agentVersionId) draft = (await this.versions.findById(call.agentVersionId).lean())?.config as AgentDraft | undefined;
    if (!draft) throw notFound("That agent");
    // "Said as": each line's spoken version where it's current (@outreach/core/said-as); before cues are stripped, which would change the lines.
    draft = withoutEmailAsks(withSaidAs(draft)); // and never an email question (owner 2026-12-16)
    // Delivery cues ([warm], <emphasis>…</emphasis>) are for Fish Audio's S3 Pro only: any other voice gets the lines without them.
    if (!readsSpeechTags(voiceById(draft.agent.voiceId).provider)) draft = withoutSpeechTags(draft);
    const settings = await this.data.settings(ws);
    const business = businessOf(draft, settings.businessName) || "the business";
    const contact = call.contactId ? await this.contacts.findOne({ _id: call.contactId, workspaceId: ws }).lean() : null;
    const person = contact ? contactOut(contact) : null;
    // "Today", the list of coming days and booking times: in the person's own zone on calls we place (owner
    // 2026-12-04: Walletly owners in Toronto and Copenhagen were offered Sydney times), the agent's on calls to us.
    const unknown = await this.unknownZoneOf(call);
    const zone = meetingZone(call, settings, contact?.timezone, unknown);
    // The agent's own "time zone" is the workspace's (owner 2026-12-18): the agent and core read flow.timezone where
    // the call has no zone, so it's set here for every call, whatever an older draft holds.
    draft = { ...draft, timezone: validZone(settings.timezone) || "UTC" };
    // A caller to our number is matched by caller ID only, which can be faked: their stored email, fields and
    // earlier answers aren't handed to the model, so it can't read someone else's details out (review 2026-12-02).
    // Their name stays (the welcome may use it). Calls we placed reached the number we chose: those keep it all.
    const unverified = call.direction === "inbound" && !call.test;
    const values: Record<string, string> = {
      ...(unverified ? {} : (person?.fields ?? {})),
      // The business facts it says ({abn}, {callback_number}…): the owner's, never the caller's (owner 2026-12-03).
      ...Object.fromEntries((draft.facts ?? []).filter((f) => f.value.trim()).map((f) => [f.key, f.value.trim()])),
      agent: draft.agent.name,
      business,
      today: todayIn(zone),
      first_name: person?.name.split(" ")[0] ?? "",
      name: person?.name ?? "",
      email: unverified ? "" : (person?.email ?? ""), // so an email question checks the one on file instead of asking cold
      phone: theirNumber(call) || person?.phone || "", // the number this call is really on comes first
    };

    const docs = await this.knowledge
      .find({ workspaceId: ws, deletedAt: null, status: "ready", $or: [{ availableToAll: true }, { _id: { $in: draft.knowledgeIds.filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x)) } }] }, { name: 1, content: 1 })
      .lean();
    const total = docs.reduce((n, d) => n + (d.content?.length ?? 0), 0);
    // Knowledge can use the agent's business facts ("we send a {voucher_type}"): filled here, other braces left alone.
    const factValues = factsOf(draft);
    const inline = total <= INLINE_KNOWLEDGE_CHARS ? docs.filter((d) => d.content).map((d) => ({ name: d.name, text: fillKnown(d.content, factValues) })) : [];

    const schema = dataSchema(draft);
    const choices = choiceLists(draft); // who it's talking to included: a name is read to one of the people

    const connected = await this.data.connected(ws);
    const provider = bookingCalendarOf(draft, connected);
    const cal = provider ? await this.connections.calendar(ws, provider) : null;

    return {
      callId: String(call._id),
      agentId: String(call.agentId),
      callBackBy: call.campaignId ? "campaign" : "team",
      zone,
      flow: draft,
      business,
      direction: call.direction as "inbound" | "outbound",
      values,
      schema,
      choices,
      knowledge: { inline, searchable: inline.length === 0 && docs.length > 0 },
      test: Boolean(call.test),
      greeting: fill(draft.greeting, values),
      outcomes: callOutcomes(draft),
      voice: { ...draft.agent, voiceId: draft.agent.voiceId },
      connected,
      calendar: provider && cal ? { provider, name: integrationName(provider), eventType: cal.eventType.name } : null,
      crms: CRMS.filter((c) => connected.includes(c)),
      maxCallMinutes: call.maxMinutes ?? (call.test ? 10 : 15),
      voicemail: call.direction === "outbound" && call.toNumber ? await this.voicemailFor(call, values) : null,
      history: call.contactId && !unverified ? await this.historyOf(call, draft, values, zone) : null,
      theirZone: personZone(call, settings, contact?.timezone, unknown),
    };
  }

  /** A campaign call's "If we can't tell where they are" zone (unset = the workspace's), or null. */
  private async unknownZoneOf(call: { campaignId?: Types.ObjectId | null }): Promise<string | null> {
    if (!call.campaignId) return null;
    const c = await this.campaigns.findById(call.campaignId, { "config.unknownZone": 1 }).lean();
    return ((c?.config as { unknownZone?: string } | undefined)?.unknownZone) || null;
  }

  /**
   * What the agent knows from its own earlier calls with this person (owner 2026-11-26): which call this is,
   * what happened on the answered ones (newest first), answers they gave that aren't already among
   * the contact's fields, and why this call is being made (a campaign link's purpose). A real call
   * leaves test calls out; a test call sees everything. On a campaign's call, what was said on another
   * campaign's is about something else: its summary stays, its answers aren't carried over (owner's
   * supplier call 2027-01-02: order 1001's ship date was put to them as order 2001's). Another agent's
   * calls are left out altogether (owner 2027-01-02: agents in one workspace can speak for different companies),
   * except in the same campaign, where a follow-up handed to a second agent carries on from the first's.
   */
  private async historyOf(call: { _id: Types.ObjectId; workspaceId: Types.ObjectId; agentId: Types.ObjectId; contactId?: Types.ObjectId | null; startedAt: Date; test?: boolean | null; enrollmentId?: Types.ObjectId | null; campaignId?: Types.ObjectId | null }, draft: AgentDraft, values: Record<string, string>, tz: string): Promise<CallHistory> {
    const filter = { workspaceId: call.workspaceId, contactId: call.contactId, ...(call.campaignId ? { $or: [{ agentId: call.agentId }, { campaignId: call.campaignId }] } : { agentId: call.agentId }), _id: { $ne: call._id }, live: false, startedAt: { $lt: call.startedAt }, endReason: { $nin: ["no_answer", "busy", "failed", "voicemail"] }, ...(call.test ? {} : { test: { $ne: true } }) };
    const [earlier, answered, enrollment] = await Promise.all([
      this.calls.find(filter, { startedAt: 1, outcome: 1, summary: 1, saved: 1, campaignId: 1 }).sort({ startedAt: -1 }).limit(20).lean(),
      this.calls.countDocuments(filter),
      call.enrollmentId ? this.enrollments.findById(call.enrollmentId, { purpose: 1, referral: 1 }).lean() : null,
    ]);
    const labels = new Map(dataSchema(draft).map((f) => [f.key, f.label || f.key.replace(/_/g, " ")]));
    const other = (c: { campaignId?: Types.ObjectId | null }) => Boolean(call.campaignId && c.campaignId && !call.campaignId.equals(c.campaignId));
    const known = new Map<string, string>();
    for (const c of [...earlier].reverse().filter((x) => !other(x))) for (const [k, v] of Object.entries((c.saved ?? {}) as Record<string, string>)) if (v && !values[k]) known.set(k, String(v).slice(0, 200));
    const day = new Intl.DateTimeFormat("en-AU", { timeZone: tz, weekday: "short", day: "numeric", month: "short" });
    return {
      callNumber: answered + 1,
      lastCall: earlier[0] ? agoWords(earlier[0].startedAt, call.startedAt) : null,
      calls: earlier.slice(0, 5).map((c) => ({ when: day.format(c.startedAt).replace(",", ""), outcome: c.outcome ?? "", summary: (c.summary ?? "").slice(0, 400), ...(other(c) ? { other: true } : {}) })),
      known: [...known].slice(0, 20).map(([k, v]) => ({ key: k, label: labels.get(k) ?? k.replace(/_/g, " "), value: v })),
      purpose: enrollment?.purpose ?? "",
      ...(enrollment?.referral ? { referral: enrollment.referral } : {}),
    };
  }

  /**
   * What a phone call we placed does at a voicemail (owner 2026-12-01: "we don't want to end the call
   * on voicemail"): leave a message (the campaign's words, or "" = a short one the agent says), on the
   * first voicemail for that person in the campaign; later tries hang up quietly. A campaign set to
   * Hang up hangs up. Test calls leave one.
   */
  private async voicemailFor(call: { campaignId?: Types.ObjectId | null; enrollmentId?: Types.ObjectId | null; contactId?: Types.ObjectId | null }, values: Record<string, string>): Promise<{ action: "hang_up" | "leave_message"; text: string }> {
    if (!call.campaignId) return { action: "leave_message", text: "" };
    const c = await this.campaigns.findById(call.campaignId, { config: 1 }).lean();
    const cfg = c?.config as { voicemail?: string; voicemailText?: string } | undefined;
    if (cfg?.voicemail === "hang_up") return { action: "hang_up", text: "" };
    // Once per PERSON in a campaign, across its rounds (daily schedules, follow-ups, call-backs), not once per
    // round (review 2026-12-02: each round left another message).
    const before = call.contactId ? { campaignId: call.campaignId, contactId: call.contactId, messageLeft: true } : call.enrollmentId ? { enrollmentId: call.enrollmentId, messageLeft: true } : null;
    if (before && (await this.calls.exists(before))) return { action: "hang_up", text: "" };
    return { action: "leave_message", text: fill(cfg?.voicemailText ?? "", values).trim() };
  }

  /**
   * They asked not to be called again (said on a call): their number goes on the workspace's
   * do-not-call list, the opt-out is recorded, and every campaign still waiting to call them drops them.
   */
  private async optOut(call: { _id: Types.ObjectId; workspaceId: Types.ObjectId; direction?: string | null; fromNumber?: string | null; toNumber?: string | null; contactId?: Types.ObjectId | null }): Promise<string | null> {
    const e164 = theirNumber(call);
    if (!e164) return null;
    await addToDoNotCall({ workspaces: this.workspaces, optOuts: this.optOuts, contacts: this.contacts, enrollments: this.enrollments }, { ws: call.workspaceId, e164, source: "call", callId: call._id, contactId: call.contactId });
    this.log.log(`call ${String(call._id)}: ${e164.slice(0, -4)}•••• asked not to be called again`);
    return e164;
  }

  /** The agent's reports, in order. Unknown or finished calls refuse them. */
  async applyEvents(callId: Types.ObjectId, body: unknown) {
    const { events } = parse(EventsBody, body);
    const call = await this.calls.findById(callId, { live: 1, workspaceId: 1, config: 1, agentVersionId: 1, toNumber: 1, fromNumber: 1, direction: 1, contactId: 1, campaignId: 1, room: 1 }).lean();
    if (!call) throw notFound("That call");
    if (!call.live) throw conflict("That call has ended.");
    for (const e of events) {
      if (e.type === "answered") {
        // The agent's clock at pickup, if it's believable; else now.
        const at = e.atMs && Math.abs(e.atMs - Date.now()) < 10 * 60_000 ? new Date(e.atMs) : new Date();
        await this.calls.updateOne({ _id: callId }, { $set: { answeredAt: at } });
        continue;
      }
      if (e.type === "line") await this.calls.updateOne({ _id: callId }, { $push: { transcript: e.line } });
      else if (e.type === "saved") await this.calls.updateOne({ _id: callId }, { $set: { [`saved.${e.field.replace(/[.$]/g, "_")}`]: e.value } });
      else if (e.type === "step") await this.calls.updateOne({ _id: callId }, { $set: { path: e.path } });
      else if (e.type === "action") await this.calls.updateOne({ _id: callId }, { $addToSet: { actions: e.action } });
      else if (e.type === "backup_hearing") void this.sonioxAlert.stopped(e);
      else if (e.type === "ended") {
        const done = await this.calls.findById(callId, { saved: 1 }).lean();
        let draft = call.config as AgentDraft | undefined;
        if (!draft && call.agentVersionId) draft = (await this.versions.findById(call.agentVersionId).lean())?.config as AgentDraft | undefined;
        const missing = draft ? structuredResult(dataSchema(draft), (done?.saved ?? {}) as Record<string, string>).missingRequired : [];
        const after = draft ? await this.afterCall(call.workspaceId, draft) : { lines: [], crm: [] };
        if (e.doNotCall && (await this.optOut(call))) after.lines.unshift({ who: "action", text: "Added to the do-not-call list: they asked not to be called again" });
        // They asked to be called back: the time, in their zone. A campaign books that call (campaign-runner).
        const theirs = call.contactId ? await this.contacts.findOne({ _id: call.contactId, workspaceId: call.workspaceId }, { timezone: 1 }).lean() : null;
        const zone = personZone(call, await this.data.settings(call.workspaceId), theirs?.timezone, await this.unknownZoneOf(call));
        const callBackAt = e.outcome === "call_back_later" ? callBackTime(e.callBack, zone, new Date()) : null;
        if (e.outcome === "call_back_later") {
          const when = callBackAt ? callBackLabel(callBackAt, zone) : null;
          after.lines.unshift({ who: "action", text: when ? `Asked to be called back: ${when} their time${call.campaignId ? "" : " (only campaign calls call back)"}` : "Asked to be called back (no time given)" });
        }
        await this.calls.updateOne({ _id: callId }, { $set: { live: false, outcome: e.outcome, summary: e.summary, endReason: e.endReason, durationSec: Math.round(e.durationSec), missing, messageLeft: Boolean(e.messageLeft), ...(callBackAt ? { callBackAt } : {}), ...(e.frustration ? { frustration: e.frustration } : {}) }, ...(after.lines.length ? { $push: { transcript: { $each: after.lines } } } : {}) });
        // Priced once the recording's length is known (it's billed too).
        void this.finishRecording(callId, !["no_answer", "busy", "failed"].includes(e.endReason), e.durationSec)
          .catch((err) => this.log.warn(`call ${String(callId)}: recording: ${err instanceof Error ? err.message : err}`))
          .then(() => this.priceCall(callId, e.usage, draft))
          .catch((err) => this.log.warn(`call ${String(callId)}: cost: ${err instanceof Error ? err.message : err}`));
        this.log.log(`call ${String(callId)} ended: ${e.outcome} (${e.endReason}, ${Math.round(e.durationSec)} s)`);
        // A phone call: make sure the line is hung up (the agent does it first; this is the backstop).
        if (call.toNumber) void this.livekit.closeRoom(call.room || roomOf(String(callId))).catch(() => undefined);
        // CRM saves run after the call is filed, so the agent isn't kept waiting; each adds its line.
        if (draft && after.crm.length) void this.runAfterCallCrm(callId, draft, after.crm, { outcome: e.outcome, summary: e.summary, saved: (done?.saved ?? {}) as Record<string, string> });
        await this.notifyEnded(callId);
      }
    }
    // Open screens refetch: the call (its lines, its end), and its campaign.
    this.live.emit(call.workspaceId, { type: "call", id: String(callId) });
    if (call.campaignId) this.live.emit(call.workspaceId, { type: "campaign", id: String(call.campaignId) });
    return { ok: true };
  }

  /** What the call cost us (core call-cost), stored on the call for the team. A call with no usage report is estimated. */
  async priceCall(callId: Types.ObjectId, usage: CallUsage | undefined, draft: AgentDraft | undefined) {
    const call = await this.calls.findById(callId, { durationSec: 1, direction: 1, toNumber: 1, fromNumber: 1, recording: 1, transcript: 1 }).lean();
    if (!call) return;
    const agentLines = ((call.transcript ?? []) as { who?: string; text?: string }[]).filter((l) => l.who === "agent").map((l) => l.text ?? "");
    const spoken = agentLines.join(" ");
    let voiceProvider: string | undefined;
    try {
      voiceProvider = draft?.agent?.voiceId ? voiceById(draft.agent.voiceId).provider : undefined;
    } catch {
      voiceProvider = undefined;
    }
    // The carrier charges by our number's country on a call in, by theirs on a call out: `toNumber` either way.
    const line = call.toNumber ? lineOf(call.toNumber) : null;
    const rec = call.recording as { durationSec?: number } | null | undefined;
    const cost = callCost(
      {
        durationSec: call.durationSec ?? 0,
        usage: usage ?? null,
        phone: line ? { direction: call.direction === "inbound" ? "inbound" : "outbound", country: line.country, mobile: line.mobile ?? undefined } : null,
        recordedSec: rec?.durationSec ?? 0,
        agentChars: spoken.length,
        agentTurns: agentLines.length,
        voiceProvider,
      },
      { bytesPerChar: bytesPerChar(spoken.slice(0, 2000)) },
    );
    await this.calls.updateOne({ _id: callId }, { $set: { cost, ...(usage ? { usage } : {}) } });
  }

  /**
   * The agent's after-call actions: lines for the transcript, and the CRM saves
   * to run (a connected GoHighLevel / Twenty "save the contact"). Test calls
   * send to a connected CRM too (owner, 2026-11-28). A webhook to their own URL is
   * sent by CallWebhooks (2026-12-11); other tools are not sent yet.
   */
  private async afterCall(ws: Types.ObjectId, draft: AgentDraft): Promise<{ lines: { who: string; text: string }[]; crm: { provider: string; keys: string[] }[] }> {
    const actions = draft.afterCall ?? [];
    if (!actions.length) return { lines: [], crm: [] };
    const connected = new Set(await this.data.connected(ws));
    const lines: { who: string; text: string }[] = [];
    const crm: { provider: string; keys: string[] }[] = [];
    for (const a of actions) {
      const name = a.integration === "webhook" ? "your URL" : integrationName(a.integration);
      if (needsConnection(a.integration) && !connected.has(a.integration)) lines.push({ who: "action", text: `After the call: ${AFTER_CALL_LABELS[a.kind].toLowerCase()} in ${name} (skipped, ${name} isn't connected)` });
      else if (a.kind === "save_contact" && (CRMS as readonly string[]).includes(a.integration)) crm.push({ provider: a.integration, keys: a.fields });
      else if (a.kind === "send_webhook" && a.integration === "webhook") continue; // sent by CallWebhooks (notifications), which adds its own line
      else lines.push({ who: "action", text: `After the call: ${AFTER_CALL_LABELS[a.kind].toLowerCase()} in ${name} (for the team to do)` });
    }
    return { lines, crm };
  }

  /** The agent a call ran: a test call's snapshot, else its published version. */
  async draftOf(call: { config?: unknown; agentVersionId?: Types.ObjectId | null }): Promise<AgentDraft | undefined> {
    if (call.config) return call.config as AgentDraft;
    return call.agentVersionId ? ((await this.versions.findById(call.agentVersionId).lean())?.config as AgentDraft | undefined) : undefined;
  }

  private async runAfterCallCrm(callId: Types.ObjectId, draft: AgentDraft, saves: { provider: string; keys: string[] }[], o: { outcome: string; summary: string; saved: Record<string, string> }) {
    const call = await this.calls.findById(callId).lean();
    if (!call) return;
    const lines = [];
    for (const s of saves) lines.push({ who: "action", text: `After the call: ${await this.saveToCrm(call, draft, s.provider, { ...o, keys: s.keys })}` });
    await this.calls.updateOne({ _id: callId }, { $push: { transcript: { $each: lines } } });
  }

  /** Save the call's person and a note of the call to a connected CRM. Returns what happened, for the transcript. */
  async saveToCrm(call: { _id: Types.ObjectId; workspaceId: Types.ObjectId; contactId?: Types.ObjectId | null; direction?: string | null; fromNumber?: string | null; toNumber?: string | null; startedAt?: Date | null; test?: boolean | null }, draft: AgentDraft, provider: string, o: { outcome: string; summary: string; saved: Record<string, string>; keys?: string[] }): Promise<string> {
    const name = integrationName(provider);
    try {
      const crm = await this.connections.crm(call.workspaceId, provider);
      if (!crm) return `${name}: skipped, it isn't connected`;
      const contact = call.contactId ? await this.contacts.findOne({ _id: call.contactId, workspaceId: call.workspaceId }, { name: 1, phoneE164: 1, email: 1 }).lean() : null;
      const person = personOf({ contact, saved: o.saved, fromNumber: theirNumber(call) });
      if (!person.name && !person.phone && !person.email) return `${name}: skipped, the call gave no name, number or email`;
      const id = await crm.upsertContact(person);
      const settings = await this.data.settings(call.workspaceId);
      const tz = validZone(draft.timezone) || validZone(settings.timezone) || "UTC";
      const note = callNote({ agent: draft.agent.name, when: whenLabel((call.startedAt ?? new Date()).toISOString(), tz), outcome: o.outcome, summary: o.summary, saved: o.saved, schema: dataSchema(draft), keys: o.keys });
      await crm.addNote(id, note.title, note.body);
      // Tags a GHL workflow can branch on ("minti-booked": stop; "minti-not-now": wait a month).
      if (crm.addTags && o.outcome && o.outcome !== "in progress") await crm.addTags(id, ["minti", `minti-${o.outcome.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`]);
      return `saved ${person.name || person.phone || person.email} to ${name}, with a note of the call${call.test ? " (test call, really saved)" : ""}`;
    } catch (err) {
      const why = err instanceof ProviderError ? err.message : "it didn't answer";
      this.log.warn(`crm save failed for call ${String(call._id)} (${provider}): ${why}`);
      return `${name}: couldn't save (${why})`;
    }
  }

  /** The caller's upcoming bookings (matched on their phone or email), each with the value to move or cancel it. */
  async myBookings(callId: Types.ObjectId, body: unknown): Promise<{ text: string; none?: boolean }> {
    const { email } = parse(z.object({ email: z.string().trim().email().max(200).optional().or(z.literal("")) }), body ?? {});
    const { call, timeZone, cal } = await this.bookingContext(callId);
    if (!cal) return { text: "The calendar isn't connected. Say the team will help with their booking." };
    // Only what proves who they are (review 2026-12-02: saying someone else's email or number listed, moved or
    // cancelled their bookings): the line they're on (caller ID, or the number we rang) and the email already on
    // file for this contact. Nothing they say on the call widens the search.
    const contact = call.contactId ? await this.contacts.findOne({ _id: call.contactId, workspaceId: call.workspaceId }, { email: 1 }).lean() : null;
    const onFile = contact?.email?.trim().toLowerCase() || undefined;
    if (email && email.trim().toLowerCase() !== onFile) return { text: "Bookings can only be found by the number they're calling from or the email already on file for them, to keep other people's bookings private. Say the team will help with that booking." };
    const who = { phone: theirNumber(call) ?? undefined, email: onFile };
    if (!who.phone && !who.email) return { text: "Their number is hidden, so their bookings can't be looked up on this call. Say the team will help with their booking." };
    try {
      const found = (await cal.client.upcoming(cal.eventType.id, who)).slice(0, 5);
      if (!found.length) return { text: `No upcoming booking under ${[who.phone && "the number they're calling from", who.email && "the email on file for them"].filter(Boolean).join(" or ")}. ${NO_BOOKING_FOUND}`, none: true };
      await this.calls.updateOne({ _id: callId }, { $addToSet: { bookingRefs: { $each: found.map((b) => b.id) } } });
      return { text: `Their upcoming bookings (${zoneName(timeZone)} time), with the value for each in brackets:\n${found.map((b) => `- ${whenLabel(b.start, timeZone)} [${b.id}]`).join("\n")}` };
    } catch (err) {
      this.log.warn(`find bookings failed for call ${String(callId)}: ${err instanceof Error ? err.message : err}`);
      return { text: "The calendar can't be checked right now. Say the team will help with their booking." };
    }
  }

  /** Move or cancel one of the bookings this call found or made (never any other). */
  async changeBooking(callId: Types.ObjectId, body: unknown): Promise<{ ok: boolean; text: string; when?: string; line?: string }> {
    const input = parse(z.discriminatedUnion("change", [z.object({ change: z.literal("move"), id: z.string().min(1).max(100), start: z.string().min(10).max(40) }), z.object({ change: z.literal("cancel"), id: z.string().min(1).max(100), reason: z.string().max(300).default("") })]), body);
    const { timeZone, ownZone, cal } = await this.bookingContext(callId);
    if (!cal) return { ok: false, text: "The calendar isn't connected. Say the team will help with their booking." };
    const refs = ((await this.calls.findById(callId, { bookingRefs: 1 }).select("+bookingRefs").lean())?.bookingRefs ?? []) as string[];
    if (!refs.includes(input.id)) return { ok: false, text: "That isn't one of their bookings. Call find_booking first and use the value in brackets." };
    try {
      if (input.change === "cancel") {
        await cal.client.cancel(input.id, input.reason || "Cancelled on a phone call");
        this.log.log(`call ${String(callId)} cancelled booking ${input.id}`);
        return { ok: true, text: "Cancelled." };
      }
      if (Number.isNaN(Date.parse(input.start))) return { ok: false, text: "That isn't one of the free times. Use the exact value in brackets from check_times." };
      const moved = await cal.client.reschedule(input.id, input.start, cal.eventType.minutes);
      await this.calls.updateOne({ _id: callId }, { $addToSet: { bookingRefs: moved.id } });
      const { said: when, line } = bookedWords(moved.start || input.start, timeZone, ownZone);
      this.log.log(`call ${String(callId)} moved booking ${input.id} to ${line}`);
      return { ok: true, when, line, text: `Moved to ${when}.` };
    } catch (err) {
      const why = err instanceof ProviderError ? err.message : "the calendar didn't answer";
      this.log.warn(`booking change failed for call ${String(callId)}: ${why}`);
      return { ok: false, text: `That didn't work (${why}). Offer another time, or say the team will sort it out.` };
    }
  }

  /** A workflow step "save to the CRM" during the call, with the answers so far. */
  async crmStep(callId: Types.ObjectId, body: unknown): Promise<{ text: string }> {
    const { provider, saved } = parse(z.object({ provider: z.string().max(40), saved: z.record(z.string().max(64), z.string().max(500)).default({}) }), body);
    const call = await this.calls.findById(callId).lean();
    if (!call || !call.live) throw notFound("That call");
    let draft = call.config as AgentDraft | undefined;
    if (!draft && call.agentVersionId) draft = (await this.versions.findById(call.agentVersionId).lean())?.config as AgentDraft | undefined;
    if (!draft) throw notFound("That agent");
    return { text: await this.saveToCrm(call, draft, provider, { outcome: "in progress", summary: "", saved: { ...((call.saved ?? {}) as Record<string, string>), ...saved } }) };
  }

  /**
   * Put the caller through to one of the agent's people (live transfer, owner 2026-12-11). Rings them into the call's
   * room from our number on the call (the caller hears ringing; their extension is pressed once they pick up) and
   * answers when they've picked up, or why not. The agent then stays quiet until one side hangs up.
   * Refused without ringing: someone not on the agent's list, outside their hours, a number we never dial, the free
   * plan (a browser test call there is free; this rings a real phone), a call with no number of ours to ring from.
   */
  async transfer(callId: Types.ObjectId, body: unknown): Promise<{ ok: true } | { ok: false; why: "closed" | "busy" | "no_answer" | "failed" | "plan" | "unknown"; back?: string | null }> {
    const { to } = parse(z.object({ to: z.string().max(64), reason: z.string().max(300).default("") }), body);
    const call = await this.calls.findById(callId).lean();
    if (!call || !call.live) throw notFound("That call");
    let draft = call.config as AgentDraft | undefined;
    if (!draft && call.agentVersionId) draft = (await this.versions.findById(call.agentVersionId).lean())?.config as AgentDraft | undefined;
    if (!draft) throw notFound("That agent");
    const target = (draft.transfers ?? []).find((t) => t.id === to);
    if (!target) return { ok: false, why: "unknown" };
    const ws = call.workspaceId as Types.ObjectId;
    const settings = await this.data.settings(ws);
    const zone = validZone(draft.timezone) || validZone(settings.timezone) || "UTC";
    if (!transferOpen(target, zone)) return { ok: false, why: "closed", back: nextOpenWords(target, zone) };
    const phone = toE164(target.phone, "US");
    const label = `call ${String(callId)}: putting through to ${target.name}`;
    if (!phone || riskyDestination(phone) || phone === theirNumber(call)) {
      this.log.warn(`${label}: refused the number`);
      return { ok: false, why: "failed" };
    }
    if (await this.billing.transferBlock(ws)) return { ok: false, why: "plan" };
    if (!this.line.ready) return { ok: false, why: "failed" };
    // Rung from our number on this call: the one they called, the one we rang them from, or (a browser test call) the agent's.
    let from = call.direction === "inbound" && call.toNumber ? call.toNumber : call.fromNumber ?? null;
    if (!from || !call.toNumber) {
      const agent = await this.agents.findOne({ _id: call.agentId, workspaceId: ws }, { numberId: 1 }).lean();
      const num = agent?.numberId ? await this.numbers.findOne({ _id: agent.numberId, workspaceId: ws, status: "active" }, { e164: 1, shared: 1, provider: 1 }).lean() : null;
      from = num && (num.shared || num.provider === "telnyx") ? num.e164 : null;
    }
    if (!from) {
      this.log.warn(`${label}: the agent has no number to ring from`);
      return { ok: false, why: "failed" };
    }
    const room = call.room || roomOf(String(callId));
    this.log.log(`${label} (${phone.slice(0, -4)}••••${target.extension ? `, extension` : ""})`);
    const result = await this.livekit.ringIn(room, { to: phone, from, trunk: this.env.MINTI_OUTBOUND_TRUNK!, name: target.name, dtmf: dtmfOf(target.extension), ringSec: TRANSFER_RING_SEC });
    if (result !== "answered") {
      this.log.log(`${label}: ${result}`);
      return { ok: false, why: result };
    }
    await this.calls.updateOne({ _id: callId }, { $set: { transferTo: "person", transfer: { id: target.id, name: target.name, phone, at: new Date() } } });
    this.live.emit(ws, { type: "call", id: String(callId) });
    return { ok: true };
  }

  /** The call's agent, its time zone, and the calendar it books into: for check_times / book_time. */
  private async bookingContext(callId: Types.ObjectId) {
    const call = await this.calls.findById(callId).lean();
    if (!call || !call.live) throw notFound("That call");
    let draft = call.config as AgentDraft | undefined;
    if (!draft && call.agentVersionId) draft = (await this.versions.findById(call.agentVersionId).lean())?.config as AgentDraft | undefined;
    if (!draft) throw notFound("That agent");
    const settings = await this.data.settings(call.workspaceId);
    const contact = call.contactId ? await this.contacts.findOne({ _id: call.contactId, workspaceId: call.workspaceId }, { timezone: 1 }).lean() : null;
    const agentZone = validZone(settings.timezone) || "UTC";
    const timeZone = meetingZone(call, settings, contact?.timezone, await this.unknownZoneOf(call));
    const provider = bookingCalendarOf(draft, await this.data.connected(call.workspaceId));
    const cal = provider ? await this.connections.calendar(call.workspaceId, provider) : null;
    return { call, timeZone, ownZone: agentZone, theirs: timeZone !== agentZone, cal };
  }

  /** Who a booking is for: their answers, then the call's contact, then the number they're on (same rule as CRM saves). */
  private async bookingPerson(call: { _id: Types.ObjectId; contactId?: Types.ObjectId | null; workspaceId: Types.ObjectId; saved?: unknown }, theirs: string | null | undefined) {
    const contact = call.contactId ? await this.contacts.findOne({ _id: call.contactId, workspaceId: call.workspaceId }, { name: 1, phoneE164: 1, email: 1 }).lean() : null;
    const person = personOf({ contact, saved: (call.saved ?? {}) as Record<string, string>, fromNumber: theirs ?? undefined });
    // A browser test call has no number: it books under the tester's own email, so the test still books (calls never ask for one).
    if (!person.phone && !person.email) {
      const tester = await this.calls.findById(call._id, { testerEmail: 1 }).lean();
      if (tester?.testerEmail) return { ...person, email: tester.testerEmail };
    }
    return person;
  }

  /** Free times from a day on (default today), in words with the exact values to book. Never throws for a provider problem: the model gets a sentence. */
  async freeTimes(callId: Types.ObjectId, body: unknown): Promise<{ text: string }> {
    const { from, days } = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), days: z.number().int().min(1).max(14).default(7) }), body ?? {});
    const { call, timeZone, theirs, cal } = await this.bookingContext(callId);
    if (!cal) return { text: "The calendar isn't connected. Say the team will confirm a time with them." };
    // A call with no number and no email for them (a browser test call; owner's test 2026-12-16: the booking was refused
    // with "Attendee must have at least one contact method", and only then was the email asked for).
    const person = await this.bookingPerson(call, theirNumber(call));
    if (!person.phone && !person.email) return { text: NO_CONTACT };
    const today = dateIn(timeZone);
    const start = from && from > today ? from : today;
    try {
      const future = (s: string[]) => s.filter((x) => Date.parse(x) > Date.now());
      let starts = future(await cal.client.slots(cal.eventType.id, start, addDays(start, days - 1), timeZone));
      // Nothing in what was asked: look one more fortnight ahead before saying so, for a day they asked for too
      // (Hannah, 2026-12-17: Friday the 18th to the 24th was empty and "No free times … for a few weeks" was said
      // as "Friday's fully booked for the next few weeks", with Friday the 25th free).
      let later = false;
      if (!starts.length) {
        starts = future(await cal.client.slots(cal.eventType.id, addDays(start, days), addDays(start, days + 13), timeZone));
        later = starts.length > 0;
      }
      const text = describeSlots(starts, timeZone);
      const lastDay = addDays(start, days + 13);
      const where = theirs
        ? `Free times in their own time zone (${zoneName(timeZone)}), so they're their local times: say them as "your time"`
        : `Free times in ${zoneName(timeZone)} time`;
      // Said plainly (owner's test call 2026-12-15: "I've got some times in Karachi time" to someone in Karachi).
      // A phone call whose person's zone isn't known still names it (they may be elsewhere); a browser test call is the owner.
      const zoneNote = theirs ? "" : theirNumber(call) ? `\nIf they might be in another time zone, say the times are ${zoneName(timeZone)} time.` : `\nSay them as plain times. Name the time zone (${zoneName(timeZone)} time) only if they ask, or they've said they're somewhere else.`;
      const gap = later ? `Nothing is free from ${start} to ${addDays(start, days - 1)}. The next free times are later:\n` : "";
      return { text: text ? `${gap}${where} (${cal.eventType.minutes} minutes each), with the value to book each one in brackets:\n${text}${zoneNote}` : `No free times from ${start} to ${lastDay}. Ask which other day suits them, or say the team will be in touch.` };
    } catch (err) {
      this.log.warn(`free times failed for call ${String(callId)}: ${err instanceof Error ? err.message : err}`);
      return { text: "The calendar can't be checked right now. Say the team will confirm a time with them." };
    }
  }

  /** Book a time for the caller. A refusal comes back as words for the model, not an error. */
  async book(callId: Types.ObjectId, body: unknown): Promise<{ ok: boolean; text: string; when?: string; line?: string; final?: boolean }> {
    const { start, name, email } = parse(z.object({ start: z.string().min(10).max(40), name: z.string().trim().min(1).max(120), email: z.string().trim().email().max(200).optional().or(z.literal("")) }), body);
    if (Number.isNaN(Date.parse(start))) return { ok: false, text: "That isn't one of the times. Use the exact value in brackets from check_times." };
    const { call, timeZone, ownZone, cal } = await this.bookingContext(callId);
    if (!cal) return { ok: false, final: true, text: CANT_BOOK };
    const person = await this.bookingPerson(call, theirNumber(call));
    // Nothing to reach them on: ask, rather than send a booking the calendar refuses.
    if (!email && !person.email && !person.phone) return { ok: false, final: true, text: NO_CONTACT };
    try {
      const booked = await cal.client.book({ calendarId: cal.eventType.id, minutes: cal.eventType.minutes, start, name, timeZone, email: email || person.email || undefined, phone: person.phone, metadata: { mintiCallId: String(callId), ...(call.test ? { test: "yes" } : {}) } });
      // Whose clock (owner 2026-12-18): `when` is said to them and fills {booked_time}; `line` names both clocks on the transcript.
      const { said: when, line } = bookedWords(booked.start || start, timeZone, ownZone);
      await this.calls.updateOne({ _id: callId }, { $addToSet: { bookingRefs: booked.id } });
      this.log.log(`call ${String(callId)} booked ${booked.id} for ${line}`);
      return { ok: true, when, line, text: `Booked: ${when}.` };
    } catch (err) {
      const why = err instanceof ProviderError ? err.message : "the calendar didn't answer";
      this.log.warn(`booking failed for call ${String(callId)}: ${why}`);
      // On the transcript too (2026-12-04: a refused booking left no trace, and the wrap-up filed the call as booked).
      const at = call.answeredAt ? Math.max(0, Math.round((Date.now() - new Date(call.answeredAt).getTime()) / 1000)) : undefined;
      await this.calls.updateOne({ _id: callId }, { $push: { transcript: { who: "action", text: `Not booked: ${why}`.slice(0, 400), ...(at !== undefined ? { at } : {}) } } });
      const email = /email/i.test(why);
      // An email it needs (Cal.com: "responses - {email}error_required_field"): calls never ask for one (owner
      // 2026-12-16), so the team confirms. The transcript line above tells the owner why.
      // The calendar's own setup (a required question a call can't answer) too: every time would fail the same way.
      if (email || err instanceof CalendarSetupError || /error_required_field/i.test(why)) return { ok: false, final: true, text: CANT_BOOK };
      return { ok: false, text: `It couldn't be booked (${why}). Call check_times again and offer another time. Nothing is booked yet.` };
    }
  }

  async search(callId: Types.ObjectId, query: string) {
    const call = await this.calls.findById(callId, { workspaceId: 1, agentId: 1, live: 1, config: 1, agentVersionId: 1 }).lean();
    if (!call || !call.live) throw notFound("That call");
    const passages = await this.index.search(call.workspaceId, query, { agentId: String(call.agentId), limit: 3 });
    const draft = (call.config as AgentDraft | undefined) ?? (call.agentVersionId ? ((await this.versions.findById(call.agentVersionId, { config: 1 }).lean())?.config as AgentDraft | undefined) : undefined);
    const factValues = draft ? factsOf(draft) : {};
    return { passages: passages.map((p) => ({ docName: p.docName, heading: p.heading, text: fillKnown(p.text, factValues) })) };
  }
}

/** The agent's business facts as values (a blank one included, so knowledge that uses it says it isn't set). */
function factsOf(draft: AgentDraft): Record<string, string> {
  return Object.fromEntries((draft.facts ?? []).map((f) => [f.key, f.value]));
}

/** "today", "yesterday", "5 days ago", "3 weeks ago", "2 months ago". */
function agoWords(then: Date, now: Date): string {
  const days = Math.floor((now.getTime() - then.getTime()) / 86_400_000);
  if (days < 1) return "earlier today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

/** "Sydney" for Australia/Sydney: how people name a time zone. */
const zoneName = (tz: string) => (tz === "UTC" ? "UTC" : (tz.split("/").pop() ?? tz).replace(/_/g, " "));

export const validZone = (tz: string | undefined) => {
  if (!tz) return "";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "";
  }
};

/** "Thursday 26 November 2026" in the agent's time zone. */
export function todayIn(timezone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-AU", { timeZone: timezone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now).replace(",", "");
  } catch {
    return now.toDateString();
  }
}
