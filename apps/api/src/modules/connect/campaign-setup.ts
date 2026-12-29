// A campaign's settings in the words an assistant reads and writes them, and back into what a campaign keeps.

import { FOLLOW_UP_TEXT_MAX, NEVER_ANSWERED } from "@outreach/core/campaign";
import { startZone, wallClock, zonedInstant } from "@outreach/core/dialing";
import { newId, toFieldKey } from "@outreach/core/flow-tree";
import type { Campaign, Trigger } from "@outreach/core/types";
import { z } from "zod";
import { Conditions, checked, listName } from "./people";
import type { Boot } from "./read-tools";
import { ToolError, id } from "./tool";

type Config = Partial<Omit<Campaign, "id" | "status" | "called" | "answered" | "createdAt">>;

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const key = z.string().trim().min(1).max(64);

const When = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("once"), start_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Write it like 2026-03-09T10:00.").nullable().default(null).describe("Clock time in the campaign's time zone, like 2026-03-09T10:00. null: as soon as it's started") }).describe("Call everyone on it once (with retries)"),
  z.strictObject({ kind: z.literal("as_they_join") }).describe("Everyone on it now, then each new person"),
  z.strictObject({ kind: z.literal("around_a_date"), field: key, days: z.number().int().min(0).max(3650), side: z.enum(["before", "on", "after"]) }).describe("So many days before or after a date field"),
  z.strictObject({ kind: z.literal("field_becomes"), field: key, value: z.string().trim().min(1).max(200) }).describe("When a contact field changes to this"),
  z.strictObject({ kind: z.literal("repeating"), every: z.enum(["day", "week", "month"]), time: z.string().regex(/^\d{2}:\d{2}$/) }).describe("Everyone, every day, every Monday or every 1st"),
  z.strictObject({ kind: z.literal("sent_by_another_app") }).describe("Each person another app sends to the campaign's link, which is on its page in Minti"),
]);
const FollowUp = z.strictObject({
  when: z.string().max(64).describe(`How the call ended, as the agent's workflow names it, or ${NEVER_ANSWERED}`),
  do: z.enum(["call", "text"]),
  after_days: z.number().int().min(0).max(365),
  agent_id: id("For a call by another agent").optional(),
  text: z.string().trim().max(FOLLOW_UP_TEXT_MAX).optional().describe("For a text. Contact fields as {first_name}. A way to opt out is added"),
});

const setup = {
  conditions: Conditions,
  when: When,
  days: z.array(z.enum(DAYS)).min(1).max(7),
  from_hour: z.number().int().min(0).max(23),
  to_hour: z.number().int().min(1).max(24),
  whose_time: z.enum(["each_person", "one_zone"]).describe("Whether days and hours are read on each person's own clock (by their number), or one time zone for everyone"),
  time_zone: z.string().max(64).nullable().describe('With one_zone, that zone. With each_person, the zone for people whose own can\'t be told (many mobiles), or "skip" to leave them out. null: the business\'s'),
  tries: z.number().int().min(1).max(5).describe("Calls to someone who doesn't answer, the first included"),
  hours_between_tries: z.number().int().min(1).max(72),
  voicemail: z.enum(["leave_message", "hang_up"]),
  voicemail_message: z.string().trim().max(1000).describe("Said word for word. Empty: the agent words a short one"),
  calls_at_once: z.number().int().min(1).max(50),
  max_per_week: z.number().int().min(1).max(7).describe("Conversations with one person in 7 days, over all campaigns; past it they wait"),
  follow_ups: z.array(FollowUp).max(10).describe("Replaces the whole list"),
  save_answers: z.array(z.strictObject({ answer: key.describe("What the agent collects (get_agent)"), field: key.describe("The contact field it goes into") })).max(30).describe("Replaces the whole list"),
};
export const Setup = z.strictObject(setup).partial();
export const Changes = Setup.extend({ name: z.string().trim().min(1).max(120).optional(), agent_id: id("From list_agents").optional(), list: listName.nullable().optional().describe("null: all contacts") });

const triggerOf = (w: Exclude<z.infer<typeof When>, { kind: "once" }>): Trigger =>
  w.kind === "as_they_join" ? { kind: "added" }
  : w.kind === "around_a_date" ? { kind: "date_field", field: w.field, offsetDays: w.days, when: w.side }
  : w.kind === "field_becomes" ? { kind: "field_change", field: w.field, becomes: w.value }
  : w.kind === "repeating" ? { kind: "schedule", every: w.every, time: w.time }
  : { kind: "webhook" };

