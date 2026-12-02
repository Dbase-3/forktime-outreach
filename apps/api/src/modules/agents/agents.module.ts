import { Module } from "@nestjs/common";
import { AgentsController } from "./agents.controller";
import { AgentsService } from "./agents.service";
import { BillingModule } from "../billing/billing.module";

@Module({ imports: [BillingModule], controllers: [AgentsController], providers: [AgentsService] })
export class AgentsModule {}
