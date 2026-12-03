// The picture on a template's card (owner 2026-12-04: "can we have icons with each template?").
// Templates name their picture (`icon` in @outreach/core/templates); this maps it to an icon and a tile colour.
// The colours are the workflow steps' own tints (components/flow/meta.tsx), so nothing new to read.

import clsx from "clsx";
import { CalendarCheck, Globe, PhoneIncoming, Receipt, Star, UserPlus, Wrench, type LucideIcon } from "lucide-react";
import type { FlowTemplate, TemplateIcon as IconName } from "@outreach/core/templates";

const ICONS: Record<IconName, { icon: LucideIcon; tint: string }> = {
  website: { icon: Globe, tint: "bg-accent/10 text-accent" },
  lead: { icon: UserPlus, tint: "bg-accent/10 text-accent" },
  service: { icon: Wrench, tint: "bg-sky-500/10 text-sky-600 dark:text-sky-400" },
  feedback: { icon: Star, tint: "bg-sky-500/10 text-sky-600 dark:text-sky-400" },
  calendar: { icon: CalendarCheck, tint: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  desk: { icon: PhoneIncoming, tint: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  invoice: { icon: Receipt, tint: "bg-amber-500/10 text-amber-800 dark:text-amber-400" },
};

export function TemplateIcon({ template, className }: { template: FlowTemplate; className?: string }) {
  const { icon: Icon, tint } = ICONS[template.icon];
  return (
    <span aria-hidden className={clsx("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", tint, className)}>
      <Icon size={17} />
    </span>
  );
}
