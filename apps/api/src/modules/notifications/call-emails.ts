// The summary email after a call (owner 2026-12-11, AppSumo build step 4). Which calls (Settings →
// Notifications: calls to your numbers, every answered call, or off), to whom (chosen addresses, else the
// owners and admins), at most CALL_EMAILS_PER_DAY a day. Test calls never send one; "Send me a sample"
// sends the latest call (or a made-up one) to whoever asked. A call-back request rides in the summary
// when the call gets one; otherwise CallBackNotice sends its own email as before.

import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { dataSchema } from "@outreach/core/agent-data";
import { personOf } from "@outreach/core/crm";
import { callBackLabel, contactZone } from "@outreach/core/dialing";
import { humanize } from "@outreach/core/format";
import { CALL_EMAILS_PER_DAY, callTimeLabel, durationLabel, notificationsOf, wantsSummary, type NotificationPrefs } from "@outreach/core/notifications";
import { unclearNumber } from "@outreach/core/phone";
import type { Types } from "mongoose";
import type { M, Row } from "../../db/models";
import { Mailer } from "../auth/mailer";
import { theirNumber, VoiceService } from "../voice/voice.service";

/** The workspace's calendar day in its zone, "YYYY-MM-DD". */
const dayIn = (zone: string, at = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

@Injectable()
export class CallEmails implements OnModuleInit {
  private readonly log = new Logger("CallEmails");

  constructor(
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("Membership") private readonly members: M<"Membership">,
    @InjectModel("User") private readonly users: M<"User">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    private readonly voice: VoiceService,
    private readonly mailer: Mailer,
  ) {}

  onModuleInit() {
    this.voice.onEnded(async (callId) => void (await this.afterCall(callId)));
  }

  async prefsOf(ws: Types.ObjectId): Promise<NotificationPrefs> {
    const w = await this.workspaces.findById(ws, { notifications: 1 }).lean();
    return notificationsOf(w?.notifications as Partial<NotificationPrefs> | undefined);
  }

  /** The owners' and admins' emails. */
  async admins(ws: Types.ObjectId): Promise<string[]> {
    const people = await this.members.find({ workspaceId: ws, role: { $in: ["owner", "admin"] } }, { userId: 1 }).lean();
    return (await this.users.find({ _id: { $in: people.map((m) => m.userId) } }, { email: 1 }).lean()).map((u) => u.email);
  }

  /** Who gets them: the chosen addresses, else the owners and admins. */
  async recipients(ws: Types.ObjectId, prefs: NotificationPrefs): Promise<string[]> {
    return prefs.recipients.length ? prefs.recipients : this.admins(ws);
  }

  /** Emails the summary of a finished call when the workspace wants one. Returns how many went. */
  async afterCall(callId: Types.ObjectId): Promise<number> {
    const call = await this.calls.findById(callId).lean();
    if (!call || call.live) return 0;
    const w = await this.workspaces.findById(call.workspaceId, { name: 1, "settings.timezone": 1, notifications: 1 }).lean();
    if (!w) return 0;
    const prefs = notificationsOf(w.notifications as Partial<NotificationPrefs> | undefined);
    if (!wantsSummary(prefs, call)) return 0;
    const zone = w.settings?.timezone || "UTC";
    if (!(await this.claim(call.workspaceId, zone))) {
      this.log.warn(`call ${String(callId)}: no summary email, ${CALL_EMAILS_PER_DAY} sent today already`);
      return 0;
    }
    const to = await this.recipients(call.workspaceId, prefs);
    const n = await this.mailer.sendCallSummary(to, await this.content(call, w.name as string, zone));
    this.log.log(`call ${String(callId)}: summary emailed to ${n} of ${to.length}`);
    return n;
  }

  /** "Send me a sample": the latest finished call in the workspace (a test call is fine), to the one person who asked. */
  async sample(ws: Types.ObjectId, to: string): Promise<{ sent: boolean; callId: string | null }> {
    const w = await this.workspaces.findById(ws, { name: 1, "settings.timezone": 1 }).lean();
    if (!w) return { sent: false, callId: null };
    const call = await this.calls.findOne({ workspaceId: ws, live: false, summary: { $nin: [null, ""] } }).sort({ startedAt: -1 }).lean();
    if (!call) return { sent: false, callId: null };
    const n = await this.mailer.sendCallSummary([to], { ...(await this.content(call, w.name as string, w.settings?.timezone || "UTC")), sample: true });
    return { sent: n > 0, callId: String(call._id) };
  }

  /** One more summary today, if under the day's limit (atomic). */
  private async claim(ws: Types.ObjectId, zone: string): Promise<boolean> {
    const day = dayIn(zone);
    const fresh = await this.workspaces.updateOne({ _id: ws, "callEmailsSent.day": { $ne: day } }, { $set: { callEmailsSent: { day, count: 1 } } });
    if (fresh.modifiedCount) return true;
    const more = await this.workspaces.updateOne({ _id: ws, "callEmailsSent.day": day, "callEmailsSent.count": { $lt: CALL_EMAILS_PER_DAY } }, { $inc: { "callEmailsSent.count": 1 } });
    return more.modifiedCount > 0;
  }

  private async content(call: Row<"Call">, workspace: string, wsZone: string) {
    const [contact, agent, draft] = await Promise.all([
      call.contactId ? this.contacts.findOne({ _id: call.contactId, workspaceId: call.workspaceId }, { name: 1, phoneE164: 1, email: 1, timezone: 1 }).lean() : null,
      call.agentId ? this.agents.findById(call.agentId, { "draft.name": 1 }).lean() : null,
      this.voice.draftOf(call),
    ]);
    const saved = (call.saved ?? {}) as Record<string, string>;
    const theirs = theirNumber(call);
    const person = personOf({ contact, saved, fromNumber: theirs });
    const unclear = !theirs && call.fromRaw ? unclearNumber(call.fromRaw) : null;
    const who = person.name ? (unclear ? `${person.name} (${unclear.toLowerCase()})` : person.name) : theirs || unclear || "A caller with a hidden number";
    const notes: string[] = [];
    if (call.outcome === "call_back_later") {
      const zone = contactZone({ timezone: contact?.timezone, phoneE164: theirs }, wsZone).zone ?? wsZone; // core: their number first
      const when = call.callBackAt ? `around ${callBackLabel(new Date(call.callBackAt), zone)} their time` : "(they didn't say when)";
      notes.push(call.campaignId ? `Asked to be called back ${when}. The campaign will call them.` : `Asked to be called back ${when}. Please call them.`);
    }
    const transfer = call.transfer as { name?: string } | null | undefined;
    if (transfer?.name) notes.push(`Put through to ${transfer.name}.`);
    const fields = draft ? dataSchema(draft) : [];
    const answers = Object.entries(saved)
      .filter(([, v]) => v !== "" && v !== null && v !== undefined)
      .slice(0, 30)
      .map(([k, v]) => ({ label: fields.find((f) => f.key === k)?.label ?? humanize(k), value: String(v).slice(0, 500) }));
    return {
      callId: String(call._id),
      workspace,
      agent: ((agent?.draft ?? {}) as { name?: string }).name || "Your agent",
      who,
      number: theirs,
      direction: (call.direction === "inbound" ? "inbound" : "outbound") as "inbound" | "outbound",
      when: callTimeLabel(call.startedAt, wsZone),
      duration: durationLabel(call.durationSec ?? 0),
      outcome: call.outcome ? humanize(call.outcome) : "",
      summary: call.summary ?? "",
      notes,
      answers,
    };
  }
}
