// What only the person can finish, each with the page that opens ready for it: connecting a tool (its key), getting a
// phone number, paying. These tools look and give a link. Money and keys never pass through an assistant (owner
// 2026-12-29).

import { PLAN_LINK, connectLink, minutesLink, numberLink } from "@outreach/core/app-links";
import { MINUTE_PACKS, PLAN, money, onFreePlan, stageOf, type BillingInfo } from "@outreach/core/billing";
import { BOOKING_CALENDARS, CRMS, bookingWithoutCalendar } from "@outreach/core/calendar";
import { missingIntegrations } from "@outreach/core/connections";
import { AVAILABLE_INTEGRATIONS } from "@outreach/core/integrations";
import { KIND_LABEL, allCountries, nextNumberIs, type Offer } from "@outreach/core/numbers";
import { countryOfZone } from "@outreach/core/phone";
import { z } from "zod";
import { boot, planOf } from "./read-tools";
import { ToolError, localTime, tool, type Tool } from "./tool";

const isOne = (list: readonly string[], id: string) => list.includes(id);
/** Said with a link a member can't finish. */
const onlyManagers = (role: string) => (role === "member" ? { who_can: "Only an owner or admin of this workspace can do this, and this person is a member: they can pass the link on." } : {});

export const LINK_TOOLS: Tool[] = [
  tool({
    name: "list_integrations",
    title: "See tools to connect",
    description: "The calendars and CRMs this workspace can connect: which are connected, what agents do with each, which agents are waiting for one, and the page where the person connects it, with how to get what it asks for. Give them the link when an agent needs one; they do it there, and this tells you when it's done.",
    input: z.strictObject({}),
    reads: true,
    run: async (_a, t) => {
      const [b, { providers }] = await Promise.all([boot(t), t.api<{ providers: string[] }>("GET", "/integrations/sign-in")]);
      const connected = b.integrations.filter((i) => i.connected);
      const ids = connected.map((i) => i.id);
      return {
        integrations: AVAILABLE_INTEGRATIONS.filter((i) => !i.oauth || providers.includes(i.id) || ids.includes(i.id)).map((i) => {
          const has = connected.find((c) => c.id === i.id);
          const waiting = b.flows.filter((f) => missingIntegrations(f, ids).some((m) => m.integration === i.id)).map((f) => f.name);
          return {
            id: i.id,
            name: i.name,
            kind: [isOne(BOOKING_CALENDARS, i.id) ? "calendar" : "", isOne(CRMS, i.id) ? "CRM" : ""].filter(Boolean).join(" and "),
            agents_can: i.does,
            connected: Boolean(has),
            ...(has ? { account: has.account ?? null, ...(isOne(BOOKING_CALENDARS, i.id) ? { calls_book_into: has.eventType?.name ?? "Nothing picked yet: bookings wait for the person to pick one on its page" } : {}) } : {}),
            ...(waiting.length ? { agents_waiting_for_it: waiting } : {}),
            ...(has ? { change_it: t.page(connectLink(i.id)) } : { connect_it: t.page(connectLink(i.id)), what_they_need: i.apiKey ? [i.apiKey.help, i.apiKey.account?.help].filter(Boolean).join(" ") : i.oauth!.help }),
          };
        }),
        agents_that_book_with_no_calendar: b.flows.filter((f) => bookingWithoutCalendar(f, ids)).map((f) => f.name),
        keys: "Keys are pasted on Minti's page, never in this chat.",
        ...onlyManagers(b.workspace.role),
      };
    },
  }),
  tool({
    name: "find_numbers",
    title: "Find phone numbers",
    description: "Phone numbers that can be bought right now in a country, what one costs this workspace, whether the phone company wants documents there, and the page where the person picks and buys it. It buys nothing and holds nothing: a number shown here can be gone later. Once they have it, get_workspace lists it and set_agent_number gives it to an agent.",
    input: z.strictObject({
      country: z.string().regex(/^[A-Z]{2}$/, "Two capital letters, like AU").optional().describe("Two letters. The business's own country when left out"),
      type: z.enum(["local", "mobile", "tollfree"]).default("local"),
      area_code: z.string().regex(/^\d{1,6}$/, "Digits only").optional().describe("Local numbers only, digits without a leading 0: 7 for Brisbane, 415 for San Francisco"),
    }),
    reads: true,
    run: async ({ country, type, area_code }, t) => {
      const [b, bill, waiting] = await Promise.all([boot(t), t.api<BillingInfo>("GET", "/billing"), t.api<{ country: string; kind: keyof typeof KIND_LABEL; askedAt: string }[]>("GET", "/numbers/requests")]);
      const zone = b.workspace.settings.timezone;
      const where = country ?? countryOfZone(zone);
      const named = allCountries().find((c) => c.code === where)?.label;
      if (!named) throw new ToolError("That isn't a country. Give its two letters, like AU or US.");
      const wanted = { country: where, kind: type, area: type === "local" ? (area_code ?? "") : "" };
      const found = await t.api<Offer[]>("POST", "/numbers/search", wanted).catch((err) => {
        if (err instanceof ToolError && err.code === "needs_documents") return err;
        throw err;
      });
      const extra = `${money(PLAN.extraNumberMonthly, bill.currency)} a month`;
      const first = nextNumberIs(b.numbers.filter((n) => n.real).length) === "included";
      return {
        looked_for: `${KIND_LABEL[type]} numbers in ${named}${wanted.area ? `, area code ${wanted.area}` : ""}`,
        ...(found instanceof ToolError
          ? { documents_needed: (found.details as { documents?: string[] } | undefined)?.documents ?? [], how_it_works: "The person asks the Minti team for one on that page, and the team sets it up with them by email. US and Canadian numbers need no documents." }
          : { available: found.map((n) => ({ number: n.display, ...((n as { locality?: string }).locality ? { place: (n as { locality?: string }).locality } : {}) })), ...(found.length ? {} : { none: "None for sale there right now. Try another area code or type." }) }),
        price: stageOf(bill) === "unlimited" ? "No charge for this workspace" : onFreePlan(bill) ? `Numbers come with the Minti plan (${money(PLAN.monthly, bill.currency)} a month): the first is included, each extra one is ${extra}. The page asks them to upgrade first.` : first ? "Included in their plan, no extra charge" : `${extra} on top of their plan, starting now`,
        get_it: t.page(numberLink(wanted)),
        ...(waiting.length ? { already_asked_for: waiting.map((w) => ({ number: `${KIND_LABEL[w.kind]}, ${w.country}`, asked: localTime(w.askedAt, zone), status: "The Minti team is setting it up" })) } : {}),
        ...onlyManagers(b.workspace.role),
      };
    },
  }),
  tool({
    name: "get_plan",
    title: "See the plan and prices",
    description: "What this workspace is on, minutes used and left, any payment problem, what the Minti plan, extra minutes and extra numbers cost, and the page to pay for each. Use it when something needs the plan or minutes are low. It pays for nothing and changes nothing.",
    input: z.strictObject({}),
    reads: true,
    run: async (_a, t) => {
      const [b, bill] = await Promise.all([boot(t), t.api<BillingInfo>("GET", "/billing")]);
      const now = planOf(bill, t);
      if (stageOf(bill) === "unlimited") return { ...now, prices: "This workspace doesn't pay for anything." };
      const failed = bill.status === "past_due" || bill.status === "unpaid";
      const free = onFreePlan(bill);
      return {
        ...now,
        ...(failed ? { payment_problem: "The last payment didn't go through. They can update their card there.", update_card: t.page(PLAN_LINK) } : {}),
        the_minti_plan: { price: `${money(PLAN.monthly, bill.currency)} a month`, call_minutes_a_month: PLAN.minutes, phone_numbers_included: PLAN.includedNumbers, each_extra_number: `${money(PLAN.extraNumberMonthly, bill.currency)} a month` },
        // Minutes are sold on top of the plan, so a workspace without one is sent to the plan.
        ...(free ? {} : { extra_minutes: { packs: MINUTE_PACKS.map((p) => ({ minutes: p.minutes, price: `US$${p.price}`, buy: t.page(minutesLink(p.id)) })), another_amount: t.page(minutesLink()), good_to_know: "Paid once, in their own currency. They don't expire, and are used when the month's minutes are gone.", buys_itself_when_low: Boolean(bill.autoRecharge) } }),
        ...onlyManagers(b.workspace.role),
      };
    },
  }),
];
