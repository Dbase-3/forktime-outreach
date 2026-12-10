// The campaign engine (Phase 4). A tick every few seconds, in the process that
// runs jobs, does for every running campaign:
//
//   1. check its agent can still call (live, the Minti line, makes calls), else pause it with the reason;
//   2. enrol its people: "call everyone once" fixes them at the first start; "keep calling"
//      looks for new ones every minute (who joined, whose field now matches, whose date is due,
//      or the schedule's next round);
//   3. ring whoever is due, up to the campaign's calls-at-once and the line's limit, each only
//      following the campaign's calling window, do-not-call list and weekly cap.
//
// When a call ends (the agent's report, a failed dial, or a call that never reported)
// the person moves on: another try later (not reached, tries left) or done; answers
// are written back to the contact, follow-up calls are queued, the call is logged to
// the CRMs the campaign names, and every finished call goes to the campaign's
// webhook (signed, retried by the jobs queue).
//
// Never twice: a person is enrolled once per round (unique index), a try is claimed
// atomically (waiting → dialling), and a try has one call (unique {enrollmentId,
// attempt}). After a crash: a claim with no call goes back to waiting; a claim with
// a call follows that call; a call that never reports its end is closed as failed
// after 25 minutes. Nothing is re-dialled for the same try.

import { createHmac, randomBytes } from "node:crypto";
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { dataSchema } from "@outreach/core/agent-data";
import { agentProblem, dueDate } from "@outreach/core/campaign";
import { CRMS } from "@outreach/core/calendar";
import { afterAttempt, contactZone, localTime, nextCallTime, reached, scheduleRound, startInstant, zoneOfNumber, zonedInstant } from "@outreach/core/dialing";
import { countryOfZone, dncSet } from "@outreach/core/phone";
import { riskyDestination } from "@outreach/core/phone-risk";
import type { FieldDef, Flow, WorkspaceSettings } from "@outreach/core/types";
import { Types, type FilterQuery } from "mongoose";
import { ContactChanges, sameValue } from "../../common/contact-changes";
import { LiveEvents } from "../../common/live-events";
import { safeJsonRequest } from "../../common/safe-fetch";
import { campaignOut } from "../../common/serialize";
import { WorkspaceData } from "../../common/workspace-data";
import { ENV, type Env } from "../../config/env";
import type { M, Row } from "../../db/models";
import { ContactsService, contactOut } from "../contacts/contacts.service";
import { storeValue } from "../contacts/typed-fields";
import { JobsService } from "../jobs/jobs.service";
import { BillingService } from "../billing/billing.service";
import { SharedLine } from "../numbers/shared-line.service";
import { NumberBuying } from "../numbers/number-buying.service";
import { VoiceService } from "../voice/voice.service";

/** Sends one webhook request (the SSRF-guarded HTTPS client in real life; tests swap in a fake). */
export type WebhookPost = (url: string, o: { body: string; headers: Record<string, string> }) => Promise<{ status: number }>;

/** `X-Minti-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" with the workspace's secret>` (Stripe-style). */
export function webhookSignature(secret: string, body: string, t: number): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/** Places a campaign call's phone call. LiveKit in real life; tests swap in a fake. */
export interface Dialer {
  place(o: { callId: string; to: string; from: string; name: string }): Promise<void>;
}

const CLAIM_MS = 5 * 60_000; // a claim older than this without a call was a crash
const STALE_CALL_MS = 25 * 60_000; // calls last at most 15 minutes
/** A call put through to a person (live transfer) runs at most an hour after they pick up (TRANSFER_MAX_SEC). */
const STALE_TRANSFER_MS = 70 * 60_000;
const DIAL_FAILURES_TO_PAUSE = 5;
const CHANGE_OVERLAP_S = 10;
const SCAN_MS = 60_000; // "keep calling": look for new people every minute…
const FULL_SCAN_MS = 60 * 60_000; // …and through everyone every hour
const BATCH = 50; // due people looked at per campaign per tick
const DAY = 86_400_000;
/**
 * A call-back rings at the time they asked for, past the campaign's hours. Missed by more than this
 * (the campaign was paused, the line was busy), it waits for the campaign's hours instead: a "call me
 * in an hour" from the afternoon shouldn't ring at midnight when someone presses Resume.
 */
const CALL_BACK_LATE_MS = 60 * 60_000;

type CampaignRow = Row<"Campaign">;
type Ctx = { ws: Types.ObjectId; settings: WorkspaceSettings; flows: Flow[]; defs: FieldDef[]; numbers: { id: string; shared?: boolean; real?: boolean; e164: string }[]; dnc: Set<string>; audience?: FilterQuery<Row<"Contact">> };

