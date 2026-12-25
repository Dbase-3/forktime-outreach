"use client";

// The screens of the step-by-step agent builder (owner 2026-12-12; one question per screen since 2026-12-19, after the
// CEO's "Minti steps" mock-up). The window, its state and the moves between screens are in create-agent-modal.tsx,
// which screens show in lib/builder-screens.ts, the rules and hand-written suggestions in @outreach/core/agent-setup.

import clsx from "clsx";
import { ArrowRight, Building2, Check, FileText, Paperclip, PhoneIncoming, PhoneOutgoing, Repeat, Sparkles, UsersRound, X } from "lucide-react";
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
import { Disclosure, Toggle } from "../ui";
import { CallerMessagesSection } from "./caller-messages";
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

/** A screen's one question: bigger than a section title, so each screen reads as a single thing to answer. */
export function Question({ title, hint }: { title: string; hint?: ReactNode }) {
  return (
    <div className="mb-4">
      <h3 className="text-lg font-semibold tracking-[-0.01em] text-fg">{title}</h3>
      {hint && <p className="mt-1 text-sm text-fg-3">{hint}</p>}
    </div>
  );
}

export interface Option<T extends string> {
  id: T;
  label: string;
  hint?: string;
  icon?: ReactNode;
}

/**
 * The answers to a choice question, one row each with an arrow (the mock-up's list): picking one moves on by itself
 * (the window does that). A faint wash of the Change with AI colours so the rows stand out (owner 2026-12-12),
 * stronger with a tick when picked.
 */
export function Options<T extends string>({ options, picked, onPick, label }: { options: Option<T>[]; picked: T | null; onPick: (id: T) => void; label: string }) {
  return (
    <div className="stagger-in grid gap-2" role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const on = picked === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onPick(o.id)}
            className={clsx(
              "choice-card group flex min-h-[3.25rem] w-full items-center gap-3 rounded-xl border px-4 py-2.5 text-left outline-none transition-[border-color,box-shadow,background-color] focus-visible:ring-[3px] focus-visible:ring-accent/25",
              on ? "choice-card-on border-accent" : "border-line hover:border-line-strong",
            )}
          >
            {o.icon && <span className="shrink-0 text-fg-2" aria-hidden>{o.icon}</span>}
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-medium text-fg sm:inline">{o.label}</span>
              {o.hint && <span className="block text-sm text-fg-3 sm:ml-2 sm:inline">{o.hint}</span>}
            </span>
            {on ? <Check size={16} strokeWidth={2.5} className="shrink-0 text-accent" aria-hidden /> : <ArrowRight size={16} className="shrink-0 text-fg-3 transition-transform group-hover:translate-x-0.5 group-hover:text-fg-2 motion-reduce:transition-none" aria-hidden />}
          </button>
        );
      })}
    </div>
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

// ---- Calls: one question a screen (owner 2026-12-19). The CEO's campaign-sheet names stay as each screen's label. ----

export const chip = (on: boolean) => clsx("rounded-full border px-3 py-1.5 text-sm transition-colors", on ? "glaze-pick border-accent text-fg" : "border-line bg-surface text-fg-2 hover:border-line-strong hover:text-fg");

/** A screen's small label above its question: the campaign sheet's name for it ("Call type", "Primary outcome"). */
export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="eyebrow mb-1.5">{children}</p>;
}

export function ScreenDirection(p: { audience: Audience; direction: Flow["direction"]; onDirection: (d: Flow["direction"]) => void; onAudience: () => void }) {
  const aud = AUDIENCES.find((a) => a.id === p.audience)!;
  return (
    <div>
      <button type="button" onClick={p.onAudience} className="-mt-1 mb-4 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface py-1 pl-2 pr-3 text-xs text-fg-2 hover:border-line-strong hover:text-fg" title="Change businesses or customers">
        <aud.Icon size={13} className="text-accent" aria-hidden /> {aud.title} · {aud.tag} <span className="text-fg-3">· Change</span>
      </button>
      <Eyebrow>Call type</Eyebrow>
      <Question title="Which calls should it handle?" />
      <Options label="Call type" picked={p.direction} onPick={p.onDirection} options={DIRECTIONS.map(({ id, label, hint, Icon }) => ({ id, label, hint, icon: <Icon size={17} /> }))} />
    </div>
  );
}

