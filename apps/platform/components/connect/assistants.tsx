"use client";

// Settings → AI assistants: the address to paste into Claude, what's connected, and what it did.

import { Bot, Check, ChevronLeft, ChevronRight, Copy } from "lucide-react";
import { useState } from "react";
import { relativeTime } from "@outreach/core/format";
import { Confirm } from "@/components/confirm";
import { SettingsCard } from "@/components/settings/settings-ui";
import { Badge } from "@/components/ui";
import { CANT, MAY, didWords, type Permission } from "@/lib/connect";
import { PermissionList } from "./permissions";

export interface AssistantList {
  url: string;
  connections: { id: string; app: string; email: string; mine: boolean; can: Permission[]; connectedAt: string; lastUsedAt: string | null }[];
  uses: { id: string; app: string; email: string; mine: boolean; tool: string; ok: boolean; at: string }[];
  usesTotal: number;
  usesPages: number;
}
const USES_PER_PAGE = 10; // as the API pages them

const STEPS = ["In Claude, find Connectors in the settings and add a custom connector.", "Paste this address and add it.", "Sign in to Minti, pick this business and press Allow."];
const Waiting = () => <div className="px-4 py-4 sm:px-5"><span className="skeleton block h-4 w-48 rounded" /></div>;

export function Assistants({ data, showWho, page, onPage, onDisconnect, onCan }: { data: AssistantList | null; showWho: boolean; page: number; onPage: (page: number) => void; onDisconnect: (id: string) => void; onCan: (id: string, can: Permission[]) => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!data) return;
    await navigator.clipboard.writeText(data.url).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <>
      <SettingsCard title="Connect Claude" description={`Then ask it things like “how did this week's calls go?” or “make an agent that books test drives”. ${CANT}`}>
        <div className="px-4 py-4 sm:px-5">
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-subtle px-2.5 py-2 font-mono text-sm">{data?.url ?? "…"}</code>
            <button type="button" className="btn-secondary shrink-0" disabled={!data} onClick={() => void copy()}>
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <ol className="mt-4 space-y-2">
            {STEPS.map((s, i) => (
              <li key={s} className="flex items-start gap-2.5 text-sm text-fg-2">
                <span className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-line-strong font-mono text-xs">{i + 1}</span> {s}
              </li>
            ))}
          </ol>
        </div>
      </SettingsCard>

      <SettingsCard title="Connected">
        {!data ? (
          <Waiting />
        ) : data.connections.length === 0 ? (
          <div className="flex items-center gap-3 px-4 py-5 sm:px-5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-subtle text-fg-3"><Bot size={15} aria-hidden /></span>
            <p className="text-sm text-fg-3">Nothing connected yet.</p>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {data.connections.map((c) => (
              <li key={c.id} className="px-4 py-3 sm:px-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{c.app}</div>
                    <div className="truncate text-sm text-fg-3">{showWho && `${c.mine ? "You" : c.email} · `}{c.lastUsedAt ? `Used ${relativeTime(c.lastUsedAt)}` : `Connected ${relativeTime(c.connectedAt)}`}</div>
                  </div>
                  <Confirm
                    trigger={<button type="button" className="btn-secondary shrink-0">Disconnect</button>}
                    title={`Disconnect ${c.app}?`}
                    body="It can't see this workspace any more. You can connect it again later."
                    action="Disconnect"
                    danger
                    onConfirm={() => onDisconnect(c.id)}
                  />
                </div>
                {c.mine ? (
                  <div className="mt-2 border-t border-line pt-1"><PermissionList can={c.can} onChange={(can) => onCan(c.id, can)} /></div>
                ) : (
                  <p className="mt-1 text-sm text-fg-3">{MAY.filter((m) => c.can.includes(m.id)).map((m) => m.label).join(" · ") || "Can only look"}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      {data && data.uses.length > 0 && (
        <SettingsCard title="What it did" description="Newest first, from the last 90 days.">
          <ul className="divide-y divide-line">
            {data.uses.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm sm:px-5">
                <span className="flex min-w-0 items-center gap-2"><span className="truncate">{didWords(u.tool)}</span>{!u.ok && <Badge tone="gray">Didn&apos;t work</Badge>}</span>
                <span className="shrink-0 text-fg-3">{showWho && <span className="hidden sm:inline">{u.app}, {u.mine ? "you" : u.email} · </span>}{relativeTime(u.at)}</span>
              </li>
            ))}
          </ul>
          {data.usesPages > 1 && (
            <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 sm:px-5">
              <span className="text-sm tabular-nums text-fg-3">{(page - 1) * USES_PER_PAGE + 1}–{Math.min(page * USES_PER_PAGE, data.usesTotal)} of {data.usesTotal.toLocaleString()}</span>
              <div className="flex gap-2">
                <button type="button" className="btn-secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={14} aria-hidden /> Newer</button>
                <button type="button" className="btn-secondary" disabled={page >= data.usesPages} onClick={() => onPage(page + 1)}>Older <ChevronRight size={14} aria-hidden /></button>
              </div>
            </div>
          )}
        </SettingsCard>
      )}
    </>
  );
}
