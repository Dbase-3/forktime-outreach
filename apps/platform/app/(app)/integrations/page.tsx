"use client";

// Compact catalog: logo, name, one line, a small button. Connected tools show
// a green dot and their account; tapping any card opens its drawer. Only the
// tools that really connect are listed (AVAILABLE_INTEGRATIONS, owner 2026-11-28).

import clsx from "clsx";
import { Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AVAILABLE_INTEGRATIONS, CATEGORIES, type IntegrationCategory } from "@outreach/core/integrations";
import { takeFromAddress } from "@/lib/from-link";
import { useApp, useCanManage } from "@/lib/store";
import { ConnectSheet, IntegrationLogo, useSignInReady } from "@/components/integrations";
import { Notice, PageHeader } from "@/components/ui";

type Filter = "all" | "connected" | IntegrationCategory;

export default function IntegrationsPage() {
  const { integrations } = useApp();
  const canManage = useCanManage(); // members can look, not connect
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  // Back from signing in with Google or Microsoft (?connected=…, ?signin_error=…, ?signin=cancelled).
  const router = useRouter();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    const asked = takeFromAddress(["connect"], (p) => p.get("connect")); // a link to connect one tool (core app-links.ts)
    if (AVAILABLE_INTEGRATIONS.some((i) => i.id === asked)) setOpenId(asked);
    const params = new URLSearchParams(window.location.search);
    const done = params.get("connected");
    const failed = params.get("signin_error");
    if (!done && !failed && !params.get("signin")) return;
    if (done) {
      setNotice({ ok: true, text: `${AVAILABLE_INTEGRATIONS.find((i) => i.id === done)?.name ?? "It"} is connected. Check which calendar calls book into and when.` });
      setOpenId(done);
    } else setNotice({ ok: false, text: failed ? `It didn't connect: ${failed}` : "The sign-in was cancelled, so nothing was connected." });
    router.replace("/integrations");
  }, [router]);
  // Sign-in calendars this server isn't set up for aren't offered (a connected one always shows).
  const ready = useSignInReady();
  const catalog = AVAILABLE_INTEGRATIONS.filter((i) => !i.oauth || (ready ?? []).includes(i.id) || integrations.some((c) => c.id === i.id && c.connected));
  const connected = (id: string) => integrations.find((i) => i.id === id && i.connected);
  const q = query.trim().toLowerCase();
  const inFilter = (f: Filter) => (i: (typeof catalog)[number]) => (f === "all" ? true : f === "connected" ? Boolean(connected(i.id)) : i.category === f);
  const shown = catalog.filter(inFilter(filter)).filter((i) => !q || `${i.name} ${i.blurb}`.toLowerCase().includes(q));
  // Only categories that have something in them.
  const chips: { id: Filter; label: string }[] = [{ id: "all", label: "All" }, { id: "connected", label: "Connected" }, ...CATEGORIES.filter((c) => catalog.some((i) => i.category === c.id))];
  // A handful of cards needs no search box or filters: they only show once there's more than a screenful.
  const findable = catalog.length > 6;

  return (
    <div>
      <PageHeader title="Integrations" subtitle="Connect the tools you already use. Agents read from them during calls and write results back." />
      {notice && (
        <Notice className="mb-4" tone={notice.ok ? "ok" : "danger"}>
          {notice.text}
        </Notice>
      )}
      {findable && (
        <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0 sm:pb-0">
            {chips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setFilter(chip.id)}
                className={clsx("flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors", filter === chip.id ? "border-fg bg-fg text-background" : "border-line bg-surface text-fg-2 hover:border-line-strong")}
              >
                {chip.label}
                <span className={clsx("font-mono text-xs", filter === chip.id ? "text-background/70" : "text-fg-4")}>{catalog.filter(inFilter(chip.id)).length}</span>
              </button>
            ))}
          </div>
          <div className="relative lg:w-64">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-4" />
            <input className="field pl-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search integrations" aria-label="Search integrations" />
          </div>
        </div>
      )}

      {shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line-strong p-8 text-center text-sm text-fg-3">
          {filter === "connected" && !q ? "Nothing connected yet." : <>Nothing matches &ldquo;{query}&rdquo;.</>}
        </p>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((info) => {
            const conn = connected(info.id);
            return (
              <button
                key={info.id}
                type="button"
                onClick={() => setOpenId(info.id)}
                className={clsx("group flex items-center gap-3 rounded-xl border bg-surface p-3 text-left transition-colors hover:border-line-strong", conn ? "border-emerald-500/40" : "border-line")}
              >
                <IntegrationLogo info={info} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {info.name}
                    {conn && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-label="Connected" />}
                  </span>
                  <span className="mt-0.5 line-clamp-2 block text-xs leading-snug text-fg-3">{conn?.account ?? info.blurb}</span>
                </span>
                {/* Members can't connect, so "Not connected" is plain text: dressed like the Connect button it looked pressable. */}
                {!conn && !canManage ? (
                  <span className="shrink-0 text-xs text-fg-3">Not connected</span>
                ) : (
                  <span className={clsx("shrink-0 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors", conn ? "border-emerald-500/30 text-emerald-700 dark:text-emerald-400" : "border-line text-fg-2 group-hover:border-line-strong group-hover:text-fg")}>
                    {conn ? "Connected" : "Connect"}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {/* The way out for a tool that isn't listed. */}
      <p className="mt-5 text-sm text-fg-3">
        Using something else? Send each finished call to Zapier, Make or your own system from{" "}
        <Link href="/settings/webhooks" className="text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg">Settings → Webhooks</Link>.
      </p>
      <ConnectSheet id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
