// The Minti line (owner 2026-11-28): one real Telnyx number, MINTI_LINE, shared: each workspace that has it
// has its own copy. Outbound only (it's on no inbound trunk, so calls to it reach no agent); within a
// workspace one agent at a time uses it, like any number. Since subscriptions (owner 2026-12-02: "stop giving
// it to new workspaces"), only workspaces that don't pay keep it (made before subscriptions, or exempt): a
// paying one gets its own number with the plan. Where billing is off (no Stripe: local, tests) every
// workspace has it, as before.

import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { displayNumber, phoneParts } from "@outreach/core/phone";
import type { Types } from "mongoose";
import { ENV, type Env } from "../../config/env";
import type { M } from "../../db/models";
import { BillingService } from "../billing/billing.service";

@Injectable()
export class SharedLine implements OnModuleInit {
  private readonly log = new Logger("SharedLine");

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    private readonly billing: BillingService,
  ) {}

  /** Numbers were unique everywhere (index e164_1); the shared line needs a copy per workspace. */
  async onModuleInit() {
    try {
      const old = (await this.numbers.collection.indexes()).find((i) => i.name === "e164_1");
      if (old) {
        await this.numbers.collection.dropIndex("e164_1");
        this.log.log("dropped the old e164_1 index (the shared line has a copy in every workspace)");
      }
      await this.numbers.createIndexes();
    } catch (err) {
      this.log.warn(`number indexes: ${err instanceof Error ? err.message : err}`);
    }
  }

  get number(): string | null {
    return this.env.MINTI_LINE ?? null;
  }

  /** Phone calls can be placed: the line, its trunk and LiveKit are set. */
  get ready(): boolean {
    return Boolean(this.env.MINTI_LINE && this.env.MINTI_OUTBOUND_TRUNK && this.env.LIVEKIT_URL);
  }

  /** Whether this workspace has the line: billing off, or a workspace that doesn't pay. */
  private async keeps(ws: Types.ObjectId): Promise<boolean> {
    if (!this.billing.on) return true;
    const w = await this.workspaces.findById(ws, { billing: 1, createdAt: 1 }).lean();
    return Boolean(w && this.billing.exempt(w));
  }

  /**
   * Give the workspace its copy of the line, or take an unused copy away from one that shouldn't have it
   * (a copy an agent uses stays, so nothing stops working). Once per load; safe to call every time.
   */
  async ensure(ws: Types.ObjectId): Promise<void> {
    const e164 = this.env.MINTI_LINE;
    if (!e164) return;
    // A local API on the live database (owner 2026-12-16: local calls through the Minti line) has no Stripe key, so every
    // workspace would read as unpaid and be given the line: it leaves the live numbers exactly as the server set them.
    if (this.env.LIVE_DATA === "on") return;
    if (!(await this.keeps(ws))) {
      const copy = await this.numbers.findOne({ workspaceId: ws, e164, shared: true }, { _id: 1 }).lean();
      if (copy && !(await this.agents.exists({ workspaceId: ws, numberId: copy._id, deletedAt: null }))) await this.numbers.deleteOne({ _id: copy._id });
      return;
    }
    const parts = phoneParts(e164);
    try {
      await this.numbers.updateOne(
        { workspaceId: ws, e164 },
        { $setOnInsert: { display: displayNumber(e164), country: parts?.country || "US", kind: "local", area: parts?.national.slice(0, 3), provider: "telnyx", shared: true, status: "active" } },
        { upsert: true },
      );
    } catch (err) {
      // Never let the line stop a workspace from loading (e.g. an old unique index still in place).
      this.log.warn(`couldn't add the Minti line to ${String(ws)}: ${err instanceof Error ? err.message : err}`);
    }
  }
}
