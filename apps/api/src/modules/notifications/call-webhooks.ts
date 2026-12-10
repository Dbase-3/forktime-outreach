// Webhooks after every call (owner 2026-12-11, AppSumo build step 4). When a call is filed as ended,
// each of the workspace's webhooks that wants that agent's calls (Settings → Webhooks), and each of
// the agent's own "send to a webhook" after-call actions, gets the call's body (WebhookSender), as a
// job: 3 tries, backing off. Test calls are sent too, marked `test: true` (like CRM saves; the owner
// sees it arrive while trying the agent). A campaign's own webhook is sent by the campaign runner.

import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { webhookWants } from "@outreach/core/notifications";
import { Types } from "mongoose";
import type { M } from "../../db/models";
import { JobsService } from "../jobs/jobs.service";
import { VoiceService } from "../voice/voice.service";
import { WebhookSender } from "./webhook-sender";

/** The address in an after-call action's detail ("POST to https://…"): the first https:// URL in it. */
export function afterCallUrl(detail: string): string | null {
  const m = /https:\/\/[^\s"'<>]+/.exec(detail);
  return m ? m[0].replace(/[).,;]+$/, "") : null;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

@Injectable()
export class CallWebhooks implements OnModuleInit {
  private readonly log = new Logger("CallWebhooks");

  constructor(
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Webhook") private readonly webhooks: M<"Webhook">,
    private readonly voice: VoiceService,
    private readonly jobs: JobsService,
    private readonly sender: WebhookSender,
  ) {}

  onModuleInit() {
    this.voice.onEnded(async (callId) => void (await this.afterCall(callId)));
    this.jobs.register("send-call-webhook", (d) => this.deliver(new Types.ObjectId(d.callId), d.target));
  }

  /** Queue one delivery per webhook that wants this call. Returns the targets queued. */
  async afterCall(callId: Types.ObjectId): Promise<string[]> {
    const call = await this.calls.findById(callId, { workspaceId: 1, agentId: 1, config: 1, agentVersionId: 1 }).lean();
    if (!call?.agentId) return [];
    const hooks = (await this.webhooks.find({ workspaceId: call.workspaceId, enabled: true }, { agentIds: 1, enabled: 1 }).lean()).filter((h) => webhookWants({ enabled: Boolean(h.enabled), agentIds: h.agentIds ?? [] }, String(call.agentId)));
    const draft = await this.voice.draftOf(call);
    const own = (draft?.afterCall ?? []).filter((a) => a.kind === "send_webhook" && a.integration === "webhook");
    const targets = [...hooks.map((h) => `hook:${String(h._id)}`), ...own.map((a) => `agent:${a.id}`)];
    for (const target of targets) {
      await this.jobs.enqueue("send-call-webhook", { callId: String(callId), target }, `callhook-${String(callId)}-${target.replace(/[^A-Za-z0-9_-]/g, "_")}`).catch((err) => this.log.warn(`call ${String(callId)} → ${target}: ${err instanceof Error ? err.message : err}`));
    }
    return targets;
  }

  /** Send one. A refusal or no answer throws, so the queue tries again; each try is noted on the webhook. */
  async deliver(callId: Types.ObjectId, target: string): Promise<void> {
    const [kind, id] = [target.slice(0, target.indexOf(":")), target.slice(target.indexOf(":") + 1)];
    const call = await this.calls.findById(callId, { workspaceId: 1, config: 1, agentVersionId: 1 }).lean();
    if (!call) return;
    let url: string | null = null;
    let label = "";
    if (kind === "hook") {
      if (!Types.ObjectId.isValid(id)) return;
      const hook = await this.webhooks.findOne({ _id: new Types.ObjectId(id), workspaceId: call.workspaceId }).lean();
      if (!hook?.enabled) return; // removed or turned off since
      url = hook.url;
      label = `Sent to your webhook ${hostOf(url)}`;
    } else {
      const draft = await this.voice.draftOf(call);
      const action = draft?.afterCall?.find((a) => a.id === id);
      if (!action) return;
      url = afterCallUrl(action.detail);
      label = `After the call: sent to ${url ? hostOf(url) : "your webhook"}`;
      if (!url) {
        await this.line(callId, "After the call: not sent to your webhook (its address isn't an https:// address)");
        return;
      }
    }
    const event = await this.sender.callEvent(callId);
    if (!event) return;
    let status = 0;
    let error: string | null = null;
    try {
      status = await this.sender.send(call.workspaceId, url, event.body);
      if (status < 200 || status >= 300) error = `It answered ${status}.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    if (kind === "hook") await this.webhooks.updateOne({ _id: new Types.ObjectId(id) }, { $set: { last: { at: new Date(), status, ok: !error, error } } });
    if (error) throw new Error(`${hostOf(url)}: ${error}`);
    await this.line(callId, `${label} (${status})`);
  }

  private line(callId: Types.ObjectId, text: string) {
    return this.calls.updateOne({ _id: callId }, { $push: { transcript: { who: "action", text } } });
  }
}
