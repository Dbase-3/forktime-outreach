"use client";

// The Minti subscription on screen (owner 2026-12-02: one plan, 200 a month in USD/AUD/CAD, 250 call
// minutes, one number included, extra numbers 10 a month; minute packs and auto top-up since 2026-12-11, in
// components/minute-packs.tsx). The rules are in
// @outreach/core/billing; Stripe does the paying (Checkout) and the managing (its portal).
// Free plan (owner 2026-12-03): nobody is locked out. A new workspace builds and tests for free (one agent, a test
// and AI allowance) and meets the plan at the point of going live: the upgrade sheet (`UpgradeSheet`, opened with
// lib/upgrade.ts) takes them to Checkout and back to what they were doing.

import { withAgentCount } from "@/lib/free-plan";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Loader2, Sparkles } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FREE_PLAN, PLAN, callBlock, minutesLeft, minutesOf, minutesState, money, onFreePlan, stageOf, type BillingInfo, type MinutesState, type PackId } from "@outreach/core/billing";
import { REHEARSAL_AI_USES } from "@outreach/core/agent-build";
import { closeUpgrade, openUpgrade, useUpgradeAsk } from "@/lib/upgrade";
import { BILLING_PARAMS, billingWanted } from "@outreach/core/app-links";
import { ApiError, ws } from "@/lib/api";
import { takeFromAddress } from "@/lib/from-link";
import { askToPickNumber, resumeGoLiveFrom } from "@/lib/pick-number";
import { getState, useApp } from "@/lib/store";
import { Badge, Notice, NOTICE_BUTTON, Sheet, type Tone } from "./ui";
import Link from "next/link";
import { MinutePacks } from "./minute-packs";

export function useBilling() {
  const app = useApp();
  const agents = app.flows.length;
  return useQuery({
    queryKey: ["billing", app.workspace.id],
    queryFn: () => ws<BillingInfo>("/billing"),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    // The free plan's agent count follows the agents on screen, not the last fetch (owner 2026-12-03: deleted his one
    // agent, pressed New agent and got the upgrade sheet until a refresh: this is fetched once a minute).
    select: (info) => withAgentCount(info, agents),
  });
}


const day = (iso: string) => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));

/**
 * Live agents aren't taking calls (owner 2026-12-03: the plan ended, so grey every "Live" to "Paused"): their
 * status stays live (they're back the moment the plan is renewed), only what's shown changes.
 */
export function useLiveHeld(): boolean {
  const { data } = useBilling();
  return Boolean(data && stageOf(data) === "ended");
}

/** Send the browser to Stripe (Checkout to subscribe, the portal to manage). */
function useGoToStripe() {
  const [busy, setBusy] = useState<"checkout" | "portal" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (to: "checkout" | "portal", next?: string) => {
    setBusy(to);
    setError(null);
    try {
      const { url } = await ws<{ url: string }>(`/billing/${to}`, to === "checkout" ? { body: { next: next ?? null } } : { method: "POST" });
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
  const back = params.get("next"); // where they were when they chose to upgrade (the agent going live…)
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
        // Back to what they were doing (it carries on: e.g. ?golive=1 picks the number and puts the agent live).
        if (info.active && back && back.startsWith("/") && !back.startsWith("//")) next = resumeGoLiveFrom(back) ?? back;
        else if (info.required && info.active && info.canManage && !getState()?.numbers.some((n) => n.real)) {
          askToPickNumber();
          next = "/numbers";
        }
      })
      .catch(() => void queries.invalidateQueries({ queryKey: ["billing", app.workspace.id] }))
      .finally(() => {
        setWaiting(false);
        router.replace(next);
      });
  }, [session, back, queries, app.workspace.id, router, pathname]);
  return waiting;
}

/**
 * Around every page: never a lock (owner 2026-12-03: free workspaces use the app). Banners when something is held
 * (a payment failing, the plan ended, minutes used up) and the upgrade sheet, opened from anywhere.
 */
