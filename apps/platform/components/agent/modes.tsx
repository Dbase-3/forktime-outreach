"use client";

// "Who it talks to" on the agent's Config and in the new-agent builder (owner 2026-12-12: one agent with modes, not
// three agents). Each kind of person has a name, how the agent tells it's them, and what it does with them. Calls
// start with the first; the agent notes who it's talking to the moment it knows, and the workflow can branch on
// "Talking to". One person is fine too ("we call the owners directly, there's no staff"): every call is with them.
//
// Layout (owner 2026-12-12, "the boxes are confusing, make it feel alive"): starting points drawn as little paths
// ("Staff → Owner", "Straight to the owner"), so the order is obvious before anything is typed; then the path itself,
// numbered, each person a row that opens to edit; then chips to add someone (Staff, Owner, Customer, Someone else).

import clsx from "clsx";
import { ArrowRight, ArrowUp, ChevronDown, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { MODE_KINDS, newMode } from "@outreach/core/modes";
import type { AgentMode, Flow, ModeKind } from "@outreach/core/types";

type Edit = (fn: (f: Flow) => Flow) => void;

const CHIPS: { kind: ModeKind; label: string }[] = [
  { kind: "gatekeeper", label: "Staff" },
  { kind: "decision_maker", label: "Owner" },
  { kind: "customer", label: "Customer" },
  { kind: "custom", label: "Someone else" },
];

/** The people a starting point is made of when the builder hasn't given the industry's own wording. */
function generic(direction: Flow["direction"]): AgentMode[] {
  return direction === "inbound" ? [newMode("customer"), newMode("custom", "Someone else")] : [newMode("gatekeeper"), newMode("decision_maker")];
}

interface Preset { id: string; label: string; hint: string; modes: AgentMode[] }

function presetsFor(direction: Flow["direction"], seeds: AgentMode[]): Preset[] {
  const main = seeds.find((m) => m.kind === "decision_maker") ?? seeds.find((m) => m.kind === "customer") ?? seeds[seeds.length - 1];
  const who = main.name.trim().toLowerCase();
  if (direction === "inbound" || !seeds.some((m) => m.kind === "gatekeeper")) {
    // Calling people, not businesses (Customers): the person on the list, sometimes someone else picks up.
    if (direction !== "inbound") {
      return [
        { id: "one", label: `Just the ${who}`, hint: "The person on your list answers. Nobody else to handle.", modes: [main] },
        { id: "mix", label: `Someone else first, then the ${who}`, hint: "A family member or a housemate may pick up and hand you over.", modes: seeds },
      ];
    }
    return [
      { id: "one", label: "Just one kind of caller", hint: `Everyone who rings is a ${who}. Nobody else to handle.`, modes: [main] },
      { id: "mix", label: "Customers and others", hint: "Mostly customers, sometimes a supplier or a sales call.", modes: seeds },
    ];
  }
  return [
    // The simple one first, and picked to start with (owner 2026-12-12).
    { id: "one", label: `Straight to the ${who}`, hint: "You reach them directly. Nobody to get past.", modes: [main] },
    { id: "path", label: `${seeds[0].name.trim()} first, then the ${who}`, hint: "Whoever picks up may put you through.", modes: seeds },
  ];
}

const sameNames = (a: AgentMode[], b: AgentMode[]) => a.length === b.length && a.every((m, i) => m.name.trim().toLowerCase() === b[i].name.trim().toLowerCase());
const fresh = (list: AgentMode[]) => list.map((m) => ({ ...m, id: newMode(m.kind).id }));

/** A starting point drawn as its path: Staff → Owner. */
function MiniPath({ names }: { names: string[] }) {
  return (
    <span className="mt-2 flex flex-wrap items-center gap-1">
      {names.map((n, i) => (
        <span key={`${n}-${i}`} className="inline-flex items-center gap-1">
          {i > 0 && <ArrowRight size={12} className="text-fg-4" aria-hidden />}
          <span className="rounded-full bg-subtle px-2 py-0.5 text-xs font-medium text-fg-2">{n}</span>
        </span>
      ))}
    </span>
  );
}

function PresetCard({ picked, onPick, label, hint, names }: { picked: boolean; onPick: () => void; label: string; hint: string; names: string[] }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={picked}
      onClick={onPick}
      className={clsx("mode-preset rounded-xl border p-3 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-accent/25", picked ? "border-accent bg-accent/[0.05] shadow-[0_0_0_1px_rgb(var(--accent))]" : "border-line hover:border-line-strong")}
    >
      <span className="block text-sm font-medium text-fg">{label}</span>
      <span className="mt-0.5 block text-xs leading-snug text-fg-3">{hint}</span>
      <MiniPath names={names} />
    </button>
  );
}

