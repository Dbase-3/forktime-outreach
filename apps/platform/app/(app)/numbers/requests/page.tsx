"use client";

// The Lisna team's number requests (owner 2026-12-02): numbers that need documents, bought by hand in Telnyx.
import { TeamRequests } from "@/components/numbers/number-requests";
import { PageHeader } from "@/components/ui";

export default function NumberRequestsPage() {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Number requests" subtitle="Lisna team only. Customers' requests for numbers that need documents, from every workspace." />
      <TeamRequests />
    </div>
  );
}
