"use client";

// The step bodies of the step-by-step agent builder (owner 2026-12-12). The window, its state and the moves between
// steps are in create-agent-modal.tsx; the rules and the hand-written suggestions in @outreach/core/agent-setup.

import clsx from "clsx";
import { Building2, Check, FileText, Paperclip, PhoneIncoming, PhoneOutgoing, Repeat, Sparkles, UsersRound, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DOCUMENT_MAX_CHARS } from "@outreach/core/agent-build";
import { GOALS, OWN_BUSINESSES, PLAYBOOKS, industriesFor, type Audience, type Goal, type Industry, type OwnBusiness } from "@outreach/core/agent-setup";
import { integrationName } from "@outreach/core/connections";
import { AVAILABLE_INTEGRATIONS, integrationInfo } from "@outreach/core/integrations";
import { isBookingCalendar } from "@outreach/core/calendar";
import { BOOKING_TEXT_ID, bookingText, confirmsBookingsByText } from "@outreach/core/caller-messages";
import { fill } from "@outreach/core/variables";
import { formatBytes } from "@outreach/core/knowledge";
import type { AgentMode, AppState, Flow } from "@outreach/core/types";
import { DOCUMENT_TYPES } from "@/lib/agent-build";
import { IntegrationLogo } from "../integrations";
import { Toggle } from "../ui";
import { CallerMessagesSection } from "./caller-messages";
import { ModesSection } from "./modes";
import { TransfersSection } from "./transfers";

export const DIRECTIONS: { id: Flow["direction"]; label: string; hint: string; Icon: typeof PhoneIncoming }[] = [
  { id: "inbound", label: "Answers calls", hint: "Picks up when people ring your number.", Icon: PhoneIncoming },
  { id: "outbound", label: "Makes calls", hint: "Rings people on your list.", Icon: PhoneOutgoing },
  { id: "both", label: "Both", hint: "Rings people, and answers when they ring back.", Icon: Repeat },
];

/** One step's title row inside the window. */
function Lead({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="mb-3">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {hint && <p className="mt-0.5 text-sm text-fg-3">{hint}</p>}
    </div>
  );
}

function Choice({ picked, onPick, children, className }: { picked: boolean; onPick: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-pressed={picked}
      onClick={onPick}
      className={clsx(
        // A faint wash of the Change with AI colours so the cards stand out (owner 2026-12-12), stronger when picked.
        "choice-card rounded-xl border p-3 text-left outline-none transition-[border-color,box-shadow,background-color] focus-visible:ring-[3px] focus-visible:ring-accent/25",
        picked ? "choice-card-on border-accent" : "border-line hover:border-line-strong", // a 1 px accent border, like the picked chip
        className,
      )}
    >
      {children}
    </button>
  );
}

// ---- First: businesses or customers (owner 2026-12-12: "two big cards… clean, a little description") ----

export const AUDIENCES: { id: Audience; title: string; tag: string; hint: string; Icon: typeof Building2 }[] = [
  { id: "b2b", title: "Businesses", tag: "B2B", hint: "Restaurants, clinics, agencies, trades.", Icon: Building2 },
  { id: "b2c", title: "Customers", tag: "B2C", hint: "Bookings, reminders, follow-ups.", Icon: UsersRound },
];

