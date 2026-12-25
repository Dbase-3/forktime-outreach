// "Call me back" on a call no campaign made (review 2026-12-02): only campaigns book a call-back, so for an
// inbound call the agent says the team will call back, and the workspace's owners and admins get an email
// with who, the number and when. Test calls (Preview) send nothing. Listens to VoiceService's ended calls.

import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { callBackLabel, contactZone } from "@outreach/core/dialing";
import { notificationsOf, wantsSummary, type NotificationPrefs } from "@outreach/core/notifications";
import { unclearNumber } from "@outreach/core/phone";
import type { Types } from "mongoose";
import type { M } from "../../db/models";
import { Mailer } from "../auth/mailer";
import { VoiceService } from "./voice.service";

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

  /** Emails the owners and admins when a non-campaign call ended asking for a call-back. Returns how many went. */
  async afterCall(callId: Types.ObjectId): Promise<number> {
    const call = await this.calls.findById(callId).lean();
    if (!call || call.outcome !== "call_back_later" || call.campaignId || call.test) return 0;
    const theirs = call.direction === "inbound" ? call.fromNumber : call.toNumber;
    const [w, contact, agent] = await Promise.all([
      this.workspaces.findById(call.workspaceId, { name: 1, "settings.timezone": 1, notifications: 1 }).lean(),
      call.contactId ? this.contacts.findOne({ _id: call.contactId, workspaceId: call.workspaceId }, { name: 1, timezone: 1 }).lean() : null,
      this.agents.findById(call.agentId, { "draft.agent.name": 1, "draft.name": 1 }).lean(),
    ]);
    if (!w) return 0;
    // Settings → Notifications: turned off, or the summary email (CallEmails) already carries the request.
    const prefs = notificationsOf(w.notifications as Partial<NotificationPrefs> | undefined);
    if (!prefs.callBacks || wantsSummary(prefs, call)) return 0;
    // Their clock, by the one rule (core contactZone: their number first; owner 2026-12-18).
    const zone = contactZone({ timezone: contact?.timezone, phoneE164: theirs ?? null }, w.settings?.timezone || "UTC").zone ?? (w.settings?.timezone || "UTC");
    const people = await this.members.find({ workspaceId: call.workspaceId, role: { $in: ["owner", "admin"] } }, { userId: 1 }).lean();
    const emails = prefs.recipients.length ? prefs.recipients : (await this.users.find({ _id: { $in: people.map((m) => m.userId) } }, { email: 1 }).lean()).map((u) => u.email);
    const draft = (agent?.draft ?? {}) as { agent?: { name?: string }; name?: string };
    const n = await this.mailer.sendCallBack(emails, {
      workspace: w.name as string,
      agent: draft.agent?.name || draft.name || "Your agent",
      who: contact?.name || theirs || (call.fromRaw ? unclearNumber(call.fromRaw) : "A caller"),
      number: theirs ?? null,
      when: call.callBackAt ? `${callBackLabel(new Date(call.callBackAt), zone)} their time` : null,
      summary: call.summary ?? "",
    });
    this.log.log(`call ${String(callId)}: call-back request emailed to ${n} of ${emails.length}`);
    return n;
  }
}
