"use client";

// Rehearsal (owner 2026-12-03, built 2026-12-05), the editor's tab beside Workflow and Preview. Optional, after the
// agent exists: realistic AI callers ring it as it is (before), Lisna improves what went wrong and plays them all
// again, a few rounds at most, until it's good to go (after). The owner sees where it stood before and after and what
// Lisna improved, with one Undo, never a list of failed calls or a Fix button per call ("that shows our weakness…
// they press the fix button, we get the prompt, we improve their instructions: unnecessary, it gives them doubts").
// Once per version: "Rehearse again" only after the agent changes. What Lisna can't fix by itself (a tool to connect)
// is asked for before it starts; blanks are filled with sample details until the owner fills them in.

import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowRight, Check, Loader2, Lock, PhoneCall, RotateCcw, Sparkles, Undo2, Wand2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { REHEARSAL_AI_USES, buildPercent, type AgentBuildOut } from "@outreach/core/agent-build";
import { FREE_PLAN, onFreePlan } from "@outreach/core/billing";
import { bookingWithoutCalendar } from "@outreach/core/calendar";
import { missingIntegrations } from "@outreach/core/connections";
import { allSteps } from "@outreach/core/flow-tree";
import type { Flow } from "@outreach/core/types";
import { rehearseAgent, undoRehearsal } from "@/lib/actions";
import { creationOf, rehearsalOf } from "@/lib/agent-build";
import { ApiError } from "@/lib/api";
import { useApp } from "@/lib/store";
import { agentBuildsKey } from "@/lib/use-agent-build";
import { useBilling } from "../billing";
import { Confirm } from "../confirm";
import { Badge } from "../ui";
import { ScoreRing } from "./report-parts";

/** How many callers a rehearsal plays (the server writes ten). */
const CALLERS = 10;

