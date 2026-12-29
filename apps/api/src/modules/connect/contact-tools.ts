// The tools for the people a business calls: finding them, adding a few, changing one, lists, and who's never called.
// All of them need `contacts`, reading too: they show customers' own details.

import { countryOfZone, toE164 } from "@outreach/core/phone";
import { toFieldKey } from "@outreach/core/flow-tree";
import { humanize } from "@outreach/core/format";
import { FIELD_TYPES } from "@outreach/core/schemas";
import type { Contact, FieldDef } from "@outreach/core/types";
import { z } from "zod";
import { Conditions, callingFrom, callsThem, checked, listName, mayRing, takingIn } from "./people";
import { boot } from "./read-tools";
import { ToolError, id, localTime, tool, type Tool, type ToolContext } from "./tool";

type Person = Contact & { version: number; phoneE164: string | null; lastCallAt: string | null; lastOutcome: string | null };
interface Many {
  added: { id: string; name: string; phone: string }[];
  alreadyHere: { id: string; name: string; phone: string }[];
  leftOut: { name: string; phone: string; why: string }[];
}
const PER_PAGE = 25;
const MANY_MAX = 200;
const contactId = id("From list_contacts");
const fields = z.record(z.string().max(64), z.string().max(2000)).describe('Values by contact field key, like {"city": "Perth"}. Dates as YYYY-MM-DD, yes/no as Yes or No');
const timeZone = z.string().max(64).describe("Only if it's known: a place like Australia/Perth. Most numbers say it already");

const line = (c: Person, zone: string) => ({
  id: c.id,
  name: c.name,
  phone: c.phoneE164 ?? c.phone,
  ...(c.phoneE164 ? {} : { cant_be_called: "Not a number that can be called" }),
  lists: c.groups,
  ...(c.lastCallAt ? { last_call: localTime(c.lastCallAt, zone), it_ended: humanize(c.lastOutcome || "unknown") } : {}),
});
const full = (c: Person, zone: string, t: ToolContext) => ({ ...line(c, zone), version: c.version, email: c.email ?? null, time_zone: c.timezone ?? null, fields: c.fields, added: localTime(c.createdAt, zone), open: t.page("/contacts") });

