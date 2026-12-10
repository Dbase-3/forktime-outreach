"use client";

import { Receipt } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { BillingPanel } from "@/components/billing";
import { SettingsTitle } from "@/components/settings/settings-ui";
import { me } from "@/lib/store";

export default function BillingPage() {
  return (
    <div>
      <SettingsTitle />
      <Suspense fallback={<div className="skeleton h-56 w-full rounded-xl" />}>
        <BillingPanel />
      </Suspense>
      {/* The Minti team's own page: what calls cost us (never shown to customers). */}
      {me()?.team && (
        <Link href="/team/costs" className="btn-ghost mt-4">
          <Receipt size={14} /> Call costs (team)
        </Link>
      )}
    </div>
  );
}
