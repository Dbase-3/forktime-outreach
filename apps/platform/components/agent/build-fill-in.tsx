"use client";

// "Fill in your details": the blanks a document left (ABN, call-back number…). Only the ones still empty on the
// agent are listed (the list is fixed when the section opens, so a blank doesn't vanish while it's being typed),
// the first few at a time (owner 2026-12-03: 15 fields at once was too much), the ones the agent says on calls
// first. Each value is saved on its own route (PUT …/agents/:id/facts: it works any time, and is the one edit the
// API takes while the agent is being built or practised), a moment after typing stops and when the box is left.

import { AlertTriangle, Check, CheckCircle2, ChevronDown, Loader2 } from "lucide-react";
import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FillIn } from "@outreach/core/agent-build";
import type { Flow } from "@outreach/core/types";
import { saveFacts } from "@/lib/actions";
import { FILL_INS_FIRST, fillInTag, fillInsLeft } from "@/lib/agent-build";
import { findFact, setFactValue } from "@/lib/facts";
import { nowIso, update, useApp } from "@/lib/store";
import { Skeleton } from "../skeleton";
import { Badge } from "../ui";
import { Heading } from "./report-parts";

const SAVE_AFTER_MS = 800;

export function FillInSection({ items, flow, locked, title = "Fill in your details", wide }: {
  items: FillIn[];
  flow: Flow | undefined;
  /** The agent is being built or practised: a blank it doesn't have yet has to wait. */
  locked?: boolean;
  title?: string;
  /** Two columns from `sm` up (the report page); one column in a panel. */
  wide?: boolean;
}) {
  // Which blanks to show: the ones empty when the section opened (and again if the report changes).
  const signature = items.map((i) => i.key).join("|");
  const [opened, setOpened] = useState<{ signature: string; keys: string[] } | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (flow && opened?.signature !== signature) setOpened({ signature, keys: fillInsLeft(items, flow.facts).map((i) => i.key) });
  }, [flow, opened, signature, items]);

  const ready = flow && opened?.signature === signature ? opened : null;
  const listed = ready ? ready.keys.flatMap((key) => items.find((i) => i.key === key) ?? []) : [];
  const left = flow ? fillInsLeft(items, flow.facts).length : items.length;
  const shown = all ? listed : listed.slice(0, FILL_INS_FIRST);

  return (
    <section id="report-details" className="scroll-mt-20">
      <Heading
        title={title}
        sub="Your document left these blank. The agent says them on calls; they're kept under Config → Business facts."
        aside={left ? <Badge tone="amber">{left} left</Badge> : <Badge tone="green"><Check size={11} aria-hidden /> All filled in</Badge>}
      />
      {!flow || !ready ? (
        <div className={clsx("grid gap-2", wide && "sm:grid-cols-2")} aria-busy>
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
        </div>
      ) : listed.length === 0 ? (
        <p className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 text-sm text-fg">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
          Nothing left to fill in. You can change any of them in the agent, under Config → Business facts.
        </p>
      ) : (
        <>
          <ul className={clsx("grid gap-2", wide && "sm:grid-cols-2")}>
            {shown.map((item) => (
              <FillInRow key={item.key} item={item} flow={flow} locked={locked} />
            ))}
          </ul>
          {listed.length > FILL_INS_FIRST && !all && (
            <button type="button" className="btn-ghost mt-2 h-8 px-2.5" onClick={() => setAll(true)}>
              <ChevronDown size={14} aria-hidden /> Show all {listed.length}
            </button>
          )}
        </>
      )}
    </section>
  );
}

type Saved = { state: "idle" } | { state: "saving" } | { state: "saved" } | { state: "error"; message: string };