export const CONTACT_TOOLS: Tool[] = [
  tool({
    name: "list_contacts",
    title: "Look through contacts",
    description: "The people this business calls and who call it, newest first, 25 to a page, with the names of its lists. Narrow it by a name, number or email, a list, or conditions on contact fields; total says how many match.",
    input: z.strictObject({ search: z.string().max(120).optional().describe("A name, phone number or email"), list: listName.optional(), conditions: Conditions.optional(), page: z.number().int().min(1).max(10_000).default(1) }),
    reads: true,
    needs: "contacts",
    run: async (a, t) => {
      const b = await boot(t);
      const [out, lists] = await Promise.all([t.api<{ rows: Person[]; total: number; page: number; pages: number }>("POST", "/contacts/query", { search: a.search ?? "", list: a.list ?? null, filter: checked(a.conditions, b.fieldDefs), page: a.page, pageSize: PER_PAGE }), t.api<string[]>("GET", "/contacts/lists")]);
      return { contacts: out.rows.map((c) => line(c, b.workspace.settings.timezone)), total: out.total, page: out.page, pages: out.pages, all_lists: lists };
    },
  }),
  tool({
    name: "get_contact",
    title: "Read a contact",
    description: "One person in full: number, email, lists, time zone and every field, with the version change_contact asks for. For what was said on their calls, use list_calls with their number.",
    input: z.strictObject({ contact_id: contactId }),
    reads: true,
    needs: "contacts",
    run: async ({ contact_id }, t) => {
      const [c, b] = await Promise.all([t.api<Person>("GET", `/contacts/${contact_id}`), boot(t)]);
      return full(c, b.workspace.settings.timezone, t);
    },
  }),
  tool({
    name: "add_contacts",
    title: "Add contacts",
    description: `Add up to ${MANY_MAX} people, onto a list if one is named (a new name makes the list). Someone whose number is already here is put on the list and otherwise left as they are. Numbers without a country code are read as the business's own country. Only add people the person gave you, never numbers you found or made up. Bigger files are imported in Minti, on the Contacts page.`,
    input: z.strictObject({
      list: listName.optional(),
      people: z.array(z.strictObject({ name: z.string().trim().max(200), phone: z.string().trim().min(1).max(40), email: z.string().email().max(200).optional(), time_zone: timeZone.optional(), fields: fields.optional() })).min(1).max(MANY_MAX),
      calls_them: callsThem,
    }),
    reads: false,
    needs: "contacts",
    outside: true,
    run: async ({ list, people, calls_them }, t) => {
      mayRing(takingIn(await boot(t), list ? [list] : []), calls_them, t);
      const out = await t.api<Many>("POST", "/contacts/many", { list: list ?? "", people: people.map((p) => ({ name: p.name, phone: p.phone, email: p.email, timezone: p.time_zone, fields: p.fields ?? {} })) });
      return { added: out.added, ...(out.alreadyHere.length ? { already_here: out.alreadyHere, ...(list ? { note: `The ones already here are on ${list} now too.` } : {}) } : {}), ...(out.leftOut.length ? { not_added: out.leftOut } : {}), open: t.page("/contacts") };
    },
  }),
  tool({
    name: "change_contact",
    title: "Change a contact",
    description: "Change one person's details: only what you give changes. An empty value clears a field. Read them with get_contact first.",
    input: z.strictObject({ contact_id: contactId, version: z.number().int().describe("From get_contact"), name: z.string().trim().min(1).max(200).optional(), phone: z.string().trim().min(1).max(40).optional(), email: z.string().email().max(200).or(z.literal("")).optional(), time_zone: timeZone.or(z.literal("")).optional(), fields: fields.optional(), calls_them: callsThem }),
    reads: false,
    needs: "contacts",
    replaces: true,
    outside: true,
    run: async (a, t) => {
      const [c, b] = await Promise.all([t.api<Person>("GET", `/contacts/${a.contact_id}`), boot(t)]);
      const unknown = Object.keys(a.fields ?? {}).filter((k) => !b.fieldDefs.some((d) => d.key === k));
      if (unknown.length) throw new ToolError(`There's no contact field called ${unknown.map((k) => `"${k}"`).join(", ")}. add_contact_field makes one.`);
      const { settings } = b.workspace;
      if (a.phone !== undefined && !toE164(a.phone, countryOfZone(settings.timezone))) throw new ToolError("That isn't a phone number that can be called.");
      // A new number is rung by any campaign they're in; any other change only by one that picks people by their details.
      mayRing(a.phone !== undefined ? callingFrom(b, c.groups) : takingIn(b, c.groups).filter((x) => x.audience.filter.rules.length || x.trigger.kind !== "added"), a.calls_them, t);
      const saved = await t.api<Person>("PATCH", `/contacts/${a.contact_id}`, { version: a.version, ...(a.name === undefined ? {} : { name: a.name }), ...(a.phone === undefined ? {} : { phone: a.phone }), ...(a.email === undefined ? {} : { email: a.email }), ...(a.time_zone === undefined ? {} : { timezone: a.time_zone || null }), ...(a.fields ? { fields: { ...c.fields, ...a.fields } } : {}) });
      return full(saved, settings.timezone, t);
    },
  }),
  tool({
    name: "change_list",
    title: "Put people on or off a list",
    description: "Put contacts on a list, or take them off it: picked ones by id, or everyone matching a list and conditions (check who with list_contacts first). Nobody is deleted. Someone taken off the list of a running campaign isn't called by it any more.",
    input: z.strictObject({ list: listName, do: z.enum(["add", "remove"]), contact_ids: z.array(contactId).min(1).max(MANY_MAX).optional(), matching: z.strictObject({ search: z.string().max(120).optional(), list: listName.optional(), conditions: Conditions.optional() }).optional().describe("Instead of contact_ids"), calls_them: callsThem }),
    reads: false,
    needs: "contacts",
    replaces: true,
    outside: true,
    run: async (a, t) => {
      const b = await boot(t);
      if (!a.contact_ids === !a.matching) throw new ToolError("Give contact_ids or matching, one of them.");
      const m = a.matching;
      if (m && !m.search?.trim() && !m.list && !m.conditions?.rules.length) throw new ToolError("Say who: a search, a list or conditions.");
      // Taken off a list can also mean "now matches" for a campaign that reads lists in its conditions.
      mayRing(takingIn(b, a.do === "add" ? [a.list] : []).filter((c) => a.do === "add" || c.audience.filter.rules.some((r) => r.field === "lists")), a.calls_them, t);
      const target = a.contact_ids ? { ids: a.contact_ids } : { query: { search: m!.search ?? "", list: m!.list ?? null, filter: checked(m!.conditions, b.fieldDefs) } };
      const { changed } = await t.api<{ changed: number }>("POST", "/contacts/bulk", { action: a.do === "add" ? "add_list" : "remove_list", list: a.list, target });
      const { total } = await t.api<{ total: number }>("POST", "/contacts/query", { list: a.list, pageSize: 1 });
      return { [a.do === "add" ? "put_on" : "taken_off"]: changed, on_the_list_now: total };
    },
  }),
  tool({
    name: "add_contact_field",
    title: "Add a contact field",
    description: "Make a new field contacts can have, like a renewal date or a plan. An agent can say it as {key}, and campaigns can pick people by it.",
    input: z.strictObject({ label: z.string().trim().min(1).max(100), type: z.enum(FIELD_TYPES), choices: z.array(z.string().trim().min(1).max(100)).max(50).optional().describe("For a choice") }),
    reads: false,
    needs: "contacts",
    run: async ({ label, type, choices }, t) => {
      const key = toFieldKey(label);
      if (!/^[a-z]/.test(key)) throw new ToolError("Start the name with a letter.");
      const b = await boot(t);
      if (b.fieldDefs.some((d) => d.key === key)) throw new ToolError(`There's already a field called ${key}.`);
      const f = await t.api<FieldDef>("POST", "/fields", { key, label, type, ...(choices ? { choices } : {}) });
      return { key: f.key, label: f.label, type: f.type };
    },
  }),
  tool({
    name: "never_call",
    title: "Never call a number again",
    description: "Put a phone number on the business's do-not-call list: no campaign rings it, including ones running now. Taking one off that list is done in Minti.",
    input: z.strictObject({ phone: z.string().trim().min(1).max(40) }),
    reads: false,
    needs: "contacts",
    run: async ({ phone }, t) => {
      const { settings, version } = (await boot(t)).workspace;
      const country = countryOfZone(settings.timezone);
      const e164 = toE164(phone, country);
      if (!e164) throw new ToolError("That isn't a phone number that can be read.");
      if (!settings.doNotCall.some((n) => toE164(n, country) === e164)) await t.api("PATCH", "/settings", { version, settings: { ...settings, doNotCall: [...settings.doNotCall, e164] } });
      return { never_called_again: e164, open: t.page("/settings/calling") };
    },
  }),
];
