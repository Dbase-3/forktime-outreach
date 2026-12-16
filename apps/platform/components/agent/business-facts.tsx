"use client";

// Business facts in Config (owner 2026-12-03): details the agent says on calls (the ABN, the call-back number, the
// complaints email), each usable in any line or the instructions as {key}. A build from a document leaves the blanks
// here; one the agent says while it's empty keeps it from going live (agentAdvice). The key is made from the label
// when the fact is added and never changes after (lib/facts.ts), so renaming the label doesn't break a line.

import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { factKeysUsed } from "@outreach/core/agent-advice";
import { allSteps } from "@outreach/core/flow-tree";
import type { AgentFact, Flow } from "@outreach/core/types";
import { FACTS_MAX, addFact } from "@/lib/facts";
import { useApp } from "@/lib/store";
import { Confirm } from "../confirm";

export function BusinessFacts({ flow, onEdit, bare }: { flow: Flow; onEdit: (fn: (f: Flow) => Flow) => void; /** Inside a card that has the title (the Setup tab). */ bare?: boolean }) {
  const app = useApp();
  const facts = useMemo(() => flow.facts ?? [], [flow.facts]);
  const used = useMemo(() => factKeysUsed(flow), [flow]);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [value, setValue] = useState("");

  const setFacts = (fn: (list: AgentFact[]) => AgentFact[]) => onEdit((f) => ({ ...f, facts: fn(f.facts ?? []) }));
  const change = (key: string, patch: Partial<Pick<AgentFact, "label" | "value">>) => setFacts((list) => list.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  // Names nothing else may take: the contact's fields and this call's answers.
  const taken = () => [...app.fieldDefs.map((d) => d.key), ...allSteps(flow.steps).flatMap((s) => (s.kind === "ask" && s.field ? [s.field] : []))];
  const add = () => {
    if (!label.trim()) return;
    setFacts((list) => addFact(list, label, value, taken()));
    setLabel("");
    setValue("");
    setAdding(false);
  };

  return (
    <div id={bare ? undefined : "agent-facts"} className="scroll-mt-4">
      {!bare && <h3 className="eyebrow mb-1">Business facts</h3>}
      <p className="mb-3 text-xs text-fg-3">Details it can say on calls, like your ABN or a call-back number. Use one in any line or the instructions as its {"{name}"}.</p>

      {facts.length > 0 && (
        <ul className="mb-2 space-y-2">
          {facts.map((fact) => {
            const empty = used.has(fact.key) && !fact.value.trim();
            return (
              <li key={fact.key} className="rounded-lg border border-line p-2.5">
                <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto]">
                  <input className="field" value={fact.label} maxLength={120} onChange={(e) => change(fact.key, { label: e.target.value })} placeholder="What it is" aria-label="Fact name" />
                  <input className={empty ? "field border-amber-500/60" : "field"} value={fact.value} maxLength={2000} onChange={(e) => change(fact.key, { value: e.target.value })} placeholder="Its value" aria-label={`${fact.label || fact.key}: value`} />
                  <Confirm
                    skip={!used.has(fact.key)}
                    title={`Remove ${fact.label || fact.key}?`}
                    body={`The agent's lines say {${fact.key}}. Without the fact, nothing is said there.`}
                    action="Remove"
                    danger
                    onConfirm={() => setFacts((list) => list.filter((x) => x.key !== fact.key))}
                    trigger={
                      <button type="button" className="btn-icon h-9 w-9 justify-self-end hover:text-rose-600" aria-label={`Remove ${fact.label || fact.key}`}>
                        <Trash2 size={14} />
                      </button>
                    }
                  />
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <code className="font-mono text-fg-3">{`{${fact.key}}`}</code>
                  {empty && (
                    <span className="flex items-center gap-1 text-amber-700 dark:text-amber-400">
                      <AlertTriangle size={12} aria-hidden /> The agent says this: fill it in before going live
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {adding ? (
        <form
          className="rounded-lg border border-line p-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <input className="field" value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. ABN" aria-label="New fact name" autoFocus />
            <input className="field" value={value} maxLength={2000} onChange={(e) => setValue(e.target.value)} placeholder="e.g. 12 345 678 901" aria-label="New fact value" />
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setAdding(false)}>Cancel</button>
            <button type="submit" className="btn-secondary" disabled={!label.trim()}>Add</button>
          </div>
        </form>
      ) : facts.length < FACTS_MAX ? (
        <button type="button" className="btn-ghost -ml-2 h-8 px-2" onClick={() => setAdding(true)}>
          <Plus size={14} /> Add a business fact
        </button>
      ) : (
        <p className="text-xs text-fg-3">That&apos;s the most an agent can have ({FACTS_MAX}). Put longer details in its knowledge.</p>
      )}
    </div>
  );
}
