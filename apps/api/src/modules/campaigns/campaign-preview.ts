// What starting a campaign would do right now: who gets rung, how many, and when the first calls really go out, worked
// out by the runner's own rules (campaign-runner.ts enrol and tryOne). Its `seal` stands for exactly that: a start that
// carries one is refused once anything in it has changed, so an assistant can only start what the person was shown.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { campaignChanges, dueDate } from "@outreach/core/campaign";
import { NOT_REACHED, campaignZone, localTime, realCallTime, scheduleRound, startInstant, zonedInstant } from "@outreach/core/dialing";
import { riskyDestination } from "@outreach/core/phone-risk";
import type { WorkspaceSettings } from "@outreach/core/types";
import type { FilterQuery, Types } from "mongoose";
import { campaignOut } from "../../common/serialize";
import type { M, Row } from "../../db/models";
import { contactOut } from "../contacts/contacts.service";

/** People looked at one by one; a bigger audience is counted whole and timed on its first this many. */
const PEOPLE_MAX = 20_000;
const SHOWN = 10;
const PLACES = 8;
const SEAL_MS = 60 * 60_000;
const DAY = 86_400_000;
/** Lives as long as this process, as the assistants' tickets do: a restart only means previewing again. */
const KEY = randomBytes(32);

type ContactFilter = FilterQuery<Row<"Contact">>;
interface Due {
  at: Date;
  callNow?: boolean;
  /** Another app sent them: the weekly limit doesn't hold them. */
  sent?: boolean;
}

export interface Preview {
  /** People it would ring: new ones and those already waiting. */
  people: number;
  waiting: number;
  leftOut: { noTimeZone: number; blockedNumber: number; noCallingTime: number };
  /** Spoken to in the last 7 days as often as the campaign allows: they wait until that's a week ago. */
  spokenTo: number;
  /** How many could be rung the moment it starts. */
  now: number;
  firstAt: string | null;
  places: { zone: string; people: number }[];
  first: { id: string; name: string; phone: string; at: string; zone: string }[];
  /** Settings changed since it last ran (a paused campaign). */
  changed: string[];
  who: string;
}

@Injectable()
export class CampaignPreview {
  constructor(@InjectModel("Contact") private readonly contacts: M<"Contact">, @InjectModel("Enrollment") private readonly enrollments: M<"Enrollment">, @InjectModel("Call") private readonly calls: M<"Call">) {}

  async of(row: Row<"Campaign">, audience: ContactFilter, settings: WorkspaceSettings, now = new Date()): Promise<Preview> {
    const c = campaignOut(row);
    const [waiting, held] = await Promise.all([this.waiting(row, audience, now), this.held(row.workspaceId, c.maxPerWeek, now)]);
    const out: Preview = { people: 0, waiting: 0, leftOut: { noTimeZone: 0, blockedNumber: 0, noCallingTime: 0 }, spokenTo: 0, now: 0, firstAt: null, places: [], first: [], changed: campaignChanges(c.ranWith, c), who: "" };
    const zones = new Map<string, number>();
    const ids = createHmac("sha256", KEY);
    const window = { days: c.days, startHour: c.startHour, endHour: c.endHour };
    const look = (p: Row<"Contact">, due: Due) => {
      if (riskyDestination(p.phoneE164 ?? "")) return void out.leftOut.blockedNumber++;
      const zone = campaignZone(c, { timezone: p.timezone, phoneE164: p.phoneE164 }, settings.timezone);
      if (!zone && !c.anyTime && !due.callNow) return void out.leftOut.noTimeZone++;
      const until = due.callNow || due.sent ? undefined : held.get(String(p._id));
      if (until) out.spokenTo++;
      const at = realCallTime({ at: until && until > due.at ? until : due.at, now, anyTime: Boolean(c.anyTime), callNow: due.callNow, window, zone: zone ?? settings.timezone });
      if (!at) return void out.leftOut.noCallingTime++;
      out.people++;
      ids.update(`${String(p._id)}:${p.phoneE164};`);
      if (at.getTime() <= now.getTime()) out.now++;
      zones.set(zone ?? settings.timezone, (zones.get(zone ?? settings.timezone) ?? 0) + 1);
      const iso = at.toISOString();
      if (!out.firstAt || iso < out.firstAt) out.firstAt = iso;
      if (out.first.length < SHOWN || iso < out.first[SHOWN - 1].at) {
        out.first.push({ id: String(p._id), name: p.name, phone: p.phoneE164 ?? p.phone, at: iso, zone: zone ?? settings.timezone });
        out.first.sort((a, b) => a.at.localeCompare(b.at));
        out.first.length = Math.min(out.first.length, SHOWN);
      }
    };
    const fields = { name: 1, phone: 1, phoneE164: 1, timezone: 1 };
    for await (const p of this.contacts.find({ _id: { $in: [...waiting.keys()] } } as ContactFilter, fields).sort({ _id: 1 }).lean().cursor({ batchSize: 1000 })) look(p as Row<"Contact">, waiting.get(String(p._id))!);
    out.waiting = out.people;
    for await (const [p, due] of this.joining(row, audience, settings, now, waiting)) look(p, due);
    out.places = [...zones].map(([zone, people]) => ({ zone, people })).sort((a, b) => b.people - a.people).slice(0, PLACES);
    out.who = ids.digest("base64url");
    return out;
  }

