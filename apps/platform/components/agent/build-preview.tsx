"use client";

// "Start from scratch" in the Create a new agent window (owner 2026-12-12, after several tries: the changing steps on
// the left "looked cheap"). One still icon for "scratch" (a blank page with a plus), compact, and dressed like an
// unpicked card in the builder's step 1 ("Makes calls"): the same soft wash, the same plain border and hover (a
// slightly stronger border and wash), plus the slow glaze. The whole card is the button.

import { ChevronRight, FilePlus2 } from "lucide-react";

export function ScratchCard({ onPick }: { onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      className="choice-card glaze-sweep group flex w-full items-center gap-3 rounded-xl border border-line px-3 py-2.5 text-left outline-none transition-[border-color,background-color] hover:border-line-strong focus-visible:ring-[3px] focus-visible:ring-accent/25"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-surface text-accent" aria-hidden>
        <FilePlus2 size={17} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-fg">Start from scratch</span>
        <span className="block text-sm text-fg-3">Answer a few quick questions, or paste your call script. Minti builds it in about a minute.</span>
      </span>
      <ChevronRight size={17} className="shrink-0 text-fg-3 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-fg" aria-hidden />
    </button>
  );
}