export function RehearsalPanel({ flow, builds, onUndone, onFacts, onBuilt }: {
  flow: Flow;
  builds: AgentBuildOut[] | undefined;
  /** The agent was put back as it was before a rehearsal: redraw it. */
  onUndone: () => void;
  /** Config, at its business facts. */
  onFacts: () => void;
  /** "What was built" (an agent Lisna built from a description or document). */
  onBuilt?: () => void;
}) {
  const app = useApp();
  const queries = useQueryClient();
  const { data: billing } = useBilling();
  const { last, running, current } = rehearsalOf(builds);
  const failed = builds?.[0]?.kind === "practice" && builds[0].status === "failed" ? builds[0] : null;
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const name = flow.name.trim() || "this agent";
  const listKey = agentBuildsKey(app.workspace.id, flow.id);

  const connected = app.integrations.filter((i) => i.connected).map((i) => i.id);
  const toConnect = [...new Set(missingIntegrations(flow, connected).map((m) => m.name))];
  // A Book step with nothing to book into: every rehearsal booking would fall through (owner's rehearsal 2026-12-05).
  if (!toConnect.length && bookingWithoutCalendar(flow, connected)) toConnect.push("a calendar (Cal.com or GoHighLevel)");
  const noSteps = allSteps(flow.steps).length === 0;
  const blanks = (flow.facts ?? []).filter((f) => !f.value.trim());
  const freeLeft = billing && onFreePlan(billing) && billing.free ? Math.max(0, FREE_PLAN.aiUses - billing.free.aiUsed) : null;

  const start = async () => {
    setStarting(true);
    setProblem(null);
    try {
      await rehearseAgent(flow.id);
      await queries.invalidateQueries({ queryKey: listKey }); // the editor's strip and lock follow this list
      void queries.invalidateQueries({ queryKey: ["billing"] });
    } catch (err) {
      if (err instanceof ApiError && err.code === "upgrade") return; // the upgrade sheet says why
      if (err instanceof ApiError && err.code === "rehearsed") void queries.invalidateQueries({ queryKey: listKey });
      setProblem(err instanceof Error ? err.message : "Couldn't start the rehearsal.");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 pb-10 pt-5 sm:px-6">
      <div className="mx-auto max-w-2xl space-y-5">
        {running ? (
          <Running build={running} name={name} />
        ) : last && current ? (
          <Result build={last} onUndone={onUndone} />
        ) : (
          <>
            {failed && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3.5 text-sm" role="alert">
                <span className="font-medium text-rose-700 dark:text-rose-400">The last rehearsal stopped. </span>
                <span className="text-fg-2">{failed.error || "Something went wrong. Start it again."}</span>
              </div>
            )}
            <section className="card overflow-hidden">
              <div className="ai-card border-b border-line p-5 sm:p-6">
                <div className="flex items-start gap-3.5">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-accent"><PhoneCall size={18} aria-hidden /></span>
                  <div className="min-w-0">
                    <h2 className="text-lg font-semibold tracking-[-0.02em] text-fg">{last ? `Rehearse ${name} again` : `Rehearse ${name} before real calls`}</h2>
                    <p className="mt-1 text-sm leading-relaxed text-fg-2">
                      Ten AI callers ring it: someone busy, a price question, someone who isn&apos;t interested. Lisna listens to every call, improves what went wrong and plays them all again, until it&apos;s good to go. About 3 to 5 minutes.
                    </p>
                  </div>
                </div>
                {last?.report?.rehearsal && (
                  <p className="mt-4 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg-2">
                    Last rehearsal: <span className="font-medium tabular-nums text-fg">{last.report.rehearsal.before}% → {last.report.rehearsal.after}%</span> of calls handled well. {last.report.rehearsal.undone ? "Its improvements were undone." : "You've changed the agent since."}
                  </p>
                )}
              </div>
              <div className="space-y-4 p-5 sm:p-6">
                <ul className="space-y-2.5 text-sm">
                  {noSteps && <Need ok={false} text="Give it a workflow first: describe it in Change with AI, or add steps." />}
                  {toConnect.length > 0 && (
                    <Need ok={false} text={`Connect ${toConnect.join(" and ")}: the agent ${/calendar/.test(toConnect.join()) ? "books times on calls" : "uses it on calls"}, so the rehearsal needs it too.`} action={<Link href="/integrations" className="font-medium text-fg underline-offset-4 hover:underline">Connect</Link>} />
                  )}
                  {blanks.length > 0 && (
                    <Need ok text={`${blanks.map((f) => f.label).slice(0, 3).join(", ")}${blanks.length > 3 ? ` and ${blanks.length - 3} more` : ""} ${blanks.length === 1 ? "is" : "are"} still blank: the callers hear sample details until you fill ${blanks.length === 1 ? "it" : "them"} in.`} action={<button type="button" className="font-medium text-fg underline-offset-4 hover:underline" onClick={onFacts}>Fill in</button>} />
                  )}
                  {!noSteps && toConnect.length === 0 && <Need ok text="Ready to rehearse. The agent is locked while it runs; you can still talk to it in Preview." />}
                </ul>
                {problem && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                  <span className="text-xs text-fg-3">{freeLeft === null ? "Once per version of the agent." : `Counts as ${REHEARSAL_AI_USES} of the ${freeLeft} free AI builds you have left.`}</span>
                  <button type="button" className="btn-primary" disabled={starting || noSteps || toConnect.length > 0 || !builds} onClick={() => void start()}>
                    {starting ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Sparkles size={15} aria-hidden />} {last ? "Rehearse again" : "Start rehearsal"}
                  </button>
                </div>
              </div>
            </section>
          </>
        )}
        {onBuilt && creationOf(builds) && (
          <button type="button" className="flex w-full items-center justify-between gap-3 rounded-xl border border-line px-4 py-3 text-left text-sm transition-colors hover:border-line-strong hover:bg-subtle" onClick={onBuilt}>
            <span>
              <span className="block font-medium text-fg">What was built</span>
              <span className="block text-fg-3">The details to fill in, its campaign and knowledge, and the steps to go live.</span>
            </span>
            <ArrowRight size={15} className="shrink-0 text-fg-3" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

function Need({ ok, text, action }: { ok: boolean; text: string; action?: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span className={clsx("mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full", ok ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : "bg-amber-500/15 text-amber-800 dark:text-amber-300")} aria-hidden>
        {ok ? <Check size={11} /> : <span className="text-[11px] font-bold">!</span>}
      </span>
      <span className="min-w-0 text-fg-2">
        {text} {action}
      </span>
    </li>
  );
}

/** A rehearsal running: how far along, and its callers, each ticked as their first call ends (never passed / failed). */
function Running({ build, name }: { build: AgentBuildOut; name: string }) {
  const percent = buildPercent(build);
  const improving = build.status === "fixing";
  const callers = build.callers ?? [];
  const played = new Set((build.report?.practice?.results ?? []).map((r) => r.title));
  const step = improving ? "Improving what the calls found, then playing them all again" : callers.length ? "Calling it with realistic callers" : "Writing the callers";
  return (
    <section className="card p-5 sm:p-6" aria-live="polite">
      <div className="flex items-center gap-4 border-b border-line pb-5">
        <ScoreRing share={percent / 100} size={76} label={`${percent}% done`}>
          <span className="text-lg font-semibold tabular-nums tracking-[-0.03em] text-fg">{percent}<span className="text-xs text-fg-3">%</span></span>
        </ScoreRing>
        <div className="min-w-0">
          <div className="eyebrow">Rehearsal</div>
          <h2 className="mt-0.5 text-lg font-semibold tracking-[-0.02em] text-fg">Rehearsing {name}</h2>
          <p className="mt-0.5 text-sm text-fg-2" role="status">
            {step}
            {build.progress && !/^writing/i.test(build.progress) ? <span className="text-fg-3"> · {build.progress}</span> : null}
          </p>
        </div>
      </div>
      <ul className="mt-4 grid gap-2 sm:grid-cols-2" aria-label="The callers">
        {(callers.length ? callers : Array.from({ length: CALLERS }, () => "")).map((title, i) => {
          const done = improving || (title && played.has(title));
          return (
            <li key={`${title}-${i}`} className={clsx("flex min-h-[44px] items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors", done ? "border-line bg-surface" : "border-dashed border-line")}>
              <span className={clsx("flex h-5 w-5 shrink-0 items-center justify-center rounded-full", done ? "bg-fg text-background" : "border border-line text-fg-4")} aria-hidden>
                {done ? <Check size={11} /> : title ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" /> : null}
              </span>
              {title ? <span className={clsx("min-w-0", done ? "text-fg" : "text-fg-2")}>{title}<span className="sr-only">{done ? " (called)" : " (waiting)"}</span></span> : <span className="h-3 w-2/3 animate-pulse rounded bg-muted" aria-hidden />}
            </li>
          );
        })}
      </ul>
      <p className="mt-4 flex items-center gap-2 border-t border-line pt-3 text-xs text-fg-3">
        <Lock size={12} className="shrink-0" aria-hidden /> The agent is locked until it finishes. You can still talk to it in Preview, or leave and come back.
      </p>
    </section>
  );
}

/** A finished rehearsal: before and after, what Lisna improved (with one Undo), and who called. */
function Result({ build, onUndone }: { build: AgentBuildOut; onUndone: () => void }) {
  const app = useApp();
  const queries = useQueryClient();
  const [undoing, setUndoing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const report = build.report!;
  const r = report.rehearsal!;
  const unchanged = r.rounds === 0 && r.before === r.after;
  const verdict = r.good
    ? { tone: "green" as const, label: "Good to go", line: unchanged ? "It handled the callers well. Nothing needed changing." : "It handles callers well now. Fill in any details it still needs, then put it live." }
    : r.rounds === 0
      ? { tone: "amber" as const, label: "Nearly there", line: "Lisna tried a few improvements, but none made the calls go better, so the agent is as you left it. Try a call in Preview, and tell Change with AI anything it should do differently: you can rehearse it again after." }
      : { tone: "amber" as const, label: "Nearly there", line: "Lisna improved what it could on its own. Try a call in Preview, and tell Change with AI anything it should do differently: you can rehearse it again after." };
  const undo = async () => {
    if (!build.agentId) return;
    setUndoing(true);
    setProblem(null);
    try {
      await undoRehearsal(build.id, build.agentId);
      await queries.invalidateQueries({ queryKey: agentBuildsKey(app.workspace.id, build.agentId) });
      onUndone();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't undo it.");
    } finally {
      setUndoing(false);
    }
  };
  return (
    <>
      <section className="card p-5 sm:p-6">
        <div className="eyebrow">Rehearsal</div>
        <div className="mt-4 flex items-center justify-center gap-4 sm:gap-8">
          <Score value={r.before} label="Before" tone="plain" />
          <ArrowRight size={20} className="shrink-0 text-fg-4" aria-hidden />
          <Score value={r.after} label={unchanged ? "Now" : "After"} tone={r.good ? "good" : "nearly"} />
        </div>
        <p className="mt-2 text-center text-xs text-fg-3">Share of calls it handled well</p>
        <div className="mt-5 flex flex-col items-center gap-2 border-t border-line pt-4 text-center">
          <Badge tone={verdict.tone}>{verdict.label}</Badge>
          <p className="max-w-md text-sm text-fg-2">{verdict.line}</p>
        </div>
      </section>

      {report.fixed.length > 0 && (
        <section className="card p-5">
          <div className="mb-3 flex items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-base font-semibold tracking-[-0.01em] text-fg"><Wand2 size={15} className="text-accent" aria-hidden /> What Lisna improved</h3>
              <p className="mt-0.5 text-sm text-fg-3">{r.undone ? "You undid these. The agent is as it was before the rehearsal." : "Kept because the calls went better with them."}</p>
            </div>
            {build.undoable && (
              <Confirm
                trigger={
                  <button type="button" className="btn-ghost h-8 shrink-0 px-2.5" disabled={undoing}>
                    {undoing ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Undo2 size={14} aria-hidden />} Undo
                  </button>
                }
                title="Undo the rehearsal's improvements?"
                body="The agent goes back to how it was before the rehearsal. Details you've filled in since stay."
                action="Undo them"
                onConfirm={() => void undo()}
              />
            )}
          </div>
          <ul className="space-y-1.5">
            {report.fixed.map((f, i) => (
              <li key={i} className={clsx("flex gap-2.5 text-sm", r.undone ? "text-fg-3 line-through" : "text-fg-2")}>
                <Check size={14} className="mt-[3px] shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
                <span className="min-w-0">{f}</span>
              </li>
            ))}
          </ul>
          {problem && <p className="mt-3 text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
        </section>
      )}

      {(build.callers?.length ?? 0) > 0 && (
        <section>
          <h3 className="eyebrow mb-2">Who called</h3>
          <div className="flex flex-wrap gap-1.5">
            {build.callers!.map((c, i) => (
              <span key={i} className="rounded-full border border-line bg-surface px-3 py-1 text-sm text-fg-2">{c}</span>
            ))}
          </div>
        </section>
      )}

      <p className="flex items-center gap-2 text-xs text-fg-3">
        <RotateCcw size={12} className="shrink-0" aria-hidden /> Rehearsed this version. Change the agent and you can rehearse it again.
      </p>
    </>
  );
}

function Score({ value, label, tone }: { value: number; label: string; tone: "plain" | "good" | "nearly" }) {
  return (
    <div className="flex flex-col items-center gap-1.5">
      <ScoreRing share={value / 100} tone={tone} size={92} label={`${label}: ${value}% of calls handled well`}>
        <span className="text-2xl font-semibold tabular-nums tracking-[-0.03em] text-fg">{value}<span className="text-sm text-fg-3">%</span></span>
      </ScoreRing>
      <span className="text-xs font-medium uppercase tracking-[0.06em] text-fg-3">{label}</span>
    </div>
  );
}
