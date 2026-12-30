// Texts and emails to the person on a call (owner 2026-12-11, AppSumo build step 5). The call model calls
// send_message with one of the agent's messages (Flow.messages); this fills in the call's values and sends it:
//  - a text to the number this call is on, or, only for a message marked `anyNumber` (owner 2026-12-30), to a number
//    they gave that the agent has read back (the agent holds it until then), in the call's or the business's own
//    country and never one on the do-not-call list; through SmsSender: an Australian
//    mobile via Mobile Message, anything else from the agent's own bought number on Minti's Telnyx profile;
//  - an email to the address they confirmed on the call, or the one on file for a call we placed, from the
//    business's name at our sending address, replies to the business.
// Each message once a call, MESSAGES_PER_CALL a call, CALLER_TEXTS_PER_DAY / CALLER_EMAILS_PER_DAY a workspace a day,
// never on the free plan. The answer is always words for the model (and a transcript line), never an error.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { MESSAGES_PER_CALL, canGoElsewhere, filledMessage, isEmailAddress, messageLine } from "@outreach/core/caller-messages";
import { countryOfZone, dncSet, localNumber, phoneParts } from "@outreach/core/phone";
import { cantGetTexts, readTextNumber } from "@outreach/core/phone-risk";
import { businessOf } from "@outreach/core/variables";
import type { CallerMessage } from "@outreach/core/types";
import { Types } from "mongoose";
import { z } from "zod";
import { claimDaily } from "../../common/daily-claim";
import { notFound } from "../../common/errors";
import { WorkspaceData } from "../../common/workspace-data";
import { parse } from "../../common/zod";
import { ENV, type Env } from "../../config/env";
import type { M, Row } from "../../db/models";
import { Mailer } from "../auth/mailer";
import { BillingService } from "../billing/billing.service";
import { contactOut } from "../contacts/contacts.service";
import { SmsSender, TEXT_REFUSAL_WORDS, type TextRefusal } from "../sms/sms-sender";
import { VoiceService, theirNumber } from "./voice.service";

/** An agent's draft as the call reads it. */
type Draft = NonNullable<Awaited<ReturnType<VoiceService["draftOf"]>>>;

export interface MessageResult {
  sent: boolean;
  /** What the model is told. */
  text: string;
  /** The transcript line (the agent reports it with its time). Null when nothing was tried. */
  line: string | null;
}

/** What the model is told after each refusal (the transcript gets TEXT_REFUSAL_WORDS). */
const TEXT_TELL: Record<TextRefusal, string> = {
  not_set_up: "texts aren't set up for this business yet. Tell them plainly.",
  held: "texts to their country aren't switched on yet. Tell them plainly and offer to note what they need instead.",
  no_number: "this agent has no number of its own to text from. Tell them plainly.",
  risky: "that number can't take texts. Tell them plainly.",
  limit: "today's limit for texts has been reached. Tell them plainly.",
  opted_out: "they've asked not to get texts from this business. Tell them plainly and offer to note what they need instead.",
  refused: "the phone company refused it. Tell them plainly and offer to note what they need instead.",
};