@Injectable()
export class CampaignRunner implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Campaigns");
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastNumberSweep = 0;
  private lastOrderCheck = 0;
  /** Swapped by the tests for a fake. */
  dialer: Dialer = { place: (o) => this.voice.ring(o) };
  /** The clock (the load test runs days in seconds). */
  now: () => Date = () => new Date();
  /** Swapped by the tests (the real one refuses private addresses, as it should). */
  webhookPost: WebhookPost = (url, o) => safeJsonRequest(url, { method: "POST", headers: o.headers, body: o.body, timeoutMs: 10_000 });

  constructor(
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("Enrollment") private readonly enrollments: M<"Enrollment">,
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    private readonly people: ContactsService,
    private readonly data: WorkspaceData,
    private readonly voice: VoiceService,
    private readonly line: SharedLine,
    private readonly buying: NumberBuying,
    private readonly jobs: JobsService,
    private readonly billing: BillingService,
    private readonly changes: ContactChanges,
    private readonly live: LiveEvents,
    @InjectModel("ContactChange") private readonly changeLog: M<"ContactChange">,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async onModuleInit() {
    this.voice.onEnded((callId) => this.callEnded(callId));
    this.jobs.register("send-webhook", (d) => this.sendWebhook(new Types.ObjectId(d.callId)));
    await this.pauseOldRunning().catch((err) => this.log.warn(`pausing old campaigns: ${err instanceof Error ? err.message : err}`));
    await this.recheckOldWaits().catch((err) => this.log.warn(`rechecking waits: ${err instanceof Error ? err.message : err}`));
    // The jobs worker starts in its own onModuleInit; look once everything is up.
    setImmediate(() => {
      const on = this.env.CAMPAIGNS === "on" || (this.env.CAMPAIGNS === "auto" && this.jobs.isWorker);
      if (!on || this.env.NODE_ENV === "test") return;
      this.timer = setInterval(() => void this.tick().catch((err) => this.log.warn(`tick: ${err instanceof Error ? err.message : err}`)), this.env.CAMPAIGN_TICK_MS);
      this.log.log(`running campaigns every ${this.env.CAMPAIGN_TICK_MS / 1000} s`);
    });
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Before the engine, "running" only meant a label: campaigns marked running then were never
   * started for real. They pause (with the reason) instead of starting to ring people on deploy.
   */
  private async pauseOldRunning() {
    const res = await this.campaigns.updateMany({ status: "running", startedAt: null }, { $set: { status: "paused", pausedReason: "Campaigns now really call people. Check it and press Resume when you're ready." } });
    if (res.modifiedCount) this.log.log(`paused ${res.modifiedCount} campaign(s) marked running before the engine existed`);
  }

  /**
   * Recheck existing calling-window waits under the current scheduler. For rows
   * saved before wait reasons, only first attempts from the campaign audience qualify.
   */
  private async recheckOldWaits(now = new Date()) {
    const startLater = (await this.campaigns.find({ "config.startAt": { $type: "string" } }, { "config.startAt": 1 }).lean()).filter((c) => Date.parse((c.config as { startAt: string }).startAt) > now.getTime()).map((c) => c._id);
    const res = await this.enrollments.updateMany(
      {
        state: "waiting", nextAttemptAt: { $gt: now }, campaignId: { $nin: startLater },
        $or: [
          { waitReason: { $in: ["campaign_hours", "legal_hours"] } },
          { attempt: 0, source: { $in: ["campaign", null] }, waitReason: { $in: ["", null] } },
        ],
      },
      { $set: { nextAttemptAt: now, waitReason: "" } },
    );
    if (res.modifiedCount) this.log.log(`checking ${res.modifiedCount} waiting people again under the new hours rules`);
    // People another app sent no longer wait for the weekly limit (2026-12-01).
    const links = await this.enrollments.updateMany({ state: "waiting", source: "link", waitReason: "weekly_cap", nextAttemptAt: { $gt: now } }, { $set: { nextAttemptAt: now, waitReason: "" } });
    if (links.modifiedCount) this.log.log(`${links.modifiedCount} people sent by a link no longer wait for the weekly limit`);
  }

  /** "Call now" for one waiting person: due at the next tick, bypassing the campaign's hours and weekly limit. */
  async callNow(campaignId: Types.ObjectId, enrollmentId: Types.ObjectId, now = this.now()): Promise<boolean> {
    const res = await this.enrollments.updateOne({ _id: enrollmentId, campaignId, state: "waiting" }, { $set: { callNow: true, nextAttemptAt: now, waitReason: "" } });
    return res.modifiedCount > 0;
  }

  /** The weekly limit changed: people waiting for it are checked again at once. */
  async recheckWeekly(campaignId: Types.ObjectId, now = this.now()) {
    await this.enrollments.updateMany({ campaignId, state: "waiting", waitReason: "weekly_cap", nextAttemptAt: { $gt: now } }, { $set: { nextAttemptAt: now } });
  }

  /** Hours changed (a campaign resumed, maybe edited): people waiting only for their hours are checked again at once. */
  async recheckHours(campaignId: Types.ObjectId, now = this.now()) {
    await this.enrollments.updateMany({ campaignId, state: "waiting", waitReason: { $in: ["campaign_hours", "legal_hours"] }, nextAttemptAt: { $gt: now } }, { $set: { nextAttemptAt: now } });
  }

  /** One pass over every running campaign. Safe to call any time; one pass at a time per process, and claims are atomic across processes. */
  async tick(now = this.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.recover(now);
      // Hourly: numbers of subscriptions that ended over a week ago go back to the phone company, and every paying
      // workspace's extra-number charge is checked against the numbers it has.
      if (now.getTime() - this.lastNumberSweep >= 3_600_000) {
        this.lastNumberSweep = now.getTime();
        await this.buying.releaseLapsed(now).catch((err) => this.log.warn(`releasing lapsed numbers: ${err instanceof Error ? err.message : err}`));
        await this.buying.reconcileExtras().catch((err) => this.log.warn(`checking extra-number charges: ${err instanceof Error ? err.message : err}`));
      }
      // Every 2 minutes: number orders Telnyx didn't confirm in time ("shows on Numbers within a few minutes").
      if (now.getTime() - this.lastOrderCheck >= 120_000) {
        this.lastOrderCheck = now.getTime();
        await this.buying.checkPendingOrders(now).catch((err) => this.log.warn(`checking pending orders: ${err instanceof Error ? err.message : err}`));
      }
      // Least recently dialled first: the shared line limit (PHONE_CALLS_MAX) is taken in turns, so the campaigns
      // that come first in the database don't take every free slot every tick (review 2026-12-02).
      const running = await this.campaigns.find({ status: "running", deletedAt: null }).sort({ lastDialAt: 1, _id: 1 }).lean();
      for (const c of running) {
        try {
          await this.runCampaign(c, now);
        } catch (err) {
          this.log.warn(`campaign ${String(c._id)}: ${err instanceof Error ? err.message : err}`);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  // ---- after a crash ----

  private async recover(now: Date) {
    // Claims that never got as far as a call: back in the queue, the try not counted. With a call: follow it.
    for (const e of await this.enrollments.find({ state: "dialling", lockedUntil: { $lt: now } }).limit(500).lean()) {
      const call = await this.calls.findOne({ enrollmentId: e._id, attempt: e.attempt }, { _id: 1 }).lean();
      if (call) await this.enrollments.updateOne({ _id: e._id, state: "dialling" }, { $set: { state: "calling", lastCallId: call._id } });
      else await this.enrollments.updateOne({ _id: e._id, state: "dialling", attempt: e.attempt }, { $set: { state: "waiting", nextAttemptAt: now, lockedUntil: null }, $inc: { attempt: -1 } });
    }
    // Calls that never reported their end (the agent crashed, the room never started): closed as failed. Every
    // call, not just campaign ones (review 2026-12-02: inbound and test calls stayed "live" for good, kept a
    // contact "on another call" in every campaign and inflated the live count).
    // A call put through to a person is still going for up to an hour after they picked up.
    const stale = { live: true, $or: [{ transfer: null, startedAt: { $lt: new Date(now.getTime() - STALE_CALL_MS) } }, { "transfer.at": { $lt: new Date(now.getTime() - STALE_TRANSFER_MS) } }] };
    for (const call of await this.calls.find(stale, { _id: 1 }).limit(200).lean()) {
      const res = await this.calls.updateOne({ _id: call._id, live: true }, { $set: { live: false, endReason: "failed", outcome: "failed", summary: "The call never reported how it ended." } });
      if (res.modifiedCount) {
        void this.voice.closeCallRoom(String(call._id));
        await this.voice.notifyEnded(call._id);
      }
    }
    // Ended calls whose end was never acted on (a crash between filing and acting).
    for (const call of await this.calls.find({ live: false, settled: false, enrollmentId: { $type: "objectId" }, startedAt: { $gte: new Date(now.getTime() - 7 * DAY) } }, { _id: 1 }).limit(200).lean()) {
      await this.callEnded(call._id, now);
    }
  }

  // ---- one campaign ----

  private async context(ws: Types.ObjectId): Promise<Ctx> {
    const [settings, flows, defs, nums] = await Promise.all([this.data.settings(ws), this.data.callingFlows(ws), this.data.defs(ws), this.numbers.find({ workspaceId: ws }, { _id: 1, shared: 1, provider: 1, status: 1, e164: 1 }).lean()]);
    return { ws, settings, flows, defs, numbers: nums.map((n) => ({ id: String(n._id), shared: n.shared, real: n.provider === "telnyx" && n.status === "active" && !n.shared, e164: n.e164 })), dnc: dncSet(settings.doNotCall ?? [], countryOfZone(settings.timezone)) };
  }

  private async pause(c: CampaignRow, reason: string) {
    await this.campaigns.updateOne({ _id: c._id, status: "running" }, { $set: { status: "paused", pausedReason: reason }, $inc: { version: 1 } });
    this.live.emit(c.workspaceId, { type: "campaign", id: String(c._id) });
    this.log.log(`campaign ${String(c._id)} paused: ${reason}`);
  }

  private async runCampaign(c: CampaignRow, now: Date) {
    const cfg = campaignOut(c);
    const ctx = await this.context(c.workspaceId);
    const agent = ctx.flows.find((f) => f.id === cfg.agentId);
    const problem = agentProblem(agent, ctx.defs, "The agent", ctx.numbers);
    if (problem) return this.pause(c, problem);
    if (!this.line.ready) return; // this server can't place phone calls: nothing to pause for

    await this.enrol(c, cfg, ctx, now);

    if (cfg.mode === "once" && c.enrolledAt && !(await this.enrollments.exists({ campaignId: c._id, state: { $in: ["waiting", "dialling", "calling"] } }))) {
      await this.campaigns.updateOne({ _id: c._id, status: "running" }, { $set: { status: "done" }, $inc: { version: 1 } });
      this.live.emit(c.workspaceId, { type: "campaign", id: String(c._id) });
      this.log.log(`campaign ${String(c._id)} is done: everyone has been called`);
      return;
    }

    // Not subscribed: paused with the reason. This month's minutes used up: nothing dialled, and it
    // carries on by itself when the subscription renews (people still join and wait).
    const billingBlock = await this.billing.dialBlock(c.workspaceId);
    if (billingBlock) return billingBlock.pause ? this.pause(c, billingBlock.reason) : undefined;

    const recent = { live: true, toNumber: { $exists: true }, startedAt: { $gte: new Date(now.getTime() - STALE_CALL_MS) } };
    const [mine, all] = await Promise.all([this.calls.countDocuments({ ...recent, campaignId: c._id }), this.calls.countDocuments(recent)]);
    let slots = Math.min(cfg.concurrent - mine, this.env.PHONE_CALLS_MAX - all);
    if (slots <= 0) return;

    const due = await this.enrollments.find({ campaignId: c._id, state: "waiting", nextAttemptAt: { $lte: now } }).sort({ nextAttemptAt: 1 }).limit(BATCH).lean();
    // Who the campaign is for, as it is now: checked again before each dial (a list or field can change after someone was added).
    if (due.length && cfg.trigger.kind !== "webhook") ctx.audience = await this.audienceFilter(cfg, ctx);
    for (const e of due) {
      if (slots <= 0) break;
      if (await this.tryOne(c, cfg, ctx, e, now)) slots--;
    }
  }

  /** Ring this person now if every rule allows it; otherwise move them to when it does. True if a call was placed. */
  private async tryOne(c: CampaignRow, cfg: ReturnType<typeof campaignOut>, ctx: Ctx, e: Row<"Enrollment">, now: Date): Promise<boolean> {
    const skip = (why: string) => this.enrollments.updateOne({ _id: e._id, state: "waiting" }, { $set: { state: "skipped", result: why } }).then(() => false);
    const later = (at: Date, why: string) => this.enrollments.updateOne({ _id: e._id, state: "waiting" }, { $set: { nextAttemptAt: at, waitReason: why } }).then(() => false);

    const contact = await this.contacts.findOne({ _id: e.contactId, workspaceId: ctx.ws }, { phoneE164: 1, deletedAt: 1, name: 1, timezone: 1 }).lean();
    if (!contact || contact.deletedAt) return skip("removed");
    const to = contact.phoneE164;
    if (!to) return skip("no_number");
    if (riskyDestination(to)) return skip("blocked_number"); // premium-rate / satellite: never dialled (toll fraud)
    if (ctx.dnc.has(to)) return skip("do_not_call");
    if (to === this.line.number || ctx.numbers.some((n) => n.e164 === to)) return skip("no_number"); // one of our own lines
    // Still in the list and still matching the conditions: only for people the audience chose. Not for people
    // another app sent (the link chose them), a call-back they asked for, or a follow-up of a call they had
    // (review 2026-12-02: a write-back that changed the field the audience reads dropped their call-back).
    if (ctx.audience && (e.source ?? "campaign") === "campaign" && !(await this.contacts.exists({ $and: [ctx.audience, { _id: e.contactId }] }))) return skip("no_longer_matches");

    const lateCallBack = e.source === "call_back" && e.nextAttemptAt && now.getTime() - new Date(e.nextAttemptAt).getTime() > CALL_BACK_LATE_MS;
    if (!cfg.anyTime && (!e.callNow || lateCallBack || e.respectHours)) {
      // Their clock (core contactZone): their own time zone, else their number's, else the campaign's zone for people
      // it can't tell (older campaigns: the workspace's), or "skip" them.
      const zone = cfg.contactTimezone ? contactZone({ timezone: contact.timezone, phoneE164: to }, cfg.unknownZone || ctx.settings.timezone).zone : ctx.settings.timezone;
      if (!zone) return skip("no_time_zone");
      const next = nextCallTime(now, { window: { days: cfg.days, startHour: cfg.startHour, endHour: cfg.endHour }, zone });
      if (!next) return skip("no_calling_time");
      if (next.getTime() > now.getTime()) {
        if (lateCallBack) await this.enrollments.updateOne({ _id: e._id, state: "waiting" }, { $set: { respectHours: true } });
        return later(next, "campaign_hours");
      }
    }

    // The weekly cap: conversations (answered calls) with this person in the last 7 days, from any campaign.
    // The weekly limit, across campaigns: not for people another app sent (its workflow decides the timing, owner 2026-12-01) or "Call now".
    const capped = e.source !== "link" && !e.callNow;
    const week = !capped ? [] : await this.calls.find({ workspaceId: ctx.ws, contactId: e.contactId, test: false, live: false, direction: "outbound", startedAt: { $gte: new Date(now.getTime() - 7 * DAY) }, endReason: { $nin: ["no_answer", "busy", "failed", "voicemail"] } }, { startedAt: 1 }).sort({ startedAt: 1 }).lean();
    if (week.length >= cfg.maxPerWeek) return later(new Date(week[0].startedAt.getTime() + 7 * DAY), "weekly_cap");
    // Another campaign is on the phone with them right now.
    if (await this.calls.exists({ workspaceId: ctx.ws, contactId: e.contactId, live: true })) return later(new Date(now.getTime() + 15 * 60_000), "on_call");

    // The follow-up's own agent, if it has one, must be fit too.
    const agentId = e.agentId ? String(e.agentId) : cfg.agentId;
    if (e.agentId && agentProblem(ctx.flows.find((f) => f.id === agentId), ctx.defs, "The agent", ctx.numbers)) return skip("agent_unavailable");
    const agentDoc = await this.agents.findOne({ _id: new Types.ObjectId(agentId), workspaceId: ctx.ws, deletedAt: null }, { publishedVersionId: 1, draft: 1, numberId: 1 }).lean();
    if (!agentDoc?.publishedVersionId) return skip("agent_unavailable");
    // The agent's own bought number when it has one (owner 2026-12-02), else the shared Minti line.
    const own = ctx.numbers.find((n) => n.id === String(agentDoc.numberId));
    const fromNumber = own?.real ? own.e164 : this.line.number!;

    // Claim the try. Only one claimer wins; the try is counted now.
    const claimed = await this.enrollments.findOneAndUpdate({ _id: e._id, state: "waiting", nextAttemptAt: { $lte: now } }, { $set: { state: "dialling", lockedUntil: new Date(now.getTime() + CLAIM_MS) }, $inc: { attempt: 1 } }, { new: true }).lean();
    if (!claimed) return false;

    let callId: Types.ObjectId;
    try {
      const call = await this.calls.create({ workspaceId: ctx.ws, agentId: agentDoc._id, agentVersionId: agentDoc.publishedVersionId, campaignId: c._id, enrollmentId: claimed._id, attempt: claimed.attempt, contactId: e.contactId, direction: "outbound", fromNumber, toNumber: to, startedAt: now, live: true, test: false });
      callId = call._id;
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      // This try already has its call (another process got here first): follow it, never ring again.
      const existing = await this.calls.findOne({ enrollmentId: claimed._id, attempt: claimed.attempt }, { _id: 1 }).lean();
      await this.enrollments.updateOne({ _id: claimed._id, state: "dialling" }, { $set: { state: "calling", lastCallId: existing?._id ?? null } });
      return false;
    }
    await this.enrollments.updateOne({ _id: claimed._id, state: "dialling" }, { $set: { state: "calling", lastCallId: callId, waitReason: "", callNow: false } });
    this.live.emit(ctx.ws, { type: "campaign", id: String(c._id) });
    this.live.emit(ctx.ws, { type: "call", id: String(callId) });
    try {
      await this.dialer.place({ callId: String(callId), to, from: fromNumber, name: (agentDoc.draft as { name?: string })?.name ?? "Minti" });
      this.log.log(`campaign ${String(c._id)}: ringing ${to.slice(0, -4)}•••• (try ${claimed.attempt})`);
      await this.campaigns.updateOne({ _id: c._id }, { $set: { dialFailures: 0, lastDialAt: now } });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      this.log.warn(`campaign ${String(c._id)}: couldn't place call ${String(callId)}: ${why}`);
      const res = await this.calls.updateOne({ _id: callId, live: true }, { $set: { live: false, endReason: "failed", outcome: "failed", summary: "The call couldn't be placed." } });
      if (res.modifiedCount) await this.voice.notifyEnded(callId);
      // The line itself is broken (trunk, keys): stop before every person's tries are used up (review 2026-12-02).
      const after = await this.campaigns.findOneAndUpdate({ _id: c._id }, { $inc: { dialFailures: 1 } }, { new: true, projection: { dialFailures: 1 } }).lean();
      if ((after?.dialFailures ?? 0) >= DIAL_FAILURES_TO_PAUSE) {
        await this.campaigns.updateOne({ _id: c._id }, { $set: { dialFailures: 0 } });
        await this.pause(c, `Calls couldn't be placed ${DIAL_FAILURES_TO_PAUSE} times in a row, so the campaign paused. Try a test call from the agent, then Resume.`);
      }
    }
    return true;
  }

  // ---- who's in it ----

  /** The campaign's audience as a database filter: its list and conditions, people with a number we can dial, minus the do-not-call list. */
  private async audienceFilter(c: ReturnType<typeof campaignOut>, ctx: Ctx, extra: FilterQuery<Row<"Contact">>[] = []): Promise<FilterQuery<Row<"Contact">>> {
    const base = await this.people.filterFor(ctx.ws, { search: "", list: c.audience.list, filter: c.audience.filter });
    return { $and: [base, { phoneE164: { $type: "string", $nin: [...ctx.dnc] } }, ...extra] } as FilterQuery<Row<"Contact">>;
  }

  /** Add people (once each per round). Returns how many were new. */
  private async add(c: CampaignRow, ids: Types.ObjectId[], round: string, nextAttemptAt: Date, waitReason = ""): Promise<number> {
    if (!ids.length) return 0;
    const res = await this.enrollments.bulkWrite(
      ids.map((contactId) => ({ updateOne: { filter: { campaignId: c._id, contactId, round }, update: { $setOnInsert: { workspaceId: c.workspaceId, campaignId: c._id, contactId, round, state: "waiting", attempt: 0, nextAttemptAt, waitReason } }, upsert: true } })),
      { ordered: false },
    );
    return res.upsertedCount;
  }

  private async addAll(c: CampaignRow, filter: FilterQuery<Row<"Contact">>, round: string, at: Date, waitReason = ""): Promise<number> {
    let added = 0;
    let batch: Types.ObjectId[] = [];
    for await (const row of this.contacts.find(filter, { _id: 1 }).sort({ _id: 1 }).lean().cursor({ batchSize: 1000 })) {
      batch.push(row._id);
      if (batch.length === 500) {
        added += await this.add(c, batch, round, at, waitReason);
        batch = [];
      }
    }
    return added + (await this.add(c, batch, round, at, waitReason));
  }

  private async enrol(c: CampaignRow, cfg: ReturnType<typeof campaignOut>, ctx: Ctx, now: Date) {
    const tz = ctx.settings.timezone;
    if (cfg.mode === "once") {
      if (c.enrolledAt) return; // fixed at the first start
      const at = startInstant(cfg.startAt, tz) ?? now;
      const n = await this.addAll(c, await this.audienceFilter(cfg, ctx), "", at, at.getTime() > now.getTime() ? "start_time" : "");
      await this.campaigns.updateOne({ _id: c._id }, { $set: { enrolledAt: now } });
      this.log.log(`campaign ${String(c._id)}: ${n} people to call`);
      this.live.emit(c.workspaceId, { type: "campaign", id: String(c._id) });
      return;
    }
    if (c.scannedAt && now.getTime() - c.scannedAt.getTime() < SCAN_MS) return;
    const full = !c.fullScanAt || now.getTime() - c.fullScanAt.getTime() >= FULL_SCAN_MS;
    // Between full passes, only people added or changed since the last look (2 minutes of overlap).
    const changed: FilterQuery<Row<"Contact">>[] = full || !c.scannedAt ? [] : [{ updatedAt: { $gte: new Date(c.scannedAt.getTime() - 2 * 60_000) } }];
    const t = cfg.trigger;
    if (t.kind === "webhook") return; // people arrive through its link (campaign-triggers.ts), not from the audience
    let added = 0;
    const set: Record<string, unknown> = { scannedAt: now, ...(full ? { fullScanAt: now } : {}) };
    if (t.kind === "added") {
      added = await this.addAll(c, await this.audienceFilter(cfg, ctx, changed), "", now);
    } else if (t.kind === "field_change") {
      added = await this.enrolChanges(c, cfg, ctx, t.field, t.becomes, set);
    } else if (t.kind === "date_field") {
      // Due today or yesterday (a day's grace for a window that was shut), in the workspace's calendar.
      const today = localTime(now, tz).date;
      const yesterday = localTime(new Date(now.getTime() - DAY), tz).date;
      const filter = await this.audienceFilter(cfg, ctx, [{ [`fields.${t.field}`]: { $exists: true } }]);
      const byDay = new Map<string, Types.ObjectId[]>();
      for await (const row of this.contacts.find(filter).sort({ _id: 1 }).lean().cursor({ batchSize: 1000 })) {
        const due = dueDate(t, contactOut(row));
        if (!due) continue;
        const day = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
        if (day === today || day === yesterday) byDay.set(day, [...(byDay.get(day) ?? []), row._id]);
      }
      for (const [day, ids] of byDay) added += await this.add(c, ids, day, zonedInstant(`${day}T00:00`, tz) ?? now);
    } else if (t.kind === "schedule") {
      const r = scheduleRound(t.every, t.time, now, tz);
      if (r.startsAt && c.round !== r.key && now.getTime() >= r.startsAt.getTime()) {
        added = await this.addAll(c, await this.audienceFilter(cfg, ctx), r.key, r.startsAt);
        set.round = r.key;
      }
    }
    await this.campaigns.updateOne({ _id: c._id }, { $set: set });
    if (added) {
      this.log.log(`campaign ${String(c._id)}: ${added} new people to call`);
      this.live.emit(c.workspaceId, { type: "campaign", id: String(c._id) });
    }
  }

  /**
   * "When a field changes to X": people whose field CHANGED to X after the campaign started (the
   * change log, common/contact-changes.ts), still in its audience. Each such change is a new round,
   * so someone who goes Sold → Lost → Sold is called again (the weekly cap still applies).
   */
  private async enrolChanges(c: CampaignRow, cfg: ReturnType<typeof campaignOut>, ctx: Ctx, field: string, becomes: string, set: Record<string, unknown>): Promise<number> {
    const start = Types.ObjectId.createFromTime(Math.floor((c.startedAt ?? c.createdAt).getTime() / 1000));
    // Ids written in the same second by the API and the worker aren't in order, so a row can land just behind
    // the cursor (review 2026-12-02). Each pass reads again from CHANGE_OVERLAP_S before it (never before the start):
    // a change already enrolled is the same round (`change:<id>`), so reading it twice adds nobody twice.
    const since = c.changeCursor ? Types.ObjectId.createFromTime(Math.floor(Math.max(c.changeCursor.getTimestamp().getTime() / 1000 - CHANGE_OVERLAP_S, start.getTimestamp().getTime() / 1000))) : start;
    const rows = await this.changeLog.find({ workspaceId: ctx.ws, field, _id: { $gt: since } }).sort({ _id: 1 }).limit(2000).lean();
    if (!rows.length) return 0;
    const last = rows[rows.length - 1]._id;
    if (!c.changeCursor || String(last) > String(c.changeCursor)) set.changeCursor = last;
    const hits = rows.filter((r) => sameValue(r.to ?? "", becomes) && !sameValue(r.from ?? "", becomes));
    if (!hits.length) return 0;
    const inAudience = new Set((await this.contacts.find(await this.audienceFilter(cfg, ctx, [{ _id: { $in: hits.map((h) => h.contactId) } }]), { _id: 1 }).lean()).map((p) => String(p._id)));
    let added = 0;
    for (const h of hits) if (inAudience.has(String(h.contactId))) added += await this.add(c, [h.contactId], `change:${String(h._id)}`, this.now());
    return added;
  }

  // ---- after a call ----

  /** A campaign call has ended: move its person on, count it, write back, follow up, log. Acted on once per call. */
  async callEnded(callId: Types.ObjectId, now = this.now()): Promise<void> {
    const call = await this.calls.findOneAndUpdate({ _id: callId, enrollmentId: { $type: "objectId" }, live: false, settled: false }, { $set: { settled: true } }, { new: true }).lean();
    if (!call?.campaignId || !call.enrollmentId) return;
    const c = await this.campaigns.findById(call.campaignId).lean();
    if (!c) return;
    const cfg = campaignOut(c);
    const answered = reached(call.endReason);

    // Call-backs and follow-ups are booked BEFORE this try is marked done (review 2026-12-02): a "call everyone
    // once" campaign checks for anyone left to call, and in between it could finish without them.
    const callBack = answered && Boolean(call.contactId) && call.outcome === "call_back_later";
    if (answered && call.contactId) {
      // They asked to be called back (owner 2026-12-01): one call at the time they asked for, past the campaign's
      // own hours and the weekly limit. No time given: the campaign's
      // retry gap, inside its hours. It replaces any follow-up set for "call back later".
      if (callBack) {
        const at = call.callBackAt ?? new Date(now.getTime() + cfg.retryHours * 3_600_000);
        await this.enrollments.updateOne(
          { campaignId: c._id, contactId: call.contactId, round: `callback:${String(call._id)}` },
          { $setOnInsert: { workspaceId: c.workspaceId, source: "call_back", waitReason: "call_back", state: "waiting", attempt: 0, nextAttemptAt: at, callNow: Boolean(call.callBackAt), agentId: null } },
          { upsert: true },
        );
      }

      // Follow-up calls for this outcome (texts can't be sent yet; a campaign with one can't start).
      for (const f of cfg.followUps) {
        if (f.action !== "call" || f.outcome !== call.outcome || callBack) continue;
        await this.enrollments.updateOne(
          { campaignId: c._id, contactId: call.contactId, round: `after:${String(call._id)}:${f.id}` },
          { $setOnInsert: { workspaceId: c.workspaceId, source: "follow_up", waitReason: f.afterDays ? "follow_up" : "", state: "waiting", attempt: 0, nextAttemptAt: new Date(now.getTime() + f.afterDays * DAY), agentId: f.agentId && f.agentId !== cfg.agentId && Types.ObjectId.isValid(f.agentId) ? new Types.ObjectId(f.agentId) : null } },
          { upsert: true },
        );
      }
    }

    const next = afterAttempt({ endReason: call.endReason ?? "failed", outcome: call.outcome ?? "", attempt: call.attempt ?? 1, attempts: cfg.attempts, retryHours: cfg.retryHours, now });
    await this.enrollments.updateOne(
      { _id: call.enrollmentId, attempt: call.attempt, state: { $in: ["dialling", "calling"] } },
      next.state === "waiting" ? { $set: { state: "waiting", nextAttemptAt: next.nextAttemptAt, lastCallId: call._id, lockedUntil: null, waitReason: "retry" } } : { $set: { state: "done", result: next.result, lastCallId: call._id, lockedUntil: null } },
    );
    await this.campaigns.updateOne({ _id: c._id }, { $inc: { called: 1, answered: answered ? 1 : 0 } });
    this.live.emit(c.workspaceId, { type: "campaign", id: String(c._id) });
    if (call.contactId) await this.contacts.updateOne({ _id: call.contactId }, { $set: { lastCallAt: call.startedAt, lastOutcome: answered ? call.outcome || "done" : call.endReason } });
    // Every finished call goes to the campaign's webhook, answered or not (retried by the jobs queue).
    if (cfg.webhook.trim()) void this.jobs.enqueue("send-webhook", { callId: String(call._id) }, `webhook-${String(call._id)}`).catch((err) => this.log.warn(`webhook for call ${String(call._id)}: ${err instanceof Error ? err.message : err}`));
    if (!answered || !call.contactId) return;

    // Answers saved to the contact's fields (typed, like any edit).
    if (cfg.writeBacks.length) {
      const saved = (call.saved ?? {}) as Record<string, string>;
      const defs = await this.data.defs(c.workspaceId);
      const $set: Record<string, unknown> = {};
      for (const w of cfg.writeBacks) {
        const raw = saved[w.from];
        if (raw === undefined || raw === "") continue;
        const value = storeValue(raw, defs.find((d) => d.key === w.to)?.type ?? "text");
        if (value !== undefined) $set[`fields.${w.to}`] = value;
      }
      if (Object.keys($set).length) {
        const before = await this.contacts.findById(call.contactId, { fields: 1 }).lean();
        await this.contacts.updateOne({ _id: call.contactId, workspaceId: c.workspaceId }, { $set, $inc: { version: 1 } });
        const after = { ...((before?.fields ?? {}) as Record<string, unknown>), ...Object.fromEntries(Object.entries($set).map(([k, v]) => [k.slice("fields.".length), v])) };
        await this.changes.record(c.workspaceId, [{ contactId: call.contactId, before: (before?.fields ?? {}) as Record<string, unknown>, after }], "call");
      }
    }

    // "Log each call in …": the connected CRMs the campaign names (in the background).
    const crms = cfg.logTo.filter((id) => (CRMS as readonly string[]).includes(id));
    if (crms.length) void this.logToCrms(call, crms);
  }

  /** The workspace's webhook signing secret, made the first time it's needed. */
  async secretOf(ws: Types.ObjectId): Promise<string> {
    const w = await this.workspaces.findById(ws, { webhookSecret: 1 }).select("+webhookSecret").lean();
    if (w?.webhookSecret) return w.webhookSecret;
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    // Two at once: the first one written wins and both read it back.
    await this.workspaces.updateOne({ _id: ws, webhookSecret: { $exists: false } }, { $set: { webhookSecret: secret } });
    return (await this.workspaces.findById(ws, { webhookSecret: 1 }).select("+webhookSecret").lean())?.webhookSecret ?? secret;
  }

  /** POST the call's record to the campaign's webhook, signed. Throws on a refusal so the queue tries again (3 tries, backing off). */
  private async sendWebhook(callId: Types.ObjectId) {
    const call = await this.calls.findById(callId).lean();
    if (!call?.campaignId) return;
    const c = await this.campaigns.findById(call.campaignId).lean();
    const url = c ? campaignOut(c).webhook.trim() : "";
    if (!c || !url) return;
    const contact = call.contactId ? await this.contacts.findById(call.contactId).lean() : null;
    const person = contact ? contactOut(contact) : null;
    const body = JSON.stringify({
      event: "call.ended",
      campaign: { id: String(c._id), name: campaignOut(c).name },
      call: { id: String(call._id), startedAt: call.startedAt.toISOString(), durationSec: call.durationSec ?? 0, attempt: call.attempt ?? 1, answered: reached(call.endReason), endReason: call.endReason ?? null, outcome: call.outcome ?? "", summary: call.summary ?? "", answers: call.saved ?? {}, to: call.toNumber ?? null, from: call.fromNumber ?? null, callBackAt: call.callBackAt ? call.callBackAt.toISOString() : null, recordingUrl: (call.recording as { url?: string } | null)?.url ?? null },
      contact: person ? { id: person.id, name: person.name, phone: person.phone, email: person.email ?? null, fields: person.fields } : null,
    });
    const signature = webhookSignature(await this.secretOf(c.workspaceId), body, Math.floor(Date.now() / 1000));
    const res = await this.webhookPost(url, { body, headers: { "content-type": "application/json", "user-agent": "Minti-Webhooks/1.0", "x-minti-event": "call.ended", "x-minti-signature": signature } });
    if (res.status < 200 || res.status >= 300) throw new Error(`the webhook answered ${res.status}`);
    await this.calls.updateOne({ _id: call._id }, { $push: { transcript: { who: "action", text: `Campaign: sent to your webhook (${res.status})` } } });
  }

  private async logToCrms(call: Row<"Call">, providers: string[]) {
    const draft = await this.voice.draftOf(call);
    if (!draft) return;
    const lines = [];
    for (const provider of providers) {
      const text = await this.voice.saveToCrm(call, draft, provider, { outcome: call.outcome ?? "", summary: call.summary ?? "", saved: (call.saved ?? {}) as Record<string, string>, keys: dataSchema(draft).map((s) => s.key) });
      lines.push({ who: "action", text: `Campaign: ${text}` });
    }
    await this.calls.updateOne({ _id: call._id }, { $push: { transcript: { $each: lines } } });
  }
}
