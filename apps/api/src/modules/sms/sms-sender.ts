// Every text Minti sends (owner 2026-12-12: "we need SMS"): to the person on a call (CallerMessages), a campaign's
// follow-up (CampaignRunner), a booking confirmation. One place decides how:
//  - an Australian mobile (+614…) goes through Mobile Message with Minti's own sender (cheap, one-way), and ONLY
//    through it (owner 2026-12-12: "for only Australia we will be using Mobile Message"; "hold the Australia SMS till
//    [the sender] is resolved"): no sender set = Australian texts are off, never sent another way;
//  - anything else goes through Telnyx from the agent's own bought number, on Minti's messaging profile (replies reach
//    that number). The shared Minti line never texts.
// Also here: the workspace's daily limit, never a number we must not reach (premium, satellite…), and for marketing
// texts (follow-ups) the do-not-call list and a short opt-out link (US and Australian law ask for one; Mobile Message
// can't take a STOP reply). The answer says why when nothing went.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { countryOfZone, dncSet, phoneParts } from "@outreach/core/phone";
import { riskyDestination } from "@outreach/core/phone-risk";
import { randomBytes } from "node:crypto";
import { Types } from "mongoose";
import { claimDaily } from "../../common/daily-claim";
import { WorkspaceData } from "../../common/workspace-data";
import { ENV, type Env } from "../../config/env";
import type { M } from "../../db/models";
import { TelnyxClient } from "../numbers/telnyx";
import { sendMobileMessage } from "./mobile-message";

export type TextProvider = "mobile_message" | "telnyx";
export type TextRefusal = "not_set_up" | "held" | "no_number" | "risky" | "limit" | "opted_out" | "refused";
export type TextResult = { ok: true; provider: TextProvider; ref: string; to: string } | { ok: false; why: TextRefusal };

/** What each refusal means, in a few words (transcripts, the model, the team). */
export const TEXT_REFUSAL_WORDS: Record<TextRefusal, string> = {
  not_set_up: "texts aren't set up yet",
  held: "texts to that country aren't switched on yet",
  no_number: "the agent has no number of its own",
  risky: "that number can't take texts",
  limit: "today's limit for texts",
  opted_out: "they've asked not to be contacted",
  refused: "the phone company refused it",
};

/** A short public link that takes a number off a workspace's texts and calls (app/o/[code]). */
export const OPT_OUT_PATH = "/o/";

const isAuMobile = (e164: string) => /^\+614\d{8}$/.test(e164);

@Injectable()
export class SmsSender {
  private readonly log = new Logger("SmsSender");

