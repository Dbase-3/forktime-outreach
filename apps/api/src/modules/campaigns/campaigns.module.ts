import { Module } from "@nestjs/common";
import { ContactsModule } from "../contacts/contacts.module";
import { NumbersModule } from "../numbers/numbers.module";
import { VoiceModule } from "../voice/voice.module";
import { CampaignRunner } from "./campaign-runner";
import { CampaignsController } from "./campaigns.controller";

@Module({ imports: [ContactsModule, NumbersModule, VoiceModule], controllers: [CampaignsController], providers: [CampaignRunner], exports: [CampaignRunner] })
export class CampaignsModule {}
