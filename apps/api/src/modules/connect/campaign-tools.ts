// The tools that set campaigns up (`contacts`: nobody is called) and the two that make calls go out and stop (`call`).
// A start carries the seal of a preview (campaigns/campaign-preview.ts), so what starts is what the person was told.

import type { BillingInfo } from "@outreach/core/billing";
import { zoneCity } from "@outreach/core/calendar";
import { campaignSummary } from "@outreach/core/campaign";
import { SKIP_UNKNOWN_ZONE, startZone } from "@outreach/core/dialing";
import type { Campaign } from "@outreach/core/types";
import { z } from "zod";
import type { Preview } from "../campaigns/campaign-preview";
import { Changes, Setup, configFrom } from "./campaign-setup";
import { listName } from "./people";
import { boot } from "./read-tools";
import { ToolError, id, localTime, tool, type Tool, type ToolContext } from "./tool";

type Full = Campaign & { version: number; audienceCount: number; skipped: { doNotCall: number; badPhone: number }; issues: string[] };

const campaignId = id("From list_campaigns");

async function asItIs(campaign_id: string, t: ToolContext) {
  const [c, b] = await Promise.all([t.api<Full>("GET", `/campaigns/${campaign_id}`), boot(t)]);
  return {
    id: c.id,
    version: c.version,
    name: c.name,
    status: c.status,
    setup: campaignSummary(c, b.flows, b.fieldDefs, c.audienceCount, startZone(c, b.workspace.settings.timezone)),
    would_call: c.audienceCount,
    left_out: { on_the_do_not_call_list: c.skipped.doNotCall, no_usable_number: c.skipped.badPhone },
    ...(c.issues.length ? { fix_before_starting: c.issues } : { next: "Nobody is called yet. preview_campaign shows who, how many and when." }),
    open: t.page(`/campaigns/${c.id}`),
  };
}

/** What stands between this workspace's plan and real calls, or what its minutes allow. */
function planWords(bill: BillingInfo, t: ToolContext): { stops?: string; minutes_left?: number } {
  if (bill.stage === "unlimited") return {};
  if (bill.stage !== "active") return { stops: `Campaigns need the Minti plan: ${t.page("/settings/billing")}` };
  return { minutes_left: Math.max(0, Math.round((bill.includedSeconds + (bill.topupSeconds ?? 0) - bill.usedSeconds) / 60)) };
}

