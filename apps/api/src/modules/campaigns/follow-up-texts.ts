// Campaign follow-up texts (owner 2026-12-12: "SMS first"). When a campaign call ends with a follow-up's outcome, or
// the person was never reached after every try (NEVER_ANSWERED), a text is booked for `afterDays` later. The runner's
// tick sends what's due:
//  - only while the campaign is running or done (paused: it waits), and the follow-up still exists;
//  - inside the campaign's days and hours in the person's own time zone (like its calls), unless it calls any time;
//  - filled with the person's values, starting with the business's name when the text doesn't say it (the sender
//    must be identifiable), and through SmsSender as marketing: never to the do-not-call list, with an opt-out link.
// Each text is claimed atomically and sent once: a claim that outlived its lock after a crash is never retried.
// The result is a transcript line on the call it followed.

import { Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { FOLLOW_UP_TEXT_MAX, NEVER_ANSWERED } from "@outreach/core/campaign";
import { contactZone, nextCallTime } from "@outreach/core/dialing";
import { businessOf, fill } from "@outreach/core/variables";
import type { Flow } from "@outreach/core/types";
import type { Types } from "mongoose";
import { campaignOut } from "../../common/serialize";
import { WorkspaceData } from "../../common/workspace-data";
import type { M, Row } from "../../db/models";
import { contactOut } from "../contacts/contacts.service";
import { SmsSender, TEXT_REFUSAL_WORDS } from "../sms/sms-sender";

const DAY = 86_400_000;
const CLAIM_MS = 2 * 60_000;
const BATCH = 25;
/** A paused campaign's texts are looked at again this much later, so they don't hold up the rest. */
const PAUSED_RECHECK_MS = 15 * 60_000;

type Cfg = ReturnType<typeof campaignOut>;

@Injectable()
export class FollowUpTexts {
  private readonly log = new Logger("FollowUpTexts");

  constructor(
    @InjectModel("ScheduledText") private readonly texts: M<"ScheduledText">,
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    private readonly data: WorkspaceData,
    private readonly sms: SmsSender,
  ) {}

  /**
   * Book this call's follow-up texts. `answered`: texts whose outcome is the call's; not answered and no tries left:
   * texts for NEVER_ANSWERED. Idempotent (unique on call + follow-up).
   */
  async book(c: Row<"Campaign">, cfg: Cfg, call: Row<"Call">, o: { answered: boolean; lastTry: boolean; now: Date }): Promise<number> {
    if (!call.contactId || !call.toNumber) return 0;
    const due = cfg.followUps.filter((f) => f.action === "text" && (o.answered ? f.outcome === call.outcome : o.lastTry && f.outcome === NEVER_ANSWERED));
    for (const f of due) {
      await this.texts.updateOne(
        { callId: call._id, followUpId: f.id },
        { $setOnInsert: { workspaceId: c.workspaceId, campaignId: c._id, contactId: call.contactId, to: call.toNumber, state: "waiting", dueAt: new Date(o.now.getTime() + f.afterDays * DAY) } },
        { upsert: true },
      );
    }
    return due.length;
  }

  /** Send the texts that are due. Called by the campaign runner's tick. */
  async sendDue(now: Date): Promise<void> {
    // A claim that outlived its lock: the process died mid-send. It may have gone, so it's never sent again.
    await this.texts.updateMany({ state: "sending", lockedUntil: { $lt: now } }, { $set: { state: "skipped", result: "interrupted" } });
    const due = await this.texts.find({ state: "waiting", dueAt: { $lte: now } }).sort({ dueAt: 1 }).limit(BATCH).lean();
    for (const t of due) {
      try {
        await this.sendOne(t, now);
      } catch (err) {
        this.log.warn(`follow-up text ${String(t._id)}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  private async sendOne(t: Row<"ScheduledText">, now: Date): Promise<void> {
    const skip = (why: string) => this.texts.updateOne({ _id: t._id, state: "waiting" }, { $set: { state: "skipped", result: why } });
    const later = (at: Date) => this.texts.updateOne({ _id: t._id, state: "waiting" }, { $set: { dueAt: at } });

    const c = await this.campaigns.findById(t.campaignId).lean();
    if (!c || c.deletedAt) return void (await skip("campaign_removed"));
    if (c.status !== "running" && c.status !== "done") return void (await later(new Date(now.getTime() + PAUSED_RECHECK_MS)));
    const cfg = campaignOut(c);
    const f = cfg.followUps.find((x) => x.id === t.followUpId && x.action === "text");
    if (!f?.text?.trim()) return void (await skip("follow_up_removed"));
    const contact = await this.contacts.findOne({ _id: t.contactId, workspaceId: t.workspaceId }).lean();
    if (!contact || contact.deletedAt) return void (await skip("removed"));
    const ws = t.workspaceId as Types.ObjectId;
    const settings = await this.data.settings(ws);

    if (!cfg.anyTime) {
      const zone = cfg.contactTimezone ? contactZone({ timezone: contact.timezone, phoneE164: t.to }, cfg.unknownZone || settings.timezone).zone : settings.timezone;
      if (!zone) return void (await skip("no_time_zone"));
      const next = nextCallTime(now, { window: { days: cfg.days, startHour: cfg.startHour, endHour: cfg.endHour }, zone });
      if (!next) return void (await skip("no_calling_time"));
      if (next.getTime() > now.getTime()) return void (await later(next));
    }

    const claimed = await this.texts.findOneAndUpdate({ _id: t._id, state: "waiting" }, { $set: { state: "sending", lockedUntil: new Date(now.getTime() + CLAIM_MS) } }, { new: true }).lean();
    if (!claimed) return;

    const call = await this.calls.findById(t.callId, { agentId: 1, saved: 1 }).lean();
    const agent = await this.agents.findOne({ _id: call?.agentId ?? c.config?.agentId, workspaceId: ws }, { draft: 1 }).lean();
    const draft = agent?.draft as Flow | undefined;
    const business = (draft ? businessOf(draft, settings.businessName ?? "") : (settings.businessName ?? "").trim()) || "";
    const text = followUpText(f.text, business, valuesOf(contactOut(contact), (call?.saved ?? {}) as Record<string, string>, draft, business));

    const r = await this.sms.send({ ws, agentId: (call?.agentId as Types.ObjectId | undefined) ?? null, to: t.to, text, zone: settings.timezone || "UTC", marketing: true, ref: String(t._id) });
    if (r.ok) {
      await this.texts.updateOne({ _id: t._id }, { $set: { state: "sent", sentAt: now, provider: r.provider, ref: r.ref, lockedUntil: null } });
      await this.line(t.callId, `Campaign: sent the follow-up text to ${t.to}`);
    } else {
      await this.texts.updateOne({ _id: t._id }, { $set: { state: "skipped", result: r.why, lockedUntil: null } });
      await this.line(t.callId, `Campaign: follow-up text not sent (${TEXT_REFUSAL_WORDS[r.why]})`);
    }
  }

  private line(callId: Types.ObjectId, text: string) {
    return this.calls.updateOne({ _id: callId }, { $push: { transcript: { who: "action", text } } });
  }
}

/** The values a follow-up text can use: the contact's, the answers from the call it follows, the agent and business. */
export function valuesOf(person: { name?: string | null; email?: string | null; phone?: string | null; fields?: Record<string, unknown> }, saved: Record<string, string>, draft: Flow | undefined, business: string): Record<string, string> {
  const fields = Object.fromEntries(Object.entries(person.fields ?? {}).map(([k, v]) => [k, v == null ? "" : String(v)]));
  const name = saved.name || person.name || "";
  return {
    ...fields,
    ...Object.fromEntries((draft?.facts ?? []).filter((x) => x.value.trim()).map((x) => [x.key, x.value.trim()])),
    ...saved,
    name,
    first_name: name.split(" ")[0] ?? "",
    email: saved.email || person.email || "",
    phone: person.phone || "",
    agent: draft?.agent?.name ?? "",
    business,
  };
}

/** The text as sent: filled in, starting "<Business>: " when it doesn't name the business, never past the limit. */
export function followUpText(template: string, business: string, values: Record<string, string>): string {
  let text = fill(template, values).replace(/[ \t]+/g, " ").trim();
  if (business && !text.toLowerCase().includes(business.toLowerCase())) text = `${business}: ${text}`;
  return text.length > FOLLOW_UP_TEXT_MAX ? `${text.slice(0, FOLLOW_UP_TEXT_MAX - 1).trimEnd()}…` : text;
}
