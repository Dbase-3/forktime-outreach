import { Global, Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { ErrorFilter } from "./error.filter";
import { AuthGuard, WorkspaceGuard } from "./guards";
import { BuildLock } from "./build-lock";
import { ContactChanges } from "./contact-changes";
import { KnowledgeIndex } from "./knowledge-index";
import { LiveEvents } from "./live-events";
import { Tickets } from "./tickets";
import { WorkspaceData } from "./workspace-data";

@Global()
@Module({
  providers: [
    AuthGuard,
    WorkspaceGuard,
    WorkspaceData,
    KnowledgeIndex,
    ContactChanges,
    LiveEvents,
    BuildLock,
    Tickets,
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_GUARD, useExisting: WorkspaceGuard },
    { provide: APP_FILTER, useClass: ErrorFilter },
  ],
  exports: [WorkspaceGuard, WorkspaceData, KnowledgeIndex, ContactChanges, LiveEvents, BuildLock, Tickets],
})
export class CommonModule {}
