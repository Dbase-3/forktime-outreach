"use client";

// The Lisna subscription on screen (owner 2026-12-02: one plan, 200 a month in USD/AUD/CAD, 250 call
// minutes, one number included, extra numbers 10 a month, no top-ups). The rules are in
// @outreach/core/billing; Stripe does the paying (Checkout) and the managing (its portal).

import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Loader2 } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PLAN, callBlock, minutesLeft, minutesOf, minutesState, money, type BillingInfo, type MinutesState } from "@outreach/core/billing";
import { ApiError, ws } from "@/lib/api";
import { askToPickNumber } from "@/lib/pick-number";
import { getState, useApp } from "@/lib/store";
import { LisnaLogo } from "./brand";
import { Badge, type Tone } from "./ui";
import Link from "next/link";

export function useBilling() {
  const app = useApp();
  return useQuery({ queryKey: ["billing", app.workspace.id], queryFn: () => ws<BillingInfo>("/billing"), refetchInterval: 60_000, refetchOnWindowFocus: true });
}

const day = (iso: string) => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));

/** Send the browser to Stripe (Checkout to subscribe, the portal to manage). */
function useGoToStripe() {
  const [busy, setBusy] = useState<"checkout" | "portal" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (to: "checkout" | "portal") => {
    setBusy(to);
    setError(null);
    try {
      const { url } = await ws<{ url: string }>(`/billing/${to}`, { method: "POST" });
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Stripe couldn't be reached. Try again.");
      setBusy(null);
    }
  };
  return { go, busy, error };
}

/**
 * Back from Stripe Checkout (`?checkout=cs_…`): copy the subscription now rather than waiting for
 * the webhook, then drop the parameter from the address. A workspace that has no number of its own yet goes
 * to Numbers with "Pick your phone number" open (owner 2026-12-02: a new account didn't know the plan's
 * number had to be picked); otherwise it stays here.
 */
function useCheckoutReturn() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const queries = useQueryClient();
  const app = useApp();
  const session = params.get("checkout");
  const done = useRef(false);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!session || done.current) return;
    done.current = true;
    setWaiting(true);
    let next = pathname;
    ws<BillingInfo>("/billing/after-checkout", { body: { sessionId: session } })
      .then((info) => {
        queries.setQueryData(["billing", app.workspace.id], info);
        if (info.required && info.active && info.canManage && !getState()?.numbers.some((n) => n.real)) {
          askToPickNumber();
          next = "/numbers";
        }
      })
      .catch(() => void queries.invalidateQueries({ queryKey: ["billing", app.workspace.id] }))
      .finally(() => {
        setWaiting(false);
        router.replace(next);
      });
  }, [session, queries, app.workspace.id, router, pathname]);
  return waiting;
}

/** Around every page: the subscribe screen when the workspace must pay and doesn't, a banner when calls are held. */
export function BillingGate({ children }: { children: ReactNode }) {
  const { data } = useBilling();
  const finishing = useCheckoutReturn();
  if (finishing) {
    return (
      <div className="flex items-center justify-center gap-2 py-24 text-sm text-fg-3">
        <Loader2 size={16} className="animate-spin" /> Setting up your subscription…
      </div>
    );
  }
  // While it loads, the page shows: paying workspaces never wait on this, and the server refuses paid work anyway.
  if (data && data.required && !data.active) return <SubscribeScreen info={data} />;
  return (
    <>
      {data && <PaymentFailingBanner info={data} />}
      {data && <CallsHeldBanner info={data} />}
      {children}
    </>
  );
}

/**
 * Stripe is still retrying the card (past_due): everything works, but say so on every page before it stops
 * (review 2026-12-02: the first sign was the whole app locking).
 */
function PaymentFailingBanner({ info }: { info: BillingInfo }) {
  const app = useApp();
  const { go, busy } = useGoToStripe();
  if (!info.required || info.status !== "past_due") return null;
  return (
    <div role="alert" className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-900 dark:text-amber-300">
      <span className="flex-1">Your last payment didn&apos;t go through. Stripe will try your card again; update it to keep {app.workspace.name} calling.</span>
      {info.canManage ? (
        <button type="button" className="font-medium underline underline-offset-2" disabled={busy !== null} onClick={() => void go("portal")}>
          {busy ? "Opening…" : "Update card"}
        </button>
      ) : (
        <span>Ask an owner or admin to update it.</span>
      )}
    </div>
  );
}