export function BillingGate({ children }: { children: ReactNode }) {
  const { data } = useBilling();
  const finishing = useCheckoutReturn();
  if (finishing) {
    return (
      <div className="flex items-center justify-center gap-2 py-24 text-sm text-fg-3">
        <Loader2 size={16} className="animate-spin" /> Setting up your plan…
      </div>
    );
  }
  return (
    <>
      {data && <PaymentFailingBanner info={data} />}
      {data && <PlanEndedBanner info={data} />}
      {data && <CallsHeldBanner info={data} />}
      {children}
      {data && <UpgradeSheet info={data} />}
    </>
  );
}

/** The plan ended (cancelled, or the card failed for good): the app still opens; nothing is live until they renew. */
function PlanEndedBanner({ info }: { info: BillingInfo }) {
  const pathname = usePathname();
  // Not on Billing (it says so) or an agent's editor (full height; its "Paused · plan ended" button says so).
  if (stageOf(info) !== "ended" || info.status === "past_due" || pathname === "/settings/billing" || /^\/agents\/[^/]+$/.test(pathname)) return null;
  const failed = info.status === "unpaid";
  return (
    <Notice
      className="mb-5"
      title={failed ? "Your last payment didn't go through, so your plan has stopped." : "Your plan has ended."}
      action={<button type="button" className={NOTICE_BUTTON} onClick={() => openUpgrade({ title: failed ? "Update your card" : "Renew Minti" })}>{failed ? "Update card" : "Renew"}</button>}
    >
      Your agents aren&apos;t taking calls and campaigns are paused; everything you built is still here.
      {info.numbersKeptUntil ? ` Your numbers are kept until ${day(info.numbersKeptUntil)}.` : ""}
    </Notice>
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
    <Notice
      className="mb-5"
      role="alert"
      title="Your last payment didn't go through."
      action={info.canManage ? <button type="button" className={NOTICE_BUTTON} disabled={busy !== null} onClick={() => void go("portal")}>{busy ? "Opening…" : "Update card"}</button> : undefined}
    >
      Stripe will try your card again; update it to keep {app.workspace.name} calling.{info.canManage ? "" : " Ask an owner or admin to update it."}
    </Notice>
  );
}

