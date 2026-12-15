"use client";

// Two small pieces of the agent editor (agent-editor.tsx): the underlined tab row, and the clicked step opened as its
// own tab on the setup side. While the agent is locked (being built or practised) the step can be read and closed,
// not moved, deleted or changed.

import clsx from "clsx";
import { ArrowDown, ArrowUp, Trash2, X } from "lucide-react";
import type { Flow, Step } from "@outreach/core/types";
import { metaOf } from "../flow/meta";
import { StepForm, type SaidAsView, type decisionFields } from "../flow/step-sheet";
import { LockedFields } from "./locked-fields";

export function TabBar<T extends string>({ tabs, value, onChange, bare }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (t: T) => void; bare?: boolean }) {
  return (
    <div className={clsx("flex shrink-0 gap-4 overflow-x-auto px-4", !bare && "border-b border-line")} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={clsx("-mb-px shrink-0 border-b-2 py-3 text-sm font-medium transition-colors", value === t.id ? "border-fg text-fg" : "border-transparent text-fg-3 hover:text-fg")}
        >
          {t.label}
          {t.count !== undefined && <span className="ml-1 font-mono text-xs text-fg-4">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function StepPanel({ step, fields, facts, transfers, messages, saidAs, locked, onChange, onMove, onDelete, onClose }: { step: Step; fields: ReturnType<typeof decisionFields>; facts?: Flow["facts"]; transfers?: Flow["transfers"]; messages?: Flow["messages"]; saidAs?: SaidAsView; locked?: boolean; onChange: (p: Partial<Step>) => void; onMove: (d: -1 | 1) => void; onDelete: () => void; onClose: () => void }) {
  const meta = metaOf(step);
  const Icon = meta.icon;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <span className={clsx("flex h-6 w-6 items-center justify-center rounded-md", meta.tint)}><Icon size={13} /></span>
        <span className="flex-1 text-sm font-medium">{meta.label}</span>
        {!locked && (
          <>
            <button type="button" className="btn-icon h-7 w-7" onClick={() => onMove(-1)} aria-label="Move up"><ArrowUp size={14} /></button>
            <button type="button" className="btn-icon h-7 w-7" onClick={() => onMove(1)} aria-label="Move down"><ArrowDown size={14} /></button>
            <button type="button" className="btn-icon h-7 w-7 hover:text-rose-600" onClick={onDelete} aria-label="Delete step"><Trash2 size={14} /></button>
          </>
        )}
        <button type="button" className="btn-icon h-7 w-7" onClick={onClose} aria-label="Close step"><X size={14} /></button>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        <LockedFields locked={Boolean(locked)}>
          <StepForm key={step.id} step={step} fields={fields} facts={facts} transfers={transfers} messages={messages} saidAs={saidAs} onChange={onChange} />
        </LockedFields>
      </div>
    </div>
  );
}
