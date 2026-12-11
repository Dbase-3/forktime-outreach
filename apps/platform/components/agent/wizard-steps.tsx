"use client";

// The step bodies of the step-by-step agent builder (owner 2026-12-12). The window, its state and the moves between
// steps are in create-agent-modal.tsx; the rules and the hand-written suggestions in @outreach/core/agent-setup.

import clsx from "clsx";
import { Check, FileText, Paperclip, PhoneIncoming, PhoneOutgoing, Plus, Repeat, ShieldCheck, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DOCUMENT_MAX_CHARS } from "@outreach/core/agent-build";
import { INDUSTRIES, PLAYBOOKS, type Industry, type Suggestion } from "@outreach/core/agent-setup";
import { integrationName } from "@outreach/core/connections";
import { formatBytes } from "@outreach/core/knowledge";
import type { AppState, Flow } from "@outreach/core/types";
import { DOCUMENT_TYPES } from "@/lib/agent-build";
import { CallerMessagesSection } from "./caller-messages";
import { ModesSection } from "./modes";
import { TransfersSection } from "./transfers";

/** A suggestion the owner can switch on and reword. */
export type Pick = Suggestion & { on: boolean };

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
        "rounded-xl border p-3 text-left outline-none transition-[border-color,box-shadow,background-color] focus-visible:ring-[3px] focus-visible:ring-accent/25",
        picked ? "border-accent bg-accent/[0.04] shadow-[0_0_0_1px_rgb(var(--accent))]" : "border-line hover:border-line-strong hover:bg-subtle/60",
        className,
      )}
    >
      {children}
    </button>
  );
}

// ---- 1. Calls ----

export function StepCalls(p: { direction: Flow["direction"]; industry: Industry | null; industryText: string; onDirection: (d: Flow["direction"]) => void; onIndustry: (i: Industry) => void; onIndustryText: (t: string) => void }) {
  return (
    <div className="space-y-5">
      <section>
        <Lead title="What does it do on the phone?" />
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
      <section>
        <Lead title={p.direction === "inbound" ? "What kind of business is it for?" : "Who does it call?"} hint="Minti starts you off with what works for them." />
        <div className="flex flex-wrap gap-1.5">
          {INDUSTRIES.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={p.industry === id}
              onClick={() => p.onIndustry(id)}
              className={clsx("rounded-full border px-3 py-1.5 text-sm transition-colors", p.industry === id ? "border-accent bg-accent/[0.06] text-fg" : "border-line bg-surface text-fg-2 hover:border-line-strong hover:text-fg")}
            >
              {PLAYBOOKS[id].label}
            </button>
          ))}
        </div>
        {p.industry === "other" && (
          <input className="field mt-3" value={p.industryText} onChange={(e) => p.onIndustryText(e.target.value)} maxLength={120} placeholder={p.direction === "inbound" ? "e.g. a hair salon" : "e.g. real estate agents"} aria-label="What kind of business" autoFocus />
        )}
      </section>
    </div>
  );
}

// ---- 2. The job ----

export function StepJob(p: { brief: string; file: File | null; example: string; fileBad: string | null; tooLong: string | null; onBrief: (t: string) => void; onFile: (f: File | null) => void; attachNow?: boolean }) {
  const [over, setOver] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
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
        className="ai-ring"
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
              placeholder={p.file ? "Anything to add? (Optional: the document is enough.)" : `e.g. ${p.example}`}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 pl-[26px]">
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
              <button type="button" className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-sm text-fg-2 transition-colors hover:bg-subtle hover:text-fg" onClick={() => picker.current?.click()}>
                <Paperclip size={14} aria-hidden /> Attach a call script or document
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
      {!p.brief.trim() && !p.file && (
        <button type="button" className="rounded-full border border-line bg-surface px-3 py-1.5 text-sm text-fg-2 transition-colors hover:border-line-strong hover:text-fg" onClick={() => p.onBrief(p.example)}>
          Use the example
        </button>
      )}
    </div>
  );
}

// ---- 3. Who it talks to ----

