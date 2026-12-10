import { Module } from "@nestjs/common";
import { VoiceModule } from "../voice/voice.module";
import { CallEmails } from "./call-emails";
import { CallWebhooks } from "./call-webhooks";
import { NotificationsController, WebhooksController } from "./notifications.controller";
import { WebhookSender } from "./webhook-sender";

/** What the business hears about its calls: summary emails, webhooks (owner 2026-12-11, AppSumo build step 4). */
@Module({ imports: [VoiceModule], controllers: [NotificationsController, WebhooksController], providers: [WebhookSender, CallWebhooks, CallEmails], exports: [WebhookSender, CallEmails] })
export class NotificationsModule {}
