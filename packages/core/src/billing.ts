// The Minti subscription (owner 2026-12-02): one plan, 200 a month (the same number in US, Australian
// or Canadian dollars), 250 call minutes a month, one phone number included, each extra number 10 a
// month. Extra minutes come in packs (top-ups, owner 2026-12-11), used once the month's minutes are gone.
// Pure: the API decides with these, the web app shows them.

// Every plan's limits in one place (owner 2026-12-11, before top-ups and AppSumo tiers): a new plan is one row in
// PLANS, and every check (agents, test minutes, AI builds, call minutes, numbers, going live) reads `planOf`.
export type PlanId = "free" | "minti";
export interface PlanLimits {
  id: PlanId;
  name: string;
  /** Price a month (the same number in USD, AUD or CAD); null = not sold by the month. */
  monthly: number | null;
  /** Phone-call minutes a month (calls to or from a phone number). */
  minutes: number;
  /** Browser test-call minutes in all; null = no limit (they don't use the plan's minutes either). */
  testMinutes: number | null;
  /** Agents; null = no limit. */
  agents: number | null;
  /** AI builds (Write with AI, Change with AI, translating, rehearsals); null = no limit. */
  aiUses: number | null;
  includedNumbers: number;
  /** Each number past the included ones, a month; null = can't have numbers. */
  extraNumberMonthly: number | null;
  /** Agents take and make real calls, campaigns run. */
  goLive: boolean;
}

export const PLANS: Record<PlanId, PlanLimits> = {
  /** Sign up, build and test free; pay to go live (owner 2026-12-03). */
  free: { id: "free", name: "Free", monthly: null, minutes: 0, testMinutes: 30, agents: 1, aiUses: 25, includedNumbers: 0, extraNumberMonthly: null, goLive: false },
  /** The subscription (owner 2026-12-02). */
  minti: { id: "minti", name: "Minti", monthly: 200, minutes: 250, testMinutes: null, agents: null, aiUses: null, includedNumbers: 1, extraNumberMonthly: 10, goLive: true },
};

/** The paid plan, as the screens and Stripe know it. */
export const PLAN = PLANS.minti as PlanLimits & { monthly: number; extraNumberMonthly: number };

/**
 * Minute packs (owner 2026-12-11: "go with your top-up prices"): Dialora sells top-ups at $0.15 a minute; ours start
 * there and get cheaper on bigger packs. Always in US dollars (owner: "we lock minutes in USD"): Stripe shows and
 * charges each customer in their own currency at the day's rate and we receive the dollars (Checkout's Adaptive
 * Pricing; auto top-up charges dollars and their bank converts). The same number in AUD lost money on Australian
 * mobiles (A$100 ≈ US$65 for 770 minutes). Bought minutes never expire and are used once the plan's are gone.
 */
export const PACK_CURRENCY = "usd" as const;
export const MINUTE_PACKS = [
  { id: "p20", price: 20, minutes: 140 },
  { id: "p50", price: 50, minutes: 360 },
  { id: "p100", price: 100, minutes: 770 },
] as const;
export type PackId = (typeof MINUTE_PACKS)[number]["id"];
export const packOf = (id: string | null | undefined) => MINUTE_PACKS.find((p) => p.id === id) ?? null;
/**
 * Another amount (owner 2026-12-11: "I can't specify a custom amount"): whole US dollars from MIN to MAX, at the rate
 * of the biggest pack it reaches (under the smallest pack: the smallest pack's rate), minutes rounded down.
 * Its id is "c<dollars>", so a payment carries the amount it was bought at and is credited from that alone.
 */
