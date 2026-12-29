"use client";

// Settings → Notifications (owner 2026-12-11, AppSumo build step 4): the summary email after calls, the
// call-back email, and who gets them. Rules in @outreach/core/notifications; sent by the API.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Loader2, Mail, Plus, X } from "lucide-react";
import { useState } from "react";
import { CALL_EMAIL_CHOICES, RECIPIENTS_MAX, type NotificationPrefs } from "@outreach/core/notifications";
import { ManagersOnly, SettingRow, SettingsCard, SettingsTitle } from "@/components/settings/settings-ui";
import { SettingsCardsSkeleton } from "@/components/skeleton";
import { Notice, Toggle } from "@/components/ui";
import { ApiError, ws } from "@/lib/api";
import { useApp, useCanManage } from "@/lib/store";

type Out = { prefs: NotificationPrefs; admins: string[] };

// "Try again in a minute" never worked for the usual cause: a workspace with no finished call has nothing to sum up.
const NO_SAMPLE = "It couldn't be sent. A sample is made from your latest call, so if there hasn't been one yet, talk to an agent in its Preview first.";

export default function NotificationSettings() {
  const app = useApp();
  const locked = !useCanManage();
  const queries = useQueryClient();
  const key = ["notifications", app.workspace.id];
  const { data, isError, isFetching, refetch } = useQuery({ queryKey: key, queryFn: () => ws<Out>("/notifications") });
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [sample, setSample] = useState<{ busy: boolean; note: string | null }>({ busy: false, note: null });

  const save = async (next: NotificationPrefs) => {
    setError(null);
    const before = data;
    queries.setQueryData<Out>(key, (d) => (d ? { ...d, prefs: next } : d));
    try {
      queries.setQueryData(key, await ws<Out>("/notifications", { method: "PUT", body: next }));
      return true;
    } catch (err) {
      queries.setQueryData(key, before);
      setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
      return false;
    }
  };

  // Loading looks like the page (the route's own skeleton); a failed load says so and offers another go, instead of a title over nothing.
  if (!data && isError) {
    return (
      <div className="space-y-5">
        <SettingsTitle />
        <div className="flex flex-wrap items-center gap-3" role="alert">
          <p className="text-sm text-fg-2">Couldn&apos;t load these settings.</p>
          <button type="button" className="btn-secondary" onClick={() => void refetch()} disabled={isFetching}>
            {isFetching && <Loader2 size={14} className="animate-spin" />} Try again
          </button>
        </div>
      </div>
    );
  }
  if (!data) return <SettingsCardsSkeleton />;
  const prefs = data.prefs;
  const everyone = prefs.recipients.length === 0;

  const addRecipient = async () => {
    const email = typed.trim().toLowerCase();
    if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setError(`"${typed.trim()}" isn't an email address.`);
    if (prefs.recipients.includes(email)) return setTyped("");
    if (await save({ ...prefs, recipients: [...prefs.recipients, email] })) setTyped("");
  };

  const sendSample = async () => {
    setSample({ busy: true, note: null });
    try {
      const out = await ws<{ sent: boolean; to: string }>("/notifications/sample", { method: "POST" });
      setSample({ busy: false, note: out.sent ? `Sent to ${out.to}. It sums up your latest call.` : NO_SAMPLE });
    } catch (err) {
      setSample({ busy: false, note: err instanceof ApiError ? err.message : NO_SAMPLE });
    }
  };

  return (
    <div className="space-y-5">
      <SettingsTitle />
      {locked && <ManagersOnly />}
      {error && <Notice tone="danger" role="alert">{error}</Notice>}

      <SettingsCard
        title="Email after each call"
        description="Who called, what they wanted, the answers your agent collected, and a link to the recording and transcript."
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 flex-[1_1_16rem]" role="status">{sample.note ?? "Test calls from Preview don't send one."}</span>
            {!locked && (
              <button type="button" className="btn-secondary" onClick={() => void sendSample()} disabled={sample.busy}>
                {sample.busy ? <Loader2 size={14} className="animate-spin" /> : <Mail size={14} />} Send me a sample
              </button>
            )}
          </div>
        }
      >
        <div role="radiogroup" aria-label="Which calls send an email" className="divide-y divide-line">
          {CALL_EMAIL_CHOICES.map((c) => (
            <label key={c.value} className={clsx("flex cursor-pointer items-start gap-3 px-4 py-3.5 sm:px-5", locked && "cursor-default")}>
              <input type="radio" name="callEmails" className="mt-1 accent-[rgb(var(--fg))]" checked={prefs.callEmails === c.value} disabled={locked} onChange={() => void save({ ...prefs, callEmails: c.value })} />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{c.label}</span>
                <span className="block text-sm text-fg-3">{c.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </SettingsCard>

      <SettingsCard title="Messages and call-backs" description="When a caller leaves something for you, so somebody answers it.">
        <SettingRow label="Email me when a caller leaves a message, asks for a call back or may be in danger" description="Who rang, their number and what they need. Calls that already send the email above don't send this one too. Campaign calls book their own call-backs.">
          <div className="flex justify-end">
            <Toggle checked={prefs.callBacks} onChange={(v) => !locked && void save({ ...prefs, callBacks: v })} label="Message and call-back emails" disabled={locked} />
          </div>
        </SettingRow>
      </SettingsCard>

      <SettingsCard title="Who gets them" description={everyone ? "Everyone who can change settings: the owners and admins." : `These ${prefs.recipients.length === 1 ? "address" : `${prefs.recipients.length} addresses`} only.`}>
        {everyone && (
          <ul className="divide-y divide-line">
            {data.admins.map((e) => (
              <li key={e} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm sm:px-5">
                <span className="truncate">{e}</span>
                <span className="text-fg-3">Owner or admin</span>
              </li>
            ))}
          </ul>
        )}
        {!everyone && (
          <ul className="divide-y divide-line">
            {prefs.recipients.map((e) => (
              <li key={e} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm sm:px-5">
                <span className="truncate">{e}</span>
                {!locked && (
                  <button type="button" className="btn-ghost h-8 w-8 p-0" aria-label={`Stop sending to ${e}`} onClick={() => void save({ ...prefs, recipients: prefs.recipients.filter((x) => x !== e) })}>
                    <X size={14} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!locked && prefs.recipients.length < RECIPIENTS_MAX && (
          <form
            className="flex gap-2 border-t border-line px-4 py-3.5 sm:px-5"
            onSubmit={(e) => {
              e.preventDefault();
              void addRecipient();
            }}
          >
            <input className="field flex-1" type="email" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="frontdesk@yourbusiness.com" aria-label="Email address to send them to" />
            <button type="submit" className="btn-secondary" disabled={!typed.trim()}>
              <Plus size={14} /> {everyone ? "Send to this address instead" : "Add"}
            </button>
          </form>
        )}
      </SettingsCard>
    </div>
  );
}