function FillInRow({ item, flow, locked }: { item: FillIn; flow: Flow; locked?: boolean }) {
  const app = useApp();
  const fact = findFact(flow.facts, item);
  const key = fact?.key ?? item.key;
  const known = Boolean(fact);
  const stored = fact?.value ?? "";
  const tag = fillInTag(item);
  const [value, setValue] = useState(stored);
  const [saved, setSaved] = useState<Saved>({ state: "idle" });
  const now = useRef({ value: stored, sent: stored, touched: false, busy: false, again: false });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const taken = useRef<string[]>([]);
  taken.current = app.fieldDefs.map((d) => d.key);

  // Until it's typed in, the box follows the agent (a build may fill a fact in itself).
  useEffect(() => {
    if (now.current.touched) return;
    now.current.value = now.current.sent = stored;
    setValue(stored);
  }, [stored]);

  // One save at a time, so an older value can never land after a newer one; what was typed meanwhile goes next.
  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const n = now.current;
    if (n.busy) {
      n.again = true;
      return;
    }
    const sending = n.value;
    if (sending === n.sent) return;
    if (!known) {
      // An older build's blank the agent has no fact for yet: the facts route only takes facts that exist, so it's
      // added like any edit in Config (which a build in progress would refuse: it waits for that).
      if (locked) return setSaved({ state: "error", message: "The agent doesn't have this one yet. Fill it in when the practice calls finish." });
      update((s) => ({ ...s, flows: s.flows.map((f) => (f.id === flow.id ? { ...f, facts: setFactValue(f.facts ?? [], item, sending, taken.current), updatedAt: nowIso() } : f)) }));
      n.sent = sending;
      return setSaved({ state: "saved" });
    }
    n.busy = true;
    setSaved({ state: "saving" });
    try {
      const facts = await saveFacts(flow.id, { [key]: sending });
      n.sent = sending;
      const kept = facts.find((f) => f.key === key)?.value === sending;
      setSaved(kept ? { state: "saved" } : { state: "error", message: "That wasn't kept. Fill it in under Config → Business facts." });
    } catch (err) {
      setSaved({ state: "error", message: err instanceof Error ? err.message : "Couldn't save. Try again." });
    } finally {
      n.busy = false;
      if (n.again) {
        n.again = false;
        void saveRef.current();
      }
    }
  }, [flow.id, key, known, locked, item]);

  // Closing the panel or leaving the page mid-typing still saves what was typed.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => void saveRef.current(), []);

  const change = (next: string) => {
    now.current.value = next;
    now.current.touched = true;
    setValue(next);
    setSaved((s) => (s.state === "saving" ? s : { state: "idle" }));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
  };

  const filled = Boolean(value.trim()) && saved.state !== "error";
  return (
    <li className="flex flex-col rounded-xl border border-line bg-surface p-3.5">
      <label className="flex flex-1 flex-col">
        <span className="flex items-start justify-between gap-2">
          <span className="text-sm font-medium text-fg">{item.label}</span>
          {filled ? <Check size={16} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-label="Filled in" /> : tag && <span className="shrink-0"><Badge tone={item.when === "calls" ? "amber" : "gray"}>{tag}</Badge></span>}
        </span>
        {item.why && <span className="mt-1 block flex-1 text-xs leading-relaxed text-fg-3">{item.why.replace(/^./, (c) => c.toUpperCase())}</span>}
        <input className="field mt-2.5" value={value} maxLength={2000} placeholder={item.example ? `e.g. ${item.example}` : undefined} onChange={(e) => change(e.target.value)} onBlur={() => void save()} />
      </label>
      <div className="mt-1.5 flex min-h-[18px] flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
        <code className="font-mono text-fg-3">{`{${key}}`}</code>
        <span role="status" aria-live="polite">
          {saved.state === "saving" && <span className="inline-flex items-center gap-1 text-fg-3"><Loader2 size={12} className="animate-spin" aria-hidden /> Saving…</span>}
          {saved.state === "saved" && <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><Check size={12} aria-hidden /> Saved</span>}
          {saved.state === "error" && <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-400"><AlertTriangle size={12} aria-hidden /> {saved.message}</span>}
        </span>
      </div>
    </li>
  );
}