function CallsHeldBanner({ info }: { info: BillingInfo }) {
  // Only for a paying workspace (minutes used up): a free one isn't "held", it hasn't gone live yet.
  const why = stageOf(info) === "active" ? callBlock(info) : null;
  const pathname = usePathname();
  if (!why || pathname === "/settings/billing") return null;
  return (
    <Notice className="mb-5" action={<Link href="/settings/billing" className={NOTICE_BUTTON}>Plan and usage</Link>}>
      {why}
    </Notice>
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
  if (!data || !data.required) return null;
  // Not paying: where the minutes would be, the plan they're on and the way up (owner 2026-12-03).
  if (onFreePlan(data)) {
    const ended = stageOf(data) === "ended";
    const chip = (
      <button
        type="button"
        onClick={() => openUpgrade(ended ? { title: "Renew Minti" } : {})}
        className={clsx("flex items-center gap-1.5 rounded font-mono text-2xs font-medium uppercase tracking-[0.08em] text-accent transition-opacity hover:opacity-80", compact && "px-2")}
      >
        <Sparkles size={12} aria-hidden />
        {compact ? (ended ? "Renew" : "Upgrade") : ended ? "Plan ended · Renew" : "Free plan · Upgrade"}
      </button>
    );
    return compact ? chip : (
      <>
        {chip}
        <span className="h-3 w-px bg-line" aria-hidden />
      </>
    );
  }
  if (!data.active) return null;
  const left = minutesLeft(data);
  const tone = MINUTES_TONE[minutesState(data)];
  const bought = Math.floor((data.topupSeconds ?? 0) / 60);
  const label = bought ? `${left} call minutes left, ${bought} of them bought` : `${left} of ${PLAN.minutes} call minutes left this month`;
  const link = (
    <Link href="/settings/billing" title={label} aria-label={label} className={clsx("flex items-center gap-1.5 rounded font-mono text-2xs font-medium uppercase tracking-[0.08em] transition-opacity hover:opacity-80", tone.text, compact && "px-2")}>
      <span className={clsx("h-1.5 w-1.5 rounded-[1px]", tone.dot)} />
      {compact ? `${left} min` : bought ? `${left} min left` : `${left} / ${data.includedSeconds / 60} min left`}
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

/**
 * The upgrade sheet (owner 2026-12-03): what they were doing and why it needs the plan, the plan, and one button to
 * Checkout that comes back to where they were. Members can't pay: they ask the owners (an email). A failed payment
 * goes to Stripe's portal to fix the card instead.
 */
export function UpgradeSheet({ info }: { info: BillingInfo }) {
  const ask = useUpgradeAsk();
  const app = useApp();
  const { go, busy, error } = useGoToStripe();
  const [asked, setAsked] = useState<"idle" | "busy" | "sent" | "already">("idle");
  const [askProblem, setAskProblem] = useState<string | null>(null);
  const stage = stageOf(info);
  const failed = info.status === "unpaid" || info.status === "past_due";
  const ended = stage === "ended";
  const open = Boolean(ask) && (onFreePlan(info) || info.status === "past_due");
  const price = `${money(PLAN.monthly, info.currency)} a month`;
  const title = ask?.title ?? (failed ? "Update your card" : ended ? "Renew Minti" : "Upgrade to go live");
  const askOwners = async () => {
    setAsked("busy");
    setAskProblem(null);
    try {
      const res = await ws<{ asked: boolean }>("/billing/ask-owners", { body: { what: ask?.what ?? "go live" } });
      setAsked(res.asked ? "sent" : "already");
    } catch (err) {
      setAsked("idle");
      setAskProblem(err instanceof Error ? err.message : "Couldn't send that. Try again.");
    }
  };
  const close = () => {
    closeUpgrade();
    setAsked("idle");
  };
  return (
    <Sheet open={open} onClose={close} title={title}>
      {ask?.reason && <p className="mb-4 rounded-lg bg-subtle px-3.5 py-2.5 text-sm text-fg-2">{ask.reason}</p>}
      <div className="rounded-xl border border-line bg-surface p-5">
        <div className="metric-label">The Minti plan</div>
        <div className="mt-1.5 flex items-baseline gap-1.5">
          <span className="text-3xl font-semibold tracking-[-0.02em]">{money(PLAN.monthly, info.currency)}</span>
          <span className="text-sm text-fg-3">a month</span>
        </div>
        <div className="mt-4">
          <PlanPoints info={info} />
        </div>
        {info.canManage ? (
          <button type="button" className="btn-primary mt-5 w-full justify-center" disabled={busy !== null} onClick={() => void go(failed ? "portal" : "checkout", ask?.next)}>
            {busy && <Loader2 size={14} className="animate-spin" />} {failed ? "Update card" : `${ended ? "Renew" : "Upgrade"} · ${price}`}
          </button>
        ) : (
          <div className="mt-5 space-y-2">
            <p className="text-sm text-fg-2">Only owners and admins of {app.workspace.name} can {ended ? "renew" : "upgrade"}.</p>
            {asked === "sent" ? (
              <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status">We&apos;ve emailed them that you&apos;re ready.</p>
            ) : asked === "already" ? (
              <p className="text-sm text-fg-2" role="status">They were asked today already.</p>
            ) : (
              <button type="button" className="btn-secondary w-full justify-center" disabled={asked === "busy"} onClick={() => void askOwners()}>
                {asked === "busy" && <Loader2 size={14} className="animate-spin" />} Ask them to {ended ? "renew" : "upgrade"}
              </button>
            )}
            {askProblem && <p className="text-sm text-rose-700 dark:text-rose-400">{askProblem}</p>}
          </div>
        )}
        {info.canManage && info.hasBillingAccount && !failed && (
          <button type="button" className="btn-ghost mt-2 w-full justify-center" disabled={busy !== null} onClick={() => void go("portal")}>
            Invoices and billing
          </button>
        )}
        {error && <p className="mt-3 text-sm text-rose-700 dark:text-rose-400">{error}</p>}
      </div>
      {info.numbersKeptUntil && (
        <Notice className="mt-3" title={`Your phone numbers are kept until ${day(info.numbersKeptUntil)}.`}>
          Renew before then to keep them; after that they go back to the phone company.
        </Notice>
      )}
      <p className="mt-4 text-sm text-fg-2">
        Everything you&apos;ve built stays as it is.{" "}
        {ask?.next?.includes("golive") ? "After paying you'll pick your phone number and the agent goes live." : stage === "free" ? "After paying you'll pick the phone number that comes with it." : ""}
      </p>
      <p className="mt-2 text-xs text-fg-3">Payments are handled by Stripe. Cancel any time from Settings → Plan and usage.</p>
    </Sheet>
  );
}

/** Home on the free plan: how it works, what's left, and the way up (owner 2026-12-03). */
export function FreePlanCard() {
  const { data } = useBilling();
  if (!data || stageOf(data) !== "free" || !data.free) return null;
  return (
    <div className="grid gap-5 rounded-xl border border-line bg-surface p-5 sm:grid-cols-[minmax(0,1fr)_260px]">
      <div className="min-w-0">
        <div className="metric-label">Free plan</div>
        <h2 className="mt-1.5 text-base font-semibold">Build your agent and try it here</h2>
        <p className="mt-1 text-sm text-fg-2">Write it with AI, give it your knowledge and talk to it in the browser, all free. When it&apos;s ready, press Go live: the Minti plan is {money(PLAN.monthly, data.currency)} a month and comes with its phone number and {PLAN.minutes} call minutes.</p>
        <button type="button" className="btn-secondary mt-4" onClick={() => openUpgrade({})}>
          <Sparkles size={14} /> See the plan
        </button>
      </div>
      <FreePlanUsage info={data} />
    </div>
  );
}

/** What's left of the free plan (Billing, Home). */
export function FreePlanUsage({ info }: { info: BillingInfo }) {
  if (!info.free) return null;
  const rows = [
    { label: "Agents", used: info.free.agents, of: FREE_PLAN.agents, unit: "" },
    { label: "Browser test calls", used: Math.ceil(info.free.testSecondsUsed / 60), of: FREE_PLAN.testMinutes, unit: " min" },
    { label: "AI builds", used: info.free.aiUsed, of: FREE_PLAN.aiUses, unit: "" },
  ];
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-2 text-sm">
            <span className="text-fg-2">{r.label}</span>
            <span className="font-mono text-xs text-fg-2">
              {Math.min(r.used, r.of)}
              {r.unit} / {r.of}
              {r.unit}
            </span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
            <div className={clsx("h-full rounded-full", r.used >= r.of ? "bg-amber-500" : "bg-accent")} style={{ width: `${Math.min(100, Math.round((r.used / r.of) * 100))}%` }} />
          </div>
        </li>
      ))}
      {/* The one meter whose name doesn't explain itself (review 2026-12-16: read as "agents built"). */}
      <li className="text-xs leading-relaxed text-fg-3">An AI build is each time Minti writes or changes an agent for you. A rehearsal uses {REHEARSAL_AI_USES}.</li>
    </ul>
  );
}

