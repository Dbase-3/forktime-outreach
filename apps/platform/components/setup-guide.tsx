"use client";

// Home's "Get set up" (review 2026-12-16; redrawn the same day after the owner: "I like the idea, the UI is bad,
// take inspiration from the Forktime frontend"). The look is Forktime's onboarding rail
// (frontend/app/app/onboarding/personalize/onboarding-rail.tsx): small status dots (done, the one you're on,
// not yet), a finished step saying what's true about it, and only the step you're on explaining itself. From `sm`
// up it is one slim track across the page with the next step on a single line under it; on phones the same
// steps run down the side. No numbered circles, no progress bar, no tinted boxes. What's done is decided by
// setupSteps() in lib/setup-steps.ts; this file only draws it.
// Owner, same day: "it shouldn't be 100% width when the content can't justify it… it's blending into the
// background, it should pop; use the Start from scratch look". So from `sm` up it's as wide as its content (equal
// columns sized by the longest step, at most 2xl) and wears that card's wash and slow glaze (choice-card,
// glaze-sweep in globals.css) with an accent-tinted border. Phones keep the full width. Then: "it needs more
// breathing space, feels too congested": roomier padding and gaps, at least 36rem wide so the Next line wraps less;
// Centred was tried and dropped the same day: the rest of Home starts at the left edge, so the card does too.

import clsx from "clsx";
import { ArrowRight, Check, X } from "lucide-react";
import Link from "next/link";
import type { SetupStep } from "@/lib/setup-steps";

type State = "done" | "current" | "todo";

function Dot({ state }: { state: State }) {
  if (state === "done") {
    return (
      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-600 dark:bg-emerald-500">
        <Check size={10} strokeWidth={3.5} className="text-white dark:text-background" aria-hidden />
      </span>
    );
  }
  if (state === "current") {
    return (
      <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
        <span className="absolute h-4 w-4 animate-ping rounded-full bg-fg/20 [animation-duration:2s] motion-reduce:animate-none" />
        <span className="relative h-2 w-2 rounded-full bg-fg" />
      </span>
    );
  }
  return (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
      <span className="h-2 w-2 rounded-full border border-line-strong" />
    </span>
  );
}

const WORD: Record<State, string> = { done: "Done", current: "Next", todo: "Not yet" };

export function SetupGuide({ steps, next, onHide }: { steps: SetupStep[]; next: SetupStep | null; onHide: () => void }) {
  const doneCount = steps.filter((s) => s.done).length;
  const stateOf = (s: SetupStep): State => (s.done ? "done" : s.id === next?.id ? "current" : "todo");
  return (
    <section className="choice-card glaze-sweep w-full rounded-xl border border-accent/25 shadow-sm sm:w-fit sm:min-w-[36rem] sm:max-w-3xl" aria-label="Get set up">
      <div className="flex items-center gap-2 px-5 pt-4 sm:px-6 sm:pt-5">
        <h2 className="metric-label">Get set up</h2>
        <span className="font-mono text-2xs tabular-nums text-fg-3" aria-label={`${doneCount} of ${steps.length} done`}>
          {doneCount}/{steps.length}
        </span>
        <button type="button" className="btn-icon -mr-1.5 ml-auto h-7 w-7" onClick={onHide} aria-label="Hide these steps">
          <X size={14} />
        </button>
      </div>

      {/* From sm up: one track across. */}
      <ol className="hidden px-6 pb-6 pt-5 sm:grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((step, i) => {
          const state = stateOf(step);
          return (
            <li key={step.id} className="min-w-0" aria-current={state === "current" ? "step" : undefined}>
              <div className="flex items-center">
                <Dot state={state} />
                <span className="sr-only">{WORD[state]}: </span>
                {i < steps.length - 1 && <span className={clsx("mx-3 h-px flex-1", step.done ? "bg-fg/30" : "bg-line")} aria-hidden />}
              </div>
              <div className={clsx("mt-3 pr-6 text-sm font-medium leading-snug", state === "todo" ? "text-fg-3" : "text-fg")}>{step.title}</div>
              {step.summary && <div className="mt-1 truncate pr-6 text-xs text-emerald-700 dark:text-emerald-400">{step.summary}</div>}
            </li>
          );
        })}
      </ol>
      {next && (
        <div className="hidden items-center gap-6 border-t border-accent/15 px-6 py-4 sm:flex">
          <p className="min-w-0 flex-1 text-sm leading-relaxed text-fg-2">
            <span className="font-medium text-fg">Next: {next.title}.</span> {next.detail}
          </p>
          <Link href={next.href} className="btn-primary h-8 shrink-0 px-3">
            {next.action} <ArrowRight size={14} aria-hidden />
          </Link>
        </div>
      )}

      {/* Phones: the same steps down the side; only the one you're on opens. */}
      <ol className="px-5 pb-5 pt-4 sm:hidden">
        {steps.map((step, i) => {
          const state = stateOf(step);
          return (
            <li key={step.id} className="relative flex gap-3 pb-4 last:pb-0" aria-current={state === "current" ? "step" : undefined}>
              {i < steps.length - 1 && <span className={clsx("absolute bottom-0 left-[7.5px] top-5 w-px", step.done ? "bg-fg/30" : "bg-line")} aria-hidden />}
              <span className="mt-0.5">
                <Dot state={state} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="sr-only">{WORD[state]}: </span>
                  <span className={clsx("shrink-0 text-sm font-medium", state === "todo" ? "text-fg-3" : "text-fg")}>{step.title}</span>
                  {step.summary && <span className="min-w-0 truncate text-xs text-emerald-700 dark:text-emerald-400">{step.summary}</span>}
                </div>
                {state === "current" && (
                  <>
                    <p className="mt-1 text-sm leading-relaxed text-fg-3">{step.detail}</p>
                    <Link href={step.href} className="btn-primary mt-3 h-9 w-full">
                      {step.action} <ArrowRight size={14} aria-hidden />
                    </Link>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
