import { Module } from "@nestjs/common";
import { ContactsModule } from "../contacts/contacts.module";
import { NumbersModule } from "../numbers/numbers.module";
import { VoiceModule } from "../voice/voice.module";
import { BillingModule } from "../billing/billing.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { CampaignPreview } from "./campaign-preview";
import { CampaignRunner } from "./campaign-runner";
import { CampaignTriggers } from "./campaign-triggers";
import { FollowUpTexts } from "./follow-up-texts";
import { SmsModule } from "../sms/sms.module";
import { HooksController } from "./hooks.controller";
import { CampaignsController } from "./campaigns.controller";
import { CallLinkController } from "./call-link.controller";

@Module({ imports: [ContactsModule, NumbersModule, VoiceModule, BillingModule, NotificationsModule, SmsModule], controllers: [CampaignsController, HooksController, CallLinkController], providers: [CampaignPreview, CampaignRunner, CampaignTriggers, FollowUpTexts], exports: [CampaignRunner] })
export class CampaignsModule {}
