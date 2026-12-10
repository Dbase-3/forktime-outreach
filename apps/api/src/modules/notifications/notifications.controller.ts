// Settings → Notifications and Settings → Webhooks (owner 2026-12-11, AppSumo build step 4).
// Everyone in the workspace can read the notification settings; owners and admins change them.
// Webhook addresses can carry secrets (a Zapier catch hook), so only owners and admins see them.

import { Body, Controller, Delete, Get, Param, Patch, Post, Put } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { notificationsOf, WEBHOOKS_MAX, type NotificationPrefs, type WebhookEndpoint } from "@outreach/core/notifications";
import { NotificationPrefsSchema, WebhookInputSchema } from "@outreach/core/schemas";
import { Types } from "mongoose";
import { Ctx, Roles } from "../../common/decorators";
import { conflict, notFound, unprocessable } from "../../common/errors";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { parse } from "../../common/zod";
import type { M, Row } from "../../db/models";
import { CallEmails } from "./call-emails";
import { SAMPLE_CALL_EVENT, WebhookSender } from "./webhook-sender";

const webhookOut = (h: Row<"Webhook">): WebhookEndpoint => {
  const last = h.last as { at?: Date; status?: number; ok?: boolean; error?: string | null } | null | undefined;
  return {
    id: String(h._id),
    url: h.url,
    agentIds: h.agentIds ?? [],
    enabled: Boolean(h.enabled),
    last: last?.at ? { at: last.at.toISOString(), status: last.status ?? 0, ok: Boolean(last.ok), error: last.error ?? null } : null,
    createdAt: h.createdAt.toISOString(),
  };
};

@Controller("w/:ws/notifications")
export class NotificationsController {
  constructor(
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    private readonly emails: CallEmails,
  ) {}

  @Get()
  async get(@Ctx() ctx: RequestContext) {
    return { prefs: await this.emails.prefsOf(ctx.workspaceId!), admins: await this.emails.admins(ctx.workspaceId!) };
  }

  @Put()
  @Roles("owner", "admin")
  async save(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const prefs: NotificationPrefs = notificationsOf(parse(NotificationPrefsSchema, body));
    prefs.recipients = [...new Set(prefs.recipients)];
    await this.workspaces.updateOne({ _id: ctx.workspaceId }, { $set: { notifications: prefs } });
    return { prefs, admins: await this.emails.admins(ctx.workspaceId!) };
  }

  /** The latest call's summary, to the person who asked (whatever the settings say). */
  @Post("sample")
  @Roles("owner", "admin")
  async sample(@Ctx() ctx: RequestContext) {
    const out = await this.emails.sample(ctx.workspaceId!, ctx.email);
    if (!out.callId) throw conflict("There are no finished calls to sum up yet. Make a test call from an agent's Preview first.");
    return { ...out, to: ctx.email };
  }
}

@Controller("w/:ws/webhooks")
@Roles("owner", "admin")
export class WebhooksController {
  constructor(
    @InjectModel("Webhook") private readonly webhooks: M<"Webhook">,
    private readonly sender: WebhookSender,
  ) {}

  private async load(ws: Types.ObjectId, id: string) {
    const h = await this.webhooks.findOne({ _id: oid(id, "That webhook"), workspaceId: ws }).lean();
    if (!h) throw notFound("That webhook");
    return h;
  }

  @Get()
  async list(@Ctx() ctx: RequestContext) {
    const rows = await this.webhooks.find({ workspaceId: ctx.workspaceId }).sort({ createdAt: 1 }).lean();
    return { webhooks: rows.map(webhookOut), sample: SAMPLE_CALL_EVENT };
  }

  /** The secret every webhook is signed with (X-Minti-Signature), made on first use. */
  @Get("secret")
  async secret(@Ctx() ctx: RequestContext) {
    return { secret: await this.sender.secretOf(ctx.workspaceId!) };
  }

  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(WebhookInputSchema, body);
    if ((await this.webhooks.countDocuments({ workspaceId: ctx.workspaceId })) >= WEBHOOKS_MAX) throw unprocessable(`A workspace can have ${WEBHOOKS_MAX} webhooks. Remove one first.`);
    const doc = await this.webhooks.create({ workspaceId: ctx.workspaceId, ...input });
    return webhookOut(doc.toObject() as Row<"Webhook">);
  }

  @Patch(":id")
  async update(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const h = await this.load(ctx.workspaceId!, id);
    const patch = parse(WebhookInputSchema.partial(), body);
    const next = await this.webhooks.findOneAndUpdate({ _id: h._id }, { $set: patch }, { new: true }).lean();
    return webhookOut(next!);
  }

  @Delete(":id")
  async remove(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const h = await this.load(ctx.workspaceId!, id);
    await this.webhooks.deleteOne({ _id: h._id });
    return { deleted: true };
  }

  /** "Send a test": the sample body, signed like a real one, and what came back. */
  @Post(":id/test")
  async test(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    const h = await this.load(ctx.workspaceId!, id);
    let status = 0;
    let error: string | null = null;
    try {
      status = await this.sender.send(ctx.workspaceId!, h.url, JSON.stringify(SAMPLE_CALL_EVENT));
      if (status < 200 || status >= 300) error = `It answered ${status}.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const last = { at: new Date(), status, ok: !error, error };
    await this.webhooks.updateOne({ _id: h._id }, { $set: { last } });
    return { ok: !error, status, error, webhook: webhookOut({ ...h, last } as Row<"Webhook">) };
  }
}
