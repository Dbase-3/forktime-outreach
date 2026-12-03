// An agent is locked while a build or a practice run works on it (owner 2026-12-03: "things should be locked as it's
// working so things are not messed up"). The build's fixer rewrites the draft, and a fix that didn't help puts the
// draft back as it was, so an edit made in between would be lost. Filling in business facts is the one edit allowed
// (PUT agents/:id/facts); the build keeps whatever was typed.

import { HttpStatus, Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { BUILDING_CODE, BUILDING_MESSAGE, BUILD_STALE_MS } from "@outreach/core/agent-build";
import type { Types } from "mongoose";
import type { M, Row } from "../db/models";
import { ApiError } from "./errors";

const RUNNING = { $nin: ["done", "failed"] };
export const BUILD_DIED = "The build stopped partway (the server restarted). Nothing was lost: open the agent, or run the practice calls again.";

@Injectable()
export class BuildLock {
  constructor(@InjectModel("AgentBuild") private readonly builds: M<"AgentBuild">) {}

  /** A build with no progress for BUILD_STALE_MS has died: mark it failed, so its agent isn't locked for ever. */
  async expire(ws: Types.ObjectId, now = new Date()): Promise<void> {
    await this.builds.updateMany({ workspaceId: ws, status: RUNNING, updatedAt: { $lt: new Date(now.getTime() - BUILD_STALE_MS) } }, { $set: { status: "failed", error: BUILD_DIED, progress: null } });
  }

  /** The build working on this agent right now, or null. */
  async running(ws: Types.ObjectId, agentId: Types.ObjectId, now = new Date()): Promise<Row<"AgentBuild"> | null> {
    await this.expire(ws, now);
    return this.builds.findOne({ workspaceId: ws, agentId, status: RUNNING }).sort({ createdAt: -1 }).lean();
  }

  /** Refuses (409 `building`) while the agent is being built or practised. */
  async assertFree(ws: Types.ObjectId, agentId: Types.ObjectId): Promise<void> {
    if (await this.running(ws, agentId)) throw new ApiError(HttpStatus.CONFLICT, BUILDING_CODE, BUILDING_MESSAGE);
  }
}
