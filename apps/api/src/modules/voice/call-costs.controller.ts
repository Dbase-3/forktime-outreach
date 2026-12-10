// What calls cost us, for the Minti team only (owner 2026-12-11: "know what a call minute costs us" before pricing
// top-ups and plans). Each finished call is priced when it ends (VoiceService.priceCall, core call-cost); this adds
// them up: per minute overall, phone vs browser test calls, by voice company and by country, and the latest calls.

import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { COST_RATES_AS_OF, costSummary, type CallCost, type CostPart } from "@outreach/core/call-cost";
import { lineOf } from "@outreach/core/phone-risk";
import { TeamGuard } from "../../common/team";
import type { M } from "../../db/models";

/** At most this many calls are added up (newest first). */
const MAX_CALLS = 5000;
const RECENT = 40;

type Priced = { _id: unknown; workspaceId: unknown; startedAt: Date; durationSec?: number; direction?: string; toNumber?: string; test?: boolean; cost: CallCost; usage?: { tts?: { provider?: string } } };

@Controller("team/costs")
@UseGuards(TeamGuard)
export class CallCostsController {
  constructor(
    @InjectModel("Call") private readonly calls: M<"Call">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
  ) {}

  @Get()
  async summary(@Query("days") daysRaw?: string) {
    const days = Math.min(365, Math.max(1, Math.round(Number(daysRaw) || 30)));
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = (await this.calls
      .find({ startedAt: { $gte: since }, cost: { $exists: true } }, { workspaceId: 1, startedAt: 1, durationSec: 1, direction: 1, toNumber: 1, test: 1, cost: 1, usage: 1 })
      .sort({ startedAt: -1 })
      .limit(MAX_CALLS)
      .lean()) as unknown as Priced[];

    // Calls nobody answered cost nothing per minute: the figures are over answered calls; the latest list shows all.
    const talked = rows.filter((r) => (r.durationSec ?? 0) > 0);
    const row = (r: Priced) => ({ usd: r.cost.usd, durationSec: r.durationSec ?? 0, parts: r.cost.parts });
    const group = (key: (r: Priced) => string) => {
      const m = new Map<string, Priced[]>();
      for (const r of talked) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
      return [...m.entries()].map(([k, rs]) => ({ key: k, ...costSummary(rs.map(row)), estimated: rs.filter((r) => r.cost.estimated).length })).sort((a, b) => b.usd - a.usd);
    };
    const names = new Map((await this.workspaces.find({ _id: { $in: [...new Set(rows.slice(0, RECENT).map((r) => r.workspaceId))] } }, { name: 1 }).lean()).map((w) => [String(w._id), w.name as string]));
    const voiceOf = (r: Priced) => r.usage?.tts?.provider || r.cost.voice || "unknown";

    return {
      days,
      asOf: COST_RATES_AS_OF,
      capped: rows.length === MAX_CALLS,
      overall: { ...costSummary(talked.map(row)), estimated: talked.filter((r) => r.cost.estimated).length },
      byKind: group((r) => (r.toNumber ? (r.direction === "inbound" ? "phone_in" : "phone_out") : "browser")),
      byVoice: group(voiceOf),
      byCountry: group((r) => (r.toNumber ? lineOf(r.toNumber).country ?? "unknown" : "browser")),
      recent: rows.slice(0, RECENT).map((r) => ({
        id: String(r._id),
        workspace: names.get(String(r.workspaceId)) ?? "",
        startedAt: r.startedAt.toISOString(),
        durationSec: r.durationSec ?? 0,
        kind: r.toNumber ? (r.direction === "inbound" ? "phone_in" : "phone_out") : "browser",
        country: r.toNumber ? lineOf(r.toNumber).country : null,
        test: Boolean(r.test),
        voice: voiceOf(r),
        usd: r.cost.usd,
        perMinute: r.cost.perMinute,
        estimated: r.cost.estimated,
        parts: r.cost.parts as Record<CostPart, number>,
      })),
    };
  }
}
