"use client";

// Small shared pieces every page uses. Colours are theme tokens (globals.css),
// so everything here works in light and dark.

import clsx from "clsx";
import { ChevronDown, X } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { useId, useRef, useState, type ReactNode } from "react";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-fg">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-fg-3">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-line-strong px-6 py-14 text-center">
      <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-surface text-fg-3">{icon}</div>
      <h3 className="text-base font-medium">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-fg-3">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

const TONES = {
  gray: "bg-muted text-fg-2",
  green: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  amber: "bg-amber-500/10 text-amber-800 dark:text-amber-400",
  red: "bg-rose-500/10 text-rose-700 dark:text-rose-400",
  brand: "bg-accent/10 text-accent",
  blue: "bg-sky-500/10 text-sky-700 dark:text-sky-400",
} as const;

export type Tone = keyof typeof TONES;

export function Badge({ tone = "gray", children, dot }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={clsx("chip", TONES[tone])}>
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

/** The one small button a Notice may carry. */
export const NOTICE_BUTTON = "btn-secondary h-7 px-2.5 text-xs";

const NOTICE_DOT = { warn: "bg-amber-500", danger: "bg-rose-500", ok: "bg-emerald-500", info: "bg-fg-4" } as const;

/**
 * One quiet line that says why something is held, or what just went wrong (owner 2026-12-16: the tinted amber
 * boxes "look so bad… aren't there compact clean modern ways"). The page's own surface and hairline border, a small
 * coloured dot for the tone, the words, and at most one small button: the same build as the agent editor's strip.
 * Colour is only ever the dot. Use this instead of a tinted box. Its button is `NOTICE_BUTTON`.
 */
export function Notice({ tone = "warn", title, children, action, role = "status", bar, className }: { tone?: keyof typeof NOTICE_DOT; title?: ReactNode; children?: ReactNode; action?: ReactNode; role?: "status" | "alert"; /** Edge to edge under a header (the editor's strip), not a box in the page. */ bar?: boolean; className?: string }) {
  return (
    <div role={role} className={clsx("flex flex-wrap items-center gap-x-3 gap-y-2 text-sm", bar ? "shrink-0 border-b border-line bg-subtle px-4 py-2" : "rounded-lg border border-line bg-surface px-3 py-2", className)}>
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-2.5">
        <span className={clsx("mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full", NOTICE_DOT[tone])} aria-hidden />
        <div className="min-w-0 flex-1 leading-relaxed text-fg-2">
          {title && <span className="font-medium text-fg">{title} </span>}
          {children}
        </div>
      </div>
      {action && <div className="flex shrink-0 items-center gap-2 pl-4 sm:pl-0">{action}</div>}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        // The switch stays small; the tap area around it is about 44 px (the ::after).
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors after:absolute after:-inset-x-1 after:-inset-y-3 after:content-[''] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-fg" : "bg-line-strong",
      )}
    >
      <span className={clsx("inline-block h-4 w-4 rounded-full bg-background transition-transform", checked ? "translate-x-[18px]" : "translate-x-0.5")} />
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (next: T) => void }) {
  return (
    <div className="inline-flex w-full rounded-lg bg-muted p-0.5 sm:w-auto">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={clsx(
            "h-7 flex-1 rounded-md px-3 text-sm font-medium outline-none transition focus-visible:ring-[3px] focus-visible:ring-accent/30 sm:flex-none",
            value === option.value ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.06),0_0_0_1px_rgb(var(--line))]" : "text-fg-3 hover:text-fg",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The app's one panel component (Radix Dialog underneath: focus stays inside,
 * Esc and a tap outside close it, focus returns to what opened it).
 * Phones: a bottom sheet with dimmed space above it to tap away.
 * Larger screens: a true side drawer, full height and flush to the right edge.
 */
export function Sheet({ open, onClose, title, children, footer, wide, size, subheader, titleExtra }: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  size?: "md" | "lg" | "xl"; // 440 / 560 / 680 px from sm up; `wide` = "lg"
  /** Fixed between the title and the scrolling body: stays put while the body scrolls and survives tab switches (a recording keeps playing). */
  subheader?: ReactNode;
  titleExtra?: ReactNode; // beside the title, e.g. a status badge
}) {
  const focus = useFocusReturn(open);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30 data-[state=closed]:animate-overlay-out data-[state=open]:animate-overlay-in dark:bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={focus.onOpen}
          onCloseAutoFocus={focus.onClose}
          className={clsx(
            "fixed z-50 flex flex-col bg-surface outline-none motion-reduce:!animate-none",
            // phone: bottom sheet
            "inset-x-0 bottom-0 max-h-[90dvh] rounded-t-2xl border-t border-line shadow-lift data-[state=closed]:animate-sheet-down data-[state=open]:animate-sheet-up",
            // tablet / desktop: side drawer
            "sm:inset-x-auto sm:inset-y-0 sm:right-0 sm:h-dvh sm:max-h-none sm:w-full sm:rounded-none sm:border-l sm:border-t-0 sm:shadow-drawer sm:data-[state=closed]:animate-drawer-out sm:data-[state=open]:animate-drawer-in",
            { md: "sm:max-w-[440px]", lg: "sm:max-w-[560px]", xl: "sm:max-w-[680px]" }[size ?? (wide ? "lg" : "md")],
          )}
        >
          <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line-strong sm:hidden" />
          <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line px-4 sm:h-14 sm:px-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <Dialog.Title className="truncate text-base font-semibold tracking-[-0.01em]">{title}</Dialog.Title>
              {titleExtra}
            </div>
            <Dialog.Close className="btn-icon -mr-1.5" aria-label="Close">
              <X size={16} />
            </Dialog.Close>
          </div>
          {subheader && <div className="shrink-0 border-b border-line bg-subtle/60 px-4 pt-4 sm:px-6">{subheader}</div>}
          <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">{children}</div>
          {footer && <div className="shrink-0 border-t border-line bg-surface px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-4">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Focus for panels opened from code (no Radix Trigger): on open, a field that
 * asked for autoFocus keeps it, otherwise the panel itself takes focus (no
 * ring jumping onto ✕); on close, focus goes back to what had it before.
 */
export function useFocusReturn(open: boolean) {
  const before = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") before.current = document.activeElement as HTMLElement | null;
  wasOpen.current = open;
  return {
    onOpen: (event: Event) => {
      event.preventDefault();
      const panel = event.currentTarget as HTMLElement;
      if (!panel.contains(document.activeElement)) panel.focus();
    },
    onClose: (event: Event) => {
      event.preventDefault();
      before.current?.focus?.();
    },
  };
}

/** The last non-null value, so a closing drawer keeps showing its content while it slides away. */
export function useLastPresent<T>(value: T | null | undefined): T | null {
  const last = useRef<T | null>(null);
  if (value != null) last.current = value;
  return last.current;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint block">{hint}</span>}
    </label>
  );
}

/** Numbers in one bordered strip with hairline dividers. */
export function StatStrip({ items }: { items: { label: string; value: ReactNode; sub?: ReactNode }[] }) {
  return (
    <div className="card grid grid-cols-2 overflow-hidden lg:grid-cols-4">
      {items.map((item, i) => (
        <div key={item.label} className={clsx("p-4 sm:p-5", i % 2 === 1 && "border-l border-line", i >= 2 && "border-t border-line lg:border-t-0", i === 2 && "lg:border-l")}>
          <div className="text-xs text-fg-3">{item.label}</div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums tracking-[-0.03em]">{item.value}</div>
          {item.sub && <div className="mt-0.5 text-xs text-fg-4">{item.sub}</div>}
        </div>
      ))}
    </div>
  );
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  const initials = name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <span className={clsx("inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-muted text-2xs font-medium text-fg-2", className)}>
      {initials}
    </span>
  );
}

