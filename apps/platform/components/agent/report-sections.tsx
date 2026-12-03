"use client";

// The sections of the build report (owner 2026-12-03, after the first production build: every part is something to
// act on, not a list to read). readiness.tsx lays them out: two columns on the build page, one column in the
// editor's Readiness panel. Practice calls are in report-practice.tsx, the blanks in build-fill-in.tsx.

import clsx from "clsx";
import { ArrowDown, ArrowRight, BookOpen, Check, ChevronDown, ChevronRight, CircleHelp, Megaphone, MinusCircle, Wrench } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { BuildReport } from "@outreach/core/agent-build";
import { allSteps } from "@outreach/core/flow-tree";
import type { Campaign, Flow, KnowledgeDoc } from "@outreach/core/types";
import { PROVIDER_LABEL, voiceById } from "@outreach/core/voices";
import { verdictOf, type GoLiveStep } from "@/lib/agent-build";
import { Skeleton } from "../skeleton";
import { Badge } from "../ui";
import { Heading, ScoreRing } from "./report-parts";

const TONE = { good: "green", nearly: "amber", needs: "red" } as const;
/** What to do about the verdict, in one line. */
const NEXT = {
  good: "Fill in your details below and it's ready for real callers.",
  nearly: "Look at the calls that went wrong, fix them with AI, then practise again.",
  needs: "Several calls went wrong. Fix them with AI and practise again before real callers reach it.",
} as const;

