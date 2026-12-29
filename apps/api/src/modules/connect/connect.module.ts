import { Module } from "@nestjs/common";
import { ConnectController, OAuthController } from "./connect.controller";
import { ConnectService } from "./connect.service";
import { McpController } from "./mcp.controller";

@Module({ controllers: [OAuthController, ConnectController, McpController], providers: [ConnectService] })
export class ConnectModule {}