export function AudiencePick({ onPick }: { onPick: (a: Audience) => void }) {
  return (
    <div className="wizard-fwd py-2">
      <Lead title="Who are the calls with?" />
      <div className="audience-in grid gap-3 sm:grid-cols-2">
        {AUDIENCES.map(({ id, title, tag, hint, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => onPick(id)}
            className="choice-card glaze-sweep group flex min-h-[10rem] flex-col items-start justify-between rounded-2xl border border-line p-5 text-left outline-none transition-[border-color,background-color] hover:border-line-strong focus-visible:ring-[3px] focus-visible:ring-accent/25"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-accent/25 bg-surface text-accent" aria-hidden>
              <Icon size={20} />
            </span>
            <span className="mt-6 block">
              <span className="flex items-baseline gap-2">
                <span className="text-lg font-semibold tracking-[-0.01em] text-fg">{title}</span>
                <span className="text-xs font-medium text-fg-3">{tag}</span>
              </span>
              <span className="mt-0.5 block text-sm text-fg-3">{hint}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---- 1. Calls ----

const chip = (on: boolean) => clsx("rounded-full border px-3 py-1.5 text-sm transition-colors", on ? "glaze-pick border-accent text-fg" : "border-line bg-surface text-fg-2 hover:border-line-strong hover:text-fg");

export function StepCalls(p: {
  audience: Audience;
  direction: Flow["direction"];
  industry: Industry | null;
  industryText: string;
  own: OwnBusiness | null;
  ownText: string;
  goal: Goal | null;
  goals: Goal[];
  /** The business question is answered, so the goals show. */
  ready: boolean;
  onGoal: (g: Goal) => void;
  onDirection: (d: Flow["direction"]) => void;
  onIndustry: (i: Industry) => void;
  onIndustryText: (t: string) => void;
  onOwn: (b: OwnBusiness) => void;
  onOwnText: (t: string) => void;
  onAudience: () => void;
}) {
  const aud = AUDIENCES.find((a) => a.id === p.audience)!;
  return (
    <div className="space-y-5">
      <button type="button" onClick={p.onAudience} className="-mt-1 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface py-1 pl-2 pr-3 text-xs text-fg-2 hover:border-line-strong hover:text-fg" title="Change businesses or customers">
        <aud.Icon size={13} className="text-accent" aria-hidden /> {aud.title} · {aud.tag} <span className="text-fg-3">· Change</span>
      </button>
      <section>
        <Lead title="Call type" />
        <div className="grid gap-2 sm:grid-cols-3">
          {DIRECTIONS.map(({ id, label, hint, Icon }) => (
            <Choice key={id} picked={p.direction === id} onPick={() => p.onDirection(id)}>
              <Icon size={16} className="mb-1.5 text-fg-2" aria-hidden />
              <span className="block text-sm font-medium">{label}</span>
              <span className="mt-0.5 block text-xs leading-snug text-fg-3">{hint}</span>
            </Choice>
          ))}
        </div>
      </section>
      {p.audience === "b2c" ? (
        // B2C: the people are its customers, so the question is their own business (owner 2026-12-12).
        <section>
          <Lead title="What's your business?" hint="Its customers are who it talks to." />
          <div className="flex flex-wrap gap-1.5">
            {OWN_BUSINESSES.map((b) => (
              <button key={b.id} type="button" aria-pressed={p.own === b.id} onClick={() => p.onOwn(b.id)} className={chip(p.own === b.id)}>
                {b.label}
              </button>
            ))}
          </div>
          {p.own === "other" && <input className="field mt-3" value={p.ownText} onChange={(e) => p.onOwnText(e.target.value)} maxLength={120} placeholder="e.g. a pet groomer" aria-label="What your business is" autoFocus />}
        </section>
      ) : (
        <section>
          <Lead title={p.direction === "inbound" ? "What kind of business is it for?" : "Target industry"} hint={p.direction === "inbound" ? "Minti starts you off with what works for them." : "Who it calls. Minti starts you off with what works for them."} />
          <div className="flex flex-wrap gap-1.5">
            {industriesFor(p.direction).map((id) => (
              <button key={id} type="button" aria-pressed={p.industry === id} onClick={() => p.onIndustry(id)} className={chip(p.industry === id)}>
                {PLAYBOOKS[id].label}
              </button>
            ))}
          </div>
          {p.industry === "other" && (
            <input className="field mt-3" value={p.industryText} onChange={(e) => p.onIndustryText(e.target.value)} maxLength={120} placeholder={p.direction === "inbound" ? "e.g. a software company" : "e.g. real estate agents"} aria-label="What kind of business" autoFocus />
          )}
        </section>
      )}
      {/* The goal (owner 2026-12-12, CEO notes: "every call has a purpose"): it shapes the examples, the hook and the welcome. */}
      {p.ready && (
        <section className="mode-node">
          <Lead title="Primary outcome" hint={p.direction === "inbound" ? "What it should do for callers." : "What a good call ends with."} />
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Primary outcome">
            {p.goals.map((id) => (
              <Choice key={id} picked={p.goal === id} onPick={() => p.onGoal(id)}>
                <span className="block text-sm font-medium">{GOALS[id].label}</span>
                <span className="mt-0.5 block text-xs leading-snug text-fg-3">{GOALS[id].hint}</span>
              </Choice>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ---- 2. The job ----

export function StepJob(p: { brief: string; file: File | null; examples: { label: string; text: string }[]; fileBad: string | null; tooLong: string | null; onBrief: (t: string) => void; onFile: (f: File | null) => void; attachNow?: boolean }) {
  const [over, setOver] = useState(false);
  const [showing, setShowing] = useState(false);
  /** What the box held before an example replaced it, for Undo. */
  const [before, setBefore] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (p.attachNow) setTimeout(() => picker.current?.click(), 50);
  }, [p.attachNow]);
  const take = (list: FileList | null) => {
    const f = list?.[0];
    if (f) p.onFile(f);
    box.current?.focus();
  };
  return (
    <div className="space-y-3">
      <Lead title="What should it do?" hint="A sentence or two is enough. Or paste your call script, or attach a document." />
      <div
        className={clsx("ai-ring", flash && "box-flash")}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          setOver(false);
          take(e.dataTransfer.files);
        }}
      >
        <div className={clsx("ai-card rounded-2xl p-3 transition-shadow focus-within:shadow-[0_0_0_3px_rgb(var(--accent)/0.12)]", over && "shadow-[0_0_0_3px_rgb(var(--accent)/0.25)]")}>
          <div className="flex gap-2.5">
            <Sparkles size={16} className="ai-twinkle mt-1 shrink-0 text-accent" aria-hidden />
            <textarea
              ref={box}
              className="max-h-[36vh] min-h-[7rem] flex-1 resize-none bg-transparent text-[16px] leading-relaxed text-fg outline-none placeholder:text-fg-4 sm:text-sm"
              value={p.brief}
              onChange={(e) => p.onBrief(e.target.value)}
              maxLength={DOCUMENT_MAX_CHARS + 1}
              autoFocus
              aria-label="What this agent should do"
              placeholder={p.file ? "Anything to add? (Optional: the document is enough.)" : `e.g. ${p.examples[0]?.text ?? ""}`}
            />
          </div>
          <div className="-mb-1 -ml-1.5 mt-1 flex flex-wrap items-center gap-2">
            {p.file ? (
              <span className={clsx("inline-flex max-w-full items-center gap-2 rounded-lg border bg-surface py-1 pl-2.5 pr-1 text-sm", p.fileBad ? "border-rose-500/50" : "border-line")}>
                <FileText size={14} className="shrink-0 text-fg-3" aria-hidden />
                <span className="min-w-0 truncate font-medium">{p.file.name}</span>
                <span className="shrink-0 text-xs text-fg-3">{formatBytes(p.file.size)}</span>
                <button type="button" className="btn-icon h-6 w-6 shrink-0" aria-label="Remove the document" onClick={() => p.onFile(null)}>
                  <X size={13} />
                </button>
              </span>
            ) : (
              // Just the paperclip; the words slide out beside it on hover or keyboard focus (owner 2026-12-12: the text
              // on its own clutters the box). The paperclip never moves: the words grow to its right.
              <button type="button" aria-label="Attach a call script or document" className="group inline-flex h-8 items-center rounded-lg px-2 text-sm text-fg-3 outline-none transition-colors hover:bg-subtle hover:text-fg focus-visible:bg-subtle focus-visible:text-fg focus-visible:ring-2 focus-visible:ring-accent/30" onClick={() => picker.current?.click()}>
                <Paperclip size={15} className="shrink-0" aria-hidden />
                <span className="max-w-0 -translate-x-1 overflow-hidden whitespace-nowrap opacity-0 transition-[max-width,opacity,transform,margin] duration-300 ease-out group-hover:ml-1.5 group-hover:max-w-[16rem] group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:ml-1.5 group-focus-visible:max-w-[16rem] group-focus-visible:translate-x-0 group-focus-visible:opacity-100 motion-reduce:transition-none" aria-hidden>
                  Attach a call script or document
                </span>
              </button>
            )}
            <input
              ref={picker}
              type="file"
              className="sr-only"
              tabIndex={-1}
              accept={DOCUMENT_TYPES.join(",")}
              onChange={(e) => {
                take(e.target.files);
                e.target.value = ""; // picking the same file again still counts
              }}
            />
          </div>
        </div>
      </div>
      {(p.fileBad ?? p.tooLong) && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{p.fileBad ?? p.tooLong}</p>}
      <div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button type="button" aria-expanded={showing} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-sm text-fg-2 transition-colors hover:border-line-strong hover:text-fg" onClick={() => setShowing((v) => !v)}>
            <Sparkles size={14} className="text-accent" aria-hidden /> {showing ? "Hide examples" : "See examples"}
          </button>
          {before !== null && (
            <button
              type="button"
              className="text-sm text-fg-2 underline-offset-2 hover:text-fg hover:underline"
              onClick={() => {
                p.onBrief(before);
                setBefore(null);
              }}
            >
              Undo
            </button>
          )}
        </div>
        {showing && (
          <div className="mt-2">
            <ul className="stagger-in grid gap-2 sm:grid-cols-2">
              {p.examples.map((x) => (
                <li key={x.label}>
                  <button
                    type="button"
                    className="mode-preset h-full w-full rounded-xl border border-line p-3 text-left hover:border-accent/60 hover:bg-accent/[0.03]"
                    onClick={() => {
                      setBefore(p.brief.trim() && p.brief !== x.text ? p.brief : null);
                      p.onBrief(x.text);
                      setShowing(false);
                      box.current?.focus();
                      setFlash(true);
                      setTimeout(() => setFlash(false), 900);
                    }}
                  >
                    <span className="block text-xs font-medium text-accent">{x.label}</span>
                    <span className="mt-1 block text-sm leading-snug text-fg-2">{x.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

// ---- 3. Who it talks to ----

export function StepPeople({ scratch, onEdit, problem, seeds }: { scratch: Flow; onEdit: (fn: (f: Flow) => Flow) => void; problem: string | null; seeds: AgentMode[] }) {
  return (
    <div>
      <Lead title={scratch.direction === "inbound" ? "Who might be calling?" : "Who picks up when it calls?"} hint="Pick how calls usually go. It works out who's on the line and handles each their own way." />
      <ModesSection flow={scratch} onEdit={onEdit} bare seeds={seeds} />
      {problem && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
    </div>
  );
}

// ---- 5. What it can do ----

/** The calendars a call can book into, for the "connect one" line (keyed ones; sign-in ones only where set up). */
const BOOKABLE = AVAILABLE_INTEGRATIONS.filter((i) => isBookingCalendar(i.id) && !i.oauth);

export function StepTools(p: { scratch: Flow; app: AppState; onEdit: (fn: (f: Flow) => Flow) => void; calendars: string[]; calendar: string; onCalendar: (id: string) => void; bookingText: boolean; onBookingText: (on: boolean) => void; notes: string; onNotes: (t: string) => void }) {
  // The written confirmation text (owner 2026-12-16), offered once a calendar is picked, unless they wrote their own.
  const ours = (p.scratch.messages ?? []).find((m) => m.id === BOOKING_TEXT_ID);
  const theirOwn = confirmsBookingsByText({ messages: (p.scratch.messages ?? []).filter((m) => m.id !== BOOKING_TEXT_ID) });
  return (
    <div className="space-y-6">
      <Lead title="What can it do during a call?" hint="All optional. Skip this and the agent just talks; you can add these later." />
      <section>
        <h3 className="eyebrow mb-1">Booking</h3>
        {/* Each calendar with its own logo (owner 2026-12-12: "people remember those services by their icons"). */}
        {p.calendars.length ? (
          <div className="flex flex-wrap gap-1.5">
            {[...p.calendars, ""].map((id) => {
              const info = id ? integrationInfo(id) : null;
              return (
                <button key={id || "none"} type="button" aria-pressed={p.calendar === id} onClick={() => p.onCalendar(id)} className={clsx("inline-flex items-center gap-2 rounded-full border py-1 text-sm", info ? "pl-1 pr-3" : "px-3", p.calendar === id ? "glaze-pick border-accent text-fg" : "border-line text-fg-2 hover:border-line-strong")}>
                  {info && <IntegrationLogo info={info} size="sm" />}
                  {id ? `Book into ${integrationName(id)}` : "Doesn't book"}
                  {p.calendar === id && <Check size={13} aria-hidden />}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="flex -space-x-1" aria-hidden>
              {BOOKABLE.map((info) => (
                <IntegrationLogo key={info.id} info={info} size="sm" />
              ))}
            </span>
            <p className="min-w-0 flex-1 text-sm text-fg-3">
              To book times on calls, connect {BOOKABLE.map((i) => i.name).join(", ")} on{" "}
              <a className="font-medium text-fg underline underline-offset-2" href="/integrations" target="_blank" rel="noreferrer">
                Integrations
              </a>
              . You can add it after the build too.
            </p>
          </div>
        )}
        {p.calendar && !theirOwn && (
          <div className="mt-3 flex items-start gap-3 rounded-lg border border-line p-3">
            <div className="min-w-0 flex-1">
              <span className="block text-sm font-medium">Text them the booking details</span>
              <span className="mt-0.5 block text-sm text-fg-3">
                {p.bookingText
                  ? `Goes by itself after every booking, e.g. “${fill((ours ?? bookingText()).body, { first_name: "Sam", business: p.scratch.business?.trim() || p.app.settings.businessName?.trim() || "your business", booked_time: "Thursday at 10 am" })}” Edit it under Texts and emails.`
                  : "The agent never asks for an email, so people with no email on file won't get the details."}
              </span>
            </div>
            <Toggle checked={p.bookingText} onChange={p.onBookingText} label="Text them the booking details" />
          </div>
        )}
      </section>
      <TransfersSection flow={p.scratch} app={p.app} onEdit={p.onEdit} />
      <CallerMessagesSection flow={p.scratch} app={p.app} onEdit={p.onEdit} />
      <section>
        <h3 className="eyebrow mb-1">Anything else it should know</h3>
        <textarea className="field min-h-[4.5rem] text-sm leading-relaxed" value={p.notes} maxLength={2000} onChange={(e) => p.onNotes(e.target.value)} placeholder="Prices, what never to say, how to sign off…" aria-label="Anything else it should know" />
      </section>
    </div>
  );
}

// ---- 6. Review ----

export function StepReview({ rows, onEdit }: { rows: { step: string; label: string; value: string }[]; onEdit: (step: string) => void }) {
  return (
    <div>
      <Lead title="Ready to build" hint="Build agent and Minti builds it in about a minute. You can change anything after." />
      <dl className="divide-y divide-line rounded-xl border border-line">
        {rows.map((r) => (
          <div key={r.label} className="flex items-start gap-3 px-3 py-2.5">
            <dt className="w-28 shrink-0 text-sm text-fg-3">{r.label}</dt>
            <dd className="min-w-0 flex-1 whitespace-pre-line text-sm text-fg">{r.value}</dd>
            <button type="button" className="shrink-0 text-sm text-fg-2 underline-offset-2 hover:text-fg hover:underline" onClick={() => onEdit(r.step)}>
              Change
            </button>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * The steps at the top, pinned while the step scrolls (owner 2026-12-12: "it scrolls away… show progress"): where
 * you are ("Step 2 of 6", said once: no separate "done" count), a filling bar, and the steps, done ones ticked and clickable.
 */
export function StepBar({ steps, at, reached, onGo }: { steps: { id: string; label: string }[]; at: number; reached: number; onGo: (i: number) => void }) {
  const n = steps.length;
  return (
    <div className="sticky top-0 z-10 -mx-5 mb-4 border-b border-line bg-surface/90 px-5 pb-3 pt-1 backdrop-blur supports-[backdrop-filter]:bg-surface/75">
      <p className="mb-1.5 text-xs text-fg-3">
        Step {at + 1} of {n} · <span className="font-medium text-fg">{steps[at]?.label}</span>
      </p>
      <div className="h-1.5 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuemin={0} aria-valuemax={n} aria-valuenow={at + 1} aria-label="Progress">
        <div className="progress-fill h-full rounded-full" style={{ width: `${((at + 1) / n) * 100}%` }} />
      </div>
      {/* Every step fits the width: no sideways scrolling (owner 2026-12-12). Labels sit under the dots, shortened
          when tight; on phones only the current step's label shows. */}
      <ol className="mt-3 flex items-start" aria-label="Steps">
        {steps.map((s, i) => {
          const done = i < at;
          return (
            <li key={s.id} className="relative flex min-w-0 flex-1 flex-col items-center">
              {i > 0 && <span className={clsx("absolute left-[calc(-50%+16px)] right-[calc(50%+16px)] top-3 h-px transition-colors duration-500", i <= at ? "bg-accent" : "bg-line-strong")} aria-hidden />}
              <button
                type="button"
                disabled={i > reached}
                aria-current={i === at ? "step" : undefined}
                aria-label={s.label}
                onClick={() => onGo(i)}
                className={clsx("group flex max-w-full flex-col items-center gap-1 rounded-md px-1 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/30", i === at ? "text-fg" : i <= reached ? "text-fg-2 hover:text-fg" : "text-fg-3")}
              >
                <span
                  className={clsx(
                    "flex h-6 w-6 items-center justify-center rounded-full text-[12px] transition-colors",
                    i === at ? "step-now bg-accent text-background" : done ? "bg-accent/15 text-accent group-hover:bg-accent/25" : "border border-line-strong bg-surface",
                  )}
                >
                  {done ? <Check size={12} strokeWidth={3} className="step-done-pop" aria-hidden /> : i + 1}
                </span>
                <span className={clsx("max-w-full truncate", i === at ? "block" : "hidden sm:block")}>{s.label}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
