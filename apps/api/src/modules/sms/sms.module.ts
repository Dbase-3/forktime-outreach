import { Module } from "@nestjs/common";
import { OptOutController } from "./opt-out.controller";
import { SmsSender } from "./sms-sender";

/** Sending texts (Mobile Message for Australian mobiles, Telnyx for the rest). Models are global (DbModule). */
@Module({ controllers: [OptOutController], providers: [SmsSender], exports: [SmsSender] })
export class SmsModule {}
