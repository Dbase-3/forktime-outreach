"use client";

// Minute packs and auto top-up on Plan and usage (owner 2026-12-11). Packs are in US dollars: Stripe's Checkout shows
// and charges them in the customer's own currency. Bought minutes never expire and are used once the plan's monthly
// minutes are gone. The rules are in @outreach/core/billing; the API does the buying (Checkout) and the charging.

import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Loader2, Plus } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AUTO_RECHARGE_BELOW_MINUTES, AUTO_RECHARGES_PER_DAY, CUSTOM_TOPUP_MAX, CUSTOM_TOPUP_MIN, MINUTE_PACKS, customTopup, minutesOf, packOf, packPerMinute, type BillingInfo, type PackId } from "@outreach/core/billing";
import { ApiError, ws } from "@/lib/api";
import { useApp } from "@/lib/store";
import { Sheet, Toggle } from "./ui";

const dollars = (n: number) => `US$${n}`;
/** A minute's price in dollars, "$0.143" (owner 2026-12-11: cents were confusing). */
const perMinute = (n: number) => `$${n.toFixed(3)}`;

/** Back from buying minutes (`?minutes=cs_…`): add them now rather than wait for Stripe's webhook. Says what was added. */
export function useMinutesReturn(): string | null {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const queries = useQueryClient();
  const app = useApp();
  const session = params.get("minutes");
  const done = useRef(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!session || done.current) return;
    done.current = true;
    const before = (queries.getQueryData<BillingInfo>(["billing", app.workspace.id])?.topupSeconds ?? 0) / 60;
    ws<BillingInfo>("/billing/after-checkout", { body: { sessionId: session } })
      .then((info) => {
        queries.setQueryData(["billing", app.workspace.id], info);
        const added = Math.round((info.topupSeconds ?? 0) / 60 - before);
        setNote(added > 0 ? `${added} minutes added.` : "Payment received. Your minutes will show here in a moment.");
      })
      .catch(() => setNote("Payment received. Your minutes will show here in a moment."))
      .finally(() => router.replace(pathname));
  }, [session, queries, app.workspace.id, router, pathname]);
  return note;
}

