import { Module } from "@nestjs/common";
import { NumbersModule } from "../numbers/numbers.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { LiveKitService } from "./livekit.service";
import { InboundController, RuntimeController, RuntimeGuard, TestCallsController } from "./voice.controller";
import { VoiceService } from "./voice.service";
import { BillingModule } from "../billing/billing.module";
import { MinutesAlerts } from "../billing/minutes-alerts";

@Module({ imports: [IntegrationsModule, NumbersModule, BillingModule], controllers: [TestCallsController, RuntimeController, InboundController], providers: [VoiceService, LiveKitService, RuntimeGuard, MinutesAlerts], exports: [VoiceService, MinutesAlerts] })
export class VoiceModule {}
