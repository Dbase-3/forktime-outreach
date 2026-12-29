// Loads what the shared rules (@outreach/core) need to judge a change: the
// workspace's agents, campaigns, fields and settings, in core shapes.

import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import type { Campaign, FieldDef, Flow, WorkspaceSettings } from "@outreach/core/types";
import type { KnownField } from "@outreach/core/flow-tree";
import type { Types } from "mongoose";
import type { M } from "../db/models";
import { agentOut, campaignOut, fieldOut } from "./serialize";

/**
 * Connected integrations that can really be used: a key stored. Only the
 * available tools can store one (the connect route refuses the rest), so old
 * name-only records (HubSpot, Slack from the first sample) never count.
 * Same rule as `integrationOut`. No `providerId` here: callers add their own.
 */
export const USABLE = { connected: true, hasKey: true };

@Injectable()
export class WorkspaceData {
  constructor(
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("AgentVersion") private readonly versions: M<"AgentVersion">,
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
    @InjectModel("FieldDef") private readonly fields: M<"FieldDef">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("Integration") private readonly integrations: M<"Integration">,
  ) {}

  /** The integrations this workspace has connected (ids from @outreach/core/integrations). */
  async connected(ws: Types.ObjectId): Promise<string[]> {
    return (await this.integrations.find({ workspaceId: ws, ...USABLE }, { providerId: 1 }).lean()).map((i) => i.providerId);
  }

  async flows(ws: Types.ObjectId): Promise<(Flow & { publishedVersionId?: string })[]> {
    return (await this.agents.find({ workspaceId: ws, deletedAt: null }).lean()).map(agentOut);
  }

  /**
   * The agents as calls see them: a live agent is its PUBLISHED version (what campaign calls run), others their
   * draft. The campaign checks use this, so an unpublished edit (a cleared box mid-typing, lines not yet
   * translated) never pauses a running campaign (review 2026-12-02).
   */
  async callingFlows(ws: Types.ObjectId): Promise<Flow[]> {
    const flows = await this.flows(ws);
    const ids = flows.filter((f) => f.status === "live" && f.publishedVersionId).map((f) => f.publishedVersionId!);
    if (!ids.length) return flows;
    const published = new Map((await this.versions.find({ _id: { $in: ids }, workspaceId: ws }, { config: 1 }).lean()).map((v) => [String(v._id), v.config as Partial<Flow>]));
    return flows.map((f) => {
      const config = f.status === "live" && f.publishedVersionId ? published.get(f.publishedVersionId) : undefined;
      return config ? { ...f, ...config, id: f.id, status: f.status, numberId: f.numberId, publishedVersionId: f.publishedVersionId } : f;
    });
  }

  async campaignsOf(ws: Types.ObjectId): Promise<Campaign[]> {
    return (await this.campaigns.find({ workspaceId: ws, deletedAt: null }).lean()).map(campaignOut);
  }

  async defs(ws: Types.ObjectId): Promise<FieldDef[]> {
    return (await this.fields.find({ workspaceId: ws }).lean()).map(fieldOut);
  }

  /** Contact fields an agent's lines use, added to the workspace if it doesn't have them (the list import fills them). */
  async addFields(ws: Types.ObjectId, wanted: { key: string; label: string }[], source: string): Promise<void> {
    const have = new Set([...(await this.defs(ws)).map((d) => d.key), "first_name", "last_name", "name", "phone", "email"]);
    for (const { key, label } of wanted) {
      if (have.has(key)) continue;
      have.add(key);
      await this.fields.updateOne({ workspaceId: ws, key }, { $setOnInsert: { workspaceId: ws, key, label: label.trim().slice(0, 80) || key, type: "text", source } }, { upsert: true });
    }
  }

  /** Fields a decision may test without asking: the contact's own, typed, plus name and phone. */
  async knownFields(ws: Types.ObjectId): Promise<KnownField[]> {
    return [...(await this.defs(ws)).map((d) => ({ key: d.key, type: d.type })), "name", "phone"];
  }

  async settings(ws: Types.ObjectId): Promise<WorkspaceSettings> {
    const w = await this.workspaces.findById(ws).lean();
    const s = w?.settings;
    return { businessName: s?.businessName ?? "", timezone: s?.timezone ?? "Australia/Sydney", callingDays: s?.callingDays ?? [1, 2, 3, 4, 5], callingStart: s?.callingStart ?? 9, callingEnd: s?.callingEnd ?? 19, doNotCall: s?.doNotCall ?? [], phoneNumber: "", inboundFlowId: "" };
  }
}