export function ModesSection({ flow, onEdit, bare, untitled, seeds }: { flow: Flow; onEdit: Edit; /** No heading (the new-agent builder has its own). */ bare?: boolean; /** No title, but the line under it stays (inside a card that has the title). */ untitled?: boolean; /** The builder's people for this kind of business. */ seeds?: AgentMode[] }) {
  const modes = flow.modes ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const set = (next: AgentMode[]) => onEdit((f) => ({ ...f, modes: next }));
  const patch = (id: string, p: Partial<AgentMode>) => set(modes.map((m) => (m.id === id ? { ...m, ...p } : m)));
  const add = (kind: ModeKind) => {
    const m = newMode(kind, kind === "custom" ? "" : undefined);
    set([...modes, m]);
    setOpen(m.id);
  };
  const used = new Set(modes.map((m) => m.kind));
  const out = flow.direction !== "inbound";
  const presets = presetsFor(flow.direction, seeds?.length ? seeds : generic(flow.direction));
  const picked = presets.find((p) => sameNames(p.modes, modes))?.id ?? (modes.length ? "own" : "none");

  return (
    <div>
      {!bare && !untitled && <h3 className="eyebrow mb-1">Who it talks to</h3>}
      {!bare && <p className="mb-3 text-sm text-fg-3">Who may be on the line, in the order they usually come. The agent switches the moment it knows, and your workflow can branch on <span className="font-medium text-fg-2">Talking to</span>.</p>}

      {/* No "Everyone the same way" card (owner 2026-12-12): with one person it did the same thing, and two cards that
          look alike confuse. Removing every person on the path still leaves the agent with no one to tell apart. */}
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Start from">
        {presets.map((p) => (
          <PresetCard
            key={p.id}
            picked={picked === p.id}
            label={p.label}
            hint={p.hint}
            names={p.modes.map((m) => m.name.trim())}
            onPick={() => {
              set(fresh(p.modes));
              setOpen(null);
            }}
          />
        ))}
      </div>

      {modes.length > 0 && (
        <>
          <p className="mb-2 mt-5 text-xs font-medium uppercase tracking-wide text-fg-3">
            {picked === "own" ? "Your own path" : "The path"}
            {modes.length > 1 ? " · in order" : ""}
          </p>
          <ol>
            {modes.map((m, i) => {
              const last = i === modes.length - 1;
              const isOpen = open === m.id;
              const tab = isOpen ? 0 : -1;
              return (
                <li key={m.id} className="mode-node flex gap-3">
                  <div className="flex flex-col items-center">
                    <span className={clsx("flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold", i === 0 ? "mode-dot-first bg-accent text-background" : "border border-line-strong bg-surface text-fg-2")}>{i + 1}</span>
                    {!last && <span className="mode-line my-1 w-0.5 flex-1 rounded-full" aria-hidden />}
                  </div>
                  <div className={clsx("min-w-0 flex-1", !last && "pb-2")}>
                    <div className={clsx("rounded-xl border bg-surface transition-[border-color,box-shadow] duration-200", isOpen ? "border-accent/60 shadow-pop" : "border-line hover:border-line-strong")}>
                      <div className="flex items-center gap-1 p-1.5 pl-3">
                        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : m.id)}>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium text-fg">{m.name.trim() || "Name them"}</span>
                              {i === 0 && <span className="shrink-0 rounded-md bg-accent/10 px-1.5 py-0.5 text-[11px] font-medium text-accent">{modes.length === 1 ? "Every call" : "Calls start here"}</span>}
                            </span>
                            {!isOpen && <span className="mt-0.5 block truncate text-xs text-fg-3">{m.goal.trim() || "Say what the agent does with them"}</span>}
                          </span>
                          <ChevronDown size={15} className={clsx("shrink-0 text-fg-3 transition-transform duration-200", isOpen && "rotate-180")} aria-hidden />
                        </button>
                        {i > 0 && (
                          <button type="button" className="btn-icon h-8 w-8" aria-label={`Start calls with ${m.name}`} title="Move to the start" onClick={() => set([m, ...modes.filter((x) => x.id !== m.id)])}>
                            <ArrowUp size={14} />
                          </button>
                        )}
                        <button type="button" className="btn-icon h-8 w-8 hover:text-rose-600" aria-label={`Remove ${m.name}`} onClick={() => set(modes.filter((x) => x.id !== m.id))}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                      <div className={clsx("grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none", isOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
                        <div className="overflow-hidden">
                          <div className="space-y-2 border-t border-line px-3 pb-3 pt-2">
                            <label className="block">
                              <span className="label">Name</span>
                              <input className="field h-9" value={m.name} maxLength={60} onChange={(e) => patch(m.id, { name: e.target.value })} placeholder={m.kind === "custom" ? "e.g. Supplier, Receptionist" : "e.g. Office manager"} tabIndex={tab} />
                            </label>
                            {modes.length > 1 && (
                              <label className="block">
                                <span className="label">How it tells it&apos;s them</span>
                                <textarea className="field min-h-14 text-sm" value={m.recognise} maxLength={500} onChange={(e) => patch(m.id, { recognise: e.target.value })} placeholder={m.kind === "custom" ? "They say they're from a supplier, or they're selling something." : "They say they're the owner or the manager."} tabIndex={tab} />
                              </label>
                            )}
                            <label className="block">
                              <span className="label">What it does with them</span>
                              <textarea className="field min-h-20 text-sm" value={m.goal} maxLength={2000} onChange={(e) => patch(m.id, { goal: e.target.value })} placeholder={m.kind === "custom" ? "Take their name and what it's about for the team, and end politely." : "Ask for the owner. If they're out, ask when they'll be in."} tabIndex={tab} />
                            </label>
                          </div>
                        </div>
                      </div>
                    </div>
                    {!last && <p className="mt-1.5 pl-1 text-xs text-fg-3">{out && (m.kind === "gatekeeper" || (m.kind === "custom" && ["decision_maker", "customer"].includes(modes[i + 1].kind))) ? "↓ if they put you through" : "↓ or it may be"}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}

      {modes.length < 6 && (
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-fg-3">{modes.length ? "Add to the path:" : "Or build your own:"}</span>
          {CHIPS.filter((c) => c.kind === "custom" || !used.has(c.kind)).map((c) => (
            <button key={c.kind} type="button" className="mode-chip inline-flex items-center gap-1 rounded-full border border-dashed border-line-strong px-2.5 py-1 text-xs font-medium text-fg-2 hover:border-accent hover:bg-accent/[0.05] hover:text-fg" onClick={() => add(c.kind)} title={MODE_KINDS[c.kind].recognise}>
              <Plus size={12} aria-hidden /> {c.label}
            </button>
          ))}
        </div>
      )}
      <p className="mt-3 text-xs text-fg-3">
        {modes.length === 0
          ? "Pick a starting point, or add people one by one. The first is who picks up."
          : modes.length === 1
            ? `Every call is with ${modes[0].name.trim() || "this person"}. Add Staff if someone else may pick up first.`
            : "The first is who it assumes until it knows. Tap a person to change what the agent says and does with them."}
      </p>
    </div>
  );
}
