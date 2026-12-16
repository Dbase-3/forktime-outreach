import type { ReactNode } from "react";
import { PageHeader } from "@/components/ui";
import { SettingsNav } from "@/components/settings/settings-ui";

export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="max-w-5xl">
      <PageHeader title="Settings" />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 md:grid-cols-[188px_minmax(0,1fr)] md:gap-10">
        <SettingsNav />
        <div className="min-w-0 max-w-3xl">{children}</div>
      </div>
    </div>
  );
}
