"use client";

// Calling hours as a week you can see: one bar per day with the calling window shaded, the day names toggle a day
// on or off, and From / Until set the window for every day (the workspace has one window). Until only offers hours
// after From, and moving From past Until moves Until with it, so the day can't end before it starts.

import clsx from "clsx";
import { WEEKDAYS, hourLabel } from "@outreach/core/format";
import type { WorkspaceSettings } from "@outreach/core/types";
import { callingHoursLabel, endLabel, windowHours } from "@/lib/settings-text";
import { endAfterStart, untilHours } from "@/lib/settings-words";
import { update, useApp } from "@/lib/store";
import { SettingRow, SettingsCard } from "./settings-ui";

const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];
const TICKS = [0, 6, 12, 18, 24];

export function CallingHoursCard({ locked }: { locked: boolean }) {
  const { settings } = useApp();
  const set = (patch: Partial<WorkspaceSettings>) => update((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
  const { callingDays: days, callingStart: start, callingEnd: end } = settings;
  const ok = days.length > 0 && windowHours(start, end) > 0;
  const toggle = (d: number) => set({ callingDays: days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => a - b) });

  return (
    <SettingsCard
      title="Calling hours"
      description="When your agents may ring people. Each person is called inside these hours in their own time zone. Answering calls isn't affected, and a campaign set to call any time ignores them."
      footer={<span className={ok ? "text-fg-2" : "text-amber-800 dark:text-amber-400"} role="status">{callingHoursLabel(days, start, end)}</span>}
    >
      <fieldset disabled={locked} className="min-w-0">
        <div className="px-4 py-4 sm:px-5">
          <div className="relative ml-14 mb-1.5 h-4 font-mono text-2xs text-fg-3" aria-hidden>
            {TICKS.map((h) => (
              <span key={h} className={clsx("absolute whitespace-nowrap", h === 0 ? "" : h === 24 ? "-translate-x-full" : "-translate-x-1/2")} style={{ left: `${(h / 24) * 100}%` }}>
                {h % 24 === 0 ? "12 am" : h === 12 ? "noon" : hourLabel(h)}
              </span>
            ))}
          </div>
          <ul className="space-y-1.5">
            {MONDAY_FIRST.map((d) => {
              const on = days.includes(d);
              return (
                <li key={d} className="flex items-center gap-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={`Call on ${WEEKDAYS[d]}`}
                    onClick={() => toggle(d)}
                    className={clsx("h-7 w-11 shrink-0 rounded-md border text-xs font-medium transition disabled:cursor-not-allowed", on ? "border-accent bg-accent/10 text-accent" : "border-line text-fg-3 hover:bg-subtle")}
                  >
                    {WEEKDAYS[d]}
                  </button>
                  <div className="relative h-7 flex-1 overflow-hidden rounded-md bg-muted" aria-hidden>
                    {TICKS.slice(1, -1).map((h) => <span key={h} className="absolute inset-y-0 w-px bg-line" style={{ left: `${(h / 24) * 100}%` }} />)}
                    {on && windowHours(start, end) > 0 && (
                      <span
                        className="absolute inset-y-1 rounded bg-accent/80"
                        style={{ left: `${(start / 24) * 100}%`, width: `${(windowHours(start, end) / 24) * 100}%` }}
                      />
                    )}
                    {!on && <span className="absolute inset-0 flex items-center pl-2.5 text-xs text-fg-3">Off</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="border-t border-line">
          <SettingRow label="From" htmlFor="calling-start" description="The first call of the day starts after this.">
            <select id="calling-start" className="field" value={start} onChange={(e) => set({ callingStart: Number(e.target.value), callingEnd: endAfterStart(Number(e.target.value), end) })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
            </select>
          </SettingRow>
          <SettingRow label="Until" htmlFor="calling-end" description="No new calls start after this.">
            <select id="calling-end" className="field" value={end} onChange={(e) => set({ callingEnd: Number(e.target.value) })}>
              {untilHours(start, end).map((h) => <option key={h} value={h}>{endLabel(h)}</option>)}
            </select>
          </SettingRow>
        </div>
      </fieldset>
    </SettingsCard>
  );
}
