// Campaigns. Audiences are counted in the database (core rules → MongoDB,
// minus the do-not-call list and numbers that can't be dialled). Starting runs
// core campaignIssues on the server; the calls themselves are placed by
// CampaignRunner. While running, the agent, audience, timing and trigger are
// locked: pause first (roadmap §2.2).

import { Body, Controller, Delete, Get, Param, Patch, Post } from "@nestjs/common";
import { CampaignPreview } from "./campaign-preview";
import { CampaignRunner } from "./campaign-runner";
import { CampaignTriggers } from "./campaign-triggers";
import { InjectModel } from "@nestjs/mongoose";
import { campaignChanges, campaignIssues, defaultCampaign, dueDate } from "@outreach/core/campaign";
import { campaignZone, contactZone, realCallTime, SKIP_UNKNOWN_ZONE, startInstant } from "@outreach/core/dialing";
import { readTimezone } from "@outreach/core/timezones";

/** People counted for the time zone breakdown (bigger audiences show the first this many). */
const ZONE_COUNT_MAX = 20_000;
/** Progress works out the real call time of this many of the soonest due, then shows the first five. */
const SOON_LOOKED_AT = 50;

/** A campaign's zone for people whose own can't be told: "skip", or a zone it can read (stored in its current spelling). */
function withUnknownZone<T extends { unknownZone?: string }>(config: T): T {
  if (config.unknownZone === "") {
    const { unknownZone: _drop, ...rest } = config; // "" = back to the workspace's zone
    return rest as T;
  }
  if (config.unknownZone === undefined || config.unknownZone === SKIP_UNKNOWN_ZONE) return config;
  const zone = readTimezone(config.unknownZone);
  if (!zone) throw unprocessable(`"${config.unknownZone}" isn't a time zone.`);
  return { ...config, unknownZone: zone };
}
import { countryOfZone, dncSet } from "@outreach/core/phone";
import { CampaignInputSchema } from "@outreach/core/schemas";
import type { Campaign } from "@outreach/core/types";
import type { FilterQuery, Types } from "mongoose";
import { z } from "zod";
import { Ctx, Roles } from "../../common/decorators";
import { conflict, notFound, unprocessable } from "../../common/errors";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { campaignOut } from "../../common/serialize";
import { saveVersioned } from "../../common/versioned";
import { WorkspaceData } from "../../common/workspace-data";
import { parse } from "../../common/zod";
import type { M, Row } from "../../db/models";
import { ContactsService, contactOut } from "../contacts/contacts.service";
import { BillingService } from "../billing/billing.service";
import { WebhookSender } from "../notifications/webhook-sender";

const V = z.object({ version: z.number().int() });

@Controller("w/:ws/campaigns")
export class CampaignsController {
  constructor(
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("Enrollment") private readonly enrollments: M<"Enrollment">,
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    private readonly people: ContactsService,
    private readonly billing: BillingService,
    private readonly data: WorkspaceData,
    private readonly runner: CampaignRunner,
    private readonly triggers: CampaignTriggers,
    private readonly webhooks: WebhookSender,
    private readonly previews: CampaignPreview,
  ) {}

  /** The secret that signs campaign webhooks (X-Minti-Signature), for the receiver to check them. Made on first use. */
  @Get("webhook-secret")
  @Roles("owner", "admin")
  async webhookSecret(@Ctx() ctx: RequestContext) {
    return { secret: await this.webhooks.secretOf(ctx.workspaceId!) };
  }

  /** Who the campaign would call right now, and who it skips and why. */
  private async audience(ws: Types.ObjectId, c: Pick<Campaign, "audience"> & Partial<Pick<Campaign, "contactTimezone" | "unknownZone">>) {
    const settings = await this.data.settings(ws);
    const dnc = [...dncSet(settings.doNotCall, countryOfZone(settings.timezone))];
    const base = await this.people.filterFor(ws, { search: "", list: c.audience.list, filter: c.audience.filter });
    const [included, badPhone, doNotCall] = await Promise.all([
      this.contacts.countDocuments({ $and: [base, { phoneE164: { $type: "string", $nin: dnc } }] } as FilterQuery<Row<"Contact">>),
      this.contacts.countDocuments({ $and: [base, { phoneE164: null }] } as FilterQuery<Row<"Contact">>),
      dnc.length ? this.contacts.countDocuments({ $and: [base, { phoneE164: { $in: dnc } }] } as FilterQuery<Row<"Contact">>) : 0,
    ]);
    const filter = { $and: [base, { phoneE164: { $type: "string", $nin: dnc } }] } as FilterQuery<Row<"Contact">>;
    return { count: included, skipped: { doNotCall, badPhone }, filter, zones: c.contactTimezone ? await this.zonesOf(filter, c.unknownZone || settings.timezone) : null };
  }

