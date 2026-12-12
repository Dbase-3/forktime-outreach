"use client";

// "Who it talks to" on the agent's Config (owner 2026-12-12: one agent with modes, not three agents). Each kind of
// person has a name, how the agent tells it's them, and what it does with them. Calls start with the first; the
// agent notes who it's talking to the moment it knows, and the workflow can branch on "Talking to". One person is
// fine too (owner 2026-12-12: "we call the owners directly, there's no staff"): every call is with them.

import { ArrowUp, Plus, Trash2, Users } from "lucide-react";
import { MODE_KINDS, newMode } from "@outreach/core/modes";
import type { AgentMode, Flow, ModeKind } from "@outreach/core/types";

type Edit = (fn: (f: Flow) => Flow) => void;

/** Where calls usually start: staff on calls we place, customers on calls to us. */
const STARTERS: Record<Flow["direction"], ModeKind[]> = {
  outbound: ["gatekeeper", "decision_maker"],
  both: ["gatekeeper", "decision_maker"],
  inbound: ["customer", "custom"],
};

export function ModesSection({ flow, onEdit, bare }: { flow: Flow; onEdit: Edit; /** No heading (the new-agent builder has its own). */ bare?: boolean }) {
  const modes = flow.modes ?? [];
  const set = (next: AgentMode[]) => onEdit((f) => ({ ...f, modes: next }));
  const patch = (id: string, p: Partial<AgentMode>) => set(modes.map((m) => (m.id === id ? { ...m, ...p } : m)));
  const add = (kind: ModeKind) => set([...modes, newMode(kind, kind === "custom" ? "" : undefined)]);
  const used = new Set(modes.map((m) => m.kind));
  const one = modes.length === 1;

  if (!modes.length) {
    return (
      <div>
        {!bare && <h3 className="eyebrow mb-1">Who it talks to</h3>}
        <p className="mb-3 text-sm text-fg-3">For calls where different people pick up: staff who answer, then the owner. Each gets their own goal, and the agent switches the moment it knows who it&apos;s talking to.</p>
        <button type="button" className="btn-secondary h-9" onClick={() => set(STARTERS[flow.direction].map((k) => newMode(k, k === "custom" ? "Someone else" : undefined)))}>
          <Users size={15} /> Add who it talks to
        </button>
      </div>
    );
  }

  return (
    <div>
      {!bare && <h3 className="eyebrow mb-1">Who it talks to</h3>}
      {!bare && <p className="mb-3 text-sm text-fg-3">Calls start with the first. Your workflow can branch on <span className="font-medium text-fg-2">Talking to</span> with a Decide step.</p>}
      <ol className="space-y-3">
        {modes.map((m, i) => (
          <li key={m.id} className="rounded-xl border border-line p-3">
            <div className="flex items-center gap-2">
              <input className="field h-9 flex-1 font-medium" value={m.name} maxLength={60} onChange={(e) => patch(m.id, { name: e.target.value })} placeholder="Who, e.g. Office manager" aria-label="Name" />
              {i === 0 ? (
                <span className="shrink-0 rounded-md bg-subtle px-2 py-1 text-xs text-fg-3">{one ? "Every call" : "Calls start here"}</span>
              ) : (
                <button type="button" className="btn-icon h-8 w-8" aria-label={`Start calls with ${m.name}`} title="Start calls with this one" onClick={() => set([m, ...modes.filter((x) => x.id !== m.id)])}>
                  <ArrowUp size={14} />
                </button>
              )}
              <button type="button" className="btn-icon h-8 w-8 hover:text-rose-600" aria-label={`Remove ${m.name}`} onClick={() => set(modes.filter((x) => x.id !== m.id))}>
                <Trash2 size={14} />
              </button>
            </div>
            <label className="mt-3 block">
              <span className="label">How it tells</span>
              <textarea className="field min-h-14 text-sm" value={m.recognise} maxLength={500} onChange={(e) => patch(m.id, { recognise: e.target.value })} placeholder={m.kind === "custom" ? "They say they're from a supplier, or they're selling something." : "They say they're the owner or the manager."} />
            </label>
            <label className="mt-2 block">
              <span className="label">What it does with them</span>
              <textarea className="field min-h-20 text-sm" value={m.goal} maxLength={2000} onChange={(e) => patch(m.id, { goal: e.target.value })} placeholder={m.kind === "custom" ? "Take their name and what it's about for the team, and end politely." : "Ask for the owner. If they're out, ask when they'll be in."} />
            </label>
          </li>
        ))}
      </ol>
      {modes.length < 6 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {(["gatekeeper", "decision_maker", "customer", "custom"] as ModeKind[])
            .filter((k) => k === "custom" || !used.has(k))
            .map((k) => (
              <button key={k} type="button" className="btn-secondary h-8 text-xs" onClick={() => add(k)}>
                <Plus size={13} /> {MODE_KINDS[k].label}
              </button>
            ))}
        </div>
      )}
      <p className="mt-2 text-xs text-fg-3">
        {one
          ? `Every call is with ${modes[0].name.trim() || "this person"}. Add someone else if another person may pick up first.`
          : "“Someone else” is anyone not listed, such as a receptionist or a supplier: give them a name and say what the agent does with them."}
      </p>
    </div>
  );
}