  /** The two providers; swapped by the tests. */
  transport = {
    mobileMessage: (o: { to: string; text: string; sender: string; ref?: string }) => sendMobileMessage({ ...o, username: this.env.MOBILE_MESSAGE_API_USERNAME!, password: this.env.MOBILE_MESSAGE_API_PASSWORD! }),
    telnyx: async (o: { from: string; to: string; text: string; profileId: string; numberId: string | null }) => {
      const telnyx = new TelnyxClient(this.env.TELNYX_API_KEY!);
      if (o.numberId) {
        const n = await telnyx.find(o.from);
        if (n) await telnyx.setMessagingProfile(n.id, o.profileId);
        await this.numbers.updateOne({ _id: o.numberId }, { $set: { messagingProfile: o.profileId } });
      }
      return telnyx.sendText(o);
    },
  };

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("OptOutLink") private readonly links: M<"OptOutLink">,
    private readonly data: WorkspaceData,
  ) {}

  get mobileMessageReady(): boolean {
    return Boolean(this.env.MOBILE_MESSAGE_API_USERNAME && this.env.MOBILE_MESSAGE_API_PASSWORD && this.env.MINTI_SMS_SENDER_AU);
  }

  get telnyxReady(): boolean {
    return Boolean(this.env.MINTI_MESSAGING_PROFILE_ID && this.env.TELNYX_API_KEY);
  }

  /** What this server can text: Australian mobiles (Mobile Message only), and every other number (Telnyx). */
  get ready(): { australia: boolean; everywhere: boolean } {
    return { australia: this.mobileMessageReady, everywhere: this.telnyxReady };
  }

  /**
   * Send one text. `marketing` = a text nobody asked for on a call (a campaign follow-up): never to a number on the
   * do-not-call list, and an opt-out link is added (the caller passes `optOut: true` once the text has room for it).
   */
  async send(o: { ws: Types.ObjectId; agentId: Types.ObjectId | null; to: string; text: string; zone: string; marketing?: boolean; ref?: string }): Promise<TextResult> {
    if (!this.mobileMessageReady && !this.telnyxReady) return { ok: false, why: "not_set_up" };
    if (riskyDestination(o.to)) return { ok: false, why: "risky" };
    if (this.held(o.to)) return { ok: false, why: "held" };
    if (o.marketing) {
      const settings = await this.data.settings(o.ws);
      if (dncSet(settings.doNotCall ?? [], countryOfZone(settings.timezone)).has(o.to)) return { ok: false, why: "opted_out" };
    }
    const australian = isAuMobile(o.to);
    if (australian && !this.mobileMessageReady) return { ok: false, why: "not_set_up" };
    const from = australian ? null : await this.ownNumber(o.ws, o.agentId);
    if (!australian && !this.telnyxReady) return { ok: false, why: "not_set_up" };
    if (!australian && !from) return { ok: false, why: "no_number" };
    if (!(await claimDaily(this.workspaces, o.ws, o.zone || "UTC", "texts", this.env.CALLER_TEXTS_PER_DAY))) return { ok: false, why: "limit" };
    const text = o.marketing ? `${o.text}\n${await this.optOutLine(o.ws, o.to)}` : o.text;

    if (australian) {
      try {
        return { ok: true, provider: "mobile_message", ref: await this.transport.mobileMessage({ to: o.to, text, sender: this.env.MINTI_SMS_SENDER_AU!, ref: o.ref }), to: o.to };
      } catch (err) {
        this.log.warn(`Mobile Message failed for ${o.to.slice(0, -4)}••••: ${err instanceof Error ? err.message : err}`);
        return { ok: false, why: "refused" };
      }
    }
    try {
      const profileId = this.env.MINTI_MESSAGING_PROFILE_ID!;
      const ref = await this.transport.telnyx({ from: from!.e164, to: o.to, text, profileId, numberId: from!.messagingProfile === profileId ? null : from!.id });
      return { ok: true, provider: "telnyx", ref, to: o.to };
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      this.log.warn(`Telnyx refused a text to ${o.to.slice(0, -4)}••••: ${why}`);
      // They replied STOP to this number before: Telnyx blocks it (40300). Respect it everywhere.
      if (/40300|opted out|STOP/i.test(why)) return { ok: false, why: "opted_out" };
      return { ok: false, why: "refused" };
    }
  }

  /** A number in a country Minti doesn't text yet (SMS_HOLD_COUNTRIES; the US until 10DLC is registered). */
  held(e164: string): boolean {
    const held = this.env.SMS_HOLD_COUNTRIES.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
    const country = phoneParts(e164)?.country ?? "";
    return Boolean(country) && held.includes(country);
  }

  /** "Opt out: app.minti.ai/o/Ab3dE9xK" — one link per workspace and number, reused. */
  private async optOutLine(ws: Types.ObjectId, e164: string): Promise<string> {
    const code = randomBytes(6).toString("base64url");
    const row = await this.links.findOneAndUpdate({ workspaceId: ws, e164 }, { $setOnInsert: { code } }, { upsert: true, new: true }).lean();
    const host = this.env.APP_URL.replace(/\/$/, "").replace(/^https?:\/\//, "");
    return `Opt out: ${host}${OPT_OUT_PATH}${row!.code}`;
  }

  /** The agent's own bought number (not the shared Minti line): texts come from it, so replies reach the business. */
  private async ownNumber(ws: Types.ObjectId, agentId: Types.ObjectId | null): Promise<{ id: string; e164: string; messagingProfile: string | null } | null> {
    const agent = agentId ? await this.agents.findOne({ _id: agentId, workspaceId: ws }, { numberId: 1 }).lean() : null;
    if (!agent?.numberId) return null;
    const n = await this.numbers.findOne({ _id: agent.numberId, workspaceId: ws, status: "active", provider: "telnyx", shared: { $ne: true } }, { e164: 1, messagingProfile: 1 }).lean();
    return n ? { id: String(n._id), e164: n.e164, messagingProfile: n.messagingProfile ?? null } : null;
  }
}