@Injectable()
export class CallerMessages {
  private readonly log = new Logger("CallerMessages");

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("Membership") private readonly memberships: M<"Membership">,
    @InjectModel("User") private readonly users: M<"User">,
    private readonly voice: VoiceService,
    private readonly data: WorkspaceData,
    private readonly billing: BillingService,
    private readonly mailer: Mailer,
    private readonly sms: SmsSender,
  ) {}

  async send(callId: Types.ObjectId, body: unknown): Promise<MessageResult> {
    const input = parse(z.object({ message: z.string().max(64), email: z.string().trim().max(200).optional().default(""), number: z.string().trim().max(40).optional().default("") }), body ?? {});
    const call = await this.calls.findById(callId).lean();
    if (!call || !call.live) throw notFound("That call");
    const draft = await this.voice.draftOf(call);
    if (!draft) throw notFound("That agent");
    const m = (draft.messages ?? []).find((x) => x.id === input.message);
    if (!m) return { sent: false, line: null, text: "There's no message with that id. Use one listed under Texts and emails you can send." };
    return this.deliver(call, draft, m, input.email, {}, input.number);
  }

  /**
   * A booking on this call just went through: send the agent's "after every booking" messages (owner 2026-12-12) with
   * {booked_time} filled in, each with its transcript line. Returns words for book_time's result ("" when none).
   * An email goes only when an address is known (said on the call or on file); it never asks.
   */
  async afterBooking(callId: Types.ObjectId, when: string, email = ""): Promise<string> {
    const first = await this.calls.findById(callId).lean();
    const draft = first?.live ? await this.voice.draftOf(first) : null;
    const list = (draft?.messages ?? []).filter((m) => m.afterBooking && m.body.trim());
    const notes: string[] = [];
    for (const m of list) {
      const call = await this.calls.findById(callId).lean();
      if (!call || !draft) break;
      const r = await this.deliver(call, draft, m, email, { booked_time: when, booked: "Yes" });
      if (!r.line) continue;
      const at = call.answeredAt ? Math.max(0, Math.round((Date.now() - new Date(call.answeredAt).getTime()) / 1000)) : undefined;
      await this.calls.updateOne({ _id: callId }, { $push: { transcript: { who: "action", text: r.line, ...(at !== undefined ? { at } : {}) } } });
      const what = `${m.channel === "email" ? "email" : "text"} "${m.name.trim()}"`;
      notes.push(r.sent ? `The ${what} confirming it went to them.` : `The ${what} confirming it couldn't be sent: if they ask, say so plainly.`);
    }
    return notes.join(" ");
  }

  private async deliver(call: Row<"Call">, draft: Draft, m: CallerMessage, email: string, extra: Record<string, string>, given = ""): Promise<MessageResult> {
    const callId = call._id;
    const input = { email };
    const what = m.channel === "email" ? "email" : "text";
    const refuse = (why: string, tell: string): MessageResult => ({ sent: false, line: messageLine(m, null, why), text: `The ${what} wasn't sent: ${tell}` });

    const ws = call.workspaceId as Types.ObjectId;
    const settings = await this.data.settings(ws);
    const theirs = theirNumber(call);
    let textTo = theirs;
    if (m.channel === "text" && canGoElsewhere(m)) {
      if (given) {
        const country = countryOfZone(settings.timezone);
        const read = readTextNumber(given, [...new Set([phoneParts(theirs ?? "")?.country, country].filter((c): c is string => Boolean(c)))], theirs);
        if ("tell" in read) return { sent: false, line: null, text: `Not sent: ${read.tell}` };
        textTo = read.e164;
        if (dncSet(settings.doNotCall ?? [], country).has(textTo)) return refuse(TEXT_REFUSAL_WORDS.opted_out, "that number has asked this business not to contact it. Ask if there's another one, or leave it.");
      } else if (!theirs || cantGetTexts(theirs)) {
        return { sent: false, line: null, text: `Not sent: ${theirs ? "the number they're on is a landline, which can't get texts" : "their number is hidden"}. Ask what cell or mobile number to send it to.` };
      }
    }

    const sent = (call.messages ?? []) as { id: string; to?: string }[];
    // A text that can go elsewhere may go again to a different number: the first one was wrong.
    if (sent.some((x) => x.id === m.id && !(canGoElsewhere(m) && x.to !== textTo))) return { sent: false, line: null, text: `That ${what} was already sent on this call. Tell them it went earlier; don't send it again.` };
    if (sent.length >= MESSAGES_PER_CALL) return refuse("the most for one call", "that's the most this call can send. Tell them plainly.");
    if ((await this.billing.transferBlock(ws)) === "plan") return refuse("not on the free plan", "texts and emails aren't on the free plan. Tell them plainly that nothing was sent.");

    const business = businessOf(draft, settings.businessName) || "the business";
    const contact = call.contactId ? await this.contacts.findOne({ _id: call.contactId, workspaceId: ws }).lean() : null;
    const person = contact ? contactOut(contact) : null;
    // Like the call's own values: a caller to our number is known by caller ID only, so not their stored details.
    const unverified = call.direction === "inbound" && !call.test;
    const values: Record<string, string> = {
      ...(unverified ? {} : (person?.fields ?? {})),
      ...Object.fromEntries((draft.facts ?? []).filter((f) => f.value.trim()).map((f) => [f.key, f.value.trim()])),
      ...((call.saved ?? {}) as Record<string, string>),
      ...extra,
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
      const to = textTo;
      if (!to) return refuse("no phone number on this call", "there's no phone number on this call to text. Tell them plainly.");
      const r = await this.sms.send({ ws, agentId: call.agentId as Types.ObjectId | null, to, text, zone, ref: String(callId) });
      if (!r.ok) {
        if (r.why === "refused") this.log.warn(`call ${String(callId)}: text refused`);
        return refuse(TEXT_REFUSAL_WORDS[r.why], TEXT_TELL[r.why]);
      }
      return this.record(callId, m, to, r.ref, to !== theirs);
    }

    const said = input.email.toLowerCase();
    const onFile = unverified ? "" : (person?.email ?? "").toLowerCase();
    const to = said || onFile || String((call.saved as Record<string, string> | undefined)?.email ?? "").toLowerCase();
    if (!to) return { sent: false, line: null, text: "There's no email on file for them, so it can't go by email. Tell them plainly; never ask for their email on a call." };
    if (!isEmailAddress(to)) return { sent: false, line: null, text: `"${to}" isn't a whole email address, so nothing was sent. Tell them plainly; never ask for their email on a call.` };
    if (!(await claimDaily(this.workspaces, ws, zone, "emails", this.env.CALLER_EMAILS_PER_DAY))) return refuse("today's limit for emails", "today's limit for emails has been reached. Tell them plainly.");
    const replyTo = m.replyTo?.trim() || (await this.ownerEmail(ws));
    const why = await this.mailer.sendCallerMessage({ to, business, replyTo, subject: subject || m.name, body: text });
    if (why) return refuse(why, `${why}. Tell them plainly; if it may be a typo, check the address with them.`);
    return this.record(callId, m, to, null);
  }

  private async record(callId: Types.ObjectId, m: CallerMessage, to: string, ref: string | null, elsewhere = false): Promise<MessageResult> {
    await this.calls.updateOne({ _id: callId }, { $push: { messages: { id: m.id, channel: m.channel, to, at: new Date(), ref } } });
    const what = m.channel === "email" ? `the email "${m.name.trim()}" to ${to}` : `the text "${m.name.trim()}" to ${elsewhere ? localNumber(to) : "the number they're on"}`;
    return { sent: true, line: messageLine(m, to), text: `Sent ${what}. Tell them it's on its way, in a few words.` };
  }

  /** Where a caller's reply goes when the message doesn't say: the workspace's first owner. */
  private async ownerEmail(ws: Types.ObjectId): Promise<string | null> {
    const owner = await this.memberships.findOne({ workspaceId: ws, role: "owner" }).sort({ createdAt: 1 }).lean();
    const user = owner ? await this.users.findById(owner.userId, { email: 1 }).lean() : null;
    return user?.email ?? null;
  }
}