export function StepPeople({ scratch, onEdit, problem }: { scratch: Flow; onEdit: (fn: (f: Flow) => Flow) => void; problem: string | null }) {
  return (
    <div>
      <Lead title="Who might it be talking to?" hint="It works out who's on the line and handles each their own way. The first is who it assumes until it knows." />
      <ModesSection flow={scratch} onEdit={onEdit} bare />
      {problem && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
    </div>
  );
}

// ---- 4. How it opens, and whoever answers first (calls out) ----

function PickList({ list, onChange, addLabel }: { list: Pick[]; onChange: (next: Pick[]) => void; addLabel: string }) {
  const set = (id: string, p: Partial<Pick>) => onChange(list.map((x) => (x.id === id ? { ...x, ...p } : x)));
  return (
    <div className="space-y-2">
      {list.map((x) => (
        <div key={x.id} className={clsx("rounded-xl border p-3", x.on ? "border-accent/60 bg-accent/[0.03]" : "border-line")}>
          <label className="flex cursor-pointer items-start gap-2.5">
            <input type="checkbox" className="mt-0.5 accent-[rgb(var(--fg))]" checked={x.on} onChange={(e) => set(x.id, { on: e.target.checked })} />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{x.label}</span>
              {!x.on && <span className="mt-0.5 block text-sm text-fg-3">{x.text}</span>}
            </span>
          </label>
          {x.on && <textarea className="field mt-2 min-h-[3.5rem] text-sm leading-relaxed" value={x.text} maxLength={400} onChange={(e) => set(x.id, { text: e.target.value })} aria-label={x.label} />}
        </div>
      ))}
      <button type="button" className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-sm text-fg-2 hover:bg-subtle hover:text-fg" onClick={() => onChange([...list, { id: `own_${Date.now().toString(36)}`, label: "Your own", text: "", on: true }])}>
        <Plus size={14} aria-hidden /> {addLabel}
      </button>
    </div>
  );
}

export function StepApproach(p: { industry: Industry; hooks: Pick[]; gatekeeper: Pick[]; onHooks: (l: Pick[]) => void; onGatekeeper: (l: Pick[]) => void; onSuggest: (() => void) | null; suggesting: boolean; suggestProblem: string | null; bestTimes: string }) {
  return (
    <div className="space-y-5">
      {p.onSuggest && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-subtle/50 p-3">
          <p className="min-w-0 flex-1 text-sm text-fg-2">Minti can suggest openers and ways past whoever answers for this kind of business.</p>
          <button type="button" className="btn-secondary h-9" onClick={p.onSuggest} disabled={p.suggesting}>
            <Sparkles size={15} aria-hidden /> {p.suggesting ? "Thinking…" : "Suggest some"}
          </button>
          {p.suggestProblem && <p className="w-full text-sm text-rose-700 dark:text-rose-400" role="alert">{p.suggestProblem}</p>}
        </div>
      )}
      <section>
        <Lead title="How it opens" hint="Pick what sounds like you, and reword it. It's said early in the call, after the welcome." />
        <PickList list={p.hooks} onChange={p.onHooks} addLabel="Add your own opener" />
      </section>
      <section>
        <Lead title="With whoever answers first" hint="Reception, staff, a partner: what the agent does before it reaches the right person." />
        <PickList list={p.gatekeeper} onChange={p.onGatekeeper} addLabel="Add your own" />
        <p className="mt-3 flex items-start gap-2 text-sm text-fg-3">
          <ShieldCheck size={15} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
          Honest moves only: the agent says who it is and why it&apos;s calling, and never pretends to be a customer or to be returning a call.
        </p>
      </section>
      {p.bestTimes && (
        <p className="rounded-xl border border-line p-3 text-sm text-fg-2">
          <span className="font-medium text-fg">Best times to call them:</span> {p.bestTimes} The campaign it gets starts with these hours.
        </p>
      )}
    </div>
  );
}

// ---- 5. What it can do ----

export function StepTools(p: { scratch: Flow; app: AppState; onEdit: (fn: (f: Flow) => Flow) => void; calendars: string[]; calendar: string; onCalendar: (id: string) => void; notes: string; onNotes: (t: string) => void }) {
  return (
    <div className="space-y-6">
      <section>
        <h3 className="eyebrow mb-1">Booking</h3>
        {p.calendars.length ? (
          <div className="flex flex-wrap gap-1.5">
            {[...p.calendars, ""].map((id) => (
              <button key={id || "none"} type="button" aria-pressed={p.calendar === id} onClick={() => p.onCalendar(id)} className={clsx("inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm", p.calendar === id ? "border-accent bg-accent/[0.06] text-fg" : "border-line text-fg-2 hover:border-line-strong")}>
                {p.calendar === id && <Check size={13} aria-hidden />}
                {id ? `Book into ${integrationName(id)}` : "Doesn't book"}
              </button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-fg-3">
            To book times on calls, connect a calendar on{" "}
            <a className="font-medium text-fg underline underline-offset-2" href="/integrations" target="_blank" rel="noreferrer">
              Integrations
            </a>
            . You can add it after the build too.
          </p>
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
      <Lead title="Ready to build" hint="Next you pick how it opens and closes, then Minti builds it in about a minute. You can change anything after." />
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

/** The steps at the top: done ones can be gone back to. */
export function StepBar({ steps, at, reached, onGo }: { steps: { id: string; label: string }[]; at: number; reached: number; onGo: (i: number) => void }) {
  return (
    <ol className="mb-4 flex gap-1 overflow-x-auto pb-1" aria-label="Steps">
      {steps.map((s, i) => (
        <li key={s.id} className="shrink-0">
          <button
            type="button"
            disabled={i > reached}
            aria-current={i === at ? "step" : undefined}
            onClick={() => onGo(i)}
            className={clsx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors", i === at ? "bg-fg text-background" : i <= reached ? "text-fg-2 hover:bg-subtle hover:text-fg" : "text-fg-4")}
          >
            <span className={clsx("flex h-4 w-4 items-center justify-center rounded-full text-[11px]", i === at ? "bg-background/20" : i < reached || (i <= reached && i !== at) ? "bg-subtle" : "")}>{i < at ? <Check size={11} aria-hidden /> : i + 1}</span>
            {s.label}
          </button>
        </li>
      ))}
    </ol>
  );
}
