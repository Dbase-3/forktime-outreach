"use client";

// A time zone dropdown: every zone the browser knows, "Sydney (Australia) · GMT+11". Extra options (like "Not set"
// or "Skip them") go first. A value the list doesn't have (an older spelling) is kept as the first option.

import { useMemo } from "react";
import { allTimezones, offsetLabel, zoneName } from "@outreach/core/timezones";

export function TimezoneSelect({
  value,
  onChange,
  extra = [],
  className = "field",
  label,
}: {
  value: string;
  onChange: (zone: string) => void;
  extra?: { value: string; label: string }[];
  className?: string;
  label?: string;
}) {
  const zones = useMemo(() => allTimezones(), []);
  const known = zones.includes(value) || extra.some((e) => e.value === value);
  return (
    <select className={className} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      {extra.map((e) => (
        <option key={e.value} value={e.value}>{e.label}</option>
      ))}
      {!known && value && <option value={value}>{zoneLabel(value)}</option>}
      {zones.map((z) => (
        <option key={z} value={z}>{zoneLabel(z)}</option>
      ))}
    </select>
  );
}

/** "Sydney (Australia) · GMT+11". */
export function zoneLabel(zone: string): string {
  const offset = offsetLabel(zone);
  return `${zoneName(zone)}${offset ? ` · ${offset}` : ""}`;
}