function CallsHeldBanner({ info }: { info: BillingInfo }) {
  const why = callBlock(info);
  const pathname = usePathname();
  if (!why || pathname === "/settings/billing") return null;
  return (
    <div role="status" className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-900 dark:text-amber-300">
      <span className="flex-1">{why}</span>
      <Link href="/settings/billing" className="font-medium underline underline-offset-2">Billing</Link>
    </div>
  );
}

/** The minutes' colours: the app's status shades (text tokens checked for contrast in both themes). */
const MINUTES_TONE: Record<MinutesState, { text: string; dot: string; bar: string }> = {
  plenty: { text: "text-emerald-700 dark:text-emerald-400", dot: "bg-emerald-500", bar: "bg-accent" },
  low: { text: "text-amber-800 dark:text-amber-400", dot: "bg-amber-500", bar: "bg-amber-500" },
  out: { text: "text-rose-700 dark:text-rose-400", dot: "bg-rose-600", bar: "bg-rose-600" },
};

/**
 * Minutes left this month, always in the top bar (owner 2026-12-02: "so people consistently see it"), green
 * with plenty, amber at a quarter or less, red when used up; opens Billing. Nothing for workspaces that
 * don't pay (no limit). `compact` = phones.
 */
export function MinutesLeft({ compact = false }: { compact?: boolean }) {
  const { data } = useBilling();
  if (!data || !data.required || !data.active) return null;
  const left = minutesLeft(data);
  const tone = MINUTES_TONE[minutesState(data)];
  const label = `${left} of ${PLAN.minutes} call minutes left this month`;
  const link = (
    <Link href="/settings/billing" title={label} aria-label={label} className={clsx("flex items-center gap-1.5 rounded font-mono text-2xs font-medium uppercase tracking-[0.08em] transition-opacity hover:opacity-80", tone.text, compact && "px-2")}>
      <span className={clsx("h-1.5 w-1.5 rounded-[1px]", tone.dot)} />
      {compact ? `${left} min` : `${left} / ${data.includedSeconds / 60} min left`}
    </Link>
  );
  if (compact) return link;
  return (
    <>
      {link}
      <span className="h-3 w-px bg-line" aria-hidden />
    </>
  );
}

function PlanPoints({ info }: { info: BillingInfo }) {
  const points = [
    `${PLAN.minutes} call minutes a month`,
    `${PLAN.includedNumbers} phone number included`,
    `More numbers ${money(PLAN.extraNumberMonthly, info.currency)} a month each`,
    "Every feature: agents, campaigns, integrations",
    "Cancel any time",
  ];
  return (
    <ul className="space-y-2">
      {points.map((p) => (
        <li key={p} className="flex items-start gap-2 text-sm text-fg-2">
          <Check size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden />
          {p}
        </li>
      ))}
    </ul>
  );
}

/** Shown instead of the app until the workspace subscribes. */
export function SubscribeScreen({ info }: { info: BillingInfo }) {
  const app = useApp();
  const { go, busy, error } = useGoToStripe();
  const failed = info.status === "past_due" || info.status === "unpaid";
  return (
    <div className="mx-auto max-w-md py-10 sm:py-16">
      <LisnaLogo size={28} />
      <h1 className="mt-6 text-xl font-semibold tracking-[-0.02em]">{failed ? "Your payment didn't go through" : "Subscribe to start calling"}</h1>
      <p className="mt-1 text-sm text-fg-3">
        {failed ? `Update your card to keep using ${app.workspace.name}.` : `${app.workspace.name} needs a Lisna subscription to build agents and make calls.`}
      </p>
      <div className="mt-6 rounded-xl border border-line bg-surface p-5">
        <div className="flex items-baseline gap-1.5">
          <span className="text-3xl font-semibold tracking-[-0.02em]">{money(PLAN.monthly, info.currency)}</span>
          <span className="text-sm text-fg-3">a month</span>
        </div>
        <div className="mt-4">
          <PlanPoints info={info} />
        </div>
        {info.canManage ? (
          <button type="button" className="btn-primary mt-5 w-full justify-center" disabled={busy !== null} onClick={() => void go(failed ? "portal" : "checkout")}>
            {busy && <Loader2 size={14} className="animate-spin" />} {failed ? "Update card" : "Subscribe"}
          </button>
        ) : (
          <p className="mt-5 text-sm text-fg-2">Ask an owner or admin of {app.workspace.name} to subscribe.</p>
        )}
        {/* An ended subscription can still see its invoices (review 2026-12-02: it was locked out of everything). */}
        {info.canManage && info.hasBillingAccount && !failed && (
          <button type="button" className="btn-ghost mt-2 w-full justify-center" disabled={busy !== null} onClick={() => void go("portal")}>
            Invoices and billing
          </button>
        )}
        {error && <p className="mt-3 text-sm text-rose-700 dark:text-rose-400">{error}</p>}
      </div>
      {info.numbersKeptUntil && (
        <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-900 dark:text-amber-300">
          Your phone numbers are kept until {day(info.numbersKeptUntil)}. Subscribe again before then to keep them; after that they go back to the phone company.
        </p>
      )}
      <p className="mt-3 text-xs text-fg-3">Payments are handled by Stripe. Minutes count phone-call talk time; trying an agent in the browser is free.</p>
    </div>
  );
}

