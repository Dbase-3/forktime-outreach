"use client";

// What the agent collects on every call, and how we judge whether it worked.
// The fields from Ask steps appear on their own; extra ones are things the
// agent listens for without asking. Each is required, or has a fallback.
// Four cards that fold away, closed unless one has something to fix, and a line saying what each call hands over
// (owner 2026-12-16, as on Setup; lib/editor-view.ts).

import clsx from "clsx";
import type React from "react";
import { Ear, ListChecks, MessageCircleQuestion, Plus, Send, Trash2 } from "lucide-react";
import { dataSchema, structuredResult } from "@outreach/core/agent-data";
import { newId, toFieldKey } from "@outreach/core/flow-tree";
import type { DataField, FieldType, Flow, SuccessCheck } from "@outreach/core/types";
import { AFTER_CALL_LABELS, needsConnection } from "@outreach/core/agent-edits";
import { integrationInfo } from "@outreach/core/integrations";
import { useApp } from "@/lib/store";
import { IntegrationLogo } from "../integrations";
import { Badge, FoldCard, Toggle, useFolds } from "../ui";
import { DATA_GROUPS, dataGroups, startOpen, type DataGroup } from "@/lib/editor-view";

const TYPES: { value: FieldType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "yesno", label: "Yes / No" },
  { value: "choice", label: "Choice" },
  { value: "phone", label: "Phone" },
  { value: "email", label: "Email" },
];