export const CUSTOM_TOPUP_MIN = 10;
export const CUSTOM_TOPUP_MAX = 1000;
export function customTopup(dollars: number): { id: string; price: number; minutes: number } | null {
  if (!Number.isInteger(dollars) || dollars < CUSTOM_TOPUP_MIN || dollars > CUSTOM_TOPUP_MAX) return null;
  const base = [...MINUTE_PACKS].reverse().find((p) => p.price <= dollars) ?? MINUTE_PACKS[0];
  return { id: `c${dollars}`, price: dollars, minutes: Math.floor((dollars * base.minutes) / base.price) };
}
/** A pack or another amount, from its id ("p50", "c35"). Auto top-up uses packs only (packOf). */
export function topupOf(id: string | null | undefined): { id: string; price: number; minutes: number } | null {
  const pack = packOf(id);
  if (pack) return pack;
  const m = /^c(\d{1,5})$/.exec(id ?? "");
  return m ? customTopup(Number(m[1])) : null;
}
/** "$0.14" a minute, for the pack picker. */
export const packPerMinute = (p: { price: number; minutes: number }) => Math.round((p.price / p.minutes) * 1000) / 1000;

/** Auto top-up buys the chosen pack when fewer than this many minutes are left (10% of the plan's 250)… */
export const AUTO_RECHARGE_BELOW_MINUTES = 25;
/** …at most this many times a day, so a stuck loop can't keep charging a card. */
export const AUTO_RECHARGES_PER_DAY = 3;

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
  /** Bought minutes not used yet, in seconds (top-ups; used after the month's plan minutes). */
  topupSeconds?: number;
  /** Auto top-up: the pack bought when minutes run low, or null when it's off. */
  autoRecharge?: PackId | null;
  /** The last auto top-up the card refused (it was turned off then), to show why. */
  autoRechargeFailed?: { at: string; message: string } | null;
}

export type BillingStage = "unlimited" | "free" | "active" | "ended";

/** The free plan's allowances (from PLANS.free). */
export const FREE_PLAN = { agents: PLANS.free.agents!, testMinutes: PLANS.free.testMinutes!, aiUses: PLANS.free.aiUses! } as const;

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

/** The plan whose limits apply: free and ended workspaces the free plan, paying (or not charged) ones the Minti plan. */
export function planOf(b: Pick<BillingInfo, "required" | "active"> & { stage?: BillingStage }): PlanLimits {
  const st = stageOf(b);
  return st === "free" || st === "ended" ? PLANS.free : PLANS.minti;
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
  if (b.status === "unpaid" || b.status === "past_due") return "Your last payment didn't go through. Update your card in Settings → Plan and usage to go live again.";
  return s === "ended" ? "Your plan has ended. Renew it to go live again." : "Going live needs the Minti plan: it comes with your phone number and call minutes.";
}

/** Why a free workspace can't do this one more time (agents, test minutes, AI building), or null. */
export function freeLimitBlock(b: Pick<BillingInfo, "required" | "active"> & { stage?: BillingStage; free?: FreeUsage | null }, what: "agent" | "test_call" | "ai"): string | null {
  if (!onFreePlan(b) || !b.free) return null;
  const p = planOf(b);
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (what === "agent" && p.agents != null && b.free.agents >= p.agents) return `The free plan has ${plural(p.agents, "agent")}. Upgrade to make more.`;
  if (what === "test_call" && p.testMinutes != null && b.free.testSecondsUsed >= p.testMinutes * 60) return `You've used the free plan's ${p.testMinutes} minutes of test calls. Upgrade to keep testing.`;
  if (what === "ai" && p.aiUses != null && b.free.aiUsed >= p.aiUses) return `You've used the free plan's ${p.aiUses} AI builds. Upgrade to keep building with AI.`;
  return null;
}

/** Free test-call seconds left (null = no limit). */
export function freeTestSecondsLeft(b: Pick<BillingInfo, "required" | "active"> & { stage?: BillingStage; free?: FreeUsage | null }): number | null {
  const limit = planOf(b).testMinutes;
  if (!onFreePlan(b) || !b.free || limit == null) return null;
  return Math.max(0, limit * 60 - b.free.testSecondsUsed);
}

/** Days a workspace keeps its own phone numbers after its subscription ends (review 2026-12-02: they were never given back). */
export const NUMBERS_GRACE_DAYS = 7;

