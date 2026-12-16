"use client";

// Put calls through (live transfer, owner 2026-12-11): the people or teams this agent can put a caller through to,
// each with a number, an optional extension, when to put callers through, and the hours they take calls (in the
// agent's time zone). The agent decides when a call matches; a Transfer step in the workflow can name one too.

import clsx from "clsx";
import { PhoneForwarded, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { newId } from "@outreach/core/flow-tree";
import { countryOfZone, displayNumber, toE164 } from "@outreach/core/phone";
import { DAY_NAMES, OFFICE_HOURS, cleanExtension, hoursLabel } from "@outreach/core/transfer";
import type { AppState, Flow, TransferHours, TransferTarget } from "@outreach/core/types";
import { Field, Sheet, Toggle } from "../ui";

/** Monday first, as people read a week. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

export function TransfersSection({ flow, app, onEdit, bare }: { flow: Flow; app: AppState; onEdit: (fn: (f: Flow) => Flow) => void; /** Inside a card that has the title. */ bare?: boolean }) {
  const [editing, setEditing] = useState<TransferTarget | "new" | null>(null);
  const list = flow.transfers ?? [];
  const usedBy = (id: string) => JSON.stringify(flow.steps).includes(`"transferId":"${id}"`);
  const save = (t: TransferTarget) => {
    onEdit((f) => {
      const all = f.transfers ?? [];
      return {
        ...f,
        transfers: all.some((x) => x.id === t.id) ? all.map((x) => (x.id === t.id ? t : x)) : [...all, t],
      };
    });
    setEditing(null);
  };
  const remove = (t: TransferTarget) => {
    if (usedBy(t.id) && !window.confirm(`A Transfer step puts callers through to ${t.name}. Remove ${t.name} anyway? That step will need someone else.`)) return;
    onEdit((f) => ({
      ...f,
      transfers: (f.transfers ?? []).filter((x) => x.id !== t.id),
    }));
  };

  return (
    <section>
      {!bare && <h3 className="eyebrow mb-1">Put calls through</h3>}
      <p className="mb-3 text-sm text-fg-3">People or teams the agent can put a caller through to. It rings them while the caller waits, and hands the call over once they pick up.</p>
      {list.length > 0 && (
        <ul className="mb-2 divide-y divide-line rounded-xl border border-line">
          {list.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-3 py-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-2">
                <PhoneForwarded size={15} />
              </span>
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditing(t)}>
                <span className="block truncate text-sm font-medium">{t.name || "Unnamed"}</span>
                <span className="block truncate text-xs text-fg-3">
                  {t.phone ? displayNumber(t.phone) : "No number"}
                  {t.extension ? ` · ext. ${t.extension.replace(/w/g, "")}` : ""} · {hoursLabel(t.hours)}
                </span>
              </button>
              <button type="button" className="btn-icon h-7 w-7 hover:text-rose-600" aria-label={`Remove ${t.name}`} onClick={() => remove(t)}>
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="btn-secondary h-9" onClick={() => setEditing("new")}>
        <Plus size={15} /> Add someone to put calls through to
      </button>
      <TransferSheet
        key={editing === "new" ? "new" : (editing?.id ?? "closed")}
        target={editing}
        country={countryOfZone(flow.timezone || app.settings.timezone)}
        zone={flow.timezone || app.settings.timezone}
        onClose={() => setEditing(null)}
        onSave={save}
      />
    </section>
  );
}

/** Keyed by who's being edited (the parent), so the form starts from them each time it opens. */
function TransferSheet({
  target,
  country,
  zone,
  onClose,
  onSave,
}: {
  target: TransferTarget | "new" | null;
  country: ReturnType<typeof countryOfZone>;
  zone: string;
  onClose: () => void;
  onSave: (t: TransferTarget) => void;
}) {
  const start = target && target !== "new" ? target : null;
  const [name, setName] = useState(start?.name ?? "");
  const [phone, setPhone] = useState(start?.phone ? displayNumber(start.phone) : "");
  const [extension, setExtension] = useState(start?.extension ?? "");
  const [when, setWhen] = useState(start?.when ?? "");
  const [hours, setHours] = useState<TransferHours | null>(start ? (start.hours ?? null) : OFFICE_HOURS);
  const e164 = toE164(phone, country);
  const phoneBad = phone.trim() !== "" && !e164;
  const hoursBad = Boolean(hours && !hours.days.length);
  const ok = name.trim() && e164 && when.trim() && !hoursBad;
  const toggleDay = (d: number) =>
    hours &&
    setHours({
      ...hours,
      days: hours.days.includes(d) ? hours.days.filter((x) => x !== d) : [...hours.days, d].sort(),
    });

  return (
    <Sheet
      open={target !== null}
      onClose={onClose}
      title={start ? `Edit ${start.name || "transfer"}` : "Put calls through to"}
      footer={
        <button
          type="button"
          className="btn-primary w-full"
          disabled={!ok}
          onClick={() =>
            onSave({
              id: start?.id ?? newId("tr"),
              name: name.trim(),
              phone: e164!,
              ...(cleanExtension(extension) ? { extension: cleanExtension(extension) } : {}),
              when: when.trim(),
              hours,
            })
          }
        >
          {start ? "Save" : "Add"}
        </button>
      }
    >
      <div className="space-y-5">
        <Field label="Who" hint="As the caller hears it: “I'll put you through to …”">
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Sales, or Dr Patel" autoFocus />
        </Field>
        <div className="grid grid-cols-[1fr_8rem] gap-3">
          <Field label="Phone number">
            <input className="field" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+61 412 345 678" inputMode="tel" aria-invalid={phoneBad} />
          </Field>
          <Field label="Extension">
            <input className="field" value={extension} onChange={(e) => setExtension(e.target.value)} placeholder="204" inputMode="tel" />
          </Field>
        </div>
        {phoneBad && <p className="-mt-3 text-sm text-rose-700 dark:text-rose-400">That isn&apos;t a number we can call. Include the country code, like +1 or +61.</p>}
        <Field label="When should calls go through?" hint="The agent puts a caller through when what they need matches this, or when they ask for them.">
          <textarea className="field min-h-20" value={when} onChange={(e) => setWhen(e.target.value)} placeholder="They want a quote, or they're ready to buy." />
        </Field>
        <div>
          <div className="flex items-center justify-between gap-3">
            <span>
              <span className="block text-sm font-medium">When they take calls</span>
              <span className="block text-sm text-fg-3">
                {hours ? `${(zone.split("/").pop() ?? zone).replace(/_/g, " ")} time. Outside these hours the agent offers a message or a call back.` : "Any time, day or night."}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-2 text-sm text-fg-2">
              Any time
              <Toggle checked={!hours} onChange={(any) => setHours(any ? null : OFFICE_HOURS)} label="Any time" />
            </span>
          </div>
          {hours && (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
                {WEEK.map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={hours.days.includes(d)}
                    onClick={() => toggleDay(d)}
                    className={clsx("rounded-full border px-3 py-1.5 text-sm transition", hours.days.includes(d) ? "border-accent bg-accent/10 text-accent" : "border-line text-fg-2 hover:bg-subtle")}
                  >
                    {DAY_NAMES[d].slice(0, 3)}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 text-sm text-fg-2">
                <input type="time" className="field h-9 w-auto" value={hours.from} onChange={(e) => e.target.value && setHours({ ...hours, from: e.target.value })} aria-label="From" />
                to
                <input type="time" className="field h-9 w-auto" value={hours.to} onChange={(e) => e.target.value && setHours({ ...hours, to: e.target.value })} aria-label="To" />
              </div>
              {hoursBad && <p className="text-sm text-rose-700 dark:text-rose-400">Pick at least one day.</p>}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}
