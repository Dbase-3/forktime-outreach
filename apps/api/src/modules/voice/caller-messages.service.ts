// Texts and emails to the person on a call (owner 2026-12-11, AppSumo build step 5). The call model calls
// send_message with one of the agent's messages (Flow.messages); this fills in the call's values and sends it:
//  - a text only to the number this call is on (never a number someone says), from the agent's own bought number,
//    through Minti's Telnyx messaging profile (MINTI_MESSAGING_PROFILE_ID);
//  - an email to the address they confirmed on the call, or the one on file for a call we placed, from the
//    business's name at our sending address, replies to the business.
// Each message once a call, MESSAGES_PER_CALL a call, CALLER_TEXTS_PER_DAY / CALLER_EMAILS_PER_DAY a workspace a day,
// never on the free plan. The answer is always words for the model (and a transcript line), never an error.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { MESSAGES_PER_CALL, filledMessage, isEmailAddress, messageLine } from "@outreach/core/caller-messages";
import { riskyDestination } from "@outreach/core/phone-risk";
import { businessOf } from "@outreach/core/variables";
import type { CallerMessage } from "@outreach/core/types";
import { Types } from "mongoose";
import { z } from "zod";
import { notFound } from "../../common/errors";
import { WorkspaceData } from "../../common/workspace-data";
import { parse } from "../../common/zod";
import { ENV, type Env } from "../../config/env";
import type { M } from "../../db/models";
import { Mailer } from "../auth/mailer";
import { BillingService } from "../billing/billing.service";
import { contactOut } from "../contacts/contacts.service";
import { TelnyxClient } from "../numbers/telnyx";
import { VoiceService, theirNumber } from "./voice.service";

export interface MessageResult {
  sent: boolean;
  /** What the model is told. */
  text: string;
  /** The transcript line (the agent reports it with its time). Null when nothing was tried. */
  line: string | null;
}

type TextSender = (o: { from: string; to: string; text: string; profileId: string; numberId: string | null }) => Promise<string>;

