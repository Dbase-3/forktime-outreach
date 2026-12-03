"use client";

// The practice calls on the build report (owner 2026-12-03: "4 of 10 calls passed: what can the end user do with
// this?"). The calls that went wrong come first, each with what went wrong in plain words and "Fix with AI", which
// hands that problem to Change with AI (fixWithAiText in lib/agent-build.ts); the ones that went well are folded
// away. Every call opens to its caller, findings and transcript. A call run again after the fixes counts by its
// second run (finalCalls).

import clsx from "clsx";
import { CheckCircle2, ChevronDown, Info, Loader2, Play, Sparkles, XCircle } from "lucide-react";
import { useState } from "react";
import type { BuildReport, PracticeResult } from "@outreach/core/agent-build";
import { humanize } from "@outreach/core/format";
import { finalCalls, fixAllText, fixWithAiText, practiceRounds, sinceLastTime, verdictOf } from "@/lib/agent-build";
import { offerFix, useFixSent } from "@/lib/fix-with-ai";
import { Badge } from "../ui";
import { Heading } from "./report-parts";

const TONE = { good: "green", nearly: "amber", needs: "red" } as const;

export function PracticeSection({ practice, onFix, fixBlocked, changed, onPractise, onCheck, practising, buildId }: {
  practice: NonNullable<BuildReport["practice"]>;
  /** The build these calls belong to: "Fix sent" is remembered per build. */
  buildId?: string;
  /** The agent was changed after these calls were run (by hand or with Fix with AI): they show how it did before. */
  changed?: boolean;
  /** Runs the practice calls again (shown with the note above when no call went wrong). */
  onPractise?: () => void;
  /** "Check my fixes": plays only the calls that went wrong again (about a minute). */
  onCheck?: () => void;
  practising?: boolean;
  /** Hands a request to Change with AI. Without it (nowhere to send it) the buttons aren't shown. */
  onFix?: (text: string) => void;
  /** Why fixing can't be asked for right now (the agent is being built or practised). */
  fixBlocked?: string | null;
}) {
  const { failed, passed, firstRun } = finalCalls(practice.results);
  const fixedSince = practice.results.filter((r) => sinceLastTime(r) === "fixed").length;
  const sent = useFixSent(buildId);
  const toFix = failed.filter((r) => !sent.includes(r.id));
  /** Hands a fix to Change with AI and remembers which calls it is for. */
  const fix = onFix ? (calls: PracticeResult[], text: string) => { if (buildId) offerFix(buildId, calls.map((c) => c.id), text); onFix(text); } : undefined;
  const verdict = verdictOf(practice.passed, practice.total);
  // Good to go is the finish line: what went wrong for a caller or two is something to know, not a to-do list.
  const good = verdict?.level === "good";
  const again = failed.length > 0 && onCheck ? { run: onCheck, label: "Check my fixes" } : onPractise ? { run: onPractise, label: "Run practice calls again" } : null;
  return (
    <section id="report-practice" className="scroll-mt-20">
      <Heading
        title="Practice calls"
        sub={`${practice.sameCallers ? "The same callers as last time, so you can see what changed" : "Realistic callers played from your document, each call judged"}.${fixedSince ? ` ${fixedSince} that went wrong last time ${fixedSince === 1 ? "passes" : "pass"} now.` : ""}${practice.before !== undefined ? ` Before the automatic fixes, ${practice.before} of ${practice.total} passed.` : ""}`}
        aside={<Badge tone={verdict ? TONE[verdict.level] : "gray"}>{practice.passed} of {practice.total} passed</Badge>}
      />

      {/* Owner 2026-12-03: "I clicked fix 4 issues, now I see the button again": the calls below are from before the
          change, and nothing said so. */}
      {changed && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/30 bg-sky-500/5 px-3.5 py-3">
          <p className="min-w-0 flex-1 text-sm leading-relaxed text-fg">
            <span className="font-medium">You&apos;ve changed the agent since these calls.</span> They show how it did before your changes.{" "}
            {failed.length > 0 && onCheck ? `Check your fixes: it plays the ${failed.length === 1 ? "call" : `${failed.length} calls`} that went wrong again, in about a minute.` : "Run the practice calls again to see how it does now."}
          </p>
          {again && (
            <button type="button" className="btn-primary h-8 shrink-0" disabled={practising || Boolean(fixBlocked)} onClick={again.run}>
              {practising ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Play size={14} aria-hidden />} {again.label}
            </button>
          )}
        </div>
      )}

      {failed.length > 0 ? (
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium text-fg">{failed.length} {changed ? "went wrong before your changes" : good ? (failed.length === 1 ? "thing to know" : "things to know") : "to look at"}</h4>
            {fix && !good && toFix.length > 1 && (!changed || toFix.length < failed.length) && (
              <button type="button" className="btn-secondary h-8" disabled={Boolean(fixBlocked)} title={fixBlocked ?? "Puts every problem into Change with AI, ready to send"} onClick={() => fix(toFix, fixAllText(toFix))}>
                <Sparkles size={14} className="text-accent" aria-hidden /> {toFix.length < failed.length ? `Fix the other ${toFix.length} with AI` : `Fix all ${failed.length} with AI`}
              </button>
            )}
          </div>
          {good && !changed && (
            <p className="mb-2 text-sm leading-relaxed text-fg-2">
              This agent is good to go. {failed.length === 1 ? "This went wrong for one practice caller: fix it only if it matters to you." : "These went wrong for one practice caller each: fix them only if they matter to you."} More practice runs keep finding a new small thing each time; real calls are the next test.
            </p>
          )}
          <ul className="space-y-2">
            {failed.map((r) => (
              <FailedCall key={`${r.round}-${r.id}`} result={r} onFix={fix ? (text) => fix([r], text) : undefined} fixBlocked={fixBlocked} tagRound={mixedRounds(practice.results)} fixSent={sent.includes(r.id)} quiet={good} />
            ))}
          </ul>
        </div>
      ) : (
        <p className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 text-sm text-fg">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
          Every practice call went well. Open one below to read it.
        </p>
      )}

      {passed.length > 0 && (
        <Folded title={`${passed.length} ${passed.length === 1 ? "call" : "calls"} went well`} icon={<CheckCircle2 size={16} className="shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />}>
          <ul className="space-y-1.5">
            {passed.map((r) => (
              <PracticeCall key={`${r.round}-${r.id}`} result={r} tagRound={mixedRounds(practice.results)} />
            ))}
          </ul>
        </Folded>
      )}
      {firstRun.length > 0 && (
        <Folded title={`The first run, before the fixes (${firstRun.length})`}>
          <ul className="space-y-1.5">
            {firstRun.map((r) => (
              <PracticeCall key={`${r.round}-${r.id}`} result={r} tagRound={mixedRounds(practice.results)} />
            ))}
          </ul>
        </Folded>
      )}
    </section>
  );
}