const FROM_TRIGGER = (t: Trigger): z.infer<typeof When> =>
  t.kind === "added" ? { kind: "as_they_join" }
  : t.kind === "date_field" ? { kind: "around_a_date", field: t.field, days: t.offsetDays, side: t.when }
  : t.kind === "field_change" ? { kind: "field_becomes", field: t.field, value: t.becomes }
  : t.kind === "schedule" ? { kind: "repeating", every: t.every, time: t.time }
  : { kind: "sent_by_another_app" };

/** What was asked, as the campaign keeps it. `now` = the campaign being changed. */
export function configFrom(a: z.infer<typeof Changes>, b: Boot, now?: Campaign): Config {
  const out: Config = {};
  const field = (k: string) => {
    if (!b.fieldDefs.some((d) => d.key === k)) throw new ToolError(`There's no contact field called "${k}". There are: ${b.fieldDefs.map((d) => d.key).join(", ") || "none yet"}.`);
    return k;
  };
  if (a.name !== undefined) out.name = a.name;
  if (a.agent_id !== undefined) out.agentId = a.agent_id;
  if (a.list !== undefined || a.conditions) out.audience = { list: a.list === undefined ? (now?.audience.list ?? null) : a.list, filter: a.conditions ? checked(a.conditions, b.fieldDefs) : (now?.audience.filter ?? checked(undefined, [])) };
  if (a.time_zone !== undefined) out.unknownZone = a.time_zone ?? "";
  if (a.whose_time) out.contactTimezone = a.whose_time === "each_person";
  if (a.when?.kind === "once") {
    const zone = startZone({ unknownZone: out.unknownZone ?? now?.unknownZone }, b.workspace.settings.timezone);
    const at = a.when.start_at === null ? null : zonedInstant(a.when.start_at, zone);
    out.mode = "once";
    out.startAt = at?.toISOString() ?? null;
  } else if (a.when) {
    if (a.when.kind === "around_a_date" || a.when.kind === "field_becomes") field(a.when.field);
    out.mode = "always";
    out.trigger = triggerOf(a.when);
  }
  if (a.days) out.days = [...new Set(a.days)].map((d) => DAYS.indexOf(d)).sort();
  if (a.from_hour !== undefined) out.startHour = a.from_hour;
  if (a.to_hour !== undefined) out.endHour = a.to_hour;
  if (a.days || a.from_hour !== undefined || a.to_hour !== undefined) out.anyTime = false; // hours asked for are kept to
  if (a.tries !== undefined) out.attempts = a.tries;
  if (a.hours_between_tries !== undefined) out.retryHours = a.hours_between_tries;
  if (a.voicemail) out.voicemail = a.voicemail;
  if (a.voicemail_message !== undefined) out.voicemailText = a.voicemail_message;
  if (a.calls_at_once !== undefined) out.concurrent = a.calls_at_once;
  if (a.max_per_week !== undefined) out.maxPerWeek = a.max_per_week;
  if (a.follow_ups) out.followUps = a.follow_ups.map((f) => ({ id: newId("fu"), outcome: toFieldKey(f.when), action: f.do, afterDays: f.after_days, ...(f.agent_id ? { agentId: f.agent_id } : {}), ...(f.text ? { text: f.text } : {}) }));
  if (a.save_answers) out.writeBacks = a.save_answers.map((w) => ({ from: w.answer, to: field(w.field) }));
  return out;
}

/** A campaign's setup in the words change_campaign takes, so an assistant reads what it can write. */
export function setupOf(c: Campaign, workspaceZone: string) {
  return {
    agent_id: c.agentId,
    list: c.audience.list,
    ...(c.audience.filter.rules.length ? { conditions: c.audience.filter } : {}),
    when: c.mode === "once" ? { kind: "once" as const, start_at: c.startAt ? wallClock(new Date(c.startAt), startZone(c, workspaceZone)) : null } : FROM_TRIGGER(c.trigger),
    ...(c.anyTime ? { any_day_any_time: true } : { days: c.days.map((d) => DAYS[d]), from_hour: c.startHour, to_hour: c.endHour }),
    whose_time: c.contactTimezone === false ? "one_zone" : "each_person",
    time_zone: c.unknownZone || null,
    tries: c.attempts,
    hours_between_tries: c.retryHours,
    voicemail: c.voicemail,
    ...(c.voicemailText ? { voicemail_message: c.voicemailText } : {}),
    calls_at_once: c.concurrent,
    max_per_week: c.maxPerWeek,
    ...(c.followUps.length ? { follow_ups: c.followUps.map((f) => ({ when: f.outcome, do: f.action, after_days: f.afterDays, ...(f.agentId ? { agent_id: f.agentId } : {}), ...(f.text ? { text: f.text } : {}) })) } : {}),
    ...(c.writeBacks.length ? { save_answers: c.writeBacks.map((w) => ({ answer: w.from, field: w.to })) } : {}),
  };
}