/** The bought minutes and auto top-up, under "Minutes this month". Owners and admins can buy and switch. */
export function MinutePacks({ info, asked }: { info: BillingInfo; /** A link asked to buy: this pack, or any. */ asked?: { first: PackId | null } | null }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (asked && info.canManage) setOpen(true);
  }, [asked, info.canManage]);
  const bought = minutesOf(info.topupSeconds ?? 0);
  const note = useMinutesReturn();
  return (
    <div className="mt-4 space-y-4 border-t border-line pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-medium">Extra minutes</div>
          <div className="text-sm text-fg-3">{bought ? `${bought} bought minutes left. They don't expire and are used once the month's minutes are gone.` : "Buy more when the month's minutes run out. They don't expire."}</div>
        </div>
        {info.canManage && (
          <button type="button" className="btn-secondary" onClick={() => setOpen(true)}>
            <Plus size={14} /> Buy minutes
          </button>
        )}
      </div>
      {note && <p className="text-sm text-emerald-800 dark:text-emerald-300">{note}</p>}
      <AutoTopUp info={info} />
      <BuyMinutesSheet key={asked?.first ?? "any"} first={asked?.first ?? "p50"} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

function BuyMinutesSheet({ first, open, onClose }: { first: PackId; open: boolean; onClose: () => void }) {
  const [pick, setPick] = useState<PackId | "custom">(first);
  const [amount, setAmount] = useState("");
  const custom = customTopup(Number(amount));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buy = async () => {
    setBusy(true);
    setError(null);
    try {
      const { url } = await ws<{ url: string }>("/billing/minutes", { body: { pack: pick === "custom" ? custom?.id : pick } });
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Stripe couldn't be reached. Try again.");
      setBusy(false);
    }
  };
  const chosen = pick === "custom" ? custom : packOf(pick);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Buy minutes"
      footer={
        <div className="flex w-full flex-col gap-2">
          {error && <p className="text-sm text-rose-700 dark:text-rose-400">{error}</p>}
          <button type="button" className="btn-primary w-full justify-center" disabled={busy || !chosen} onClick={() => void buy()}>
            {busy && <Loader2 size={14} className="animate-spin" />} {chosen ? `Pay ${dollars(chosen.price)} for ${chosen.minutes.toLocaleString()} minutes` : "Enter an amount"}
          </button>
        </div>
      }
    >
      <div className="space-y-2" role="radiogroup" aria-label="Pack">
        {MINUTE_PACKS.map((p, i) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={pick === p.id}
            onClick={() => setPick(p.id)}
            className={clsx("flex w-full items-center gap-3 rounded-xl border p-4 text-left transition-colors", pick === p.id ? "border-accent bg-subtle" : "border-line hover:bg-subtle")}
          >
            <span className={clsx("flex h-5 w-5 shrink-0 items-center justify-center rounded-full border", pick === p.id ? "border-accent bg-accent text-white" : "border-line")}>{pick === p.id && <Check size={12} />}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-base font-medium">{p.minutes} minutes</span>
              <span className="block text-sm text-fg-3">{perMinute(packPerMinute(p))} a minute{i > 0 ? ` · save ${Math.round((1 - packPerMinute(p) / packPerMinute(MINUTE_PACKS[0])) * 100)}%` : ""}</span>
            </span>
            <span className="text-base font-semibold tabular-nums">{dollars(p.price)}</span>
          </button>
        ))}
        <div className={clsx("flex w-full items-center gap-3 rounded-xl border p-4 transition-colors", pick === "custom" ? "border-accent bg-subtle" : "border-line")}>
          <button type="button" role="radio" aria-checked={pick === "custom"} aria-label="Another amount" onClick={() => setPick("custom")} className={clsx("flex h-5 w-5 shrink-0 items-center justify-center rounded-full border", pick === "custom" ? "border-accent bg-accent text-white" : "border-line")}>
            {pick === "custom" && <Check size={12} />}
          </button>
          <label className="min-w-0 flex-1" onClick={() => setPick("custom")}>
            <span className="block text-base font-medium">Another amount</span>
            <span className="block text-sm text-fg-3">
              {custom ? `${custom.minutes.toLocaleString()} minutes · ${perMinute(packPerMinute(custom))} a minute` : `Whole dollars, ${dollars(CUSTOM_TOPUP_MIN)} to ${dollars(CUSTOM_TOPUP_MAX)}`}
            </span>
          </label>
          <span className="flex items-center gap-1 text-base font-semibold">
            US$
            <input
              type="number"
              inputMode="numeric"
              min={CUSTOM_TOPUP_MIN}
              max={CUSTOM_TOPUP_MAX}
              step={1}
              value={amount}
              placeholder="35"
              aria-label="Amount in US dollars"
              onFocus={() => setPick("custom")}
              onChange={(e) => {
                setPick("custom");
                setAmount(e.target.value.replace(/[^0-9]/g, "").slice(0, 4));
              }}
              className="field w-24 text-right tabular-nums"
            />
          </span>
        </div>
      </div>
      <p className="mt-4 text-sm text-fg-3">Have a promotion code? Add it on the payment page.</p>
      <p className="mt-2 text-sm text-fg-3">Prices are in US dollars. Stripe shows and charges it in your own currency at today&apos;s rate. Minutes don&apos;t expire and are used once your plan&apos;s monthly minutes are gone.</p>
    </Sheet>
  );
}

/** Auto top-up: buy the chosen pack with the saved card when fewer than 25 minutes are left. */
function AutoTopUp({ info }: { info: BillingInfo }) {
  const queries = useQueryClient();
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = Boolean(info.autoRecharge);
  const set = async (pack: PackId | null) => {
    setBusy(true);
    setError(null);
    try {
      const next = await ws<BillingInfo>("/billing/auto-recharge", { method: "PUT", body: { pack } });
      queries.setQueryData(["billing", app.workspace.id], next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium">Auto top-up</div>
          <div className="text-sm text-fg-3">
            When fewer than {AUTO_RECHARGE_BELOW_MINUTES} minutes are left, buy a pack with your saved card so calls never stop. At most {AUTO_RECHARGES_PER_DAY} a day.
          </div>
        </div>
        {info.canManage ? (
          <span className="flex shrink-0 items-center gap-2">
            {busy && <Loader2 size={14} className="animate-spin text-fg-3" />}
            <Toggle checked={on} label="Auto top-up" onChange={(next) => void set(next ? (info.autoRecharge ?? "p20") : null)} />
          </span>
        ) : (
          <span className="shrink-0 text-sm text-fg-2">{on ? "On" : "Off"}</span>
        )}
      </div>
      {on && info.canManage && (
        <label className="mt-3 flex flex-wrap items-center gap-2 text-sm text-fg-2">
          Buy
          <select className="field w-auto" value={info.autoRecharge ?? "p20"} disabled={busy} onChange={(e) => void set(e.target.value as PackId)}>
            {MINUTE_PACKS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.minutes} minutes for {dollars(p.price)}
              </option>
            ))}
          </select>
        </label>
      )}
      {info.autoRechargeFailed && !on && <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">Auto top-up was turned off: {info.autoRechargeFailed.message} Update your card in Manage billing, then turn it on again.</p>}
      {error && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400">{error}</p>}
    </div>
  );
}
