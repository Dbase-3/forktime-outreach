// "Call me back" on a call no campaign made (review 2026-12-02): only campaigns book a call-back, so for an
// inbound call the agent says the team will call back, and the workspace's owners and admins get an email
// with who, the number and when. Since 2026-12-25 a call that came in and left a message emails them too (owner: "yes…
// add the message email"): before, only a call-back request did, and a message sat in Calls until somebody looked.
// Someone in danger is emailed too (2026-12-29): they were told to ring for help and nothing was taken, so nobody knew.
// Whether a message was left is Jev's read of the finished call (core left-message.ts). Test calls (Preview) send nothing.
// Listens to VoiceService's ended calls.

import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { callBackLabel, contactZone } from "@outreach/core/dialing";
import { personOf } from "@outreach/core/crm";
import { EMERGENCY_OUTCOME } from "@outreach/core/moments";
import { MESSAGE_QUESTION, isMessage, looksLikeMessage, messageTranscript } from "@outreach/core/left-message";
import { CALL_EMAILS_PER_DAY, notificationsOf, wantsSummary, type NotificationPrefs } from "@outreach/core/notifications";
import type { TranscriptLine } from "@outreach/core/types";
import { unclearNumber } from "@outreach/core/phone";
import type { Types } from "mongoose";
import { jev } from "../../common/jev";
import type { M, Row } from "../../db/models";
import { Mailer } from "../auth/mailer";
import { claimCallEmail } from "../notifications/daily-cap";
import { savedAnswers } from "../notifications/saved-answers";
import { theirNumber, VoiceService } from "./voice.service";

@Injectable()
export class CallBackNotice implements OnModuleInit {
  private readonly log = new Logger("CallBackNotice");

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

  /** Emails the owners and admins when a non-campaign call ended with a call-back request, a message for them or an emergency. Returns how many went. */
  async afterCall(callId: Types.ObjectId): Promise<number> {
    const call = await this.calls.findById(callId).lean();
    if (!call || call.campaignId || call.test) return 0;
    const callBack = call.outcome === "call_back_later";
    const emergency = call.direction === "inbound" && call.outcome === EMERGENCY_OUTCOME;
    if (!callBack && (call.direction !== "inbound" || !call.transcript?.length)) return 0;
    const w = await this.workspaces.findById(call.workspaceId, { name: 1, "settings.timezone": 1, notifications: 1 }).lean();
    if (!w) return 0;
    // Settings → Notifications: turned off, or the summary email (CallEmails) already carries it.
    const prefs = notificationsOf(w.notifications as Partial<NotificationPrefs> | undefined);
    if (!prefs.callBacks || wantsSummary(prefs, call)) return 0;
    const saved = (call.saved ?? {}) as Record<string, string>;
    if (!callBack && !emergency && !(await this.leftMessage(call, saved))) return 0;

    const wsZone = w.settings?.timezone || "UTC";
    const theirs = theirNumber(call);
    const [contact, agent, people] = await Promise.all([
      call.contactId ? this.contacts.findOne({ _id: call.contactId, workspaceId: call.workspaceId }, { name: 1, phoneE164: 1, email: 1, timezone: 1 }).lean() : null,
      this.agents.findById(call.agentId, { "draft.agent.name": 1, "draft.name": 1 }).lean(),
      this.members.find({ workspaceId: call.workspaceId, role: { $in: ["owner", "admin"] } }, { userId: 1 }).lean(),
    ]);
    const emails = prefs.recipients.length ? prefs.recipients : (await this.users.find({ _id: { $in: people.map((m) => m.userId) } }, { email: 1 }).lean()).map((u) => u.email);
    const draft = (agent?.draft ?? {}) as { agent?: { name?: string }; name?: string };
    const about = {
      workspace: w.name as string,
      agent: draft.agent?.name || draft.name || "Your agent",
      // The name they gave on the call wins over the number.
      who: personOf({ contact, saved, fromNumber: theirs }).name || theirs || (call.fromRaw ? unclearNumber(call.fromRaw) : "A caller"),
      number: theirs ?? null,
      summary: call.summary ?? "",
    };
    if (callBack) {
      // Their clock, by the one rule (core contactZone: their number first; owner 2026-12-18).
      const zone = contactZone({ timezone: contact?.timezone, phoneE164: theirs ?? null }, wsZone).zone ?? wsZone;
      const n = await this.mailer.sendCallBack(emails, { ...about, when: call.callBackAt ? `${callBackLabel(new Date(call.callBackAt), zone)} their time` : null });
      this.log.log(`call ${String(callId)}: call-back request emailed to ${n} of ${emails.length}`);
      return n;
    }
    // Someone in danger is never the email the day's limit drops.
    if (!emergency && !(await claimCallEmail(this.workspaces, call.workspaceId, wsZone))) {
      this.log.warn(`call ${String(callId)}: no message email, ${CALL_EMAILS_PER_DAY} sent today already`);
      return 0;
    }
    const n = await this.mailer.sendLeftMessage(emails, { ...about, emergency, callId: String(call._id), answers: savedAnswers(saved, await this.voice.draftOf(call)) });
    this.log.log(`call ${String(callId)}: ${emergency ? "emergency" : "message"} emailed to ${n} of ${emails.length}`);
    return n;
  }

  /** Whether they left something for the business: Jev's read of the call, or without it what the call noted. Nobody is waiting, so it gets longer than on a call. */
  private async leftMessage(call: Row<"Call">, saved: Record<string, string>): Promise<boolean> {
    const read = await jev({ conversation: messageTranscript(call.transcript as TranscriptLine[]) }, { left: MESSAGE_QUESTION }, 8000);
    if (read.ok) return isMessage(read.answers?.left);
    this.log.warn(`call ${String(call._id)}: message read without Jev (${read.error})`);
    return looksLikeMessage(saved);
  }
}
