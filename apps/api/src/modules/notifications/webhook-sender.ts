// Every webhook Minti sends about a call goes through here: the campaign's own webhook, the
// workspace's webhooks (Settings → Webhooks) and an agent's "send to a webhook" after the call.
// One body for all of them, signed with the workspace's secret (Stripe-style):
//   X-Minti-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">
// The real client refuses http and private addresses (safe-fetch); tests swap `post`.

import { createHmac, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { reached } from "@outreach/core/dialing";
import type { Types } from "mongoose";
import type { M } from "../../db/models";
import { contactOut } from "../contacts/contacts.service";
import { safeJsonRequest } from "../../common/safe-fetch";
import { campaignOut } from "../../common/serialize";

export type WebhookPost = (url: string, o: { body: string; headers: Record<string, string> }) => Promise<{ status: number }>;

export function webhookSignature(secret: string, body: string, t: number): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/** What a call's webhook body looks like (also the sample Settings sends with "Send a test"). */
export const SAMPLE_CALL_EVENT = {
  event: "call.ended",
  test: true,
  agent: { id: "agent_id", name: "Front desk" },
  campaign: null,
  call: {
    id: "call_id",
    direction: "inbound",
    startedAt: "2026-12-11T04:15:00.000Z",
    durationSec: 94,
    attempt: 1,
    answered: true,
    endReason: "caller_hung_up",
    outcome: "callback_requested",
    summary: "Sam's kitchen tap is leaking. Wants a plumber tomorrow morning.",
    answers: { issue: "Leaking kitchen tap", callback_number: "+14165550123" },
    to: "+14375550100",
    from: "+14165550123",
    callBackAt: null,
    transferredTo: null,
    recordingUrl: null,
  },
  contact: { id: "contact_id", name: "Sam Lee", phone: "+14165550123", email: null, fields: {} },
};

@Injectable()
export class WebhookSender {
  /** Swapped by the tests (the real one refuses private addresses, as it should). */
  post: WebhookPost = (url, o) => safeJsonRequest(url, { method: "POST", headers: o.headers, body: o.body, timeoutMs: 10_000 });

  constructor(
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
  ) {}

  /** The workspace's signing secret, made the first time it's needed. */
  async secretOf(ws: Types.ObjectId): Promise<string> {
    const w = await this.workspaces.findById(ws, { webhookSecret: 1 }).select("+webhookSecret").lean();
    if (w?.webhookSecret) return w.webhookSecret;
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    // Two at once: the first one written wins and both read it back.
    await this.workspaces.updateOne({ _id: ws, webhookSecret: { $exists: false } }, { $set: { webhookSecret: secret } });
    return (await this.workspaces.findById(ws, { webhookSecret: 1 }).select("+webhookSecret").lean())?.webhookSecret ?? secret;
  }

  /** The body for a finished call, or null when the call is gone. */
  async callEvent(callId: Types.ObjectId): Promise<{ ws: Types.ObjectId; body: string } | null> {
    const call = await this.calls.findById(callId).lean();
    if (!call) return null;
    const [contact, campaign, agent] = await Promise.all([
      call.contactId ? this.contacts.findById(call.contactId).lean() : null,
      call.campaignId ? this.campaigns.findById(call.campaignId).lean() : null,
      call.agentId ? this.agents.findById(call.agentId, { "draft.name": 1 }).lean() : null,
    ]);
    const person = contact ? contactOut(contact) : null;
    const transfer = call.transfer as { name?: string } | null | undefined;
    const body = JSON.stringify({
      event: "call.ended",
      test: Boolean(call.test),
      agent: call.agentId ? { id: String(call.agentId), name: ((agent?.draft ?? {}) as { name?: string }).name ?? "" } : null,
      campaign: campaign ? { id: String(campaign._id), name: campaignOut(campaign).name } : null,
      call: {
        id: String(call._id),
        direction: call.direction ?? "outbound",
        startedAt: call.startedAt.toISOString(),
        durationSec: call.durationSec ?? 0,
        attempt: call.attempt ?? 1,
        answered: reached(call.endReason),
        endReason: call.endReason ?? null,
        outcome: call.outcome ?? "",
        summary: call.summary ?? "",
        answers: call.saved ?? {},
        to: call.toNumber ?? null,
        from: call.fromNumber ?? null,
        callBackAt: call.callBackAt ? call.callBackAt.toISOString() : null,
        transferredTo: transfer?.name ?? null,
        recordingUrl: (call.recording as { url?: string } | null)?.url ?? null,
      },
      contact: person ? { id: person.id, name: person.name, phone: person.phone, email: person.email ?? null, fields: person.fields } : null,
    });
    return { ws: call.workspaceId, body };
  }

  /** POST a body, signed. Returns the answer's status (never throws for a refusal; a network failure throws). */
  async send(ws: Types.ObjectId, url: string, body: string, event = "call.ended"): Promise<number> {
    const signature = webhookSignature(await this.secretOf(ws), body, Math.floor(Date.now() / 1000));
    const res = await this.post(url, { body, headers: { "content-type": "application/json", "user-agent": "Minti-Webhooks/1.0", "x-minti-event": event, "x-minti-signature": signature } });
    return res.status;
  }
}