/** The practice score as a ring with its verdict: big on the build page (with the agent's name and buttons), small in the panel. */
export function ReportHero({ report, name, agentName = name, eyebrow, actions, compact }: { report: BuildReport; name?: string; /** The agent's name when it isn't shown as the heading (the panel). */ agentName?: string; eyebrow?: string; actions?: ReactNode; compact?: boolean }) {
  const practice = report.practice && report.practice.total > 0 ? report.practice : null;
  const verdict = practice ? verdictOf(practice.passed, practice.total) : null;
  // The summary often opens with the agent's name, which the heading above it already says.
  const summary = agentName && report.summary.toLowerCase().startsWith(`${agentName.toLowerCase()}:`) ? report.summary.slice(agentName.length + 1).trim() : report.summary;
  return (
    <header className={clsx("card flex flex-col gap-5", compact ? "p-4" : "p-5 sm:p-6 lg:flex-row lg:items-center")}>
      {/* Phones and the panel: the ring beside the name and verdict, the summary full width under them. Wider: the summary sits beside the ring too. */}
      <div className={clsx("grid min-w-0 flex-1 items-center gap-x-4 gap-y-3 sm:gap-x-5", practice && verdict ? "grid-cols-[auto_minmax(0,1fr)]" : "grid-cols-1")}>
        {practice && verdict && (
          <div className={clsx(!compact && summary && "sm:row-span-2")}>
            <ScoreRing share={practice.passed / practice.total} tone={verdict.level} size={compact ? 72 : 104} label={`${practice.passed} of ${practice.total} practice calls passed`}>
              <span className={clsx("font-semibold tabular-nums tracking-[-0.03em] text-fg", compact ? "text-lg" : "text-2xl")}>
                {practice.passed}<span className="text-fg-3">/{practice.total}</span>
              </span>
              {!compact && <span className="text-2xs font-medium uppercase tracking-[0.06em] text-fg-3">passed</span>}
            </ScoreRing>
          </div>
        )}
        <div className={clsx("min-w-0", !compact && summary && "sm:self-end")}>
          {eyebrow && <div className="eyebrow">{eyebrow}</div>}
          {name && <h1 className="mt-1 text-xl font-semibold tracking-[-0.02em] text-fg">{name}</h1>}
          {verdict ? (
            <div className={clsx("flex flex-wrap items-center gap-x-2.5 gap-y-1", (name || eyebrow) && "mt-2")}>
              <Badge tone={TONE[verdict.level]}>{verdict.label}</Badge>
              <span className="text-sm text-fg-2">{NEXT[verdict.level]}</span>
            </div>
          ) : (
            <p className={clsx("text-sm text-fg-2", (name || eyebrow) && "mt-2")}>No practice calls were run on this one. Run them from the agent&apos;s Readiness panel.</p>
          )}
        </div>
        {summary && <p className={clsx("max-w-[70ch] text-sm leading-relaxed text-fg-2", practice && verdict && (compact ? "col-span-2" : "col-span-2 sm:col-span-1 sm:col-start-2 sm:self-start"))}>{summary}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2 lg:flex-col lg:items-stretch">{actions}</div>}
    </header>
  );
}

/** "Steps to go live": a numbered checklist; each row jumps to its part of the report (the last opens the agent). */
export function GoLiveSteps({ steps, onStep }: { steps: GoLiveStep[]; onStep: (id: GoLiveStep["id"]) => void }) {
  const done = steps.filter((s) => s.done).length;
  return (
    <section className="card overflow-hidden" aria-label="Steps to go live">
      <div className="flex items-center justify-between gap-3 px-4 pb-2 pt-3.5 sm:px-5">
        <h2 className="text-base font-semibold tracking-[-0.01em] text-fg">Steps to go live</h2>
        <span className="font-mono text-xs tabular-nums text-fg-3">{done} of {steps.length} done</span>
      </div>
      <ol className="divide-y divide-line border-t border-line">
        {steps.map((step, i) => (
          <li key={step.id}>
            <button type="button" onClick={() => onStep(step.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-none sm:px-5">
              <span
                className={clsx(
                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border font-mono text-xs font-medium tabular-nums",
                  step.done ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "border-line-strong bg-surface text-fg-2",
                )}
                aria-hidden
              >
                {step.done ? <Check size={14} /> : i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className={clsx("block text-sm font-medium", step.done ? "text-fg-2" : "text-fg")}>{step.title}</span>
                <span className="block text-xs text-fg-3">{step.detail}</span>
              </span>
              <Badge tone={step.done ? "green" : "amber"}>{step.done ? "Done" : "To do"}</Badge>
              <ChevronRight size={15} className="shrink-0 text-fg-4" aria-hidden />
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

const CAMPAIGN_STATE = { draft: "Draft campaign · not started", running: "Campaign · calling now", paused: "Campaign · paused", done: "Campaign · finished" } as const;

/** The draft campaign the build made, the document's calling rules that are the owner's to keep, and the columns the list needs. */
export function CampaignSection({ report, campaign }: { report: BuildReport; campaign: Campaign | undefined }) {
  const columns = report.contactColumns ?? [];
  const rules = report.campaign?.rules ?? [];
  const has = Boolean(report.campaignId || report.campaign);
  if (!has && columns.length === 0) return null;
  const draft = !campaign || campaign.status === "draft";
  return (
    <section id="report-campaign" className="scroll-mt-20">
      <Heading title={has ? "The campaign and your list" : "Your contact list"} sub={has ? "The agent calls people through a campaign. One was made for you from the document." : undefined} />
      <div className="space-y-3">
        {has && (
          <div className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-start">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-2"><Megaphone size={16} aria-hidden /></span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-fg-3">{CAMPAIGN_STATE[campaign?.status ?? "draft"]}</div>
              {campaign?.name && <div className="text-sm font-medium text-fg">{campaign.name}</div>}
              <p className="mt-1 text-sm leading-relaxed text-fg-2">
                {report.campaign?.summary || "Calling hours, tries and voicemail from the document."}
              </p>
              {draft && <p className="mt-1 text-sm leading-relaxed text-fg-2">It calls nobody until you start it.</p>}
            </div>
            {report.campaignId && (
              <Link href={`/campaigns/${report.campaignId}`} className="btn-secondary shrink-0 self-start">
                Open campaign <ArrowRight size={14} aria-hidden />
              </Link>
            )}
          </div>
        )}

        {rules.length > 0 && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200">
            <div className="font-medium">Rules from your document that Lisna can&apos;t apply by itself</div>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {rules.map((rule, i) => (
                <li key={i}>{rule}</li>
              ))}
            </ul>
            <p className="mt-2.5 text-xs">Calls only go out in the campaign&apos;s days and hours. These extra rules are yours to keep.</p>
          </div>
        )}

        {columns.length > 0 && (
          <div>
            <h4 className="text-sm font-medium text-fg">Columns your contact list needs</h4>
            <p className="mt-0.5 text-xs text-fg-3">The agent uses each person&apos;s own details. Include these columns when you import your list; a contact without one gets a general wording.</p>
            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
              {columns.map((c) => (
                <li key={c.key} className="rounded-lg border border-line px-3 py-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <span className="text-sm font-medium text-fg">{c.label}</span>
                    <code className="font-mono text-xs text-fg-3">{`{${c.key}}`}</code>
                  </div>
                  {c.example && <div className="mt-0.5 text-xs text-fg-3">e.g. {c.example}</div>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * What the document asks for that a call can't do, and what the agent does in its place. Builds from before
 * `instead` and `campaign` existed carry only `notSupported`: that list is shown as it was.
 */
export function InsteadSection({ report }: { report: BuildReport }) {
  const instead = report.instead ?? [];
  if (report.instead === undefined && report.campaign === undefined) return <PlainList title="Not available in Lisna yet" items={report.notSupported} icon={<MinusCircle size={14} className="text-fg-3" />} sub="The document asks for these, but the agent can't do them yet. Handle them another way for now." />;
  if (instead.length === 0) return null;
  return (
    <section>
      <Heading title="What the agent does instead" sub="Your document asks for a few things a phone call can't do yet. Nothing was dropped: this is what the agent does in their place." />
      <ul className="card divide-y divide-line">
        {instead.map((row, i) => (
          <li key={i} className="grid gap-x-4 gap-y-2 p-3.5 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-start">
            <div>
              <div className="metric-label">Your document</div>
              <p className="mt-1 text-sm leading-relaxed text-fg-2">{row.asked}</p>
            </div>
            <ArrowRight size={15} className="mt-6 shrink-0 text-fg-4 max-sm:hidden" aria-hidden />
            <ArrowDown size={15} className="shrink-0 text-fg-4 sm:hidden" aria-hidden />
            <div>
              <div className="metric-label">The agent</div>
              <p className="mt-1 text-sm leading-relaxed text-fg">{row.does}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "Also made for this agent": the knowledge document, saying what it is and how to open it. */
export function MadeSection({ doc, onOpenDoc }: { doc: KnowledgeDoc | undefined; onOpenDoc: () => void }) {
  const inner = (
    <>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-2"><BookOpen size={16} aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium text-fg-3">Knowledge document</span>
        {doc?.name && <span className="line-clamp-2 block break-words text-sm font-medium text-fg">{doc.name}</span>}
        <span className="mt-1 block text-sm text-fg-2">The offer, objection answers and rules. The agent reads it on calls.</span>
      </span>
      <span className="btn-secondary pointer-events-none shrink-0 self-start">Open <ArrowRight size={14} aria-hidden /></span>
    </>
  );
  const cls = "card flex w-full flex-col gap-3 p-4 text-left transition-colors hover:border-line-strong hover:bg-subtle sm:flex-row sm:items-start";
  return (
    <section>
      <Heading title="Also made for this agent" />
      {doc ? <button type="button" className={cls} onClick={onOpenDoc}>{inner}</button> : <Link href="/knowledge" className={cls}>{inner}</Link>}
    </section>
  );
}

/** A folded list: "Open questions in your document (3)", "Fixed automatically (5)". */
export function FoldedList({ title, sub, items, icon, open }: { title: string; sub: string; items: string[]; icon: ReactNode; open?: boolean }) {
  if (!items.length) return null;
  return (
    <details className="group card" open={open}>
      <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-xl px-4 py-3 text-sm font-medium text-fg transition-colors hover:bg-subtle [&::-webkit-details-marker]:hidden">
        <span className="flex-1">{title} <span className="font-mono text-xs font-normal tabular-nums text-fg-3">({items.length})</span></span>
        <ChevronDown size={15} className="shrink-0 text-fg-3 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="border-t border-line px-4 py-3">
        <p className="mb-2 text-xs text-fg-3">{sub}</p>
        <ul className="space-y-1.5">
          {items.map((item, i) => (
            <li key={i} className="flex gap-2.5 text-sm text-fg-2">
              <span className="mt-[3px] shrink-0" aria-hidden>{icon}</span>
              <span className="min-w-0">{item}</span>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

export const OpenQuestions = ({ items }: { items: string[] }) => (
  <FoldedList
    title="Open questions in your document"
    sub="Your document leaves these undecided, so the agent stays general about them. Once you've decided one, tell Change with AI and it updates the agent."
    items={items}
    icon={<CircleHelp size={14} className="text-amber-700 dark:text-amber-400" />}
  />
);

export const FixedList = ({ items }: { items: string[] }) => (
  <FoldedList title="Fixed automatically" sub="Changed by Lisna after the checks and practice calls. Nothing for you to do." items={items} icon={<Wrench size={14} className="text-emerald-700 dark:text-emerald-400" />} />
);

function PlainList({ title, items, icon, sub }: { title: string; items: string[]; icon: ReactNode; sub: string }) {
  if (!items.length) return null;
  return (
    <section>
      <Heading title={title} sub={sub} />
      <ul className="space-y-1.5">
        {items.map((item, i) => (
          <li key={i} className="flex gap-2.5 text-sm text-fg-2">
            <span className="mt-[3px] shrink-0" aria-hidden>{icon}</span>
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const when = (iso: string) => {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? "" : new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(t);
};

/** "What was built", for the build page's right rail: read from the agent as it is now. */
export function BuiltRail({ flow, doc, campaign, report, fileName, builtAt, onOpenDoc }: {
  flow: Flow | undefined;
  doc: KnowledgeDoc | undefined;
  campaign: Campaign | undefined;
  report: BuildReport;
  fileName?: string | null;
  builtAt?: string;
  onOpenDoc: () => void;
}) {
  const voice = flow ? voiceById(flow.agent.voiceId) : null;
  const rows: [string, ReactNode][] = flow
    ? [
        ["Name on calls", flow.agent.name || "Not set"],
        ["Voice", voice ? `${voice.name} · ${PROVIDER_LABEL[voice.provider]}` : "Not set"],
        ["Language", flow.agent.language || "English"],
        ["Used for", flow.direction === "inbound" ? "Answering calls" : flow.direction === "outbound" ? "Making calls" : "Making and answering calls"],
        ["Workflow", `${allSteps(flow.steps).length} steps`],
      ]
    : [];
  if (report.knowledgeId) rows.push(["Knowledge", doc ? <button key="k" type="button" className="text-left font-medium text-fg underline-offset-4 hover:underline" onClick={onOpenDoc}>{doc.name}</button> : "A call guide"]);
  if (report.campaignId) rows.push(["Campaign", <Link key="c" href={`/campaigns/${report.campaignId}`} className="font-medium text-fg underline-offset-4 hover:underline">{campaign?.name ?? "Draft campaign"}</Link>]);
  rows.push(["Built from", fileName || "Pasted text"]);
  if (builtAt && when(builtAt)) rows.push(["Built", when(builtAt)]);
  return (
    <section className="card p-4" aria-label="What was built">
      <h2 className="eyebrow mb-3">What was built</h2>
      {!flow && (
        <div className="mb-3 space-y-3" aria-busy>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      )}
      <dl className="space-y-3">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-fg-3">{label}</dt>
            <dd className="mt-0.5 break-words text-sm text-fg">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