export const minutesOf = (seconds: number) => Math.ceil(Math.max(0, seconds) / 60);
/** Seconds of calls left: what's left of this period's plan minutes, plus bought minutes. */
export const secondsLeft = (b: Pick<BillingInfo, "usedSeconds" | "includedSeconds" | "topupSeconds">) => Math.max(0, b.includedSeconds - b.usedSeconds) + Math.max(0, b.topupSeconds ?? 0);
/** Whole minutes left (0 once used up): the plan's this period plus bought ones. */
export const minutesLeft = (b: Pick<BillingInfo, "usedSeconds" | "includedSeconds" | "topupSeconds">) => Math.floor(secondsLeft(b) / 60);
/** Bought minutes taken by a period's calls past its plan minutes (what top-ups pay for). */
export const overflowSeconds = (usedSeconds: number, includedSeconds: number) => Math.max(0, Math.round(usedSeconds - includedSeconds));
/** Auto top-up should buy its pack now: it's on and fewer than AUTO_RECHARGE_BELOW_MINUTES are left. */
export const autoRechargeDue = (b: Pick<BillingInfo, "required" | "active" | "usedSeconds" | "includedSeconds" | "topupSeconds" | "autoRecharge">) =>
  Boolean(b.required && b.active && packOf(b.autoRecharge) && secondsLeft(b) < AUTO_RECHARGE_BELOW_MINUTES * 60);

export type MinutesAlert = "low" | "out";
/** Share of the month's minutes used when the "running low" email goes. */
export const MINUTES_ALERT_AT = 0.8;

/**
 * Which minutes email is due now (owner 2026-12-02): "low" from 80% used, "out" once used up (when calls stop,
 * as `callBlock`), each at most once a period, and never "low" after "out". `sent` = what this period already got.
 */
export function minutesAlertDue(b: Pick<BillingInfo, "required" | "active" | "usedSeconds" | "includedSeconds" | "periodStart" | "topupSeconds">, sent: { periodStart: string; level: MinutesAlert } | null): MinutesAlert | null {
  if (!b.required || !b.active) return null;
  const left = secondsLeft(b);
  const level: MinutesAlert | null = left <= 0 ? "out" : left <= b.includedSeconds - b.includedSeconds * MINUTES_ALERT_AT ? "low" : null;
  if (!level || !sent || sent.periodStart !== b.periodStart) return level;
  return sent.level === "low" && level === "out" ? "out" : null;
}

/**
 * How the minutes stand, for the colour wherever they're shown (the top bar, Billing): plenty, low (a quarter
 * or less left: time to watch), or used up (phone calls wait for the renewal).
 */
export type MinutesState = "plenty" | "low" | "out";
export function minutesState(b: Pick<BillingInfo, "usedSeconds" | "includedSeconds" | "topupSeconds">): MinutesState {
  const left = secondsLeft(b);
  if (left < 60) return "out";
  return left <= b.includedSeconds / 4 ? "low" : "plenty";
}

const day = (iso: string) => new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(iso));

/** Why the workspace can't use Minti at all right now (not subscribed), or null. */
export function subscribeBlock(b: BillingInfo): string | null {
  if (!b.required || b.active) return null;
  return b.status === "past_due" || b.status === "unpaid"
    ? "Your last payment didn't go through. Update your card in Settings → Plan and usage to keep using Minti."
    : "You need a Minti subscription for this. Subscribe in Settings → Plan and usage.";
}

/** Why a phone call can't be made right now (not subscribed, or this month's minutes and bought ones are used up), or null. */
export function callBlock(b: BillingInfo): string | null {
  const sub = subscribeBlock(b);
  if (sub) return sub;
  if (b.required && secondsLeft(b) <= 0) {
    // A cancelled subscription doesn't renew (review 2026-12-02: it said it would).
    return b.cancelAtPeriodEnd
      ? `This month's ${Math.round(b.includedSeconds / 60)} minutes are used up, and the subscription ends on ${day(b.periodEnd)}, so calls won't start again unless you renew it in Settings → Plan and usage.`
      : `This month's ${Math.round(b.includedSeconds / 60)} minutes are used up. Buy more minutes in Settings → Plan and usage, or calls start again on ${day(b.periodEnd)}, when your subscription renews.`;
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
