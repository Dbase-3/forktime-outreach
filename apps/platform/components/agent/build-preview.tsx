"use client";

// "Start from scratch" in the Create a new agent window (owner 2026-12-12: instead of an intro before the builder, and
// not a row of every step: "a graphic on the left changing with the steps, glassy, a glaze going across at an angle;
// the description on the right and a changing line at the bottom; compact"). One step at a time: the picture on the
// left and the line at the bottom change together. The picture runs to the card's own rounded edge (no frame of its
// own). It never blocks: the whole card is the button. With reduced motion it stays on the first step. Spans only,
// because it sits inside a button.

import clsx from "clsx";
import { ArrowDown, CalendarCheck, Check, FilePlus2, MessageSquare, PhoneForwarded, PhoneIncoming, PhoneOutgoing, Sparkles } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

const TICK_MS = 2600;

/** What each step is about, in one line (same order as the builder's steps). */
const LINES: Record<string, string> = {
  calls: "Answers calls, makes them, or both, and for who.",
  job: "Say it in a sentence, or attach your call script.",
  people: "Staff first, then the owner: it switches when it knows.",
  approach: "How it opens, and honest ways past whoever answers.",
  tools: "Book into your calendar, put calls through, send texts.",
  review: "Check it over, and Minti builds it in about a minute.",
};

function Chip({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={clsx("glass-chip inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium", className)}>{children}</span>;
}

/** The picture for each step: a few glass pieces on the gradient. */
function Scene({ id }: { id: string }) {
  switch (id) {
    case "calls":
      return (
        <span className="flex flex-col items-start gap-1.5">
          <Chip className="glass-float"><PhoneIncoming size={12} /> Answers</Chip>
          <Chip className="glass-float [animation-delay:400ms]"><PhoneOutgoing size={12} /> Calls out</Chip>
        </span>
      );
    case "job":
      return (
        <span className="glass-chip glass-float flex w-28 flex-col gap-1.5 rounded-xl p-2.5">
          <Sparkles size={12} className="text-[rgb(79_70_229)]" />
          <span className="typing-bar h-1.5 rounded-full bg-[rgb(24_24_40/0.25)]" />
          <span className="typing-bar h-1.5 rounded-full bg-[rgb(24_24_40/0.25)] [animation-delay:300ms]" />
          <span className="typing-bar h-1.5 w-2/3 rounded-full bg-[rgb(24_24_40/0.25)] [animation-delay:600ms]" />
        </span>
      );
    case "people":
      return (
        <span className="flex flex-col items-center gap-1">
          <Chip className="glass-float">Staff</Chip>
          <ArrowDown size={12} className="text-white/90" />
          <Chip className="glass-float [animation-delay:400ms]">Owner</Chip>
        </span>
      );
    case "approach":
      return (
        <span className="glass-chip glass-float relative max-w-[8.5rem] rounded-xl rounded-bl-sm px-2.5 py-2 text-[11px] font-medium leading-snug">
          &ldquo;Hi, is that Sam? It&apos;s Ava from Luigi&apos;s.&rdquo;
        </span>
      );
    case "tools":
      return (
        <span className="flex items-center gap-1.5">
          {[CalendarCheck, PhoneForwarded, MessageSquare].map((Icon, i) => (
            <span key={i} className="glass-chip glass-float flex h-8 w-8 items-center justify-center rounded-full" style={{ animationDelay: `${i * 250}ms` }}>
              <Icon size={14} />
            </span>
          ))}
        </span>
      );
    default:
      return (
        <span className="flex flex-col items-center gap-1.5">
          <span className="glass-chip glass-float flex h-10 w-10 items-center justify-center rounded-full">
            <Check size={18} strokeWidth={3} className="text-[rgb(79_70_229)]" />
          </span>
          <Chip>Built in a minute</Chip>
        </span>
      );
  }
}

export function ScratchCard({ steps, onPick }: { steps: { id: string; label: string }[]; onPick: () => void }) {
  const n = steps.length;
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => setAt((i) => (i + 1) % n), TICK_MS);
    return () => clearInterval(timer);
  }, [n]);
  const step = steps[at];

  return (
    <button type="button" onClick={onPick} className="group flex w-full overflow-hidden rounded-xl border border-line bg-surface text-left transition-[border-color,box-shadow] hover:border-accent/50 hover:shadow-pop">
      {/* The picture: flush to the card's edge, glass on a gradient, a glaze sweeping across. */}
      <span className="glass-panel relative flex w-32 shrink-0 items-center justify-center self-stretch sm:w-44" aria-hidden>
        {steps.map((s, i) => (
          <span key={s.id} className={clsx("absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-500 ease-out motion-reduce:transition-none", i === at ? "scale-100 opacity-100" : "scale-95 opacity-0")}>
            <Scene id={s.id} />
          </span>
        ))}
      </span>
      <span className="flex min-w-0 flex-1 flex-col p-3.5">
        <span className="flex items-center gap-2 text-sm font-medium text-fg">
          <FilePlus2 size={15} className="text-fg-3" aria-hidden /> Start from scratch
        </span>
        <span className="mt-1 block text-xs leading-relaxed text-fg-3">Describe it, or attach your call script. A few quick steps, then Minti builds it.</span>
        {/* One step at a time: changes with the picture. */}
        <span className="mt-3 block border-t border-line pt-2.5" aria-live="off">
          <span key={step.id} className="wizard-fwd block">
            <span className="flex items-baseline gap-2 text-xs">
              <span className="tabular-nums text-fg-4">{at + 1}/{n}</span>
              <span className="font-medium text-fg">{step.label}</span>
            </span>
            <span className="mt-0.5 block truncate text-xs text-fg-3">{LINES[step.id] ?? ""}</span>
          </span>
        </span>
      </span>
    </button>
  );
}