function Folded({ title, icon, children }: { title: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <details className="group/fold mt-3">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-xl border border-line px-3.5 py-2.5 text-sm font-medium text-fg transition-colors hover:bg-subtle group-open/fold:rounded-b-none group-open/fold:border-b-0 [&::-webkit-details-marker]:hidden">
        {icon}
        <span className="flex-1">{title}</span>
        <ChevronDown size={15} className="shrink-0 text-fg-3 transition-transform group-open/fold:rotate-180" aria-hidden />
      </summary>
      <div className="rounded-b-xl border border-t-0 border-line p-2.5">{children}</div>
    </details>
  );
}

/** A call that went wrong: what happened, "Fix with AI", and the whole call behind "Read the call". */
function FailedCall({ result, onFix, fixBlocked, tagRound, fixSent, quiet }: { result: PracticeResult; onFix?: (text: string) => void; fixBlocked?: string | null; tagRound?: boolean; fixSent?: boolean; quiet?: boolean }) {
  const [open, setOpen] = useState(false);
  const more = result.problems.length - 1;
  return (
    <li className="rounded-xl border border-line bg-surface">
      <div className="p-3.5">
        <div className="flex items-start gap-2.5">
          <XCircle size={16} className="mt-0.5 shrink-0 text-rose-700 dark:text-rose-400" aria-label="Went wrong" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-fg">{result.title}</span>
              {tagRound && result.round === 2 && <Badge tone="blue">After fixes</Badge>}
              {sinceLastTime(result) === "broke" && <Badge tone="amber">Passed last time</Badge>}
            </div>
            <p className="mt-1 text-sm leading-relaxed text-fg-2">{result.problems[0] ?? "This call didn't go the way it should."}</p>
            {more > 0 && !open && (
              <button type="button" className="mt-1 text-xs font-medium text-fg-3 underline-offset-4 hover:text-fg hover:underline" onClick={() => setOpen(true)}>
                and {more} more
              </button>
            )}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 pl-[26px]">
          {onFix && fixSent && (
            <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-2.5 text-sm font-medium text-emerald-800 dark:text-emerald-300" title="The change was made to the agent. This call shows how it did before; run the practice calls again to check.">
              <CheckCircle2 size={14} aria-hidden /> Fix sent
            </span>
          )}
          {onFix && (
            <button type="button" className={fixSent || quiet ? "btn-ghost h-8 px-2.5" : "btn-secondary h-8"} disabled={Boolean(fixBlocked)} title={fixBlocked ?? "Puts this problem into Change with AI, ready to send"} onClick={() => onFix(fixWithAiText(result))}>
              {!fixSent && <Sparkles size={14} className="text-accent" aria-hidden />} {fixSent ? "Send it again" : "Fix with AI"}
            </button>
          )}
          <button type="button" className="btn-ghost h-8 px-2.5" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Hide the call" : "Read the call"} <ChevronDown size={14} className={clsx("transition-transform", open && "rotate-180")} aria-hidden />
          </button>
        </div>
      </div>
      {open && (
        <div className="border-t border-line px-3.5 py-3">
          <CallBody result={result} skipFirstProblem />
        </div>
      )}
    </li>
  );
}