  /**
   * Whose clock each person is called on (owner 2026-12-04: "140 by their time zone · 6 by their number · 2 unknown"),
   * shown before a campaign starts. `unknown` = people called on the campaign's zone for unknown people (or skipped).
   */
  private async zonesOf(filter: FilterQuery<Row<"Contact">>, unknown: string) {
    const out = { contact: 0, number: 0, unknown: 0, skip: unknown === SKIP_UNKNOWN_ZONE, counted: 0 };
    const cursor = this.contacts.find(filter, { timezone: 1, phoneE164: 1 }).limit(ZONE_COUNT_MAX).lean().cursor();
    for await (const p of cursor) {
      const { from } = contactZone({ timezone: p.timezone, phoneE164: p.phoneE164 }, unknown);
      if (from === "contact") out.contact++;
      else if (from === "number") out.number++;
      else out.unknown++;
      out.counted++;
    }
    return out;
  }

  private async load(ws: Types.ObjectId, id: string) {
    const c = await this.campaigns.findOne({ _id: oid(id, "That campaign"), workspaceId: ws, deletedAt: null }).lean();
    if (!c) throw notFound("That campaign");
    return c;
  }

  private async issues(ws: Types.ObjectId, c: Campaign) {
    const [flows, defs, settings, aud, nums] = await Promise.all([this.data.callingFlows(ws), this.data.defs(ws), this.data.settings(ws), this.audience(ws, { audience: c.audience }), this.numbers.find({ workspaceId: ws }, { _id: 1, shared: 1, provider: 1, status: 1 }).lean()]);
    return campaignIssues(c, { flows, defs, audienceCount: aud.count, workspace: settings, numbers: nums.map((n) => ({ id: String(n._id), shared: n.shared, real: n.provider === "telnyx" && n.status === "active" && !n.shared })) });
  }

