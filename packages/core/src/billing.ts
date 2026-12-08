// The Minti subscription (owner 2026-12-02): one plan, 200 a month (the same number in US, Australian
// or Canadian dollars), 250 call minutes a month, one phone number included, each extra number 10 a
// month. No top-ups: when the minutes are used up, phone calls wait for the next month.
// Pure: the API decides with these, the web app shows them.

export const PLAN = {
  name: "Minti",
  monthly: 200,
  minutes: 250,
  includedNumbers: 1,
  extraNumberMonthly: 10,
} as const;

/** Stripe lookup keys of the two prices (made by apps/api/scripts/stripe-setup.mjs). */
// The prices' ids in Stripe, from when Minti was called Lisna: live subscriptions carry them, nobody sees them.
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
  /** There's a Stripe customer: invoices can be seen (the portal) even with no subscription now. */
  hasBillingAccount?: boolean;
  /** The subscription ended: its own phone numbers are kept until then (ISO), then given back to the phone company. */
  numbersKeptUntil?: string | null;
  /**
   * Where the workspace is (owner 2026-12-03: sign up, build and test free; pay to go live): `unlimited` doesn't pay
   * (exempt, or no billing here), `free` never subscribed, `active` pays, `ended` paid before and doesn't now.
   * Missing (older servers) = read from `required`/`active`.
   */
  stage?: BillingStage;
  /** What's used of the free allowance (free and ended workspaces only). */
  free?: FreeUsage | null;
}

export type BillingStage = "unlimited" | "free" | "active" | "ended";

/** The free plan (owner 2026-12-03): one agent, browser test calls and AI building up to an allowance; nothing live. */
export const FREE_PLAN = { agents: 1, testMinutes: 30, aiUses: 25 } as const;

export interface FreeUsage {
  agents: number;
  testSecondsUsed: number;
  aiUsed: number;
}

/** A workspace's stage from its billing (see BillingInfo.stage). */
export function stageOf(b: Pick<BillingInfo, "required" | "active"> & { stage?: BillingStage }): BillingStage {
  if (b.stage) return b.stage;
  return !b.required ? "unlimited" : b.active ? "active" : "free";
}

/** True when the free plan's limits apply (not paying now, and billing applies). */
export const onFreePlan = (b: Pick<BillingInfo, "required" | "active"> & { stage?: BillingStage }) => {
  const s = stageOf(b);
  return s === "free" || s === "ended";
};

/** Why this workspace can't put an agent live or start a campaign now (it doesn't pay), or null. */
export function goLiveBlock(b: Pick<BillingInfo, "required" | "active" | "status"> & { stage?: BillingStage }): string | null {
  const s = stageOf(b);
  if (s === "unlimited" || s === "active") return null;
  if (b.status === "unpaid" || b.status === "past_due") return "Your last payment didn't go through. Update your card in Settings → Billing to go live again.";
  return s === "ended" ? "Your plan has ended. Renew it to go live again." : "Going live needs the Minti plan: it comes with your phone number and call minutes.";
}

/** Why a free workspace can't do this one more time (agents, test minutes, AI building), or null. */
export function freeLimitBlock(b: Pick<BillingInfo, "required" | "active"> & { stage?: BillingStage; free?: FreeUsage | null }, what: "agent" | "test_call" | "ai"): string | null {
  if (!onFreePlan(b) || !b.free) return null;
  if (what === "agent" && b.free.agents >= FREE_PLAN.agents) return `The free plan has ${FREE_PLAN.agents} agent. Upgrade to make more.`;
  if (what === "test_call" && b.free.testSecondsUsed >= FREE_PLAN.testMinutes * 60) return `You've used the free plan's ${FREE_PLAN.testMinutes} minutes of test calls. Upgrade to keep testing.`;
  if (what === "ai" && b.free.aiUsed >= FREE_PLAN.aiUses) return `You've used the free plan's ${FREE_PLAN.aiUses} AI builds. Upgrade to keep building with AI.`;
  return null;
}