/** Practice calls as a plain list, each opening to its transcript; grouped by round once some were run again (the
 * Details panel while a build runs). */
export function PracticeCalls({ results }: { results: PracticeResult[] }) {
  const rounds = practiceRounds(results);
  return (
    <div className="space-y-4">
      {rounds.map((group) => (
        <div key={group.round}>
          {rounds.length > 1 && <div className="metric-label mb-1.5">{group.title}</div>}
          <ul className="space-y-1.5">
            {group.results.map((r) => (
              <PracticeCall key={`${r.round}-${r.id}`} result={r} tagRound={mixedRounds(results)} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function PracticeCall({ result, tagRound }: { result: PracticeResult; tagRound?: boolean }) {
  return (
    <li>
      <details className="group rounded-xl border border-line bg-surface">
        <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-xl px-3 py-2.5 transition-colors hover:bg-subtle [&::-webkit-details-marker]:hidden">
          {result.passed ? <CheckCircle2 size={16} className="shrink-0 text-emerald-700 dark:text-emerald-400" aria-label="Passed" /> : <XCircle size={16} className="shrink-0 text-rose-700 dark:text-rose-400" aria-label="Didn't pass" />}
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-fg">{result.title}</span>
            {!result.passed && result.problems[0] && <span className="block truncate text-xs text-fg-3">{result.problems[0]}</span>}
          </span>
          {tagRound && result.round === 2 && <Badge tone="blue">After fixes</Badge>}
          {sinceLastTime(result) === "fixed" && <Badge tone="green">Fixed since last time</Badge>}
          {sinceLastTime(result) === "broke" && <Badge tone="amber">Passed last time</Badge>}
          <ChevronDown size={15} className="shrink-0 text-fg-4 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="border-t border-line px-3 py-3">
          <CallBody result={result} />
        </div>
      </details>
    </li>
  );
}

/** Inside a call: who the caller was, what went wrong, smaller things, how it was filed, and the transcript. */
function CallBody({ result, skipFirstProblem }: { result: PracticeResult; skipFirstProblem?: boolean }) {
  const problems = skipFirstProblem ? result.problems.slice(1) : result.problems;
  return (
    <div className="space-y-3">
      {problems.length > 0 && (
        <ul className="space-y-1">
          {problems.map((p, i) => (
            <li key={i} className="flex gap-2 text-sm text-rose-700 dark:text-rose-400">
              <XCircle size={14} className="mt-[3px] shrink-0" aria-hidden /> {p}
            </li>
          ))}
        </ul>
      )}
      {(result.notes?.length ?? 0) > 0 && (
        <ul className="space-y-1">
          {result.notes!.map((n, i) => (
            <li key={i} className="flex gap-2 text-sm text-fg-2">
              <Info size={14} className="mt-[3px] shrink-0 text-fg-3" aria-hidden /> {n}
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm text-fg-2"><span className="font-medium text-fg">Caller: </span>{result.caller}</p>
      {result.outcome && <p className="text-xs text-fg-3">Filed as <span className="font-medium text-fg-2">{humanize(result.outcome)}</span></p>}
      {result.transcript.length > 0 && (
        <ol className="space-y-2 rounded-lg bg-subtle/60 p-3" aria-label="Transcript">
          {result.transcript.map((line, i) =>
            line.who === "action" ? (
              <li key={i} className="pl-16"><span className="chip h-auto bg-muted py-0.5 text-xs text-fg-2">{line.text}</span></li>
            ) : (
              <li key={i} className="flex gap-3">
                <span className="metric-label w-[3.25rem] shrink-0 pt-[3px]">{line.who === "agent" ? "Agent" : "Caller"}</span>
                <span className={clsx("min-w-0 text-sm leading-relaxed", line.who === "agent" ? "text-fg" : "text-fg-2")}>{line.text}</span>
              </li>
            ),
          )}
        </ol>
      )}
    </div>
  );
}

/** Whether the list holds both first-run calls and calls run again after fixes (older builds re-ran only the failed
 * ones). When every call was run again, tagging each one "After fixes" says nothing. */
function mixedRounds(results: PracticeResult[]): boolean {
  return new Set(results.map((r) => r.round)).size > 1;
}