export const CAMPAIGN_TOOLS: Tool[] = [
  tool({
    name: "create_campaign",
    title: "Set up a campaign",
    description: "Set up calls by one agent to a list of people, as a draft: nobody is called until start_campaign. Ask the person who to call, with which agent and when, if they didn't say. Left out, it calls once, weekdays 9 to 18 on each person's own clock, two tries, a short voicemail. Hours have to be inside the ones get_workspace says campaigns may call. Sending each call to another app, and calling at any hour, are set in Minti.",
    input: z.strictObject({ name: z.string().trim().min(1).max(120), agent_id: id("From list_agents: one that makes calls"), list: listName.nullable().describe("From list_contacts. null calls ALL contacts: only if the person said everyone"), ...Setup.shape }),
    reads: false,
    needs: "contacts",
    run: async (a, t) => {
      const b = await boot(t);
      if (!b.flows.some((f) => f.id === a.agent_id)) throw new ToolError("That agent isn't here. list_agents shows them.");
      const { name, agentId, ...config } = configFrom(a, b);
      const c = await t.api<{ id: string }>("POST", "/campaigns", { agentId, name, config });
      return asItIs(c.id, t);
    },
  }),
  tool({
    name: "change_campaign",
    title: "Change a campaign",
    description: "Change a draft or paused campaign: only what you give changes. Read it with get_campaign first. One that's running has to be paused before it can be changed, and nothing you change here starts it.",
    input: z.strictObject({ campaign_id: campaignId, version: z.number().int().describe("From get_campaign. If it has moved on, nothing is changed"), ...Changes.shape }),
    reads: false,
    needs: "contacts",
    replaces: true,
    run: async ({ campaign_id, version, ...a }, t) => {
      const [c, b] = await Promise.all([t.api<Full>("GET", `/campaigns/${campaign_id}`), boot(t)]);
      if (c.status === "done") throw new ToolError("It has called everyone it was going to. Set up a new one to call again.");
      await t.api("PATCH", `/campaigns/${campaign_id}`, { version, ...configFrom(a, b, c) });
      return asItIs(campaign_id, t);
    },
  }),
  tool({
    name: "preview_campaign",
    title: "Preview a campaign's calls",
    description: "Exactly what starting (or resuming) a campaign would do now: how many people, who's first, when the first call goes out, from which number, and who's left out. Nobody is called. Tell the person all of that before asking to start it. The preview code in the answer is what start_campaign needs; it stops working after an hour, or once anything in the preview changes.",
    input: z.strictObject({ campaign_id: campaignId }),
    reads: true,
    run: async ({ campaign_id }, t) => {
      type Out = Preview & { campaign: Campaign; skipped: { doNotCall: number; badPhone: number }; from: string | null; agent: { name: string; welcome: string } | null; issues: string[]; upcoming: { total: number; next: { contact: { name: string }; due: string }[] }; seal: string | null };
      const [p, b, bill] = await Promise.all([t.api<Out>("GET", `/campaigns/${campaign_id}/preview`), boot(t), t.api<BillingInfo>("GET", "/billing")]);
      const c = p.campaign;
      const zone = b.workspace.settings.timezone;
      const plan = planWords(bill, t);
      const stops = [...p.issues, ...(plan.stops ? [plan.stops] : [])];
      const { noTimeZone, blockedNumber, noCallingTime } = p.leftOut;
      const later = c.mode === "always" && c.trigger.kind !== "schedule";
      return {
        name: c.name,
        status: c.status,
        ...(c.status === "running" ? { note: "It's already running." } : c.status === "done" ? { note: "It has finished. Set up a new one to call again." } : {}),
        agent: p.agent?.name ?? "a deleted agent",
        ...(p.agent ? { first_words: p.agent.welcome } : {}),
        calls_from: p.from,
        people_it_would_call: p.people,
        ...(c.startedAt ? { already_lined_up: p.waiting } : {}),
        could_be_called_straight_away: p.now,
        ...(p.spokenTo ? { waiting_because_you_spoke_to_them_this_week: p.spokenTo } : {}),
        first_call: p.firstAt ? `${localTime(p.firstAt, zone)} (${zoneCity(zone)} time)` : null,
        who_is_first: p.first.map((x) => ({ name: x.name, number: x.phone, their_time: localTime(x.at, x.zone) })),
        on_the_clock_of: p.places.map((x) => ({ place: zoneCity(x.zone), people: x.people })),
        ...(later ? { and_then: "It keeps running and calls more people as they qualify, until it's paused." } : c.mode === "always" ? { and_then: "It keeps running and calls them all again each time, until it's paused." } : {}),
        ...(p.upcoming.total ? { due_in_the_next_60_days: p.upcoming.total } : {}),
        left_out: { on_the_do_not_call_list: p.skipped.doNotCall, no_usable_number: p.skipped.badPhone, ...(noTimeZone ? { time_zone_not_known: noTimeZone } : {}), ...(blockedNumber ? { numbers_minti_never_calls: blockedNumber } : {}), ...(noCallingTime ? { never_inside_the_calling_hours: noCallingTime } : {}) },
        setup: campaignSummary(c, b.flows, b.fieldDefs, p.people, startZone(c, zone)),
        ...(c.anyTime ? { careful: "Calls go out at any hour, at night too." } : {}),
        ...(c.unknownZone === SKIP_UNKNOWN_ZONE ? { people_with_no_known_time_zone: "aren't called" } : {}),
        ...(p.changed.length && c.startedAt ? { changed_since_it_last_ran: p.changed } : {}),
        ...(plan.minutes_left === undefined ? {} : { call_minutes_left: plan.minutes_left }),
        ...(stops.length ? { fix_before_starting: stops } : p.seal ? { preview: p.seal } : {}),
        open: t.page(`/campaigns/${campaign_id}`),
      };
    },
  }),
  tool({
    name: "start_campaign",
    title: "Start real calls",
    description: "Start or resume a campaign: real phones ring. Only after preview_campaign, once you've told the person who will be called, how many and when, and they said yes to that in this chat. A request to set one up, or an earlier yes to something else, isn't that yes.",
    input: z.strictObject({ campaign_id: campaignId, preview: z.string().min(1).max(80).describe("The code from the preview the person said yes to") }),
    reads: false,
    needs: "call",
    replaces: true,
    outside: true,
    run: async ({ campaign_id, preview }, t) => {
      const c = await t.api<Full>("GET", `/campaigns/${campaign_id}`);
      if (c.status === "running") throw new ToolError("It's already running.");
      await t.api("POST", `/campaigns/${campaign_id}/start`, { version: c.version, seal: preview });
      return { running: true, note: "Calls go out inside its hours. pause_campaign stops new ones; get_campaign shows how it's going.", open: t.page(`/campaigns/${campaign_id}`) };
    },
  }),
  tool({
    name: "pause_campaign",
    title: "Pause a campaign",
    description: "Stop a running campaign from making any more calls. A call already going finishes. Starting it again needs a new preview.",
    input: z.strictObject({ campaign_id: campaignId }),
    reads: false,
    needs: "call",
    run: async ({ campaign_id }, t) => {
      const c = await t.api<Full>("GET", `/campaigns/${campaign_id}`);
      if (c.status !== "running") return { status: c.status, note: "It wasn't running." };
      await t.api("POST", `/campaigns/${campaign_id}/pause`, { version: c.version });
      return { status: "paused", open: t.page(`/campaigns/${campaign_id}`) };
    },
  }),
];