export function ScreenBusiness(p: {
  audience: Audience;
  direction: Flow["direction"];
  industry: Industry | null;
  industryText: string;
  own: OwnBusiness | null;
  ownText: string;
  onIndustry: (i: Industry) => void;
  onIndustryText: (t: string) => void;
  onOwn: (b: OwnBusiness) => void;
  onOwnText: (t: string) => void;
  onEnter: () => void;
}) {
  const enter = (e: React.KeyboardEvent) => e.key === "Enter" && p.onEnter();
  if (p.audience === "b2c") {
    // B2C: the people are its customers, so the question is their own business (owner 2026-12-12).
    return (
      <div>
        <Eyebrow>Your business</Eyebrow>
        <Question title="What's your business?" hint="Its customers are who it talks to." />
        <Options label="Your business" picked={p.own} onPick={p.onOwn} options={OWN_BUSINESSES.map((b) => ({ id: b.id, label: b.label }))} />
        {p.own === "other" && <input className="field mt-3" value={p.ownText} onChange={(e) => p.onOwnText(e.target.value)} onKeyDown={enter} maxLength={120} placeholder="e.g. a pet groomer" aria-label="What your business is" autoFocus />}
      </div>
    );
  }
  const inbound = p.direction === "inbound";
  return (
    <div>
      <Eyebrow>{inbound ? "Your business" : "Target industry"}</Eyebrow>
      <Question title={inbound ? "What kind of business is it for?" : "Who does it call?"} hint="Minti starts you off with what works for them." />
      <Options label={inbound ? "Your business" : "Target industry"} picked={p.industry} onPick={p.onIndustry} options={industriesFor(p.direction).map((id) => ({ id, label: PLAYBOOKS[id].label }))} />
      {p.industry === "other" && (
        <input className="field mt-3" value={p.industryText} onChange={(e) => p.onIndustryText(e.target.value)} onKeyDown={enter} maxLength={120} placeholder={inbound ? "e.g. a software company" : "e.g. real estate agents"} aria-label="What kind of business" autoFocus />
      )}
    </div>
  );
}

/**
 * The mock-up's "Is there a gatekeeper?": staff first means the agent asks for the person who decides and holds while
 * they come on; no means it talks to them straight away. The full list of people stays in the editor's Setup.
 */
export function ScreenPickup(p: { first: AgentMode; target: AgentMode; staffFirst: boolean | null; onPick: (staffFirst: boolean) => void }) {
  const target = p.target.name.toLowerCase();
  return (
    <div>
      <Eyebrow>Gatekeeper</Eyebrow>
      <Question title="Who picks up when it calls?" hint={`When someone else answers, it asks for the ${target} and waits for them to come on.`} />
      <Options
        label="Who picks up"
        picked={p.staffFirst === null ? null : p.staffFirst ? "yes" : "no"}
        onPick={(id) => p.onPick(id === "yes")}
        options={[
          { id: "yes", label: "Someone else first", hint: `${p.first.name}, then the ${target}` },
          { id: "no", label: `The ${target}`, hint: "No one in between" },
        ]}
      />
    </div>
  );
}

export function ScreenGoal(p: { direction: Flow["direction"]; goals: Goal[]; goal: Goal | null; onGoal: (g: Goal) => void }) {
  return (
    <div>
      <Eyebrow>Primary outcome</Eyebrow>
      <Question title={p.direction === "inbound" ? "What should it do for callers?" : "What should a good call end with?"} hint={`Every call has one goal. It shapes ${p.direction === "inbound" ? "" : "the offer, "}the welcome and the workflow.`} />
      <Options label="Primary outcome" picked={p.goal} onPick={p.onGoal} options={p.goals.map((id) => ({ id, label: GOALS[id].label, hint: GOALS[id].hint }))} />
    </div>
  );
}
// ---- The script box: off the main path, opened by its link (owner 2026-12-19: "keep the box as a link") ----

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
      <Eyebrow>Your script</Eyebrow>
      <Question title="Paste a script or describe it" hint="Optional. Your call script, a document, or a sentence about what it should do. Minti builds from it and your answers." />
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

// ---- Tools: booking first, the rest behind "More call tools" ----

/** The calendars a call can book into, for the "connect one" line (keyed ones; sign-in ones only where set up). */
const BOOKABLE = AVAILABLE_INTEGRATIONS.filter((i) => isBookingCalendar(i.id) && !i.oauth);

