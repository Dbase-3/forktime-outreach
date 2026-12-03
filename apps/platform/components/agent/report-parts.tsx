// Small pieces the build report's sections share (readiness.tsx puts the report together): the section heading and
// the ring that shows a share of a whole (practice calls passed; the build's progress while it runs).

import clsx from "clsx";
import type { ReactNode } from "react";

export function Heading({ title, aside, sub }: { title: string; aside?: ReactNode; sub?: string }) {
  return (
    <div className="mb-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold tracking-[-0.01em] text-fg">{title}</h3>
        {aside}
      </div>
      {sub && <p className="mt-0.5 text-sm text-fg-3">{sub}</p>}
    </div>
  );
}

const RING = { good: "stroke-emerald-500", nearly: "stroke-amber-500", needs: "stroke-rose-500", plain: "stroke-fg" } as const;
export type RingTone = keyof typeof RING;

/** A ring filled to `share` (0 to 1), with whatever says the number in the middle. The colour is decoration: the number and the words beside it carry the meaning. */
export function ScoreRing({ share, tone = "plain", size = 96, label, children }: { share: number; tone?: RingTone; size?: number; label: string; children: ReactNode }) {
  const r = 43;
  const around = 2 * Math.PI * r;
  const filled = Math.min(1, Math.max(0, share)) * around;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" aria-hidden>
        <circle cx="50" cy="50" r={r} fill="none" strokeWidth="8" className="stroke-muted" />
        {filled > 0 && <circle cx="50" cy="50" r={r} fill="none" strokeWidth="8" strokeLinecap="round" strokeDasharray={`${filled} ${around}`} className={clsx("transition-[stroke-dasharray] duration-500", RING[tone])} />}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center" aria-hidden>{children}</div>
    </div>
  );
}