  @Get()
  async list(@Ctx() ctx: RequestContext) {
    const rows = (await this.campaigns.find({ workspaceId: ctx.workspaceId, deletedAt: null }).sort({ createdAt: -1 }).lean()).map(campaignOut);
    return Promise.all(rows.map(async (c) => ({ ...c, audienceCount: (await this.audience(ctx.workspaceId!, c)).count, firstIssue: (await this.issues(ctx.workspaceId!, c))[0] ?? null })));
  }

  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { agentId, name, config: given } = parse(z.object({ agentId: z.string().max(64), name: z.string().max(120).optional(), config: CampaignInputSchema.omit({ agentId: true, name: true }).partial().optional() }), body ?? {});
    const { id: _i, status: _s, called: _c, answered: _a, createdAt: _t, ...usual } = defaultCampaign(agentId);
    const config = withUnknownZone(parse(CampaignInputSchema, { ...usual, ...given, name: name || usual.name }));
    const doc = await this.campaigns.create({ workspaceId: ctx.workspaceId, config });
    return campaignOut(doc.toObject());
  }

  /** Audience and start checks for a campaign as it is on screen now (before its edits have saved). */
  @Post("check")
  async check(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { config: raw, status } = parse(z.object({ config: CampaignInputSchema, status: z.enum(["draft", "running", "paused", "done"]).default("draft") }), body);
    const config = withUnknownZone(raw);
    const c = { ...config, id: "check", status, called: 0, answered: 0, createdAt: new Date().toISOString() } as Campaign;
    const aud = await this.audience(ctx.workspaceId!, c);
    return { audienceCount: aud.count, skipped: aud.skipped, zones: aud.zones, issues: await this.issues(ctx.workspaceId!, c), upcoming: await this.dueSoon(ctx.workspaceId!, c, aud.filter) };
  }

  @Get(":id")
  async get(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const c = campaignOut(await this.load(ctx.workspaceId!, id));
    const aud = await this.audience(ctx.workspaceId!, c);
    return { ...c, audienceCount: aud.count, skipped: aud.skipped, zones: aud.zones, issues: await this.issues(ctx.workspaceId!, c) };
  }

  @Patch(":id")
  async save(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { version, ...patch } = parse(V.merge(CampaignInputSchema.partial()), body);
    const current = await this.load(ctx.workspaceId!, id);
    const config = withUnknownZone(parse(CampaignInputSchema, { ...(current.config as object), ...patch }));
    // A running campaign can't be changed at all (owner 2026-12-18: "Call any time" could still be switched on the
    // running Walletly campaign): pause it, edit, and Resume says what changed. Sending it as it is still answers.
    if (current.status === "running") {
      const changed = campaignChanges(current.config as Partial<Campaign>, config as Partial<Campaign>);
      if (changed.length) throw conflict("It's calling right now. Pause it to make changes.", { changed });
      return campaignOut(current);
    }
    const saved = campaignOut(await saveVersioned(this.campaigns, { _id: current._id, workspaceId: ctx.workspaceId! }, version, { $set: { config } }, campaignOut, "That campaign"));
    // A looser limit or "Call any time" takes effect at once for people already waiting.
    const before = current.config as { maxPerWeek?: number; anyTime?: boolean; startAt?: string | null };
    if (config.maxPerWeek !== before.maxPerWeek) await this.runner.recheckWeekly(current._id);
    // People already lined up wait for a changed start time (runner retimeStart).
    if (current.enrolledAt && config.mode === "once" && (config.startAt ?? null) !== (before.startAt ?? null)) {
      const settings = await this.data.settings(ctx.workspaceId!);
      await this.runner.retimeStart(current._id, startInstant(config.startAt, settings.timezone));
    }
    if (Boolean(config.anyTime) !== Boolean(before.anyTime)) await this.runner.recheckHours(current._id);
    return saved;
  }

  /** What Start would do now, worked out person by person (campaign-preview.ts), with the seal an assistant starts it by. */
  private async wouldDo(ws: Types.ObjectId, row: Row<"Campaign">) {
    const c = campaignOut(row);
    const [settings, flows, aud, nums] = await Promise.all([this.data.settings(ws), this.data.callingFlows(ws), this.audience(ws, c), this.numbers.find({ workspaceId: ws }, { e164: 1 }).lean()]);
    const agent = flows.find((f) => f.id === c.agentId);
    const preview = await this.previews.of(row, aud.filter, settings);
    const from = nums.find((n) => String(n._id) === agent?.numberId)?.e164 ?? null;
    const about = [String(row._id), row.version, agent?.publishedVersion ?? null, from, settings.timezone, aud.count, preview.people, preview.who];
    return { c, agent, preview, from, skipped: aud.skipped, filter: aud.filter, about };
  }

  @Get(":id/preview")
  async preview(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const row = await this.load(ctx.workspaceId!, id);
    const { c, agent, preview, from, skipped, filter, about } = await this.wouldDo(ctx.workspaceId!, row);
    const { who: _w, ...shown } = preview;
    const issues = row.status === "running" ? [] : await this.issues(ctx.workspaceId!, c);
    return {
      ...shown,
      campaign: c,
      skipped,
      from,
      agent: agent ? { name: agent.name, welcome: agent.greeting } : null,
      issues,
      upcoming: await this.dueSoon(ctx.workspaceId!, c, filter),
      seal: issues.length || row.status === "running" || row.status === "done" ? null : this.previews.seal(about),
    };
  }

  /** `seal` (an assistant's start): from a preview, and only while what that preview showed still holds. */
  @Post(":id/start")
  async start(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { version, seal } = parse(V.extend({ seal: z.string().max(80).optional() }), body);
    const current = await this.load(ctx.workspaceId!, id);
    if (seal !== undefined && !this.previews.holds(seal, (await this.wouldDo(ctx.workspaceId!, current)).about)) throw conflict("What it would do has changed since that preview, or the preview is over an hour old, so nothing was started.");
    if (current.status === "done") throw unprocessable("This campaign has called everyone it was going to. Make a new one to call them again.");
    const issues = await this.issues(ctx.workspaceId!, campaignOut(current));
    if (issues.length) throw unprocessable("Fix these before starting.", { issues });
    await this.billing.assertSubscribed(ctx.workspaceId!); // minutes used up is fine: it waits for the renewal
    // The runner places the calls from here on (within a few seconds). Hours may have changed while it was paused.
    await this.runner.recheckHours(current._id);
    return campaignOut(await saveVersioned(this.campaigns, { _id: current._id, workspaceId: ctx.workspaceId! }, version, { $set: { status: "running", pausedReason: null, startedAt: current.startedAt ?? new Date(), ranWith: current.config } }, campaignOut, "That campaign"));
  }

  @Post(":id/pause")
  async pause(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { version } = parse(V, body);
    const current = await this.load(ctx.workspaceId!, id);
    return campaignOut(await saveVersioned(this.campaigns, { _id: current._id, workspaceId: ctx.workspaceId! }, version, { $set: { status: "paused", pausedReason: null } }, campaignOut, "That campaign"));
  }

  /** "From another app": the link a GHL workflow step calls (made on first use). Anyone with it can queue calls, so admins only. */
  @Get(":id/link")
  @Roles("owner", "admin")
  async link(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return { url: await this.triggers.linkOf(ctx.workspaceId!, oid(id, "That campaign")) };
  }

  /** A new link: the old one stops working at once (if it leaked, or someone left). */
  @Post(":id/link/new")
  @Roles("owner", "admin")
  async newLink(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return { url: await this.triggers.linkOf(ctx.workspaceId!, oid(id, "That campaign"), true) };
  }

  /** "Call now" for one person waiting in a running campaign (the Up next list). */
  @Post(":id/people/:eid/call-now")
  async callNow(@Ctx() ctx: RequestContext, @Param("id") id: string, @Param("eid") eid: string) {
    const c = await this.load(ctx.workspaceId!, id);
    if (c.status !== "running") throw conflict("Start or resume the campaign first.");
    // Minutes used up (or no subscription): say so instead of showing "Calling…" for a call that won't ring (review 2026-12-02).
    await this.billing.assertCanCall(ctx.workspaceId!);
    if (!(await this.runner.callNow(c._id, oid(eid, "That person")))) throw conflict("They aren't waiting any more: they may be on the phone already.");
    return { ok: true };
  }

  /** How far it's got: people by state, how the finished ones ended, who's next, the latest calls. */
  @Get(":id/progress")
  async progress(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const c = await this.load(ctx.workspaceId!, id);
    const [states, results, next, recent, soon, settings] = await Promise.all([
      this.enrollments.aggregate<{ _id: string; n: number }>([{ $match: { campaignId: c._id } }, { $group: { _id: "$state", n: { $sum: 1 } } }]),
      this.enrollments.aggregate<{ _id: string; n: number }>([{ $match: { campaignId: c._id, state: { $in: ["done", "skipped"] } } }, { $group: { _id: "$result", n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
      this.enrollments.findOne({ campaignId: c._id, state: "waiting" }, { nextAttemptAt: 1 }).sort({ nextAttemptAt: 1 }).lean(),
      this.calls.find({ campaignId: c._id }, { transcript: 0, config: 0 }).sort({ startedAt: -1 }).limit(8).lean(),
      this.enrollments.find({ campaignId: c._id, state: "waiting" }, { contactId: 1, nextAttemptAt: 1, waitReason: 1, callNow: 1 }).sort({ nextAttemptAt: 1 }).limit(SOON_LOOKED_AT).lean(),
      this.data.settings(ctx.workspaceId!),
    ]);
    const cfg = campaignOut(c);
    // Use the scheduling zone for window waits and the contact's local time for other waits.
    const soonPeople = await this.contacts.find({ _id: { $in: soon.map((e) => e.contactId) } }, { name: 1, phoneE164: 1, timezone: 1 }).lean();
    // When each will really be rung (core realCallTime: their due time moved into the campaign's days and hours in their
    // zone, as the runner checks before a call), soonest first. The due time alone showed a start at 4 pm their time
    // with hours of 10 to 1 (owner 2026-12-21).
    const now = new Date();
    const window = { days: cfg.days, startHour: cfg.startHour, endHour: cfg.endHour };
    const upNext = soon
      .map((e) => {
        const p = soonPeople.find((x) => String(x._id) === String(e.contactId));
        const zone = campaignZone({ ...cfg, unknownZone: cfg.unknownZone === SKIP_UNKNOWN_ZONE ? undefined : cfg.unknownZone }, { timezone: p?.timezone, phoneE164: p?.phoneE164 }, settings.timezone) ?? settings.timezone;
        const due = e.nextAttemptAt;
        const real = realCallTime({ at: due, now, anyTime: Boolean(cfg.anyTime), callNow: Boolean(e.callNow), window, zone }) ?? due;
        const moved = real.getTime() > Math.max(due.getTime(), now.getTime());
        return { id: String(e._id), name: p?.name ?? "", at: real.toISOString(), zone, reason: moved ? "campaign_hours" : (e.waitReason ?? "") };
      })
      .sort((a, b) => a.at.localeCompare(b.at));
    const nextAt = upNext[0]?.at ?? next?.nextAttemptAt?.toISOString() ?? null;
    const count = (k: string) => states.find((s) => s._id === k)?.n ?? 0;
    const people = await this.contacts.find({ _id: { $in: recent.flatMap((r) => (r.contactId ? [r.contactId] : [])) }, workspaceId: ctx.workspaceId }, { name: 1, phone: 1 }).lean();
    return {
      status: c.status,
      pausedReason: c.status === "paused" ? (c.pausedReason ?? null) : null,
      people: states.reduce((n, s) => n + s.n, 0),
      waiting: count("waiting"),
      calling: count("dialling") + count("calling"),
      done: count("done"),
      skipped: count("skipped"),
      results: results.map((r) => ({ result: r._id || "done", n: r.n })),
      nextAt,
      nextZone: upNext[0]?.zone ?? null,
      called: c.called,
      answered: c.answered,
      upNext: upNext.slice(0, 5),
      recent: recent.map((r) => ({ id: String(r._id), contact: people.find((p) => String(p._id) === String(r.contactId))?.name ?? "", startedAt: r.startedAt.toISOString(), live: Boolean(r.live), outcome: r.outcome ?? "", endReason: r.endReason ?? null, attempt: r.attempt ?? 1, durationSec: r.durationSec ?? 0 })),
    };
  }

  @Delete(":id")
  async remove(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const res = await this.campaigns.updateOne({ _id: oid(id, "That campaign"), workspaceId: ctx.workspaceId, deletedAt: null }, { $set: { deletedAt: new Date(), status: "done" } });
    if (!res.matchedCount) throw notFound("That campaign");
    return { deleted: true };
  }

  /** For "Keep calling around a date": who's due in the next 60 days, soonest first. */
  @Get(":id/upcoming")
  async upcoming(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const c = campaignOut(await this.load(ctx.workspaceId!, id));
    const aud = await this.audience(ctx.workspaceId!, c);
    return this.dueSoon(ctx.workspaceId!, c, aud.filter);
  }

  private async dueSoon(_ws: Types.ObjectId, c: Campaign, filter: FilterQuery<Row<"Contact">>) {
    if (c.mode !== "always" || c.trigger.kind !== "date_field" || !c.trigger.field) return { total: 0, next: [] };
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const horizon = today + 60 * 86_400_000;
    const due: { contact: { id: string; name: string }; due: string }[] = [];
    for await (const row of this.people.cursor({ $and: [filter, { [`fields.${c.trigger.field}`]: { $exists: true } }] } as FilterQuery<Row<"Contact">>)) {
      const contact = contactOut(row);
      const d = dueDate(c.trigger, contact);
      if (d && d.getTime() >= today && d.getTime() <= horizon) due.push({ contact: { id: contact.id, name: contact.name }, due: d.toISOString() });
    }
    due.sort((a, b) => a.due.localeCompare(b.due));
    return { total: due.length, next: due.slice(0, 10) };
  }
}
