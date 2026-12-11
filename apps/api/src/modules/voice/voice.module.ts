import { Module } from "@nestjs/common";
import { NumbersModule } from "../numbers/numbers.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { LiveKitService } from "./livekit.service";
import { InboundController, RuntimeController, RuntimeGuard, TestCallsController } from "./voice.controller";
import { VoiceService } from "./voice.service";
import { CallerMessages } from "./caller-messages.service";
import { BillingModule } from "../billing/billing.module";
import { MinutesAlerts } from "../billing/minutes-alerts";
import { CallBackNotice } from "./call-back-notice";
import { CallCostsController } from "./call-costs.controller";

@Module({ imports: [IntegrationsModule, NumbersModule, BillingModule], controllers: [TestCallsController, RuntimeController, InboundController, CallCostsController], providers: [VoiceService, CallerMessages, LiveKitService, RuntimeGuard, MinutesAlerts, CallBackNotice], exports: [VoiceService, MinutesAlerts, CallBackNotice] })
export class VoiceModule {}
