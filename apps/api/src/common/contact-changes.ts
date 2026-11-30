// The contact field change log (Phase 4): what changed, from what to what, and
// when, so a "when a field changes to …" campaign calls people whose field
// really CHANGED to that value after it started, not everyone who already had it.
//
// Only fields a started campaign watches are logged (running or paused campaigns
// with a field-change trigger): logging every field of every import would be
// millions of rows for nothing. A campaign only reads changes after its start,
// so nothing it needs is missed. Rows expire after 90 days.

import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import type { Types } from "mongoose";
import type { M } from "../db/models";

export type ChangeSource = "edit" | "import" | "call" | "sync" | "link";

/** Values as people read them ("Yes", "25000", "2026-12-01"), so they compare with what a campaign waits for. */
const plain = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v));

/** Same value, as people mean it: case and spaces don't matter. Pure. */
export const sameValue = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

@Injectable()
export class ContactChanges {
  constructor(
    @InjectModel("ContactChange") private readonly changes: M<"ContactChange">,
    @InjectModel("Campaign") private readonly campaigns: M<"Campaign">,
  ) {}

  /** Fields some started campaign of this workspace waits to change. */
  async watched(ws: Types.ObjectId): Promise<Set<string>> {
    const rows = await this.campaigns.find({ workspaceId: ws, deletedAt: null, status: { $in: ["running", "paused"] }, "config.mode": "always", "config.trigger.kind": "field_change" }, { "config.trigger.field": 1 }).lean();
    return new Set(rows.map((r) => (r.config as { trigger?: { field?: string } })?.trigger?.field ?? "").filter(Boolean));
  }

  /** Log what changed in the watched fields: each `before` (null = a new contact) against its `after`. */
  async record(ws: Types.ObjectId, rows: { contactId: Types.ObjectId; before: Record<string, unknown> | null; after: Record<string, unknown> }[], source: ChangeSource): Promise<number> {
    if (!rows.length) return 0;
    const watched = await this.watched(ws);
    if (!watched.size) return 0;
    const docs = [];
    for (const r of rows) {
      for (const field of watched) {
        const from = plain(r.before?.[field]);
        const to = plain(r.after[field]);
        if (from !== to) docs.push({ workspaceId: ws, contactId: r.contactId, field, from, to, source });
      }
    }
    if (docs.length) await this.changes.insertMany(docs, { ordered: false });
    return docs.length;
  }
}
