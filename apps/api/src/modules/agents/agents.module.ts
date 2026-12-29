import { Module } from "@nestjs/common";
import { AgentsController } from "./agents.controller";
import { AgentsService } from "./agents.service";
import { BillingModule } from "../billing/billing.module";
import { SaidAsModule } from "../builder/said-as";

@Module({ imports: [BillingModule, SaidAsModule], controllers: [AgentsController], providers: [AgentsService], exports: [AgentsService] })
export class AgentsModule {}
