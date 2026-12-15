"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Loader2, Minus, UserPlus, X } from "lucide-react";
import { useState } from "react";
import { Confirm } from "@/components/confirm";
import { SettingsCard, SettingsTitle } from "@/components/settings/settings-ui";
import { Avatar, Badge } from "@/components/ui";
import { ApiError, ws } from "@/lib/api";
import { me, useApp } from "@/lib/store";

type Members = { members: { userId: string; email: string; role: string }[]; invites: { id: string; email: string; role: string }[] };

const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member" };

/** What each role can do (the API's @Roles and useCanManage). */
const ABILITIES: { what: string; member: boolean; admin: boolean; owner: boolean }[] = [
  { what: "Build agents, campaigns and knowledge", member: true, admin: true, owner: true },
  { what: "See calls, contacts and analytics", member: true, admin: true, owner: true },
  { what: "Change settings, numbers and integrations", member: false, admin: true, owner: true },
  { what: "Invite and remove people", member: false, admin: true, owner: true },
  { what: "Pay for the plan and see invoices", member: false, admin: true, owner: true },
  { what: "Change people's roles", member: false, admin: false, owner: true },
];

export default function TeamSettings() {
  const app = useApp();
  const queries = useQueryClient();
  const canManage = app.workspace.role !== "member";
  const { data } = useQuery({ queryKey: ["members", app.workspace.id], queryFn: () => ws<Members>("/members") });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<Members>) => {
    setBusy(true);
    setError(null);
    try {
      queries.setQueryData(["members", app.workspace.id], await fn());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  };
  const myId = me()?.user.id;
  const people = (data?.members.length ?? 0) + (data?.invites.length ?? 0);

  return (
    <div className="space-y-5">
      <SettingsTitle />

      {canManage && (
        <SettingsCard title="Invite someone" description="They get an email and join when they sign in with that address.">
          <form
            className="flex flex-col gap-2 px-4 py-4 sm:flex-row sm:px-5"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const out = await ws<Members>("/invites", { body: { email, role } });
                setEmail("");
                return out;
              });
            }}
          >
            <input className="field flex-1" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@business.com" aria-label="Email to invite" />
            <select className="field sm:w-32" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
              <option value="member">Member</option>
              <option value="admin">Admin</option>
              {app.workspace.role === "owner" && <option value="owner">Owner</option>}
            </select>
            <button type="submit" className="btn-primary" disabled={busy || !email.includes("@")}>{busy ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />} Invite</button>
          </form>
          {error && <p className="px-4 pb-4 text-sm text-rose-700 dark:text-rose-400 sm:px-5">{error}</p>}
        </SettingsCard>
      )}

      <SettingsCard title="People" action={data ? <Badge>{people} {people === 1 ? "person" : "people"}</Badge> : undefined}>
        <ul>
          {(data?.members ?? []).map((m) => (
            <li key={m.userId} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 sm:px-5">
              <Avatar name={m.email.split("@")[0].replace(/[._-]+/g, " ")} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{m.email}{m.userId === myId && <span className="text-fg-3"> (you)</span>}</span>
              </span>
              {app.workspace.role === "owner" && m.userId !== myId ? (
                <select className="field h-8 w-auto py-0 text-sm" value={m.role} onChange={(e) => void run(() => ws<Members>(`/members/${m.userId}`, { method: "PATCH", body: { role: e.target.value } }))} aria-label={`Role for ${m.email}`}>
                  <option value="owner">Owner</option>
                  <option value="admin">Admin</option>
                  <option value="member">Member</option>
                </select>
              ) : (
                <Badge tone={m.role === "member" ? "gray" : "brand"}>{ROLE_LABEL[m.role] ?? m.role}</Badge>
              )}
              {canManage && m.userId !== myId && (
                <Confirm
                  trigger={<button type="button" className="btn-icon h-7 w-7 hover:text-rose-600" aria-label={`Remove ${m.email}`} disabled={busy}><X size={14} /></button>}
                  title={`Remove ${m.email}?`}
                  body="They lose access to this workspace straight away."
                  action="Remove"
                  danger
                  onConfirm={() => void run(() => ws<Members>(`/members/${m.userId}`, { method: "DELETE" }))}
                />
              )}
            </li>
          ))}
          {(data?.invites ?? []).map((i) => (
            <li key={i.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 sm:px-5">
              <Avatar name={i.email.split("@")[0].replace(/[._-]+/g, " ")} className="border-dashed bg-transparent" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-fg-2">{i.email}</span>
                <span className="block text-xs text-fg-3">Invited · joins when they sign in</span>
              </span>
              <Badge>{ROLE_LABEL[i.role] ?? i.role}</Badge>
              {canManage && (
                // "Remove", not "Cancel": the popover's own way out is a Cancel button, and two of them side by side read as the same thing.
                <Confirm
                  trigger={<button type="button" className="btn-icon h-7 w-7 hover:text-rose-600" aria-label={`Remove the invite for ${i.email}`} disabled={busy}><X size={14} /></button>}
                  title={`Remove the invite for ${i.email}?`}
                  body="The link in their email stops working."
                  action="Remove invite"
                  danger
                  onConfirm={() => void run(() => ws<Members>(`/invites/${i.id}`, { method: "DELETE" }))}
                />
              )}
            </li>
          ))}
          {!data && <li className="px-4 py-3 sm:px-5"><span className="skeleton block h-4 w-40 rounded" /></li>}
        </ul>
        {!canManage && error && <p className="px-4 pb-4 text-sm text-rose-700 dark:text-rose-400 sm:px-5">{error}</p>}
      </SettingsCard>

      <SettingsCard title="Roles" description="What each role can do in this workspace.">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left">
                <th className="px-4 py-2.5 font-normal text-fg-3 sm:px-5"><span className="sr-only">Can</span></th>
                {(["member", "admin", "owner"] as const).map((r) => <th key={r} className="w-20 px-2 py-2.5 text-center text-xs font-medium text-fg-2">{ROLE_LABEL[r]}</th>)}
              </tr>
            </thead>
            <tbody>
              {ABILITIES.map((a) => (
                <tr key={a.what} className="border-b border-line last:border-0">
                  <td className="px-4 py-2.5 text-fg-2 sm:px-5">{a.what}</td>
                  {(["member", "admin", "owner"] as const).map((r) => (
                    <td key={r} className="px-2 py-2.5 text-center">
                      {a[r] ? <Check size={15} className={clsx("mx-auto text-emerald-700 dark:text-emerald-400")} aria-label="Yes" /> : <Minus size={15} className="mx-auto text-fg-4" aria-label="No" />}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SettingsCard>
    </div>
  );
}