const dayIn = (zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

@Injectable()
export class CallerMessages {
  private readonly log = new Logger("CallerMessages");

  /** Swapped by the tests. The real one puts the number on the messaging profile first, then texts through Telnyx. */
  sendText: TextSender = async (o) => {
    const telnyx = new TelnyxClient(this.env.TELNYX_API_KEY!);
    if (o.numberId) {
      const n = await telnyx.find(o.from);
      if (n) await telnyx.setMessagingProfile(n.id, o.profileId);
      await this.numbers.updateOne({ _id: o.numberId }, { $set: { messagingProfile: o.profileId } });
    }
    return telnyx.sendText(o);
  };

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("Membership") private readonly memberships: M<"Membership">,
    @InjectModel("User") private readonly users: M<"User">,
    private readonly voice: VoiceService,
    private readonly data: WorkspaceData,
    private readonly billing: BillingService,
    private readonly mailer: Mailer,
  ) {}

  /** Can this server text at all? (The editor says so when it can't.) */
  get textsReady(): boolean {
    return Boolean(this.env.MINTI_MESSAGING_PROFILE_ID && this.env.TELNYX_API_KEY);
  }

  async send(callId: Types.ObjectId, body: unknown): Promise<MessageResult> {
    const input = parse(z.object({ message: z.string().max(64), email: z.string().trim().max(200).optional().default("") }), body ?? {});
    const call = await this.calls.findById(callId).lean();
    if (!call || !call.live) throw notFound("That call");
    const draft = await this.voice.draftOf(call);
    if (!draft) throw notFound("That agent");
    const m = (draft.messages ?? []).find((x) => x.id === input.message);
    if (!m) return { sent: false, line: null, text: "There's no message with that id. Use one listed under Texts and emails you can send." };
    const what = m.channel === "email" ? "email" : "text";
    const refuse = (why: string, tell: string): MessageResult => ({ sent: false, line: messageLine(m, null, why), text: `The ${what} wasn't sent: ${tell}` });

    const sent = (call.messages ?? []) as { id: string }[];
    if (sent.some((x) => x.id === m.id)) return { sent: false, line: null, text: `That ${what} was already sent on this call. Tell them it went earlier; don't send it again.` };
    if (sent.length >= MESSAGES_PER_CALL) return refuse("the most for one call", "that's the most this call can send. Tell them plainly.");
    const ws = call.workspaceId as Types.ObjectId;
    if ((await this.billing.transferBlock(ws)) === "plan") return refuse("not on the free plan", "texts and emails aren't on the free plan. Tell them plainly that nothing was sent.");

    const settings = await this.data.settings(ws);
    const business = businessOf(draft, settings.businessName) || "the business";
    const contact = call.contactId ? await this.contacts.findOne({ _id: call.contactId, workspaceId: ws }).lean() : null;
    const person = contact ? contactOut(contact) : null;
    // Like the call's own values: a caller to our number is known by caller ID only, so not their stored details.
    const unverified = call.direction === "inbound" && !call.test;
    const values: Record<string, string> = {
      ...(unverified ? {} : (person?.fields ?? {})),
      ...Object.fromEntries((draft.facts ?? []).filter((f) => f.value.trim()).map((f) => [f.key, f.value.trim()])),
      ...((call.saved ?? {}) as Record<string, string>),
      agent: draft.agent.name,
      business,
      first_name: ((call.saved as Record<string, string> | undefined)?.name ?? person?.name ?? "").split(" ")[0] ?? "",
      name: (call.saved as Record<string, string> | undefined)?.name ?? person?.name ?? "",
      phone: theirNumber(call) ?? "",
    };
    const { subject, body: text } = filledMessage(m, values);
    if (!text) return refuse("it's empty", "it has nothing in it. Tell them plainly.");
    const zone = settings.timezone || "UTC";

    if (m.channel === "text") {
      const profileId = this.env.MINTI_MESSAGING_PROFILE_ID;
      if (!this.textsReady || !profileId) return refuse("texts aren't set up yet", "texts aren't set up for this business yet. Tell them plainly.");
      const to = theirNumber(call);
      if (!to) return refuse("no phone number on this call", "there's no phone number on this call to text. Tell them plainly.");
      if (riskyDestination(to)) return refuse("that number can't take texts", "that number can't take texts. Tell them plainly.");
      const from = await this.ownNumber(ws, call.agentId as Types.ObjectId | null);
      if (!from) return refuse("the agent has no number of its own", "this agent has no number of its own to text from. Tell them plainly.");
      if (!(await this.claim(ws, zone, "texts", this.env.CALLER_TEXTS_PER_DAY))) return refuse("today's limit for texts", "today's limit for texts has been reached. Tell them plainly.");
      try {
        const ref = await this.sendText({ from: from.e164, to, text, profileId, numberId: from.messagingProfile === profileId ? null : from.id });
        return this.record(callId, m, to, ref);
      } catch (err) {
        this.log.warn(`call ${String(callId)}: text refused (${err instanceof Error ? err.message : err})`);
        return refuse("the phone company refused it", "the phone company refused it. Tell them plainly and offer to note what they need instead.");
      }
    }

    const said = input.email.toLowerCase();
    const onFile = unverified ? "" : (person?.email ?? "").toLowerCase();
    const to = said || onFile || String((call.saved as Record<string, string> | undefined)?.email ?? "").toLowerCase();
    if (!to) return { sent: false, line: null, text: "No email address for them yet. Ask for it, say it back letter by letter, and once they say it's right, call send_message again with it as email." };
    if (!isEmailAddress(to)) return { sent: false, line: null, text: `"${to}" isn't a whole email address. Ask for it again and say it back.` };
    if (!(await this.claim(ws, zone, "emails", this.env.CALLER_EMAILS_PER_DAY))) return refuse("today's limit for emails", "today's limit for emails has been reached. Tell them plainly.");
    const replyTo = m.replyTo?.trim() || (await this.ownerEmail(ws));
    const why = await this.mailer.sendCallerMessage({ to, business, replyTo, subject: subject || m.name, body: text });
    if (why) return refuse(why, `${why}. Tell them plainly; if it may be a typo, check the address with them.`);
    return this.record(callId, m, to, null);
  }

  private async record(callId: Types.ObjectId, m: CallerMessage, to: string, ref: string | null): Promise<MessageResult> {
    await this.calls.updateOne({ _id: callId }, { $push: { messages: { id: m.id, channel: m.channel, to, at: new Date(), ref } } });
    const what = m.channel === "email" ? `the email "${m.name.trim()}" to ${to}` : `the text "${m.name.trim()}" to the number they're on`;
    return { sent: true, line: messageLine(m, to), text: `Sent ${what}. Tell them it's on its way, in a few words.` };
  }

  /** The agent's own bought number (not the shared Minti line): texts come from it, so replies reach the business's number. */
  private async ownNumber(ws: Types.ObjectId, agentId: Types.ObjectId | null): Promise<{ id: string; e164: string; messagingProfile: string | null } | null> {
    const agent = agentId ? await this.agents.findOne({ _id: agentId, workspaceId: ws }, { numberId: 1 }).lean() : null;
    if (!agent?.numberId) return null;
    const n = await this.numbers.findOne({ _id: agent.numberId, workspaceId: ws, status: "active", provider: "telnyx", shared: { $ne: true } }, { e164: 1, messagingProfile: 1 }).lean();
    return n ? { id: String(n._id), e164: n.e164, messagingProfile: n.messagingProfile ?? null } : null;
  }

  /** One more text or email today, if the workspace has any left (claimed atomically). */
  private async claim(ws: Types.ObjectId, zone: string, kind: "texts" | "emails", cap: number): Promise<boolean> {
    const day = dayIn(zone);
    const fresh = await this.workspaces.updateOne({ _id: ws, "callerMessagesSent.day": { $ne: day } }, { $set: { callerMessagesSent: { day, texts: kind === "texts" ? 1 : 0, emails: kind === "emails" ? 1 : 0 } } });
    if (fresh.modifiedCount) return true;
    const more = await this.workspaces.updateOne({ _id: ws, "callerMessagesSent.day": day, [`callerMessagesSent.${kind}`]: { $lt: cap } }, { $inc: { [`callerMessagesSent.${kind}`]: 1 } });
    return more.modifiedCount > 0;
  }

  /** Where a caller's reply goes when the message doesn't say: the workspace's first owner. */
  private async ownerEmail(ws: Types.ObjectId): Promise<string | null> {
    const owner = await this.memberships.findOne({ workspaceId: ws, role: "owner" }).sort({ createdAt: 1 }).lean();
    const user = owner ? await this.users.findById(owner.userId, { email: 1 }).lean() : null;
    return user?.email ?? null;
  }
}
