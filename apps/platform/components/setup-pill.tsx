"use client";

// "Finish setup" in the top bar, on every page (owner 2026-12-16: "I imagine it stuck to the top bar… on every
// screen, not only the home page"; after Forktime's getting-started pill, frontend/components/dashboard/
// getting-started-checklist.tsx). A small glassy pill: a progress ring, "Finish setup 2/5" and the next step; a click
// drops the checklist down. Black and white, never green (owner: "a tick with a black background and white
// foreground goes with the theme"). It lives inside the bar, not floating under it, so it never covers the
// headers of pages that start right under the bar (the agent editor's). Steps: lib/use-setup.ts.

import clsx from "clsx";
import { Check, ChevronRight, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { SetupStep } from "@/lib/setup-steps";
import { useSetup } from "@/lib/use-setup";
import { Popover } from "./popover";

export function SetupPill({ compact }: { /** Phones: ring and count only. */ compact?: boolean }) {
  const setup = useSetup();
  const [open, setOpen] = useState(false);
  if (!setup.showing) return null;
  const { steps, next, doneCount } = setup;
  const total = steps.length;

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align={compact ? "start" : "end"}
      className="w-[360px] max-w-[calc(100vw-1.5rem)] !rounded-2xl !border-line/80 !bg-surface/80 !p-0 backdrop-blur-2xl backdrop-saturate-150"
      trigger={
        <button
          type="button"
          aria-label={`Finish setup: ${doneCount} of ${total} done${next ? `. Next: ${next.title}` : ""}`}
          className="flex h-8 min-w-0 items-center gap-2 rounded-full border border-line bg-surface/80 pl-1.5 pr-3 text-sm shadow-sm backdrop-blur-xl transition-colors hover:border-line-strong data-[state=open]:border-line-strong"
        >
          <Ring done={doneCount} total={total} />
          {!compact && <span className="font-medium text-fg">Finish setup</span>}
          <span className="tabular-nums text-fg-3">
            {doneCount}/{total}
          </span>
          {!compact && next && (
            <>
              <span className="hidden text-fg-4 xl:inline" aria-hidden>·</span>
              <span className="hidden max-w-[12rem] truncate text-fg-3 xl:inline">{next.title}</span>
            </>
          )}
        </button>
      }
    >
      <div className="flex items-start gap-3 border-b border-line px-4 pb-3 pt-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-fg">Get Minti ready</div>
          <div className="mt-0.5 text-sm text-fg-3">
            {doneCount} of {total} done. Each step takes a minute or two.
          </div>
        </div>
        <button type="button" className="btn-icon -mr-1.5 -mt-1 h-7 w-7" onClick={() => setOpen(false)} aria-label="Close">
          <X size={14} />
        </button>
      </div>

      <ol className="p-1.5">
        {steps.map((step) => (
          <Row key={step.id} step={step} current={step.id === next?.id} onGo={() => setOpen(false)} />
        ))}
      </ol>

      <div className="border-t border-line px-4 py-2.5">
        <button type="button" className="text-sm text-fg-3 transition-colors hover:text-fg" onClick={setup.hide}>
          Hide this checklist
        </button>
      </div>
    </Popover>
  );
}

function Row({ step, current, onGo }: { step: SetupStep; current: boolean; onGo: () => void }) {
  return (
    <li>
      <Link
        href={step.href}
        onClick={onGo}
        aria-current={current ? "step" : undefined}
        className={clsx("flex items-start gap-3 rounded-xl px-2.5 py-2.5 transition-colors hover:bg-subtle", current && "bg-subtle")}
      >
        <Tick done={step.done} current={current} />
        <span className="min-w-0 flex-1">
          <span className={clsx("block text-sm font-medium", step.done ? "text-fg-3" : "text-fg")}>{step.title}</span>
          {step.done ? (
            step.summary && <span className="mt-0.5 block truncate text-sm text-fg-3">{step.summary}</span>
          ) : (
            <span className="mt-0.5 block text-sm leading-snug text-fg-3">{step.detail}</span>
          )}
        </span>
        {!step.done && <ChevronRight size={15} className="mt-0.5 shrink-0 text-fg-4" aria-hidden />}
      </Link>
    </li>
  );
}

/** Done: a black disc with a white tick (white with a black tick in dark). Next: a ring with a dot. Not yet: a ring. */
function Tick({ done, current }: { done: boolean; current: boolean }) {
  if (done) {
    return (
      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-fg" aria-label="Done">
        <Check size={12} strokeWidth={3} className="text-background" aria-hidden />
      </span>
    );
  }
  return (
    <span className={clsx("mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border", current ? "border-fg" : "border-line-strong")} aria-label={current ? "Next" : "Not yet"}>
      {current && <span className="h-2 w-2 rounded-full bg-fg" />}
    </span>
  );
}

/** How far along, as a ring in the text colour on the hairline colour. */
function Ring({ done, total }: { done: number; total: number }) {
  const r = 8;
  const c = 2 * Math.PI * r;
  const off = c - (total ? done / total : 0) * c;
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" className="shrink-0" aria-hidden>
      <circle cx="10" cy="10" r={r} fill="none" strokeWidth="2.5" className="stroke-line-strong" />
      <circle
        cx="10"
        cy="10"
        r={r}
        fill="none"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={off}
        transform="rotate(-90 10 10)"
        className="stroke-fg transition-[stroke-dashoffset] duration-300 motion-reduce:transition-none"
      />
    </svg>
  );
}
