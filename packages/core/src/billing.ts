// The Lisna subscription (owner 2026-12-02): one plan, 200 a month (the same number in US, Australian
// or Canadian dollars), 250 call minutes a month, one phone number included, each extra number 10 a
// month. No top-ups: when the minutes are used up, phone calls wait for the next month.
// Pure: the API decides with these, the web app shows them.

export const PLAN = {
  name: "Lisna",
  monthly: 200,
  minutes: 250,
  includedNumbers: 1,
  extraNumberMonthly: 10,
} as const;

/** Stripe lookup keys of the two prices (made by apps/api/scripts/stripe-setup.mjs). */
export const PRICE_KEYS = { plan: "lisna_monthly", extraNumber: "lisna_extra_number" } as const;

export const CURRENCIES = ["usd", "aud", "cad"] as const;
export type Currency = (typeof CURRENCIES)[number];

/** The workspace's currency, from its country: Australia AUD, Canada CAD, everyone else USD. */
export function currencyOf(country: string | null | undefined): Currency {
  if (country === "AU") return "aud";
  if (country === "CA") return "cad";
  return "usd";
}

/** "$200 AUD" (amount in whole units). */
export function money(amount: number, currency: Currency): string {
  return `$${amount} ${currency.toUpperCase()}`;
}

/** Stripe's subscription states; the first three let the workspace work (past_due: Stripe is still retrying the card). */
export const WORKING_STATUSES = ["active", "trialing", "past_due"] as const;
export type SubscriptionStatus = "none" | "active" | "trialing" | "past_due" | "incomplete" | "incomplete_expired" | "unpaid" | "canceled" | "paused";

export interface BillingInfo {
  /** False when this server doesn't charge (no Stripe) or the workspace doesn't pay (exempt): nothing is limited. */
  required: boolean;
  exempt: boolean;
  status: SubscriptionStatus;
  /** Subscribed and paying (or billing not required). */
  active: boolean;
  currency: Currency;
  /** The current month of the subscription (ISO), or the calendar month when there's none. */
  periodStart: string;
  periodEnd: string;
  /** Cancelled: it stops at `periodEnd`. */
  cancelAtPeriodEnd: boolean;
  /** Phone-call talk time this period, in seconds, and what the plan includes. */
  usedSeconds: number;
  includedSeconds: number;
  numbers: { included: number; extra: number };
  /** Owners and admins can subscribe and manage billing. */
  canManage: boolean;
}

export const minutesOf = (seconds: number) => Math.ceil(Math.max(0, seconds) / 60);
/** Whole minutes left this period (0 once used up). */
export const minutesLeft = (b: Pick<BillingInfo, "usedSeconds" | "includedSeconds">) => Math.max(0, Math.floor((b.includedSeconds - b.usedSeconds) / 60));

/**
 * How the minutes stand, for the colour wherever they're shown (the top bar, Billing): plenty, low (a quarter
 * or less left: time to watch), or used up (phone calls wait for the renewal).
 */
export type MinutesState = "plenty" | "low" | "out";
export function minutesState(b: Pick<BillingInfo, "usedSeconds" | "includedSeconds">): MinutesState {
  const left = b.includedSeconds - b.usedSeconds;
  if (left < 60) return "out";
  return left <= b.includedSeconds / 4 ? "low" : "plenty";
}

const day = (iso: string) => new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(iso));

/** Why the workspace can't use Lisna at all right now (not subscribed), or null. */
export function subscribeBlock(b: BillingInfo): string | null {
  if (!b.required || b.active) return null;
  return b.status === "past_due" || b.status === "unpaid"
    ? "Your last payment didn't go through. Update your card in Settings → Billing to keep using Lisna."
    : "You need a Lisna subscription for this. Subscribe in Settings → Billing.";
}

/** Why a phone call can't be made right now (not subscribed, or this month's minutes are used up), or null. */
export function callBlock(b: BillingInfo): string | null {
  const sub = subscribeBlock(b);
  if (sub) return sub;
  if (b.required && b.usedSeconds >= b.includedSeconds) return `This month's ${PLAN.minutes} minutes are used up. Calls start again on ${day(b.periodEnd)}, when your subscription renews.`;
  return null;
}

/** The calendar month around `now` (UTC), for workspaces without a subscription period. */
export function calendarMonth(now: Date): { start: Date; end: Date } {
  return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}