  /** The weekly limit, as the runner counts it: answered calls from any campaign. */
  private async held(workspaceId: Types.ObjectId, maxPerWeek: number, now: Date): Promise<Map<string, Date>> {
    const rows = await this.calls.aggregate<{ _id: unknown; n: number; first: Date }>([
      { $match: { workspaceId, contactId: { $ne: null }, test: false, live: false, direction: "outbound", startedAt: { $gte: new Date(now.getTime() - 7 * DAY) }, endReason: { $nin: [...NOT_REACHED] } } },
      { $group: { _id: "$contactId", n: { $sum: 1 }, first: { $min: "$startedAt" } } },
      { $match: { n: { $gte: maxPerWeek } } },
    ]);
    return new Map(rows.map((r) => [String(r._id), new Date(r.first.getTime() + 7 * DAY)]));
  }

  /** People lined up before (a paused campaign), who still belong in it: the runner checks them again before each call. */
  private async waiting(row: Row<"Campaign">, audience: ContactFilter, now: Date): Promise<Map<string, Due>> {
    const lined = await this.enrollments.find({ campaignId: row._id, state: "waiting" }, { contactId: 1, nextAttemptAt: 1, waitReason: 1, callNow: 1, source: 1 }).sort({ nextAttemptAt: 1 }).limit(PEOPLE_MAX).lean();
    if (!lined.length) return new Map();
    const chosen = lined.filter((e) => (e.source ?? "campaign") === "campaign").map((e) => e.contactId);
    const others = lined.filter((e) => (e.source ?? "campaign") !== "campaign").map((e) => e.contactId);
    const still = await this.contacts.find({ $or: [{ $and: [audience, { _id: { $in: chosen } }] }, { _id: { $in: others }, deletedAt: null, phoneE164: { $type: "string" } }] } as ContactFilter, { _id: 1 }).lean();
    const keep = new Set(still.map((p) => String(p._id)));
    const out = new Map<string, Due>();
    for (const e of lined) {
      const id = String(e.contactId);
      // Resume checks people held for the campaign's hours again at once.
      if (keep.has(id) && !out.has(id)) out.set(id, { at: e.waitReason === "campaign_hours" ? now : e.nextAttemptAt, callNow: Boolean(e.callNow), sent: e.source === "link" });
    }
    return out;
  }

  /** People the runner would line up once it runs. Those who come later (a field changing, a link) aren't known yet. */
  private async *joining(row: Row<"Campaign">, audience: ContactFilter, settings: WorkspaceSettings, now: Date, waiting: Map<string, Due>): AsyncGenerator<[Row<"Contact">, Due]> {
    const c = campaignOut(row);
    const t = c.trigger;
    const zone = settings.timezone;
    let at = now;
    let rounds = [""];
    let filter = audience;
    const today = localTime(now, zone).date;
    const yesterday = localTime(new Date(now.getTime() - DAY), zone).date;
    if (c.mode === "once") {
      if (row.enrolledAt) return; // fixed at its first start
      at = startInstant(c.startAt, zone) ?? now;
    } else if (t.kind === "schedule") {
      const round = scheduleRound(t.every, t.time, now, zone);
      if (row.round === round.key) return;
      at = round.startsAt ?? now;
      rounds = [round.key];
    } else if (t.kind === "date_field") {
      filter = { $and: [audience, { [`fields.${t.field}`]: { $exists: true } }] } as ContactFilter;
      rounds = [today, yesterday];
    } else if (t.kind !== "added") return;
    const had = new Set((await this.enrollments.distinct("contactId", { campaignId: row._id, round: { $in: rounds } })).map(String));
    let seen = 0;
    for await (const p of this.contacts.find(filter).sort({ _id: 1 }).lean().cursor({ batchSize: 1000 })) {
      const id = String(p._id);
      if (had.has(id) || waiting.has(id)) continue;
      let due = at;
      if (t.kind === "date_field" && c.mode === "always") {
        const d = dueDate(t, contactOut(p as Row<"Contact">));
        const day = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "";
        if (day !== today && day !== yesterday) continue;
        due = zonedInstant(`${day}T00:00`, zone) ?? now;
      }
      if (++seen > PEOPLE_MAX) return;
      yield [p as Row<"Contact">, { at: due }];
    }
  }

  // ---- the seal ----

  private mark(at: string, about: unknown[]): string {
    return createHmac("sha256", KEY).update(JSON.stringify([at, ...about])).digest("base64url").slice(0, 22);
  }

  /** `about`: everything the person was shown that could change before they say yes. */
  seal(about: unknown[], now = Date.now()): string {
    const at = now.toString(36);
    return `${at}.${this.mark(at, about)}`;
  }

  holds(seal: string, about: unknown[], now = Date.now()): boolean {
    const [at = "", mark = ""] = seal.split(".");
    const made = parseInt(at, 36);
    if (!(made <= now && now - made <= SEAL_MS)) return false;
    const [a, b] = [Buffer.from(mark), Buffer.from(this.mark(at, about))];
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
