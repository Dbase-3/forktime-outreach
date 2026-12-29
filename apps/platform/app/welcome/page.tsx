"use client";

// First run: name the workspace (the business) and its time zone. It starts
// empty (owner 2026-11-27: no sample-data choice here).

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ApiError, request } from "@/lib/api";
import { boot, me } from "@/lib/store";
import { allTimezones, offsetLabel, zoneName } from "@outreach/core/timezones";
import { AuthCard } from "@/components/auth-card";
import { safeNext } from "@/lib/safe-next";

export default function WelcomePage() {
  const router = useRouter();
  const zones = useMemo(() => allTimezones(), []);
  const guess = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "Australia/Sydney";
  const [name, setName] = useState("");
  const [timezone, setTimezone] = useState(zones.includes(guess) ? guess : "Australia/Sydney");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Someone who already has a workspace came here from "New workspace": different words, and a way back.
  const [another, setAnother] = useState(false);
  const [email, setEmail] = useState("");
  useEffect(() => {
    // Coming from inside the app it's already known; after a reload, ask (a light request, nothing is loaded).
    const known = me();
    const read = (who: { user: { email: string }; workspaces: unknown[] }) => {
      setAnother(who.workspaces.length > 0);
      setEmail(who.user.email);
    };
    if (known) return read(known);
    void request<{ user: { email: string }; workspaces: unknown[] }>("/me").then(read).catch(() => undefined);
  }, []);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { id } = await request<{ id: string }>("/workspaces", { body: { name: name.trim(), timezone, sample: false } });
      await boot(id); // loaded (and remembered) before the dashboard shows, so it never bounces back here
      // Someone who came to connect Claude goes back to that (`next`); everyone else to the dashboard.
      router.replace(safeNext(new URLSearchParams(window.location.search).get("next"), window.location.origin));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't create the workspace.");
      setBusy(false);
    }
  };

  return (
    <AuthCard
      title={another ? "Add another business" : "Tell us about your business"}
      subtitle={another ? "A separate workspace, with its own agents, numbers, contacts and campaigns." : "It's free to build and try an agent, with no card. Next, you'll build your first one."}
      footer={
        another ? (
          <Link href="/" className="text-fg-2 underline-offset-2 hover:text-fg hover:underline">Cancel, back to the dashboard</Link>
        ) : email ? (
          <>
            Signed in as {email}. <Link href="/sign-in" className="text-fg-2 underline underline-offset-2 hover:text-fg">Use a different email</Link>
          </>
        ) : undefined
      }
    >
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <label className="block">
          <span className="label">Business name</span>
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Northside Motors" autoFocus required maxLength={120} />
        </label>
        <label className="block">
          <span className="label">Time zone</span>
          <select className="field" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {zones.map((z) => <option key={z} value={z}>{zoneName(z)} · {offsetLabel(z)}</option>)}
          </select>
        </label>
        <button type="submit" className="btn-primary w-full" disabled={busy || !name.trim()}>
          {busy && <Loader2 size={15} className="animate-spin" />} {another ? "Create workspace" : "Continue"}
        </button>
        {error && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>}
      </form>
    </AuthCard>
  );
}
