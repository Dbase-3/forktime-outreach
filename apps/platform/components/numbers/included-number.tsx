"use client";

// The phone number that comes with the plan (owner 2026-12-02: "why no number here, it's a new account").
// Nothing is bought for the customer: they pick country, type and area. So after Checkout a workspace with no
// number of its own lands on Numbers with "Pick your phone number" open (`useCheckoutReturn` in billing.tsx),
// and Home shows this card until one is picked (or asked of the team, for countries that need documents).

import { Phone } from "lucide-react";
import Link from "next/link";
import { useBilling } from "@/components/billing";
import { useApp } from "@/lib/store";
import { useWaitingRequests } from "./number-requests";

/** True while the plan's number is still to be picked, for someone who may pick it (owners and admins). */
export function useNeedsIncludedNumber(): boolean {
  const app = useApp();
  const { data } = useBilling();
  const waiting = useWaitingRequests();
  return Boolean(data?.required && data.active && data.canManage && waiting.data?.length === 0 && !app.numbers.some((n) => n.real));
}

/** Home: the one step left before agents can take real calls. */
export function IncludedNumberCard() {
  if (!useNeedsIncludedNumber()) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-line bg-surface px-4 py-3.5">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent" aria-hidden>
        <Phone size={17} />
      </span>
      <div className="min-w-[12rem] flex-1">
        <div className="text-sm font-medium">Pick your phone number</div>
        <div className="text-sm text-fg-3">One comes with your plan. Your agents use it to make and answer calls.</div>
      </div>
      <Link href="/numbers?included=1" className="btn-primary w-full justify-center sm:w-auto">Pick a number</Link>
    </div>
  );
}
