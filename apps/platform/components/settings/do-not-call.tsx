"use client";

// The do-not-call list as a list (it was one big text box): add a number, add many at once, search, remove.

import { AlertTriangle, ListPlus, PhoneOff, Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { countryOfZone } from "@outreach/core/phone";
import { addNumbers, dncEntries, removeNumber, searchEntries } from "@/lib/do-not-call";
import { update, useApp } from "@/lib/store";
import { Confirm } from "../confirm";
import { Badge, Sheet } from "../ui";
import { SettingsCard } from "./settings-ui";

const SHOWN = 50;

export function DoNotCallCard({ locked }: { locked: boolean }) {
  const { settings } = useApp();
  const country = countryOfZone(settings.timezone);
  const list = settings.doNotCall;
  const entries = useMemo(() => dncEntries(list, country), [list, country]);
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const save = (next: string[]) => update((s) => ({ ...s, settings: { ...s.settings, doNotCall: next } }));
  const found = searchEntries(entries, query);
  const shown = all ? found : found.slice(0, SHOWN);

  const addOne = () => {
    const out = addNumbers(list, typed, country);
    if (out.unreadable.length) return setProblem(`"${out.unreadable[0]}" isn't a phone number we can read. Include the country code if it's from another country.`);
    if (out.added === 0) return setProblem(out.already ? "That number is already on the list." : null);
    save(out.list);
    setTyped("");
    setProblem(null);
  };

  return (
    <SettingsCard
      title="Do-not-call list"
      description="These numbers are never called by any campaign or agent. Anyone who asks on a call not to be called again is added here automatically."
      action={<Badge tone={list.length ? "brand" : "gray"}>{list.length} {list.length === 1 ? "number" : "numbers"}</Badge>}
    >
      {!locked && (
        <div className="border-b border-line px-4 py-3.5 sm:px-5">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              addOne();
            }}
          >
            <input className="field flex-1 font-mono" value={typed} onChange={(e) => { setTyped(e.target.value); setProblem(null); }} placeholder={country === "AU" ? "0412 345 678" : "+1 415 555 0134"} aria-label="Number to add" inputMode="tel" />
            <button type="submit" className="btn-secondary" disabled={!typed.trim()}><Plus size={14} /> Add</button>
            <button type="button" className="btn-ghost hidden sm:inline-flex" onClick={() => setBulkOpen(true)}><ListPlus size={14} /> Add many</button>
          </form>
          {problem && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400">{problem}</p>}
          <button type="button" className="mt-2 text-sm text-fg-2 underline decoration-line-strong underline-offset-2 sm:hidden" onClick={() => setBulkOpen(true)}>Add many at once</button>
        </div>
      )}

      {entries.length > 8 && (
        <div className="border-b border-line px-4 py-2.5 sm:px-5">
          <label className="flex items-center gap-2 text-sm">
            <Search size={14} className="text-fg-3" aria-hidden />
            <input className="h-8 flex-1 bg-transparent outline-none placeholder:text-fg-4" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a number" aria-label="Find a number" />
          </label>
        </div>
      )}

      {entries.length === 0 ? (
        <div className="flex items-center gap-3 px-4 py-5 sm:px-5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-subtle text-fg-3"><PhoneOff size={15} aria-hidden /></span>
          <p className="text-sm text-fg-3">Nobody yet. Add numbers you must never call, like existing customers or people who complained.</p>
        </div>
      ) : found.length === 0 ? (
        <p className="px-4 py-4 text-sm text-fg-3 sm:px-5">No number matches “{query}”.</p>
      ) : (
        <ul className="max-h-[420px] overflow-y-auto">
          {shown.map((e) => (
            <li key={e.raw} className="group flex items-center gap-3 border-b border-line px-4 py-2 last:border-0 sm:px-5">
              <span className="min-w-0 flex-1 truncate font-mono text-sm">{e.label}</span>
              {!e.e164 && (
                <span className="flex items-center gap-1 text-xs text-amber-800 dark:text-amber-400" title="It can't be read as a phone number, so it matches nobody.">
                  <AlertTriangle size={12} aria-hidden /> Can&apos;t be read
                </span>
              )}
              {!locked && (
                <Confirm
                  trigger={<button type="button" className="btn-icon h-7 w-7 hover:text-rose-600" aria-label={`Remove ${e.label}`}><X size={14} /></button>}
                  title={`Remove ${e.label}?`}
                  body="Campaigns will be able to call this number again."
                  action="Remove"
                  danger
                  onConfirm={() => save(removeNumber(list, e.raw))}
                />
              )}
            </li>
          ))}
          {!all && found.length > SHOWN && (
            <li className="px-4 py-2.5 sm:px-5">
              <button type="button" className="text-sm text-fg-2 underline decoration-line-strong underline-offset-2 hover:text-fg" onClick={() => setAll(true)}>Show all {found.length}</button>
            </li>
          )}
        </ul>
      )}
      <BulkAdd open={bulkOpen} onClose={() => setBulkOpen(false)} onAdd={(text) => {
        const out = addNumbers(list, text, country);
        if (out.added) save(out.list);
        return out;
      }} />
    </SettingsCard>
  );
}

function BulkAdd({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: (text: string) => ReturnType<typeof addNumbers> }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<ReturnType<typeof addNumbers> | null>(null);
  const close = () => {
    setText("");
    setResult(null);
    onClose();
  };
  return (
    <Sheet
      open={open}
      onClose={close}
      title="Add many numbers"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={close}>{result ? "Done" : "Cancel"}</button>
          <button type="button" className="btn-primary" disabled={!text.trim()} onClick={() => { setResult(onAdd(text)); setText(""); }}>Add to the list</button>
        </div>
      }
    >
      <p className="mb-3 text-sm text-fg-2">Paste numbers one per line, or separated by commas. Numbers without a country code are read as your country&apos;s.</p>
      <textarea className="field min-h-56 font-mono text-sm" value={text} onChange={(e) => setText(e.target.value)} placeholder={"0412 345 678\n+1 415 555 0134"} aria-label="Numbers to add" />
      {result && (
        <div className="mt-3 rounded-lg bg-subtle px-3.5 py-2.5 text-sm text-fg-2" role="status">
          <p>{result.added} added{result.already ? `, ${result.already} already on the list` : ""}.</p>
          {result.unreadable.length > 0 && (
            <p className="mt-1 text-amber-800 dark:text-amber-400">
              {result.unreadable.length} couldn&apos;t be read and weren&apos;t added: {result.unreadable.slice(0, 5).join(", ")}{result.unreadable.length > 5 ? "…" : ""}
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}
