"use client";

import { CallingHoursCard } from "@/components/settings/calling-hours";
import { DoNotCallCard } from "@/components/settings/do-not-call";
import { ManagersOnly, SettingsTitle } from "@/components/settings/settings-ui";
import { useCanManage } from "@/lib/store";

export default function CallingSettings() {
  const locked = !useCanManage();
  return (
    <div className="space-y-5">
      <SettingsTitle note={locked ? undefined : "Changes save as you type."} />
      {locked && <ManagersOnly />}
      <CallingHoursCard locked={locked} />
      <DoNotCallCard locked={locked} />
    </div>
  );
}
