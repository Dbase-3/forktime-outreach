"use client";

import { Suspense } from "react";
import { BillingPanel } from "@/components/billing";
import { SettingsTitle } from "@/components/settings/settings-ui";

export default function BillingPage() {
  return (
    <div>
      <SettingsTitle />
      <Suspense fallback={<div className="skeleton h-56 w-full rounded-xl" />}>
        <BillingPanel />
      </Suspense>
    </div>
  );
}
