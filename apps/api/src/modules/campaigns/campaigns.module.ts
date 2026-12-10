import { Module } from "@nestjs/common";
import { ContactsModule } from "../contacts/contacts.module";
import { NumbersModule } from "../numbers/numbers.module";
import { VoiceModule } from "../voice/voice.module";
import { BillingModule } from "../billing/billing.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { CampaignRunner } from "./campaign-runner";
import { CampaignTriggers } from "./campaign-triggers";
import { HooksController } from "./hooks.controller";
import { CampaignsController } from "./campaigns.controller";
import { CallLinkController } from "./call-link.controller";

@Module({ imports: [ContactsModule, NumbersModule, VoiceModule, BillingModule, NotificationsModule], controllers: [CampaignsController, HooksController, CallLinkController], providers: [CampaignRunner, CampaignTriggers], exports: [CampaignRunner] })
export class CampaignsModule {}
