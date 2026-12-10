"use client";

// What calls cost us (owner 2026-12-11), Minti team only (the API checks MINTI_TEAM_EMAILS).
import { CallCosts } from "@/components/team/call-costs";
import { PageHeader } from "@/components/ui";

export default function CallCostsPage() {
  return (
    <div className="max-w-5xl">
      <PageHeader title="Call costs" subtitle="Minti team only. What calls cost us at list prices, from every workspace. Customers never see this." />
      <CallCosts />
    </div>
  );
}
