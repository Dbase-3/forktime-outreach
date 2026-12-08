// "From another app" (owner 2026-11-26, re-raised 12-01): a campaign's secret
// link that a GHL workflow step (or Zapier, a form…) calls with a lead. GHL owns
// the timing if it wants (a step at 5 min, 1 week, 1 month, 3 months, each
// calling the link), or calls once and the campaign's own retries and follow-ups
// do the rest. Either way the call itself keeps every campaign rule: calling
// hours in the person's zone, retries, the weekly cap, the do-not-call list.
//
// One request = find or create the contact by phone (their name, email and any
// matching fields filled in), then one enrolment, due after the asked delay, with
// the purpose for the agent. A repeat for someone already waiting (or enrolled in
// the last 10 minutes) is "already_queued", never a second call.

import { riskyDestination } from "@outreach/core/phone-risk";
import { randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { countryOfZone, dncSet, toE164 } from "@outreach/core/phone";
import { readTriggerRequest } from "@outreach/core/webhook-payload";
import type { FieldDef } from "@outreach/core/types";
import { Types } from "mongoose";
import { ContactChanges } from "../../common/contact-changes";
import { ApiError, conflict, notFound, unprocessable } from "../../common/errors";
import { LiveEvents } from "../../common/live-events";
import { campaignOut } from "../../common/serialize";
import { WorkspaceData } from "../../common/workspace-data";
import { ENV, type Env } from "../../config/env";
import type { M } from "../../db/models";
import { storeValue } from "../contacts/typed-fields";

const DEDUPE_MS = 10 * 60_000;
const PER_MINUTE = 120; // requests per link per minute

/** A field the sender named, by its key or its label, however they wrote it ("Car model", "car_model"). */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

@Injectable()
export class CampaignTriggers {
  private readonly log = new Logger("CampaignLinks");
  private readonly hits = new Map<string, { at: number; n: number }>();

  constructor(
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("Enrollment") private readonly enrollments: M<"Enrollment">,
    private readonly data: WorkspaceData,
    private readonly changes: ContactChanges,
    private readonly live: LiveEvents,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** The link another app calls for this campaign (made on first use). */
  async linkOf(ws: Types.ObjectId, campaignId: Types.ObjectId, renew = false): Promise<string> {
    const c = await this.campaigns.findOne({ _id: campaignId, workspaceId: ws, deletedAt: null }, { triggerToken: 1 }).select("+triggerToken").lean();
    if (!c) throw notFound("That campaign");
    let token = c.triggerToken;
    if (!token || renew) {
      token = randomBytes(24).toString("base64url");
      await this.campaigns.updateOne({ _id: c._id }, { $set: { triggerToken: token } });
    }
    return `${this.env.API_PUBLIC_URL ?? `${this.env.APP_URL}/api/v1`}/hooks/campaigns/${token}`;
  }

  private limited(token: string): boolean {
    const now = Date.now();
    const h = this.hits.get(token);
    if (!h || now - h.at > 60_000) {
      this.hits.set(token, { at: now, n: 1 });
      // Only real links are counted (looked up first), and only stale counts are dropped: junk tokens can't
      // fill the map and reset every link's limit (review 2026-12-02).
      if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (now - v.at > 60_000) this.hits.delete(k);
      return false;
    }
    return ++h.n > PER_MINUTE;
  }

  async receive(token: string, query: Record<string, unknown>, body: unknown, now = new Date()) {
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) throw notFound("That link");
    const c = await this.campaigns.findOne({ triggerToken: token, deletedAt: null }).lean();
    if (!c) throw notFound("That link");
    if (this.limited(token)) throw new ApiError(429, "too_many", "Too many requests to this link. Slow down and try again in a minute.");
    const cfg = campaignOut(c);
    if (cfg.mode !== "always" || cfg.trigger.kind !== "webhook") throw conflict("This campaign isn't set to take people from a link any more.");
    if (c.status === "draft") throw conflict("The campaign hasn't been started yet. Start it in Minti first.");
    if (c.status === "done") throw conflict("The campaign has finished.");

    const input = readTriggerRequest(query, body);
    if (input.problems.length) throw unprocessable(input.problems.join(" "), { problems: input.problems });
    const ws = c.workspaceId;
    const settings = await this.data.settings(ws);
    const country = countryOfZone(settings.timezone);
    const e164 = toE164(input.phone, country);
    if (!e164) throw unprocessable("That isn't a phone number that can be called. Send it with its country code, like +14165550123.");
    const risky = riskyDestination(e164);
    if (risky) throw unprocessable(risky);

    const defs = await this.data.defs(ws);
    const contact = await this.upsertContact(ws, e164, input, defs, cfg.audience.list?.trim() || null);
    if (dncSet(settings.doNotCall ?? [], country).has(e164)) return { status: "skipped", reason: "do_not_call", contactId: String(contact) };

    // One call at a time per person: someone already waiting, or sent in the last few minutes, isn't queued again.
    const recent = await this.enrollments.findOne({ campaignId: c._id, contactId: contact, $or: [{ state: { $in: ["waiting", "dialling", "calling"] } }, { createdAt: { $gte: new Date(now.getTime() - DEDUPE_MS) } }] }, { _id: 1, nextAttemptAt: 1, state: 1 }).lean();
    if (recent) return { status: "already_queued", contactId: String(contact), enrollmentId: String(recent._id) };

    const callAfter = new Date(now.getTime() + input.delayMinutes * 60_000);
    // The round is the 10-minute window: two requests at the same moment (GHL firing twice) hit the unique
    // {campaign, contact, round} index and only one is queued (review 2026-12-02: the check above isn't atomic).
    const fields = { workspaceId: ws, campaignId: c._id, contactId: contact, source: "link", purpose: input.purpose, consent: input.consent, state: "waiting", attempt: 0, nextAttemptAt: callAfter, waitReason: input.delayMinutes ? "delay" : "" };
    const window = `link:${Math.floor(now.getTime() / DEDUPE_MS)}`;
    let e;
    try {
      e = await this.enrollments.create({ ...fields, round: window });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      // Same window: queued twice at the same moment, unless that one is already over (then a round of its own).
      const other = await this.enrollments.findOne({ campaignId: c._id, contactId: contact, round: window }).lean();
      if (other && (["waiting", "dialling", "calling"].includes(other.state as string) || other.createdAt >= new Date(now.getTime() - DEDUPE_MS))) {
        return { status: "already_queued", contactId: String(contact), enrollmentId: String(other._id) };
      }
      e = await this.enrollments.create({ ...fields, round: `link:${new Types.ObjectId().toHexString()}` });
    }
    this.live.emit(ws, { type: "campaign", id: String(c._id) });
    this.log.log(`campaign ${String(c._id)}: ${e164.slice(0, -4)}•••• sent by a link${input.delayMinutes ? `, in ${input.delayMinutes} min` : ""}`);
    return { status: "queued", contactId: String(contact), enrollmentId: String(e._id), callAfter: callAfter.toISOString(), paused: c.status === "paused" };
  }

  /** Find the person by number, or add them; fill in what we didn't have; matching fields take the sent values. */
  private async upsertContact(ws: Types.ObjectId, e164: string, input: ReturnType<typeof readTriggerRequest>, defs: FieldDef[], list: string | null): Promise<Types.ObjectId> {
    const byName = new Map(defs.flatMap((d) => [[norm(d.key), d] as const, [norm(d.label), d] as const]));
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input.extra)) {
      const def = byName.get(norm(k));
      const value = def ? storeValue(v, def.type) : undefined;
      if (def && value !== undefined) fields[def.key] = value;
    }
    let existing = await this.contacts.findOne({ workspaceId: ws, phoneE164: e164, deletedAt: null }).lean();
    if (!existing) {
      let doc;
      try {
        doc = await this.contacts.create({ workspaceId: ws, name: input.name, phone: e164, phoneE164: e164, email: input.email || undefined, groups: list ? [list] : [], fields });
      } catch (err) {
        // Another request added them a moment ago, or a deleted contact still holds the number (the unique index
        // covers both): use that one, brought back if it was deleted (review 2026-12-02: this was a 500).
        if ((err as { code?: number }).code !== 11000) throw err;
        await this.contacts.updateOne({ workspaceId: ws, phoneE164: e164, deletedAt: { $ne: null } }, { $set: { deletedAt: null }, $inc: { version: 1 } });
        existing = await this.contacts.findOne({ workspaceId: ws, phoneE164: e164, deletedAt: null }).lean();
        if (!existing) throw err;
      }
      if (doc) {
        await this.changes.record(ws, [{ contactId: doc._id, before: null, after: fields }], "link");
        this.live.emit(ws, { type: "contacts" });
        return doc._id;
      }
    }
    if (!existing) throw new Error("unreachable");
    const $set: Record<string, unknown> = Object.fromEntries(Object.entries(fields).map(([k, v]) => [`fields.${k}`, v]));
    if (input.name && !existing.name) $set.name = input.name;
    if (input.email && !existing.email) $set.email = input.email;
    if (Object.keys($set).length || (list && !existing.groups?.includes(list))) {
      await this.contacts.updateOne({ _id: existing._id }, { ...(Object.keys($set).length ? { $set } : {}), ...(list ? { $addToSet: { groups: list } } : {}), $inc: { version: 1 } });
      if (Object.keys(fields).length) await this.changes.record(ws, [{ contactId: existing._id, before: (existing.fields ?? {}) as Record<string, unknown>, after: { ...((existing.fields ?? {}) as Record<string, unknown>), ...fields } }], "link");
      this.live.emit(ws, { type: "contacts" });
    }
    return existing._id;
  }
}
