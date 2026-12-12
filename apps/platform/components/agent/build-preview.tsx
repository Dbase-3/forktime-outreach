"use client";

// A small moving preview of the step-by-step builder on "Start from scratch" (owner 2026-12-12: new customers have
// no idea what's coming; an intro before the builder would hold them up, so the card shows the flow on its own and
// never blocks anything). The same dots, lines and colours as the builder's step bar, so the builder looks familiar
// when it opens. Loops; with reduced motion it shows every step done and stays still. Spans only: it sits inside the
// card's button.

import clsx from "clsx";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";

const TICK_MS = 850;
const HOLD_TICKS = 4; // how long "Built" stays before it starts again

export function BuildPreview({ steps }: { steps: { id: string; label: string }[] }) {
  const n = steps.length;
  const [at, setAt] = useState(0); // 0..n-1 = on that step, n = built (held for HOLD_TICKS)
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setAt(n);
    const timer = setInterval(() => setAt((i) => (i >= n + HOLD_TICKS - 1 ? 0 : i + 1)), TICK_MS);
    return () => clearInterval(timer);
  }, [n]);
  const built = at >= n;

  return (
    <span className="mt-3 block w-full rounded-lg bg-subtle/70 px-3 pb-2.5 pt-2" aria-hidden>
      <span className="block h-1 overflow-hidden rounded-full bg-line">
        <span className="progress-fill block h-full rounded-full" style={{ width: `${(Math.min(at + 1, n) / n) * 100}%` }} />
      </span>
      <span className="mt-2.5 flex items-start">
        {steps.map((s, i) => {
          const done = built || i < at;
          const now = !built && i === at;
          return (
            <span key={s.id} className="relative flex min-w-0 flex-1 flex-col items-center">
              {i > 0 && <span className={clsx("absolute left-[calc(-50%+12px)] right-[calc(50%+12px)] top-2 h-px transition-colors duration-500", i <= at || built ? "bg-accent" : "bg-line-strong")} />}
              <span className={clsx("flex h-4 w-4 items-center justify-center rounded-full text-[10px] transition-colors duration-300", now ? "step-now bg-accent text-background" : done ? "bg-accent/15 text-accent" : "border border-line-strong bg-surface text-fg-4")}>
                {done ? <Check key={`c${i}`} size={10} strokeWidth={3} className="step-done-pop" /> : i + 1}
              </span>
              <span className={clsx("mt-1 hidden max-w-full truncate text-[11px] transition-colors duration-300 sm:block", now ? "font-medium text-fg" : done ? "text-fg-2" : "text-fg-4")}>{s.label}</span>
            </span>
          );
        })}
      </span>
      <span className={clsx("mt-2 flex items-center justify-center gap-1.5 text-xs font-medium transition-opacity duration-300", built ? "text-fg opacity-100" : "opacity-0")}>
        <span className="step-done-pop flex h-4 w-4 items-center justify-center rounded-full bg-accent text-background" key={built ? "b" : "w"}>
          <Check size={10} strokeWidth={3} />
        </span>
        Minti builds it in about a minute
      </span>
    </span>
  );
}
