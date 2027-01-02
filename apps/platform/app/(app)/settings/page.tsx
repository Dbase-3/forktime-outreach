"use client";

import { Check, Copy, Phone, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { currencyOf, onFreePlan } from "@outreach/core/billing";
import { agentsOn, namesOf } from "@outreach/core/numbers";
import { countryOfZone } from "@outreach/core/phone";
import { allTimezones, offsetLabel, zoneName } from "@outreach/core/timezones";
import type { WorkspaceSettings } from "@outreach/core/types";
import { useBilling } from "@/components/billing";
import { ManagersOnly, SettingRow, SettingsCard, SettingsTitle } from "@/components/settings/settings-ui";
import { Badge } from "@/components/ui";
import { helpMailto } from "@/lib/help";
import { countryName, currencyName } from "@/lib/settings-words";
import { update, useApp, useCanManage } from "@/lib/store";

const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member" };

export default function GeneralSettings() {
  const app = useApp();
  const { settings } = app;
  const locked = !useCanManage();
  const set = (patch: Partial<WorkspaceSettings>) => update((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
  // Every zone, as on /welcome and the agent's Config; the saved one is kept even if this browser doesn't list it (review W10).
  const zones = useMemo(() => allTimezones(), []);
  const zoneList = zones.includes(settings.timezone) ? zones : [settings.timezone, ...zones];
  const now = useClock(settings.timezone);
  const country = countryOfZone(settings.timezone);

  return (
    <div className="space-y-5">
      <SettingsTitle note={locked ? undefined : "Changes save as you type."} />
      {locked && <ManagersOnly />}

      <SettingsCard title="Business" description="How your agents introduce the business, and the clock everything runs on.">
        <fieldset disabled={locked} className="min-w-0">
          <SettingRow
            label="Business name"
            htmlFor="business-name"
            description="Agents say this name on calls, unless an agent speaks for another business."
          >
            <input id="business-name" className="field" value={settings.businessName} onChange={(e) => set({ businessName: e.target.value })} />
          </SettingRow>
          <SettingRow label="Time zone" htmlFor="time-zone" description={now ? <>It&apos;s {now} there now. Calling hours, reports and agents&apos; dates follow it.</> : "Calling hours, reports and agents' dates follow it."}>
            <select id="time-zone" className="field" value={settings.timezone} onChange={(e) => set({ timezone: e.target.value })}>
              {zoneList.map((z) => <option key={z} value={z}>{zoneName(z)} · {offsetLabel(z)}</option>)}
            </select>
          </SettingRow>
          <SettingRow label="Country and currency" description="From the time zone: phone numbers written without a country code are read as this country's, and the plan is charged in this currency.">
            {/* Names, not codes ("AU", "AUD" meant nothing to someone who has never seen them). */}
            <div className="text-sm text-fg-2">{countryName(country)} · {currencyName(currencyOf(country))}</div>
          </SettingRow>
        </fieldset>
      </SettingsCard>

      <NumbersCard />

      <SettingsCard title="Workspace">
        <SettingRow label="Your role" description={<>What you can change here. <Link href="/settings/team" className="text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg">See the roles</Link></>}>
          <Badge tone={app.workspace.role === "member" ? "gray" : "brand"}>{ROLE_LABEL[app.workspace.role] ?? app.workspace.role}</Badge>
        </SettingRow>
        <SettingRow label="Workspace ID" description={<>Our team may ask for it when you need help. <a href={helpMailto(app.workspace.id)} className="text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg">Email us</a></>}>
          <CopyText text={app.workspace.id} />
        </SettingRow>
      </SettingsCard>
    </div>
  );
}

/** The workspace's numbers and the agent on each; an empty workspace gets the way to its first. */
function NumbersCard() {
  const app = useApp();
  const numbers = app.numbers.filter((n) => !n.sample);
  // The free plan has no number (the button below opens the upgrade), so it mustn't say "your plan comes with one".
  const { data: billing } = useBilling();
  return (
    <SettingsCard
      title="Phone numbers"
      description="Your agents call from these. Agents can share one; who answers each is picked on Numbers."
      action={<Link href="/numbers" className="btn-secondary h-8 px-3 text-sm">Manage</Link>}
    >
      {numbers.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
          <p className="text-sm text-fg-3">{!billing ? "No phone numbers yet." : onFreePlan(billing) ? "No phone numbers yet. They come with the Minti plan; the first one is included." : "No phone numbers yet. Your plan comes with one."}</p>
          <Link href="/numbers" className="btn-secondary h-8 px-3 text-sm"><Plus size={14} /> Get a number</Link>
        </div>
      ) : (
        <ul>
          {numbers.map((n) => {
            const on = agentsOn(app.flows, n.id);
            return (
              <li key={n.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 sm:px-5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-subtle text-fg-3"><Phone size={13} aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-sm">{n.display}</span>
                  <span className="block text-xs text-fg-3">{n.shared ? `Shared Minti line · ${n.outboundOnly ? "it can ring people, but calls to it aren't answered" : "makes and answers calls"}` : n.kind === "tollfree" ? "Toll-free" : n.kind === "mobile" ? "Mobile" : "Local"}</span>
                </span>
                {on.length ? (
                  <Link href={on.length === 1 ? `/agents/${on[0].id}` : "/numbers"} className="min-w-0 truncate text-sm text-fg-2 hover:text-fg">{namesOf(on)}</Link>
                ) : (
                  <span className="text-sm text-fg-3">Not in use</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </SettingsCard>
  );
}

function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="flex w-full items-center justify-between gap-2 rounded-lg border border-line bg-subtle px-3 py-2 text-left font-mono text-xs text-fg-2 transition hover:bg-muted"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      aria-label={copied ? "Copied" : "Copy workspace ID"}
    >
      <span className="truncate">{text}</span>
      {copied ? <Check size={14} className="shrink-0 text-emerald-700 dark:text-emerald-400" /> : <Copy size={14} className="shrink-0 text-fg-3" />}
    </button>
  );
}

/** "Thu 2:51 pm" in a zone, ticking each minute (null before mount, so the server and browser agree). */
function useClock(zone: string): string | null {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (!now) return null;
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone: zone, weekday: "short", hour: "numeric", minute: "2-digit" }).format(now);
  } catch {
    return null;
  }
}