/** Free test-call seconds left (null = no limit). */
export function freeTestSecondsLeft(b: Pick<BillingInfo, "required" | "active"> & { stage?: BillingStage; free?: FreeUsage | null }): number | null {
  if (!onFreePlan(b) || !b.free) return null;
  return Math.max(0, FREE_PLAN.testMinutes * 60 - b.free.testSecondsUsed);
}

/** Days a workspace keeps its own phone numbers after its subscription ends (review 2026-12-02: they were never given back). */
export const NUMBERS_GRACE_DAYS = 7;

export const minutesOf = (seconds: number) => Math.ceil(Math.max(0, seconds) / 60);
/** Whole minutes left this period (0 once used up). */
export const minutesLeft = (b: Pick<BillingInfo, "usedSeconds" | "includedSeconds">) => Math.max(0, Math.floor((b.includedSeconds - b.usedSeconds) / 60));

export type MinutesAlert = "low" | "out";
/** Share of the month's minutes used when the "running low" email goes. */
export const MINUTES_ALERT_AT = 0.8;

/**
 * Which minutes email is due now (owner 2026-12-02): "low" from 80% used, "out" once used up (when calls stop,
 * as `callBlock`), each at most once a period, and never "low" after "out". `sent` = what this period already got.
 */
export function minutesAlertDue(b: Pick<BillingInfo, "required" | "active" | "usedSeconds" | "includedSeconds" | "periodStart">, sent: { periodStart: string; level: MinutesAlert } | null): MinutesAlert | null {
  if (!b.required || !b.active) return null;
  const level: MinutesAlert | null = b.usedSeconds >= b.includedSeconds ? "out" : b.usedSeconds >= b.includedSeconds * MINUTES_ALERT_AT ? "low" : null;
  if (!level || !sent || sent.periodStart !== b.periodStart) return level;
  return sent.level === "low" && level === "out" ? "out" : null;
}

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

/** Why the workspace can't use Minti at all right now (not subscribed), or null. */
export function subscribeBlock(b: BillingInfo): string | null {
  if (!b.required || b.active) return null;
  return b.status === "past_due" || b.status === "unpaid"
    ? "Your last payment didn't go through. Update your card in Settings → Billing to keep using Minti."
    : "You need a Minti subscription for this. Subscribe in Settings → Billing.";
}

/** Why a phone call can't be made right now (not subscribed, or this month's minutes are used up), or null. */
export function callBlock(b: BillingInfo): string | null {
  const sub = subscribeBlock(b);
  if (sub) return sub;
  if (b.required && b.usedSeconds >= b.includedSeconds) {
    // A cancelled subscription doesn't renew (review 2026-12-02: it said it would).
    return b.cancelAtPeriodEnd
      ? `This month's ${PLAN.minutes} minutes are used up, and the subscription ends on ${day(b.periodEnd)}, so calls won't start again unless you renew it in Settings → Billing.`
      : `This month's ${PLAN.minutes} minutes are used up. Calls start again on ${day(b.periodEnd)}, when your subscription renews.`;
  }
  return null;
}

/**
 * The subscription month that `now` is in. A renewal Stripe hasn't told us about yet (a late or missed webhook)
 * moves the stored period on by whole months from its start, instead of falling back to the calendar month
 * (review 2026-12-02: minutes counted from the 1st meanwhile).
 */
export function currentPeriod(start: Date, end: Date, now: Date): { start: Date; end: Date } {
  if (end > now) return { start, end };
  const day = start.getUTCDate();
  const at = (months: number) => {
    const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1, start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds()));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last)); // like Stripe: the 31st renews on the month's last day
    return d;
  };
  let n = 1;
  while (at(n + 1) <= now && n < 1200) n++;
  return { start: at(n), end: at(n + 1) };
}

/** The calendar month around `now` (UTC), for workspaces without a subscription period. */
export function calendarMonth(now: Date): { start: Date; end: Date } {
  return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}
