"use client";

// What an assistant may do beyond looking, one switch each: on the Allow page and in Settings → AI assistants.

import { Toggle } from "@/components/ui";
import { MAY, type Permission } from "@/lib/connect";

export function PermissionList({ can, onChange, disabled }: { can: Permission[]; onChange: (next: Permission[]) => void; disabled?: boolean }) {
  return (
    <ul className="divide-y divide-line">
      {MAY.map((m) => (
        <li key={m.id} className="flex items-center justify-between gap-4 py-2.5">
          <div className="min-w-0">
            <div className="text-sm font-medium">{m.label}</div>
            <div className="text-sm text-fg-3">{m.hint}</div>
          </div>
          <Toggle checked={can.includes(m.id)} disabled={disabled} label={m.label} onChange={(on) => onChange(on ? [...can, m.id] : can.filter((x) => x !== m.id))} />
        </li>
      ))}
    </ul>
  );
}
