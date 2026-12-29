// What the contact and campaign tools share: saying who is meant (a list and conditions), and noticing when a change to
// contacts would make a running campaign ring them.

import { allColumns } from "@outreach/core/contacts-table";
import { OPS_FOR } from "@outreach/core/conditions";
import { ConditionGroupSchema } from "@outreach/core/schemas";
import type { Campaign, ConditionGroup, FieldDef } from "@outreach/core/types";
import { z } from "zod";
import type { Boot } from "./read-tools";
import { ToolError, mustBeAllowed, type ToolContext } from "./tool";

export const listName = z.string().trim().min(1).max(80);
export const Conditions = ConditionGroupSchema.describe(
  "Only people these hold for. field is a contact field's key (get_workspace) or name, phone, email, timezone, lists, created, last_call, last_outcome. any_of and none_of take values with commas between; a days op takes a number of days; dates are YYYY-MM-DD; between uses value and value2",
);
export const EVERYONE: ConditionGroup = { match: "all", rules: [] };

/** A misspelt field would match nobody, or with "is not" everybody: refused instead. */
export function checked(group: ConditionGroup | undefined, defs: FieldDef[]): ConditionGroup {
  const columns = allColumns(defs);
  for (const r of group?.rules ?? []) {
    const column = columns.find((c) => c.key === r.field);
    if (!column) throw new ToolError(`There's no contact field called "${r.field}". There are: ${columns.map((c) => c.key).join(", ")}.`);
    if (!OPS_FOR[column.type].includes(r.op)) throw new ToolError(`"${r.op}" doesn't work on ${column.label}. Use one of: ${OPS_FOR[column.type].join(", ")}.`);
  }
  return group ?? EVERYONE;
}

export const callsThem = z.boolean().default(false).describe("Only after Minti said a running campaign would call them, and the person said yes to that");

const readsLists = (c: Campaign) => c.audience.filter.rules.some((r) => r.field === "lists");
const covers = (c: Campaign, lists: string[]) => c.audience.list === null || lists.includes(c.audience.list) || readsLists(c);
/** Running campaigns that take people in by themselves, for people on these lists. */
export const takingIn = (b: Boot, lists: string[]) => b.campaigns.filter((c) => c.status === "running" && c.mode === "always" && c.trigger.kind !== "webhook" && covers(c, lists));
/** Any running campaign for them: a number changed now is the one it rings. */
export const callingFrom = (b: Boot, lists: string[]) => b.campaigns.filter((c) => c.status === "running" && covers(c, lists));

/** Changing contacts can ring them: that needs the same permission, and the same yes, as starting a campaign. */
export function mayRing(campaigns: Campaign[], agreed: boolean, t: ToolContext): void {
  if (!campaigns.length) return;
  mustBeAllowed("call", t);
  if (agreed) return;
  const names = campaigns.map((c) => `"${c.name}"`).join(" and ");
  throw new ToolError(`${names} ${campaigns.length === 1 ? "is" : "are"} running, so this can make real calls go out to these people. Nothing was changed. Tell the person who could be called and by which campaign, and only on their yes send this again with calls_them true.`);
}