function statusOf(info: BillingInfo): { label: string; tone: Tone } {
  if (!info.required) return { label: info.exempt ? "Included" : "Not charged here", tone: "gray" };
  if (info.status === "past_due") return { label: "Payment failed, retrying", tone: "amber" };
  if (info.status === "unpaid") return { label: "Payment failed", tone: "red" };
  if (info.active && info.cancelAtPeriodEnd) return { label: `Ends ${day(info.periodEnd)}`, tone: "amber" };
  if (info.active) return { label: "Active", tone: "green" };
  return { label: "Not subscribed", tone: "gray" };
}

/** Settings → Billing. */
export function BillingPanel() {
  const { data: info, error: loadError } = useBilling();
  const finishing = useCheckoutReturn();
  const { go, busy, error } = useGoToStripe();
  if (loadError) return <p className="text-sm text-rose-700 dark:text-rose-400">{loadError instanceof Error ? loadError.message : "Billing didn't load."}</p>;
  if (!info || finishing) return <div className="skeleton h-56 w-full rounded-xl" />;
  const status = statusOf(info);
  const used = minutesOf(info.usedSeconds);
  const included = info.includedSeconds / 60;
  const share = Math.min(1, info.usedSeconds / info.includedSeconds);
  const left = minutesLeft(info);
  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="metric-label">Plan</div>
            <div className="mt-1 text-base font-medium">
              Lisna · {money(PLAN.monthly, info.currency)} a month
            </div>
          </div>
          <Badge tone={status.tone} dot>{status.label}</Badge>
        </div>
        {info.required && info.active && (
          <p className="mt-2 text-sm text-fg-3">{info.cancelAtPeriodEnd ? `Cancelled: it stops on ${day(info.periodEnd)}.` : `Renews on ${day(info.periodEnd)}.`}</p>
        )}
        {!info.required && <p className="mt-2 text-sm text-fg-3">{info.exempt ? "This workspace doesn't pay: it was set up before subscriptions started." : "Billing isn't switched on for this server."}</p>}
        {info.canManage && info.required && (
          <div className="mt-4 flex flex-wrap gap-2">
            {info.active || info.status === "past_due" || info.status === "unpaid" ? (
              <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => void go("portal")}>
                {busy === "portal" && <Loader2 size={14} className="animate-spin" />} Manage billing
              </button>
            ) : (
              <button type="button" className="btn-primary" disabled={busy !== null} onClick={() => void go("checkout")}>
                {busy === "checkout" && <Loader2 size={14} className="animate-spin" />} Subscribe
              </button>
            )}
          </div>
        )}
        {info.canManage && info.required && info.active && <p className="mt-2 text-xs text-fg-3">Change your card, see invoices or cancel, on Stripe.</p>}
        {error && <p className="mt-3 text-sm text-rose-700 dark:text-rose-400">{error}</p>}
      </section>

      <section className="rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="metric-label">Minutes this month</div>
          <div className="text-sm text-fg-3">Resets on {day(info.periodEnd)}</div>
        </div>
        <div className="mt-2 text-base font-medium">
          {used} of {included} used{info.required ? ` · ${left} left` : ""}
        </div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={included} aria-valuenow={used} aria-label="Minutes used">
          <div className={clsx("h-full rounded-full", MINUTES_TONE[minutesState(info)].bar)} style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
        <p className="mt-3 text-sm text-fg-3">Phone-call talk time, from when they pick up. Trying an agent in the browser doesn&apos;t count. When the minutes are used up, phone calls and campaigns wait until it resets.</p>
      </section>

      <section className="rounded-xl border border-line bg-surface p-5">
        <div className="metric-label">Phone numbers</div>
        <div className="mt-1 text-base font-medium">
          {info.numbers.included} included{info.numbers.extra ? ` · ${info.numbers.extra} extra` : ""}
        </div>
        <p className="mt-1 text-sm text-fg-3">{info.required ? `Each extra number is ${money(PLAN.extraNumberMonthly, info.currency)} a month.` : "Numbers are at no charge for this workspace."}</p>
      </section>
    </div>
  );
}
