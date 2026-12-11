import { Module } from "@nestjs/common";
import { ConnectionsService } from "./connections.service";
import { IntegrationsController, OAuthCallbackController } from "./integrations.controller";

@Module({ controllers: [IntegrationsController, OAuthCallbackController], providers: [ConnectionsService], exports: [ConnectionsService] })
export class IntegrationsModule {}
