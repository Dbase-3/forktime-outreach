// Minutes emails (owner 2026-12-02): after every phone call that used minutes, the workspace's owners and admins
// get one email at 80% of the month's minutes and one when they're used up (calls and campaigns then wait for
// the renewal or bought minutes). Which one is due is `minutesAlertDue` in core; the workspace records what
// went this period (`billing.minutesAlert`), claimed atomically so two calls ending together send it once.
// Provided by VoiceModule (it listens to VoiceService's ended calls; BillingModule can't import VoiceModule).

import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { minutesAlertDue, minutesOf, type MinutesAlert } from "@outreach/core/billing";
import type { Types } from "mongoose";
import type { M } from "../../db/models";
import { Mailer } from "../auth/mailer";
import { VoiceService } from "../voice/voice.service";
import { BillingService } from "./billing.service";

@Injectable()
export class MinutesAlerts implements OnModuleInit {
  private readonly log = new Logger("MinutesAlerts");

  constructor(
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("Membership") private readonly members: M<"Membership">,
    @InjectModel("User") private readonly users: M<"User">,
    private readonly billing: BillingService,
    private readonly voice: VoiceService,
    private readonly mailer: Mailer,
  ) {}

  onModuleInit() {
    this.voice.onEnded(async (callId) => void (await this.afterCall(callId)));
  }

  /** After a call is filed: email if it took the workspace past 80% or to the end of its minutes. */
  async afterCall(callId: Types.ObjectId): Promise<MinutesAlert | null> {
    const call = await this.calls.findById(callId, { workspaceId: 1, toNumber: 1, fromNumber: 1, durationSec: 1 }).lean();
    // Only phone calls use minutes (browser test calls have no number on either side).
    if (!call || !(call.toNumber || call.fromNumber) || !call.durationSec) return null;
    // Bought minutes first (owner 2026-12-11): take what went past the plan's, top up if it's on and running low.
    await this.billing.settleTopups(call.workspaceId);
    await this.billing.maybeRecharge(call.workspaceId);
    return this.check(call.workspaceId);
  }

  async check(ws: Types.ObjectId, now = new Date()): Promise<MinutesAlert | null> {
    const info = await this.billing.info(ws, null, now);
    const w = await this.workspaces.findById(ws, { name: 1, "billing.minutesAlert": 1, "settings.timezone": 1 }).lean();
    if (!w) return null;
    const had = w.billing?.minutesAlert;
    const sent = had?.periodStart && (had.level === "low" || had.level === "out") ? { periodStart: had.periodStart.toISOString(), level: had.level as MinutesAlert } : null;
    const level = minutesAlertDue(info, sent);
    if (!level) return null;
    const periodStart = new Date(info.periodStart);
    // Claim it: another call ending at the same moment finds it taken. "out" may follow this period's "low".
    const claim = await this.workspaces.updateOne(
      { _id: ws, $or: [{ "billing.minutesAlert.periodStart": { $ne: periodStart } }, ...(level === "out" ? [{ "billing.minutesAlert.level": { $ne: "out" } }] : [])] },
      { $set: { "billing.minutesAlert": { periodStart, level } } },
    );
    if (!claim.modifiedCount) return null;
    const people = await this.members.find({ workspaceId: ws, role: { $in: ["owner", "admin"] } }, { userId: 1 }).lean();
    const emails = (await this.users.find({ _id: { $in: people.map((m) => m.userId) } }, { email: 1 }).lean()).map((u) => u.email);
    const zone = w.settings?.timezone || "UTC";
    const renews = new Intl.DateTimeFormat("en-AU", { weekday: "long", day: "numeric", month: "long", timeZone: zone }).format(new Date(info.periodEnd)).replace(",", "");
    const sentTo = await this.mailer.sendMinutes(emails, { workspace: w.name as string, level, usedMin: Math.min(minutesOf(info.usedSeconds), info.includedSeconds / 60), includedMin: info.includedSeconds / 60, renews });
    this.log.log(`workspace ${String(ws)}: minutes ${level} (${minutesOf(info.usedSeconds)}/${info.includedSeconds / 60}), emailed ${sentTo} of ${emails.length}`);
    return level;
  }
}
