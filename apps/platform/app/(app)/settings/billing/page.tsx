"use client";

import { Suspense } from "react";
import { BillingPanel } from "@/components/billing";
import { PageHeader } from "@/components/ui";

export default function BillingPage() {
  return (
    <div className="max-w-2xl">
      <PageHeader title="Billing" subtitle="Your Minti subscription, minutes and numbers." />
      <Suspense fallback={<div className="skeleton h-56 w-full rounded-xl" />}>
        <BillingPanel />
      </Suspense>
    </div>
  );
}
