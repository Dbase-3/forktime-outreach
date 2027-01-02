"use client";

// Who answers calls to a number (owner 2027-01-02: agents share a number, so calls out can come from any of them,
// but a call in needs one answer). One of the agents on the number, or nobody; picking saves at once. Shown on the
// agent's Overview under its number, and in the number's row on Numbers.

import { useState } from "react";
import { RING_BACK_DAYS, agentsOn, answererOf } from "@outreach/core/numbers";
import type { PhoneNumber } from "@outreach/core/types";
import { setWhoAnswers } from "@/lib/actions";
import { useApp } from "@/lib/store";

const week = RING_BACK_DAYS === 7 ? "a week" : `${RING_BACK_DAYS} days`;

export function WhoAnswers({ number, compact }: { number: PhoneNumber; /** In a table row: a small label, no explanation. */ compact?: boolean }) {
  const app = useApp();
  const [saving, setSaving] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const on = agentsOn(app.flows, number.id);
  const who = answererOf(number, app.flows);
  if (!on.length) return null;
  const pick = async (id: string) => {
    setSaving(id);
    setProblem(null);
    try {
      await setWhoAnswers(number.id, id || null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That couldn't be saved. Try again.");
    } finally {
      setSaving(null);
    }
  };
  return (
    <div>
      <label className="block">
        <span className={compact ? "mb-1 block text-xs text-fg-3" : "label"}>{compact ? "Calls to it are answered by" : "Who answers calls to this number?"}</span>
        <select className={compact ? "field h-8" : "field"} value={saving ?? who?.id ?? ""} disabled={saving !== null} onChange={(e) => void pick(e.target.value)}>
          {on.map((f) => <option key={f.id} value={f.id}>{f.name.trim() || "Unnamed agent"}{f.status === "live" ? "" : " (not live yet)"}</option>)}
          <option value="">Nobody</option>
        </select>
      </label>
      {!compact && (
        <p className="mt-1.5 text-xs text-fg-3">
          {!who
            ? "Callers hear that this number isn't taking calls right now."
            : who.status !== "live"
              ? `Calls are answered once ${who.name.trim() || "it"} is live.`
              : on.length > 1
                ? `If another agent on this number called someone and they ring back within ${week}, that agent answers instead.`
                : "Pick Nobody if this number is only for making calls."}
        </p>
      )}
      {problem && <p className="mt-1 text-xs text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
    </div>
  );
}
