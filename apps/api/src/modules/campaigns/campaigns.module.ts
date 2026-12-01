import { Module } from "@nestjs/common";
import { ContactsModule } from "../contacts/contacts.module";
import { NumbersModule } from "../numbers/numbers.module";
import { VoiceModule } from "../voice/voice.module";
import { BillingModule } from "../billing/billing.module";
import { CampaignRunner } from "./campaign-runner";
import { CampaignTriggers } from "./campaign-triggers";
import { HooksController } from "./hooks.controller";
import { CampaignsController } from "./campaigns.controller";

@Module({ imports: [ContactsModule, NumbersModule, VoiceModule, BillingModule], controllers: [CampaignsController, HooksController], providers: [CampaignRunner, CampaignTriggers], exports: [CampaignRunner] })
export class CampaignsModule {}
