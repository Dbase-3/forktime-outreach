// A number someone on a call gives for the person we need (owner 2026-12-12, "the Jay number"). The call model's
// save_referral sends it here (signed POST /runtime/calls/:id/referral):
//  - read in the country of the number this call is on (else the workspace's), refused when it can't be dialled,
//    is one we never ring, is the number this call is on, or is on the do-not-call list;
//  - found or added as a contact (name, the "Referrals" list, Referred by / Referral notes fields), never
//    overwriting a name or a referral it already has;
//  - on a campaign call, queued in that campaign (round `referral:<callId>`, source "referral", the referral words),
//    so the campaign's agent rings them in its hours; that call is told how we got the number, to say only if asked.
// The answer is always words for the model (and a transcript line), never an error.

import { Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { countryOfZone, dncSet, phoneParts, toE164 } from "@outreach/core/phone";
import { riskyDestination } from "@outreach/core/phone-risk";
import { REFERRALS_PER_CALL, REFERRAL_FIELDS, REFERRAL_LIST, referralWords } from "@outreach/core/referral";
import { Types } from "mongoose";
import { z } from "zod";
import { notFound } from "../../common/errors";
import { LiveEvents } from "../../common/live-events";
import { WorkspaceData } from "../../common/workspace-data";
import { parse } from "../../common/zod";
import type { M } from "../../db/models";
import { VoiceService, theirNumber, validZone } from "./voice.service";

export interface ReferralResult {
  saved: boolean;
  /** What the model is told. */
  text: string;
  /** The transcript line (the agent reports it with its time). Null when nothing was saved or tried. */
  line: string | null;
}

const Input = z.object({
  name: z.string().trim().max(80).default(""),
  phone: z.string().trim().min(1).max(40),
  role: z.string().trim().max(60).default(""),
  given_by: z.string().trim().max(80).default(""),
  notes: z.string().trim().max(300).default(""),
});

const LIVE_CAMPAIGN = ["running", "paused"];
type CountryCode = ReturnType<typeof countryOfZone>;

@Injectable()
export class Referrals {
  private readonly log = new Logger("Referrals");

  constructor(
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("FieldDef") private readonly fields: M<"FieldDef">,
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("Enrollment") private readonly enrollments: M<"Enrollment">,
    private readonly voice: VoiceService,
    private readonly data: WorkspaceData,
    private readonly live: LiveEvents,
  ) {}

  async save(callId: Types.ObjectId, body: unknown, now = new Date()): Promise<ReferralResult> {
    const input = parse(Input, body ?? {});
    const call = await this.calls.findById(callId).lean();
    if (!call || !call.live) throw notFound("That call");
    const ws = call.workspaceId as Types.ObjectId;
    const draft = await this.voice.draftOf(call);
    if (!draft) throw notFound("That agent");
    const settings = await this.data.settings(ws);
    const theirs = theirNumber(call);
    const country = ((theirs && phoneParts(theirs)?.country) || countryOfZone(settings.timezone)) as CountryCode;
    const e164 = toE164(input.phone, country);
    const who = [input.name, input.role && `(${input.role})`].filter(Boolean).join(" ") || "the person they named";
    if (!e164 || riskyDestination(e164)) return { saved: false, line: null, text: "That isn't a number that can be called. Check it with them once; if it still doesn't work, carry on without it." };
    if (e164 === theirs) return { saved: false, line: null, text: "That's the number this call is on. Ask whether there's a different number for them; if not, carry on." };
    const already = (call.referrals ?? []) as { phone: string }[];
    if (already.some((r) => r.phone === e164)) return { saved: true, line: null, text: "That number is already saved on this call. Carry on." };
    if (already.length >= REFERRALS_PER_CALL) return { saved: false, line: null, text: "You've saved enough numbers on this call. Carry on." };
    if (dncSet(settings.doNotCall ?? [], country).has(e164)) {
      return { saved: false, line: `Not saved: ${e164} for ${who} (on the do-not-call list)`, text: "That number has asked not to be called, so it won't be. Thank them and carry on; don't promise a call." };
    }

    const zone = validZone(draft.timezone) || validZone(settings.timezone) || "UTC";
    const when = new Intl.DateTimeFormat("en-AU", { timeZone: zone, weekday: "short", day: "numeric", month: "short" }).format(now).replace(",", "");
    const calledContact = call.contactId ? await this.contacts.findOne({ _id: call.contactId, workspaceId: ws }, { name: 1 }).lean() : null;
    const referral = referralWords({ givenBy: input.given_by, at: calledContact?.name ?? "", when });
    const contactId = await this.upsertContact(ws, e164, input.name, referral, input.notes);
    await this.calls.updateOne({ _id: callId }, { $push: { referrals: { phone: e164, name: input.name, role: input.role, contactId, at: now } } });

    const queued = call.test ? false : await this.queue(call.campaignId as Types.ObjectId | null | undefined, ws, contactId, callId, referral, now);
    this.log.log(`call ${String(callId)}: saved a referral${queued ? ", queued in its campaign" : ""}`);
    const line = `Saved ${e164} for ${who}${queued ? ", a call to them is queued in this campaign" : ", as a contact for the team"}`;
    const text = queued
      ? "Saved, and a call to them is arranged in the campaign's calling hours. Thank them; you can say you'll give them a ring."
      : "Saved as a contact for the team. Thank them and say you've noted it; don't promise a call or a time.";
    return { saved: true, line, text };
  }

  /** Find the person by number, or add them to the Referrals list; fill in what's missing, never overwrite. */
  private async upsertContact(ws: Types.ObjectId, e164: string, name: string, referral: string, notes: string): Promise<Types.ObjectId> {
    await Promise.all(REFERRAL_FIELDS.map((f) => this.fields.updateOne({ workspaceId: ws, key: f.key }, { $setOnInsert: { workspaceId: ws, key: f.key, label: f.label, type: "text", source: "call" } }, { upsert: true })));
    const fresh = { referred_by: referral, ...(notes ? { referral_notes: notes } : {}) };
    let existing = await this.contacts.findOne({ workspaceId: ws, phoneE164: e164, deletedAt: null }).lean();
    if (!existing) {
      try {
        const doc = await this.contacts.create({ workspaceId: ws, name, phone: e164, phoneE164: e164, groups: [REFERRAL_LIST], fields: fresh });
        this.live.emit(ws, { type: "contacts" });
        return doc._id;
      } catch (err) {
        // Added a moment ago, or a deleted contact holds the number: use that one, brought back.
        if ((err as { code?: number }).code !== 11000) throw err;
        await this.contacts.updateOne({ workspaceId: ws, phoneE164: e164, deletedAt: { $ne: null } }, { $set: { deletedAt: null }, $inc: { version: 1 } });
        existing = await this.contacts.findOne({ workspaceId: ws, phoneE164: e164, deletedAt: null }).lean();
        if (!existing) throw err;
      }
    }
    const had = (existing.fields ?? {}) as Record<string, unknown>;
    const $set: Record<string, unknown> = {};
    if (name && !existing.name) $set.name = name;
    if (!had.referred_by) $set["fields.referred_by"] = referral;
    if (notes) $set["fields.referral_notes"] = had.referral_notes ? `${String(had.referral_notes)}; ${notes}`.slice(0, 1000) : notes;
    await this.contacts.updateOne({ _id: existing._id }, { ...(Object.keys($set).length ? { $set } : {}), $addToSet: { groups: REFERRAL_LIST }, $inc: { version: 1 } });
    this.live.emit(ws, { type: "contacts" });
    return existing._id;
  }

  /** On a campaign call (running or paused), one enrolment for them in that campaign; false when there's none to join. */
  private async queue(campaignId: Types.ObjectId | null | undefined, ws: Types.ObjectId, contactId: Types.ObjectId, callId: Types.ObjectId, referral: string, now: Date): Promise<boolean> {
    if (!campaignId) return false;
    const c = await this.campaigns.findOne({ _id: campaignId, workspaceId: ws }, { status: 1 }).lean();
    if (!c || !LIVE_CAMPAIGN.includes(String(c.status))) return false;
    try {
      await this.enrollments.create({ workspaceId: ws, campaignId, contactId, round: `referral:${String(callId)}`, source: "referral", referral, state: "waiting", attempt: 0, nextAttemptAt: now, waitReason: "" });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err; // already queued from this call
    }
    this.live.emit(ws, { type: "campaign", id: String(campaignId) });
    return true;
  }
}
