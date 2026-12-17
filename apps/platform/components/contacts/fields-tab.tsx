"use client";

// Every field contacts can have: from a source, saved by calls, or added here.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { fieldUsage } from "@outreach/core/field-usage";
import { toFieldKey } from "@outreach/core/flow-tree";
import { integrationInfo } from "@outreach/core/integrations";
import { ApiError, ws } from "@/lib/api";
import { addField, removeField, retypeField } from "@/lib/actions";
import { update, useApp } from "@/lib/store";
import type { FieldType } from "@outreach/core/types";
import { Confirm } from "../confirm";
import { Notice } from "../ui";

const TYPES: FieldType[] = ["text", "number", "date", "yesno", "choice", "phone", "email"];
const TYPE_LABEL: Record<FieldType, string> = { text: "Text", number: "Number", date: "Date", yesno: "Yes / No", choice: "Choice", phone: "Phone", email: "Email" };

export function FieldsTab() {
  const app = useApp();
  const [label, setLabel] = useState("");
  const [type, setType] = useState<FieldType>("text");
  const key = toFieldKey(label);
  const taken = app.fieldDefs.some((d) => d.key === key);
  const sourceName = (id?: string) => {
    if (!id) return "Added here";
    if (id === "call") return "Saved by calls";
    const src = app.sources.find((s) => s.id === id);
    return src ? (src.integrationId ? integrationInfo(src.integrationId)?.name ?? src.name : src.name) : "Removed source";
  };
  const filled = useQuery({ queryKey: ["fields-filled", app.workspace.id, app.fieldDefs.length], queryFn: () => ws<{ total: number; byField: Record<string, number> }>("/fields/filled") });
  const used = (k: string) => filled.data?.byField[k] ?? 0;
  const [problem, setProblem] = useState<string | null>(null);
  const add = async () => {
    if (!key || taken) return;
    setProblem(null);
    try {
      await addField({ key, label: label.trim(), type });
      setLabel("");
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't add the field.");
    }
  };
  const remove = async (k: string) => {
    setProblem(null);
    try {
      await removeField(k);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't remove the field.");
    }
  };

  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-sm text-fg-2">Fields are the details you keep about each person, like their city or last visit. Agents can say them on calls and campaigns can filter on them.</p>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input className="field sm:w-72" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="New field, e.g. Next service date" aria-label="New field name" />
        <select className="field sm:w-36" value={type} onChange={(e) => setType(e.target.value as FieldType)} aria-label="Type">
          {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
        <button type="submit" className="btn-primary" disabled={!key || taken}><Plus size={15} /> Add field</button>
        {taken && <span className="self-center text-xs text-amber-700 dark:text-amber-400">That field already exists.</span>}
        {problem && <span className="self-center text-xs text-rose-700 dark:text-rose-400">{problem}</span>}
      </form>
      <div className="card overflow-hidden">
        <table className="w-full table-fixed text-sm">
          <thead className="bg-subtle/60 text-left">
            <tr>
              <th className="metric-label px-4 py-2.5 font-normal">Field</th>
              <th className="metric-label w-32 px-4 py-2.5 font-normal">Type</th>
              <th className="metric-label hidden w-40 px-4 py-2.5 font-normal md:table-cell">Comes from</th>
              <th className="metric-label hidden w-28 px-4 py-2.5 font-normal sm:table-cell">Filled in</th>
              <th className="w-14 px-4 py-2.5 sm:w-auto" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {app.fieldDefs.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-sm text-fg-3">No fields yet. Add one above, or import a CSV: its other columns become fields.</td>
              </tr>
            )}
            {app.fieldDefs.map((def) => (
              <tr key={def.key}>
                <td className="px-4 py-2.5">
                  <input className="w-full bg-transparent font-medium outline-none focus:underline" value={def.label} onChange={(e) => update((s) => ({ ...s, fieldDefs: s.fieldDefs.map((d) => (d.key === def.key ? { ...d, label: e.target.value } : d)) }))} aria-label="Field name" />
                  {/* How an agent's lines use it ("Insert variable" writes the same). */}
                  <div className="font-mono text-2xs text-fg-4" title="Use it in an agent's lines like this">{`{${def.key}}`}</div>
                </td>
                <td className="px-4 py-2.5">
                  <TypePicker def={def} uses={fieldUsage(app, def.key)} />
                </td>
                <td className="hidden truncate px-4 py-2.5 text-fg-2 md:table-cell">{sourceName(def.source)}</td>
                <td className="hidden px-4 py-2.5 font-mono text-xs text-fg-3 sm:table-cell">{filled.data ? `${used(def.key).toLocaleString()} / ${filled.data.total.toLocaleString()}` : "…"}</td>
                <td className="px-4 py-2.5 text-right">
                  {looksLikeTimezone(def) && <UseAsTimezone def={def} filled={used(def.key)} />}
                  <Confirm
                    title={`Remove ${def.label || def.key}?`}
                    body={`Its values on ${used(def.key)} ${used(def.key) === 1 ? "contact" : "contacts"} are kept but hidden.`}
                    action="Remove"
                    danger
                    blocked={(() => {
                      const uses = fieldUsage(app, def.key);
                      return uses.length ? <>It&apos;s in use: {uses.join("; ")}. Change those first.</> : undefined;
                    })()}
                    onConfirm={() => void remove(def.key)}
                    trigger={<button type="button" className="btn-icon h-8 w-8 hover:text-rose-600" aria-label={`Remove ${def.label}`}><Trash2 size={14} /></button>}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Changing a used field's type asks first: rules on it may stop matching (B23). */
function TypePicker({ def, uses }: { def: { key: string; label: string; type: FieldType }; uses: string[] }) {
  const [pending, setPending] = useState<FieldType | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const queries = useQueryClient();
  // The server converts every stored value to the new type, so filters keep working.
  const apply = async (type: FieldType, confirm = false) => {
    setBusy(true);
    setProblem(null);
    try {
      await retypeField(def.key, type, confirm);
      setPending(null);
      void queries.invalidateQueries({ queryKey: ["contacts"] });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && !confirm) setPending(type); // in use since this page loaded: ask
      else setProblem(err instanceof Error ? err.message : "Couldn't change the type.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <select
        className="field h-8 py-0 text-sm"
        value={pending ?? def.type}
        disabled={busy}
        onChange={(e) => {
          const type = e.target.value as FieldType;
          if (uses.length && type !== def.type) setPending(type);
          else if (type !== def.type) void apply(type);
        }}
        aria-label={`${def.label} type`}
      >
        {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
      </select>
      {problem && <p className="mt-1 text-xs text-rose-700 dark:text-rose-400">{problem}</p>}
      {pending && (
        <Notice
          className="mt-2"
          action={
            <>
              <button type="button" className="btn-primary h-7 px-2.5 text-xs" disabled={busy} onClick={() => void apply(pending, true)}>Change to {TYPE_LABEL[pending]}</button>
              <button type="button" className="btn-ghost h-7 px-2.5 text-xs" onClick={() => setPending(null)}>Keep {TYPE_LABEL[def.type]}</button>
            </>
          }
        >
          Rules on this field may stop matching: {uses.join("; ")}.
        </Notice>
      )}
    </div>
  );
}

/** A column that holds time zones, by its name (the import matches the same names to the built-in time zone). */
/** A column that may say where someone is: a time zone, or a place (owner 2026-12-18: mobiles carry no place). */
function looksLikeTimezone(def: { key: string; label: string }): boolean {
  const where = /time.?zone|^tz$|state|province|region|city|suburb|town|address|location/i;
  return where.test(def.key) || where.test(def.label);
}

/**
 * "Use as time zone" (owner 2026-12-04): a column imported before imports knew time zones becomes every contact's own
 * time zone, the one campaigns call them by. Values it can't read are left alone and counted.
 */
function UseAsTimezone({ def, filled }: { def: { key: string; label: string }; filled: number }) {
  const queries = useQueryClient();
  const [result, setResult] = useState<string | null>(null);
  const run = async () => {
    setResult(null);
    try {
      const out = await ws<{ set: number; kept: number; unreadable: number; examples: string[] }>(`/fields/${def.key}/as-timezone`, { body: {} });
      const parts = [`${out.set.toLocaleString()} ${out.set === 1 ? "contact" : "contacts"} now have a time zone`];
      if (out.kept) parts.push(`${out.kept.toLocaleString()} kept the one they had`);
      if (out.unreadable) parts.push(`${out.unreadable.toLocaleString()} couldn't be read (${out.examples.join(", ")})`);
      setResult(`${parts.join(" · ")}.`);
      void queries.invalidateQueries({ queryKey: ["contacts"] });
    } catch (err) {
      setResult(err instanceof Error ? err.message : "Couldn't use it as the time zone.");
    }
  };
  return (
    <span className="mr-1 inline-flex flex-col items-end align-middle">
      <Confirm
        title={`Use ${def.label || def.key} as each contact's time zone?`}
        body={`It reads time zones (Australia/Perth) and places (a state like WA, a city, an address). The ${filled.toLocaleString()} ${filled === 1 ? "contact" : "contacts"} with a value it can read get that time zone. Campaigns still go by their number first, so it matters for mobiles, which don't say where someone is. Contacts that already have a time zone keep theirs. The column stays.`}
        action="Use as time zone"
        onConfirm={() => void run()}
        trigger={<button type="button" className="btn-ghost h-8 gap-1.5 px-2 text-xs"><Clock size={13} /> Use as time zone</button>}
      />
      {result && <span className="mt-1 max-w-64 text-right text-xs text-fg-3" role="status">{result}</span>}
    </span>
  );
}
