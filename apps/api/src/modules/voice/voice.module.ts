import { Module } from "@nestjs/common";
import { NumbersModule } from "../numbers/numbers.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { LiveKitService } from "./livekit.service";
import { InboundController, RuntimeController, RuntimeGuard, TestCallsController } from "./voice.controller";
import { VoiceService } from "./voice.service";
import { CallerMessages } from "./caller-messages.service";
import { Referrals } from "./referrals.service";
import { BillingModule } from "../billing/billing.module";
import { MinutesAlerts } from "../billing/minutes-alerts";
import { CallBackNotice } from "./call-back-notice";
import { SonioxAlert } from "./soniox-alert";
import { SmsModule } from "../sms/sms.module";

@Module({ imports: [IntegrationsModule, NumbersModule, BillingModule, SmsModule], controllers: [TestCallsController, RuntimeController, InboundController], providers: [VoiceService, CallerMessages, Referrals, SonioxAlert, LiveKitService, RuntimeGuard, MinutesAlerts, CallBackNotice], exports: [VoiceService, MinutesAlerts, CallBackNotice] })
export class VoiceModule {}