export function ScreenBooking(p: { scratch: Flow; app: AppState; onEdit: (fn: (f: Flow) => Flow) => void; calendars: string[]; calendar: string; onCalendar: (id: string) => void; bookingText: boolean; onBookingText: (on: boolean) => void; notes: string; onNotes: (t: string) => void }) {
  // The written confirmation text (owner 2026-12-16), offered once a calendar is picked, unless they wrote their own.
  const ours = (p.scratch.messages ?? []).find((m) => m.id === BOOKING_TEXT_ID);
  const theirOwn = confirmsBookingsByText({ messages: (p.scratch.messages ?? []).filter((m) => m.id !== BOOKING_TEXT_ID) });
  const transfers = p.scratch.transfers?.length ?? 0;
  const messages = (p.scratch.messages ?? []).filter((m) => m.id !== BOOKING_TEXT_ID).length;
  const extras = [transfers ? `${transfers} to put calls through to` : "", messages ? `${messages} ${messages === 1 ? "text or email" : "texts and emails"}` : "", p.notes.trim() ? "notes" : ""].filter(Boolean);
  return (
    <div className="space-y-5">
      <div>
        <Eyebrow>Tools</Eyebrow>
        <Question title="Does it book times on the call?" hint={p.calendars.length ? "Pick a calendar and it books while they're on the phone. Everything here is optional." : undefined} />
        {/* Each calendar with its own logo (owner 2026-12-12: "people remember those services by their icons"). */}
        {p.calendars.length ? (
          <Options
            label="Booking"
            picked={p.calendar || "none"}
            onPick={(id) => p.onCalendar(id === "none" ? "" : id)}
            options={[
              ...p.calendars.map((id) => {
                const info = integrationInfo(id);
                return { id, label: `Book into ${integrationName(id)}`, hint: "During the call", icon: info ? <IntegrationLogo info={info} size="sm" /> : undefined };
              }),
              { id: "none", label: "Doesn't book", hint: "You can add a calendar later" },
            ]}
          />
        ) : (
          <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-line px-4 py-3">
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
          <div className="mt-2 flex items-center gap-3 rounded-xl border border-line px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <span className="block text-sm font-medium">Text them the booking details</span>
              {/* One line: the filled-in example, whole on hover. */}
              {(() => {
                const example = fill((ours ?? bookingText()).body, { first_name: "Sam", business: p.scratch.business?.trim() || p.app.settings.businessName?.trim() || "your business", booked_time: "Thursday at 10 am" });
                return (
                  <span className="block truncate text-sm text-fg-3" title={p.bookingText ? example : undefined}>
                    {p.bookingText ? `After every booking: “${example}”` : "Off: people with no email on file won't get the details."}
                  </span>
                );
              })()}
            </div>
            <Toggle checked={p.bookingText} onChange={p.onBookingText} label="Text them the booking details" />
          </div>
        )}
      </div>
      {/* The mock-up's "More call tools": off the main path, open when something in it is already set. */}
      <Disclosure title="More call tools" summary={extras.length ? extras.join(" · ") : "Put calls through, texts and emails, notes"} defaultOpen={extras.length > 0} className="-mx-1">
        <div className="space-y-6 px-1">
          <TransfersSection flow={p.scratch} app={p.app} onEdit={p.onEdit} />
          <CallerMessagesSection flow={p.scratch} app={p.app} onEdit={p.onEdit} />
          <section>
            <h3 className="eyebrow mb-1">Anything else it should know</h3>
            <textarea className="field min-h-[4.5rem] text-sm leading-relaxed" value={p.notes} maxLength={2000} onChange={(e) => p.onNotes(e.target.value)} placeholder="Prices, what never to say, how to sign off…" aria-label="Anything else it should know" />
          </section>
        </div>
      </Disclosure>
    </div>
  );
}
// ---- Review ----

export function StepReview({ rows, onEdit }: { rows: { step: string; label: string; value: string }[]; onEdit: (step: string) => void }) {
  return (
    <div>
      <Question title="Ready to build?" hint="Build agent and Minti builds it in about a minute. You can change anything after." />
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
 * you are ("Step 2 of 5", said once: no separate "done" count), a filling bar, and the steps, done ones ticked and
 * clickable. Each step holds a few one-question screens (2026-12-19): the bar fills screen by screen (`progress`).
 */
export function StepBar({ steps, at, reached, progress, onGo }: { steps: { id: string; label: string }[]; at: number; reached: number; /** 0 to 1: how far through all the screens. */ progress: number; onGo: (i: number) => void }) {
  const n = steps.length;
  return (
    <div className="sticky top-0 z-10 -mx-5 mb-4 border-b border-line bg-surface/90 px-5 pb-3 pt-1 backdrop-blur supports-[backdrop-filter]:bg-surface/75">
      <p className="mb-1.5 text-xs text-fg-3">
        Step {at + 1} of {n} · <span className="font-medium text-fg">{steps[at]?.label}</span>
      </p>
      <div className="h-1.5 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label="Progress">
        <div className="progress-fill h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.max(4, progress * 100)}%` }} />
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