export function DataTab({ flow, onEdit }: { flow: Flow; onEdit: (fn: (f: Flow) => Flow) => void }) {
  const schema = dataSchema(flow);
  const fromSteps = schema.filter((f) => f.from === "step");
  const setField = (key: string, patch: Partial<DataField>) => onEdit((f) => ({ ...f, dataFields: f.dataFields.map((d) => (d.key === key ? { ...d, ...patch } : d)) }));
  const addField = () => {
    onEdit((f) => {
      // A key no other field has, even after deletes (B19).
      const used = new Set([...f.dataFields.map((d) => d.key), ...schema.map((d) => d.key)]);
      let n = f.dataFields.length + 1;
      while (used.has(`field_${n}`)) n++;
      return { ...f, dataFields: [...f.dataFields, { key: `field_${n}`, label: "", type: "text", description: "", required: false }] };
    });
  };
  const example = structuredResult(schema, {});
  const app = useApp();
  const groups = dataGroups(flow, app.integrations.filter((i) => i.connected).map((i) => i.id));
  const folds = useFolds<DataGroup>(startOpen(DATA_GROUPS, groups), `data:${flow.id}`);
  const card = (group: DataGroup) => ({ summary: groups[group].summary, problem: groups[group].problem, open: folds.isOpen(group), onToggle: () => folds.toggle(group) });

  return (
    <div className="space-y-4 p-4">
      <FoldCard {...card("asked")} icon={<MessageCircleQuestion size={16} />} title="Asked in the workflow">
        <Hint>Each Ask step saves its answer here.</Hint>
        {fromSteps.length === 0 ? (
          <p className="text-sm text-fg-3">No Ask steps yet.</p>
        ) : (
          <div className="divide-y divide-line rounded-lg border border-line">
            {fromSteps.map((f) => (
              <div key={f.key} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-xs">{f.key}</div>
                  <div className="truncate text-xs text-fg-3">{f.description}</div>
                </div>
                <span className="font-mono text-2xs text-fg-4">{f.type}</span>
                <RequiredSwitch value={f.required} onChange={(v) => onEdit((x) => ({ ...x, askRequired: { ...x.askRequired, [f.key]: v } }))} />
              </div>
            ))}
          </div>
        )}
      </FoldCard>

      <FoldCard {...card("listened")} icon={<Ear size={16} />} title="Listened for">
        <Hint>Picked up from the conversation without a question, e.g. a callback time or what they&apos;re interested in.</Hint>
        <div className="space-y-2">
          {/* Keyed by position: the key follows the label as it's typed, and a changing React key would drop focus (B19). */}
          {flow.dataFields.map((field, i) => (
            <div key={i} className="rounded-lg border border-line p-3">
              <div className="flex items-center gap-2">
                <input
                  className="field h-8 min-w-0 flex-1 py-0"
                  value={field.label}
                  placeholder="Name, e.g. Callback time"
                  onChange={(e) => {
                    const label = e.target.value;
                    const key = toFieldKey(label) || field.key;
                    onEdit((f) => ({ ...f, dataFields: f.dataFields.map((d) => (d.key === field.key ? { ...d, label, key: f.dataFields.some((o) => o !== d && o.key === key) ? d.key : key } : d)) }));
                  }}
                />
                <select className="field h-8 w-28 py-0 text-sm" value={field.type} onChange={(e) => setField(field.key, { type: e.target.value as FieldType })} aria-label="Type">
                  {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
                <button type="button" className="btn-icon h-8 w-8 hover:text-rose-600" onClick={() => onEdit((f) => ({ ...f, dataFields: f.dataFields.filter((d) => d.key !== field.key) }))} aria-label="Remove field"><Trash2 size={14} /></button>
              </div>
              <input className="field mt-2 h-8 py-0 text-sm" value={field.description} onChange={(e) => setField(field.key, { description: e.target.value })} placeholder="What to listen for, in plain words" />
              {field.type === "choice" && (
                <input className="field mt-2 h-8 py-0 text-sm" value={(field.choices ?? []).join(", ")} onChange={(e) => setField(field.key, { choices: e.target.value.split(",").map((c) => c.trim()).filter(Boolean) })} placeholder="Choices, separated by commas" />
              )}
              <div className="mt-2 flex items-center gap-3">
                <RequiredSwitch value={field.required} onChange={(v) => setField(field.key, { required: v })} />
                {!field.required && (
                  <input className="field h-8 min-w-0 flex-1 py-0 text-sm" value={field.fallback ?? ""} onChange={(e) => setField(field.key, { fallback: e.target.value })} placeholder="If it doesn't come up, use…" aria-label="Fallback value" />
                )}
                <span className="ml-auto font-mono text-2xs text-fg-4">{field.key}</span>
              </div>
            </div>
          ))}
          <AddRow label="Add a field" onClick={addField} />
        </div>
      </FoldCard>

      <FoldCard {...card("checks")} icon={<ListChecks size={16} />} title="Success checks">
        <Checks checks={flow.checks} onChange={(checks) => onEdit((f) => ({ ...f, checks }))} />
      </FoldCard>

      <FoldCard {...card("after")} icon={<Send size={16} />} title="After the call">
        <AfterCall flow={flow} onEdit={onEdit} />
      </FoldCard>

      {/* Not a card: it only reports what the cards above add up to (owner 2026-12-16). */}
      <p className="px-1 pt-2 text-sm leading-relaxed text-fg-3">
        <span className="font-medium text-fg-2">Each call hands over</span> its outcome
        {Object.keys(example.data).length > 0 && (
          <>
            {" "}and{" "}
            {Object.keys(example.data).map((k, i, all) => (
              <span key={k}>
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-fg-2">{k}</code>
                {i < all.length - 2 ? ", " : i === all.length - 2 ? " and " : ""}
              </span>
            ))}
          </>
        )}
        , sent to your CRM, webhook or sheet by the campaign that made the call.
      </p>
    </div>
  );
}

function Checks({ checks, onChange }: { checks: SuccessCheck[]; onChange: (c: SuccessCheck[]) => void }) {
  const set = (id: string, patch: Partial<SuccessCheck>) => onChange(checks.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  return (
    <div>
      <Hint>Each call is judged against these after it ends: passed, failed or couldn&apos;t tell.</Hint>
      <div className="space-y-2">
        {checks.map((check) => (
          <div key={check.id} className="flex items-start gap-2 rounded-lg border border-line p-3">
            <div className="min-w-0 flex-1 space-y-2">
              <input className="field h-8 py-0" value={check.label} onChange={(e) => set(check.id, { label: e.target.value })} placeholder="e.g. Booked a service" />
              <input className="field h-8 py-0 text-sm" value={check.description} onChange={(e) => set(check.id, { description: e.target.value })} placeholder="It passed when…" />
            </div>
            <button type="button" className="btn-icon h-8 w-8 hover:text-rose-600" onClick={() => onChange(checks.filter((c) => c.id !== check.id))} aria-label="Remove check"><Trash2 size={14} /></button>
          </div>
        ))}
        <AddRow label="Add a check" onClick={() => onChange([...checks, { id: newId("chk"), label: "", description: "" }])} />
      </div>
    </div>
  );
}

function RequiredSwitch({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex shrink-0 items-center gap-2 text-xs text-fg-3">
      <span className={clsx(value && "text-fg-2")}>Required</span>
      <Toggle checked={value} onChange={onChange} label="Required" />
    </label>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="mb-3 text-sm text-fg-3">{children}</p>;
}

function AddRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-fg-3 transition-colors hover:bg-muted hover:text-fg">
      <Plus size={14} /> {label}
    </button>
  );
}

/** What happens once a call ends (save the contact to a CRM, add a sheet row, send to a URL). Added with "Change with AI". */
function AfterCall({ flow, onEdit }: { flow: Flow; onEdit: (fn: (f: Flow) => Flow) => void }) {
  const app = useApp();
  const actions = flow.afterCall ?? [];
  const connected = new Set(app.integrations.filter((i) => i.connected).map((i) => i.id));
  return (
    <div>
      <Hint>Runs once the call ends, with what it collected. Real sending starts with integrations; test calls show what would happen.</Hint>
      {actions.length === 0 ? (
        <p className="text-sm text-fg-3">Nothing yet. Ask “Change with AI” below, e.g. “at the end, save them to GoHighLevel”.</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {actions.map((a) => {
            const info = integrationInfo(a.integration);
            const missing = needsConnection(a.integration) && !connected.has(a.integration);
            return (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2.5">
                {info ? <IntegrationLogo info={info} size="sm" /> : null}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {AFTER_CALL_LABELS[a.kind]} · {a.integration === "webhook" ? "your URL" : info?.name ?? a.integration}
                  </span>
                  <span className="block truncate text-xs text-fg-3">{[a.fields.length ? a.fields.join(", ") : "everything collected", a.detail].filter(Boolean).join(" · ")}</span>
                </span>
                {missing && <Badge tone="amber">Not connected</Badge>}
                <button type="button" className="btn-icon h-7 w-7 hover:text-rose-600" aria-label="Remove" onClick={() => onEdit((f) => ({ ...f, afterCall: (f.afterCall ?? []).filter((x) => x.id !== a.id) }))}>
                  <Trash2 size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
