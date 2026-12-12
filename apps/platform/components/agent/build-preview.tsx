"use client";

// "Start from scratch" in the Create a new agent window (owner 2026-12-12, after two tries: instead of an intro
// before the builder; the whole card glassy with a glaze sweeping across all of it; everything that changes on the
// left, the step's name on top and its icon below, one step at a time; the right side still; no divider). Icons, not
// generated pictures: one consistent set, sharp at any size and in both themes, drawn with a gradient stroke on a
// frosted tile. The whole card is the button and it never blocks. With reduced motion it stays on the first step.
// Spans only, because it sits inside a button.

import clsx from "clsx";
import { BadgeCheck, Blocks, ChevronRight, FileText, MessagesSquare, PhoneCall, Users, type LucideIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

const TICK_MS = 2400;

/** Each step as the question it answers (owner 2026-12-12: "Approach", "Tools", "Review" alone are vague). */
const QUESTIONS: Record<string, string> = {
  calls: "Calls in or out?",
  job: "What does it do?",
  people: "Who's on the line?",
  approach: "How does it open?",
  tools: "What can it use?",
  review: "Ready to build?",
};

const ICONS: Record<string, LucideIcon> = { calls: PhoneCall, job: FileText, people: Users, approach: MessagesSquare, tools: Blocks, review: BadgeCheck };

export function ScratchCard({ steps, onPick }: { steps: { id: string; label: string }[]; onPick: () => void }) {
  const n = steps.length;
  const [at, setAt] = useState(0);
  const ink = `glass-ink-${useId().replace(/:/g, "")}`;
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => setAt((i) => (i + 1) % n), TICK_MS);
    return () => clearInterval(timer);
  }, [n]);
  const step = steps[at];
  const Icon = ICONS[step.id] ?? BadgeCheck;

  return (
    <button type="button" onClick={onPick} className="glass-card group flex w-full items-center gap-3 rounded-2xl p-3 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-accent/30 sm:gap-4">
      {/* Glass = colour seen through frost (owner 2026-12-12, "I'm not getting the glass feel"): blurred colour blobs
          drifting inside the card, a frosted layer over them, the glaze, then a bright edge. All behind the content. */}
      <span className="glass-blobs" aria-hidden>
        <span className="glass-blob glass-blob-1" />
        <span className="glass-blob glass-blob-2" />
        <span className="glass-blob glass-blob-3" />
      </span>
      <span className="glass-frost" aria-hidden />
      {/* The icons' gradient ink, used by every icon's stroke. */}
      <svg width="0" height="0" className="absolute" aria-hidden>
        <defs>
          <linearGradient id={ink} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="rgb(79 70 229)" />
            <stop offset="55%" stopColor="rgb(168 85 247)" />
            <stop offset="100%" stopColor="rgb(14 165 233)" />
          </linearGradient>
        </defs>
      </svg>

      {/* Left: what changes. The step's name on top, its icon on a frosted tile below. */}
      <span className="relative flex w-24 shrink-0 flex-col items-center sm:w-28" aria-hidden>
        <span key={`t-${step.id}`} className="wizard-fwd flex flex-col items-center text-center">
          <span className="max-w-full truncate text-[11px] font-semibold text-fg">{QUESTIONS[step.id] ?? step.label}</span>
        </span>
        <span className="relative mt-1.5 flex h-11 w-11 items-center justify-center">
          <span key={`i-${step.id}`} className="glass-tile tile-in relative flex h-11 w-11 items-center justify-center rounded-xl">
            <Icon size={20} strokeWidth={1.9} stroke={`url(#${ink})`} />
          </span>
        </span>
      </span>

      {/* Right: still. */}
      <span className="min-w-0 flex-1">
        <span className="block text-base font-semibold tracking-[-0.01em] text-fg">Start from scratch</span>
        <span className="mt-1 block text-sm leading-relaxed text-fg-2">Describe what it should do, or attach your call script. A few quick steps, then Minti builds your agent in about a minute.</span>
      </span>
      <ChevronRight size={18} className="shrink-0 text-fg-2 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-fg" aria-hidden />
    </button>
  );
}