function statusOf(info: BillingInfo): { label: string; tone: Tone } {
  if (!info.required) return { label: info.exempt ? "Included" : "Not charged here", tone: "gray" };
  if (stageOf(info) === "free") return { label: "Free plan", tone: "gray" };
  if (info.status === "past_due") return { label: "Payment failed, retrying", tone: "amber" };
  if (info.status === "unpaid") return { label: "Payment failed", tone: "red" };
  if (info.active && info.cancelAtPeriodEnd) return { label: `Ends ${day(info.periodEnd)}`, tone: "amber" };
  if (info.active) return { label: "Active", tone: "green" };
  return { label: "Ended", tone: "amber" };
}

/** Settings → Plan and usage. */
export function BillingPanel() {
  const { data: info, error: loadError } = useBilling();
  const finishing = useCheckoutReturn();
  const { go, busy, error } = useGoToStripe();
  // A link to pay for something (core app-links.ts). Minutes are bought on top of the plan, so without one it's the plan.
  const [minutes, setMinutes] = useState<{ first: PackId | null } | null>(null);
  const loaded = Boolean(info);
  const needsPlan = Boolean(info && (onFreePlan(info) || info.status === "past_due"));
  useEffect(() => {
    if (!loaded) return;
    const asked = takeFromAddress(BILLING_PARAMS, billingWanted);
    if (asked && needsPlan) openUpgrade();
    else if (asked && asked !== "plan") setMinutes({ first: asked.minutes });
  }, [loaded, needsPlan]);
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
              {stageOf(info) === "free" ? `Free plan · upgrade for ${money(PLAN.monthly, info.currency)} a month` : `Minti · ${money(PLAN.monthly, info.currency)} a month`}
            </div>
          </div>
          <Badge tone={status.tone} dot>{status.label}</Badge>
        </div>
        {info.required && info.active && (
          <p className="mt-2 text-sm text-fg-3">{info.cancelAtPeriodEnd ? `Cancelled: it stops on ${day(info.periodEnd)}.` : `Renews on ${day(info.periodEnd)}.`}</p>
        )}
        {!info.required && <p className="mt-2 text-sm text-fg-3">{info.exempt ? "This workspace doesn't pay: it was set up before subscriptions started." : "Billing isn't switched on for this server."}</p>}
        {stageOf(info) === "free" && <p className="mt-2 text-sm text-fg-2">You&apos;re on the free plan: build and test in the browser. Upgrade when you&apos;re ready to go live; your phone number comes with it.</p>}
        {stageOf(info) === "ended" && <p className="mt-2 text-sm text-fg-2">Your plan has ended: agents aren&apos;t taking calls and campaigns are paused. Renew to go live again.</p>}
        {info.required && (
          <div className="mt-4 flex flex-wrap gap-2">
            {info.active || info.status === "unpaid" ? (
              info.canManage && (
                <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => void go("portal")}>
                  {busy === "portal" && <Loader2 size={14} className="animate-spin" />} Manage billing
                </button>
              )
            ) : (
              <button type="button" className="btn-primary" onClick={() => openUpgrade(stageOf(info) === "ended" ? { title: "Renew Minti" } : {})}>
                <Sparkles size={14} /> {stageOf(info) === "ended" ? "Renew" : "Upgrade"}
              </button>
            )}
          </div>
        )}
        {info.canManage && info.required && info.active && <p className="mt-2 text-xs text-fg-3">Change your card, see invoices or cancel, on Stripe.</p>}
        {error && <p className="mt-3 text-sm text-rose-700 dark:text-rose-400">{error}</p>}
      </section>

      {info.free && (
        <section className="rounded-xl border border-line bg-surface p-5">
          <div className="metric-label mb-3">Free plan</div>
          <FreePlanUsage info={info} />
          <p className="mt-3 text-sm text-fg-3">Browser test calls and AI building are free up to these. Phone calls, your own number and campaigns come with the plan.</p>
        </section>
      )}

      {!onFreePlan(info) && (
      <section className="rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="metric-label">Minutes this month</div>
          <div className="text-sm text-fg-3">Resets on {day(info.periodEnd)}</div>
        </div>
        <div className="mt-2 text-base font-medium">
          {used} of {included} used{info.required ? ` · ${left} left${info.topupSeconds ? " with extra minutes" : ""}` : ""}
        </div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={included} aria-valuenow={used} aria-label="Minutes used">
          <div className={clsx("h-full rounded-full", MINUTES_TONE[minutesState(info)].bar)} style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
        <p className="mt-3 text-sm text-fg-3">Phone-call talk time, from when they pick up. Trying an agent in the browser doesn&apos;t count. When the minutes are used up, phone calls and campaigns wait until it resets, unless you have extra minutes.</p>
        {info.required && info.active && <MinutePacks info={info} asked={minutes} />}
      </section>
      )}

      <section className="rounded-xl border border-line bg-surface p-5">
        <div className="metric-label">Phone numbers</div>
        <div className="mt-1 text-base font-medium">
          {onFreePlan(info) ? "Come with the Minti plan" : `${info.numbers.included} included${info.numbers.extra ? ` · ${info.numbers.extra} extra` : ""}`}
        </div>
        <p className="mt-1 text-sm text-fg-3">{onFreePlan(info) ? `The first number is included with the plan. Each extra one is ${money(PLAN.extraNumberMonthly, info.currency)} a month.` : info.required ? `Each extra number is ${money(PLAN.extraNumberMonthly, info.currency)} a month.` : "Numbers are at no charge for this workspace."}</p>
      </section>
    </div>
  );
}
