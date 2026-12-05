"use client";

// "What was built" (owner 2026-12-03, "what can the end user do with this?"; practice calls moved to Rehearsal
// 2026-12-05): an agent Lisna built from what the owner typed or uploaded, and what's left between it and real
// callers. A numbered "Steps to go live", then one section per step: the blanks still to fill in (a few at a time),
// the campaign with the rules that stay the owner's, what the agent does instead of what a call can't do, the
// knowledge document, and the open questions. The decisions are pure functions in lib/agent-build.ts (tested).

import { useState } from "react";
import type { BuildReport } from "@outreach/core/agent-build";
import { bookingWithoutCalendar } from "@outreach/core/calendar";
import { missingIntegrations } from "@outreach/core/connections";
import type { Flow } from "@outreach/core/types";
import { useRouter } from "next/navigation";
import { goLiveSteps, type GoLiveStep } from "@/lib/agent-build";
import { useApp } from "@/lib/store";
import { DocSheet } from "../knowledge/doc-sheet";
import { Sheet } from "../ui";
import { FillInSection } from "./build-fill-in";
import { BuiltRail, CampaignSection, FixedList, GoLiveSteps, InsteadSection, MadeSection, OpenQuestions, ReportHero } from "./report-sections";

export function BuiltSheet({ report, flow, open, onClose, onGoLive, locked, fileName, builtAt }: {
  report: BuildReport | null;
  flow: Flow;
  open: boolean;
  onClose: () => void;
  /** The checklist's last step. */
  onGoLive: () => void;
  /** The agent is being rehearsed: nothing but the blanks can be changed. */
  locked?: boolean;
  fileName: string | null;
  builtAt: string;
}) {
  const app = useApp();
  const router = useRouter();
  const [docOpen, setDocOpen] = useState(false);
  if (!report) return null;
  const doc = report.knowledgeId ? app.knowledge.find((d) => d.id === report.knowledgeId) : undefined;
  const campaign = report.campaignId ? app.campaigns.find((c) => c.id === report.campaignId) : undefined;
  const makesCalls = Boolean(report.campaignId || report.campaign); // the build makes a campaign for agents that make calls
  const connected = app.integrations.filter((i) => i.connected).map((i) => i.id);
  const notConnected = [...missingIntegrations(flow, connected).map((m) => m.name), ...(bookingWithoutCalendar(flow, connected) ? ["a calendar"] : [])];
  const steps = goLiveSteps({ report, facts: flow.facts, makesCalls, campaignStarted: Boolean(campaign && campaign.status !== "draft"), live: flow.status === "live", notConnected });
  const onStep = (id: GoLiveStep["id"]) => {
    if (id === "live") return onGoLive();
    if (id === "connect") return router.push("/integrations");
    document.getElementById(`report-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <Sheet open={open} onClose={onClose} title="What was built" size="lg">
      <div className="space-y-7">
        <ReportHero report={report} agentName={flow.name} />
        <GoLiveSteps steps={steps} onStep={onStep} />
        {report.fillIn.length > 0 && <FillInSection items={report.fillIn} flow={flow} locked={locked} />}
        <CampaignSection report={report} campaign={campaign} />
        <InsteadSection report={report} />
        {report.knowledgeId && <MadeSection doc={doc} onOpenDoc={() => setDocOpen(true)} />}
        <OpenQuestions items={report.toConfirm} />
        <FixedList items={report.fixed} />
        <BuiltRail flow={flow} doc={doc} campaign={campaign} report={report} fileName={fileName} builtAt={builtAt} onOpenDoc={() => setDocOpen(true)} />
      </div>
      <DocSheet docId={docOpen && doc ? doc.id : null} onClose={() => setDocOpen(false)} />
    </Sheet>
  );
}
