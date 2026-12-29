"use client";

// Settings (owner 2026-12-11: "the settings page feels like a form"): one page per area, picked from a menu on the
// left (a row of tabs on phones), each area a few cards of rows: what the setting does on the left, its control on
// the right. Edits still save as you type (lib/store.ts).

import clsx from "clsx";
import { Bell, Bot, CreditCard, PhoneCall, Settings2, Users, Webhook, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export interface SettingsPage {
  href: string;
  label: string;
  icon: LucideIcon;
  /** One line under the page's title. */
  blurb: string;
}

export const SETTINGS_PAGES: { group: string; pages: SettingsPage[] }[] = [
  {
    group: "Workspace",
    pages: [
      { href: "/settings", label: "General", icon: Settings2, blurb: "Your business, its time zone and its phone numbers." },
      { href: "/settings/calling", label: "Calling", icon: PhoneCall, blurb: "When calls go out, and who is never called." },
      { href: "/settings/team", label: "Team", icon: Users, blurb: "Who works in this workspace and what they can change." },
      { href: "/settings/notifications", label: "Notifications", icon: Bell, blurb: "The emails you get after calls, and who gets them." },
      { href: "/settings/webhooks", label: "Webhooks", icon: Webhook, blurb: "Send every finished call to another app, like Zapier or Make. For whoever set that up for you." },
      { href: "/settings/assistants", label: "AI assistants", icon: Bot, blurb: "Let Claude look things up, build agents and set campaigns up in this workspace for you." },
    ],
  },
  {
    group: "Account",
    pages: [
      { href: "/settings/billing", label: "Plan and usage", icon: CreditCard, blurb: "Your plan, this month's minutes and your phone numbers." },
    ],
  },
];

const ALL = SETTINGS_PAGES.flatMap((g) => g.pages);

/** The settings page a path belongs to (the longest href that matches). */
export function settingsPageOf(pathname: string): SettingsPage {
  return [...ALL].sort((a, b) => b.href.length - a.href.length).find((p) => pathname === p.href || pathname.startsWith(`${p.href}/`)) ?? ALL[0];
}

/** Brings the current tab into the scrolling row's view (only sideways: the page itself doesn't move). */
function showCurrent(el: HTMLAnchorElement | null) {
  const row = el?.parentElement;
  if (!el || !row || row.scrollWidth <= row.clientWidth) return;
  const left = el.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
  row.scrollLeft = left - (row.clientWidth - el.offsetWidth) / 2;
}

export function SettingsNav() {
  const pathname = usePathname();
  const current = settingsPageOf(pathname);
  return (
    <nav aria-label="Settings">
      {/* Phones and tablets: one row that scrolls sideways, edge to edge like Home's quick actions (wrapped, it took
          three rows). The page you're on is scrolled into view, so "Plan and usage" is never left off screen. */}
      <div className="-mx-4 flex gap-1 overflow-x-auto border-b border-line px-4 pb-2 md:hidden">
        {ALL.map((p) => (
          <Link
            key={p.href}
            href={p.href}
            ref={p === current ? showCurrent : undefined}
            aria-current={p === current ? "page" : undefined}
            className={clsx("flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm transition", p === current ? "bg-muted font-medium text-fg" : "text-fg-3 hover:text-fg")}
          >
            <p.icon size={14} aria-hidden />
            {p.label}
          </Link>
        ))}
      </div>
      {/* Larger screens: a menu down the left that stays put. */}
      <div className="sticky top-6 hidden space-y-5 md:block">
        {SETTINGS_PAGES.map((g) => (
          <div key={g.group}>
            <div className="eyebrow mb-1.5 px-2.5">{g.group}</div>
            <ul className="space-y-0.5">
              {g.pages.map((p) => (
                <li key={p.href}>
                  <Link
                    href={p.href}
                    aria-current={p === current ? "page" : undefined}
                    className={clsx("flex h-8 items-center gap-2 rounded-md px-2.5 text-sm transition", p === current ? "bg-muted font-medium text-fg" : "text-fg-2 hover:bg-subtle hover:text-fg")}
                  >
                    <p.icon size={15} className={p === current ? "text-fg" : "text-fg-3"} aria-hidden />
                    {p.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

/** The page's own title and one line, from the menu. `note` is a quiet second line (e.g. that the page saves by itself). */
export function SettingsTitle({ actions, note }: { actions?: ReactNode; note?: ReactNode }) {
  const page = settingsPageOf(usePathname());
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold tracking-[-0.02em]">{page.label}</h2>
        <p className="mt-0.5 text-sm text-fg-3">{page.blurb}</p>
        {note && <p className="mt-1 text-xs text-fg-3">{note}</p>}
      </div>
      {actions}
    </div>
  );
}

/** A card of settings: a title row, then rows divided by hairlines (or anything else). */
export function SettingsCard({ title, description, action, children, footer, className }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; footer?: ReactNode; className?: string }) {
  return (
    <section className={clsx("overflow-hidden rounded-xl border border-line bg-surface", className)}>
      <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-5">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{title}</h3>
          {description && <p className="mt-0.5 text-sm text-fg-3">{description}</p>}
        </div>
        {action}
      </div>
      <div>{children}</div>
      {footer && <div className="border-t border-line bg-subtle/60 px-4 py-3 text-sm text-fg-3 sm:px-5">{footer}</div>}
    </section>
  );
}

/** One setting: what it is and does on the left, its control on the right (stacked on phones). */
export function SettingRow({ label, description, children, htmlFor, stack }: { label: string; description?: ReactNode; children: ReactNode; htmlFor?: string; stack?: boolean }) {
  return (
    <div className={clsx("grid gap-3 border-b border-line px-4 py-4 last:border-0 sm:px-5", !stack && "sm:grid-cols-[minmax(0,1fr)_minmax(0,300px)] sm:items-center sm:gap-6")}>
      <div className="min-w-0">
        {htmlFor ? <label htmlFor={htmlFor} className="text-sm font-medium">{label}</label> : <div className="text-sm font-medium">{label}</div>}
        {description && <div className="mt-0.5 text-sm text-fg-3">{description}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Shown above the cards a member can't change. */
export function ManagersOnly() {
  return <p className="mb-4 rounded-lg bg-subtle px-3.5 py-2.5 text-sm text-fg-2">Only owners and admins can change these. You can see them.</p>;
}
