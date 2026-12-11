import { Inject, Logger, Module, type OnApplicationBootstrap } from "@nestjs/common";
import { ENV, type Env } from "../../config/env";
import { BillingModule } from "../billing/billing.module";
import { InboundLine } from "./inbound-line.service";
import { NumberBuying } from "./number-buying.service";
import { NumberRequestsController } from "./number-requests.controller";
import { NumbersController } from "./numbers.controller";
import { SharedLine } from "./shared-line.service";

@Module({ imports: [BillingModule], controllers: [NumbersController, NumberRequestsController], providers: [SharedLine, InboundLine, NumberBuying], exports: [SharedLine, InboundLine, NumberBuying] })
export class NumbersModule implements OnApplicationBootstrap {
  constructor(private readonly inbound: InboundLine, @Inject(ENV) private readonly env: Env) {}

  /** A trunk update that failed after a purchase is made good at the next start. */
  onApplicationBootstrap() {
    if (this.env.NODE_ENV === "test" || this.env.LIVE_DATA === "on") return;
    void this.inbound.sync().catch((err) => new Logger("NumbersModule").error(`inbound trunk sync: ${err instanceof Error ? err.message : err}`));
  }
}