/**
 * A centred dialog for short, focused choices (naming a new agent, getting a
 * number). Bottom-aligned on phones so thumbs reach the buttons. Use Sheet for
 * anything longer or for editing.
 */
export function Modal({ open, onClose, title, description, children, footer, wide, wider, guard }: { open: boolean; onClose: () => void; title: string; description?: string; children: ReactNode; footer?: ReactNode; wide?: boolean; /** Wide, and wider again on big screens (the New agent picker: three templates a row). */ wider?: boolean; /** A click outside doesn't close it (work in progress inside); ✕ and Esc still ask `onClose`. */ guard?: boolean }) {
  const focus = useFocusReturn(open);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30 data-[state=closed]:animate-overlay-out data-[state=open]:animate-overlay-in dark:bg-black/60" />
        {/* Centred by a see-through layer, not by `inset-0 m-auto h-fit` on the panel: Safari 18 and older sized that
            panel from its parts' flex-basis (0 for the scrolling middle) and drew a 78 px strip (CEO, 2026-12-19).
            Clicks pass through the layer to the overlay, so a click outside still closes it. */}
        <div className="pointer-events-none fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
        <Dialog.Content
          onCloseAutoFocus={focus.onClose}
          onInteractOutside={guard ? (event) => event.preventDefault() : undefined}
          className={clsx(
            "pointer-events-auto flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-line bg-surface shadow-lift outline-none transition-[max-width] duration-200 ease-out data-[state=open]:animate-sheet-up sm:rounded-xl sm:data-[state=open]:animate-pop-in motion-reduce:!animate-none motion-reduce:transition-none",
            // wide: room for cards side by side with their controls (the line picker, 2026-12-05)
            wider ? "sm:max-h-[86vh] sm:max-w-2xl lg:max-w-4xl" : wide ? "sm:max-h-[86vh] sm:max-w-2xl" : "sm:max-h-[80vh] sm:max-w-lg",
          )}
        >
          <div className="flex items-start gap-3 px-5 pb-3 pt-5">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-base font-semibold tracking-[-0.01em]">{title}</Dialog.Title>
              {description ? <Dialog.Description className="mt-1 text-sm text-fg-3">{description}</Dialog.Description> : <Dialog.Description className="sr-only">{title}</Dialog.Description>}
            </div>
            <Dialog.Close className="btn-icon -mr-2 -mt-1 h-8 w-8" aria-label="Close"><X size={16} /></Dialog.Close>
          </div>
          {/* flex-auto, not flex-1: it starts at its content's height and shrinks to scroll, in every engine */}
          <div className="scroll-thin min-h-0 flex-auto overflow-y-auto px-5 pb-4">{children}</div>
          {footer && <div className="border-t border-line px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:pb-4">{footer}</div>}
        </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * A part of a page that most people never need, folded away under one row (review 2026-12-16: campaign and agent
 * settings shown all at once). `summary` says what's inside or what's set, so nothing is hidden that matters.
 * Open by default when it already holds something (`defaultOpen`).
 */
/**
 * One group of settings as a card that folds away (owner 2026-12-16, the agent editor's tabs: "group them… collapse
 * them into an accordion"). Closed, it says in one line what's set; something to fix shows
 * as an amber dot and its words, open or closed (colour is only ever the dot, as on `Notice`). Controlled, so a
 * link elsewhere can open it; `id` is the scroll target.
 */
export function FoldCard({ id, icon, title, summary, problem, open, onToggle, children }: { id?: string; icon?: ReactNode; title: string; summary?: ReactNode; problem?: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const bodyId = useId();
  const line = problem ?? (open ? null : summary);
  return (
    <section id={id} className="scroll-mt-4 rounded-xl border border-card-line bg-card shadow-card">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
          className={clsx("flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-card-head focus-visible:ring-[3px] focus-visible:ring-accent/30", open ? "rounded-t-xl bg-card-head" : "rounded-xl")}
        >
          {icon && <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-2" aria-hidden>{icon}</span>}
          <span className="min-w-0 flex-1">
            <span className="block text-base font-semibold text-fg">{title}</span>
            {line && (
              <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-sm text-fg-3">
                {problem && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden />}
                <span className={clsx("truncate", problem && "text-fg-2")}>{line}</span>
              </span>
            )}
          </span>
          <ChevronDown size={16} className={clsx("shrink-0 text-fg-3 transition-transform motion-reduce:transition-none", !open && "-rotate-90")} aria-hidden />
        </button>
      </h3>
      <div id={bodyId} hidden={!open} className="border-t border-card-line p-4">
        {children}
      </div>
    </section>
  );
}

// What was open, per `remember` key, for as long as the page is open: switching tabs and back keeps it.
const foldsSeen = new Map<string, Set<string>>();

/**
 * Which of a tab's FoldCards are open: `start` (those with a problem) the first time, then whatever the
 * person opened, kept under `remember` (e.g. "setup:<agent id>") while the page is open.
 */
export function useFolds<K extends string>(start: K[], remember?: string): { isOpen: (k: K) => boolean; toggle: (k: K) => void; open: (k: K) => void } {
  const [open, setOpenState] = useState<Set<K>>(() => new Set(((remember && foldsSeen.get(remember)) as Set<K> | undefined) ?? start));
  const setOpen = (fn: (s: Set<K>) => Set<K>) =>
    setOpenState((s) => {
      const next = fn(s);
      if (remember) foldsSeen.set(remember, next);
      return next;
    });
  return {
    isOpen: (k) => open.has(k),
    toggle: (k) =>
      setOpen((s) => {
        const next = new Set(s);
        if (next.has(k)) next.delete(k);
        else next.add(k);
        return next;
      }),
    open: (k) => setOpen((s) => (s.has(k) ? s : new Set(s).add(k))),
  };
}

export function Disclosure({ title, summary, defaultOpen = false, children, className }: { title: string; summary?: ReactNode; defaultOpen?: boolean; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-10 w-full items-center gap-2 rounded-lg px-1 text-left outline-none transition-colors hover:bg-subtle focus-visible:ring-[3px] focus-visible:ring-accent/30"
      >
        <ChevronDown size={15} className={clsx("shrink-0 text-fg-3 transition-transform motion-reduce:transition-none", !open && "-rotate-90")} aria-hidden />
        <span className="text-sm font-medium text-fg">{title}</span>
        {summary && !open && <span className="min-w-0 flex-1 truncate text-sm text-fg-3">{summary}</span>}
      </button>
      <div id={id} hidden={!open} className="pt-3">
        {children}
      </div>
    </div>
  );
}
