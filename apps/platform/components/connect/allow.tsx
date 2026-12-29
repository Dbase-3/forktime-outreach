"use client";

// The Allow page: which app is asking, which workspace it gets, what it can do. Nothing is connected until Allow.

import { Check, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AuthCard } from "@/components/auth-card";
import { ApiError, request } from "@/lib/api";
import { WS_KEY } from "@/lib/store";
import { askFrom, CAN, CANT, MAY, type Ask, type Permission } from "@/lib/connect";
import { PermissionList } from "./permissions";

export type Asking = { app: string; local: boolean; host: string; cancel: string; refused: string | null };
export type Who = { user: { email: string }; workspaces: { id: string; name: string; role: string }[] };

export function AllowConnection() {
  const router = useRouter();
  const [ask, setAsk] = useState<Ask>({});
  const [asking, setAsking] = useState<Asking | null>(null);
  const [who, setWho] = useState<Who | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const here = askFrom(window.location.search);
    setAsk(here);
    void (async () => {
      try {
        const me = await request<Who>("/me"); // signed out: request() goes to sign-in and comes back here
        if (!me.workspaces.length) return router.replace(`/welcome?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
        const a = await request<Asking>("/connect/check", { body: here });
        if (a.refused) return window.location.replace(a.refused);
        setWho(me);
        setAsking(a);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return;
        setError(err instanceof ApiError ? err.message : "Couldn't open this. Try again.");
      }
    })();
  }, [router]);

  if (error) {
    return (
      <AuthCard title="Can't connect" subtitle={error}>
        <Link href="/" className="btn-secondary h-11 w-full">Go to Minti</Link>
      </AuthCard>
    );
  }
  if (!asking || !who) {
    return (
      <AuthCard title="Connect to Minti">
        <div className="flex justify-center py-6 text-fg-3" role="status" aria-label="Loading"><Loader2 size={18} className="animate-spin" /></div>
      </AuthCard>
    );
  }
  return <AllowCard asking={asking} who={who} onAllow={async (ws, can) => window.location.assign((await request<{ redirect: string }>(`/w/${ws}/connections`, { body: { ...ask, can } })).redirect)} />;
}

export function AllowCard({ asking, who, onAllow }: { asking: Asking; who: Who; onAllow: (ws: string, can: Permission[]) => Promise<void> }) {
  // Starts on the business they were last in.
  const [ws, setWs] = useState(() => {
    let last: string | null = null;
    try {
      last = window.localStorage.getItem(WS_KEY);
    } catch {
      // storage blocked: the first one
    }
    return who.workspaces.find((w) => w.id === last)?.id ?? who.workspaces[0].id;
  });
  const [can, setCan] = useState<Permission[]>(() => MAY.filter((m) => m.atFirst).map((m) => m.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allow = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAllow(ws, can);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work. Try again.");
      setBusy(false);
    }
  };
  const again = typeof window === "undefined" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
  return (
    <AuthCard
      title={`Connect ${asking.app} to Minti?`}
      footer={
        <>
          Signed in as {who.user.email}. <Link href={again} className="text-fg-2 underline underline-offset-2 hover:text-fg">Use a different email</Link>
        </>
      }
    >
      <label className="block">
        <span className="label">Business</span>
        {who.workspaces.length > 1 ? (
          <select className="field h-11" value={ws} onChange={(e) => setWs(e.target.value)}>
            {who.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        ) : (
          <input className="field h-11" value={who.workspaces[0].name} readOnly />
        )}
      </label>

      <ul className="mt-5 space-y-2">
        {CAN.map((c) => (
          <li key={c} className="flex items-start gap-2.5 text-sm text-fg-2"><Check size={15} className="mt-0.5 shrink-0 text-fg" aria-hidden /> {c}</li>
        ))}
      </ul>
      <div className="mt-4 rounded-lg border border-line px-3.5 py-1">
        <PermissionList can={can} onChange={setCan} disabled={busy} />
      </div>
      <p className="mt-3 text-sm text-fg-3">{CANT}</p>

      <div className="mt-6 flex gap-2">
        <button type="button" className="btn-secondary h-11 flex-1" disabled={busy} onClick={() => window.location.assign(asking.cancel)}>Cancel</button>
        <button type="button" className="btn-primary h-11 flex-1" disabled={busy} onClick={() => void allow()}>{busy && <Loader2 size={15} className="animate-spin" />} Allow</button>
      </div>
      {error && <p className="mt-3 text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>}
      <p className="mt-4 text-sm text-fg-3">
        {asking.local ? "This lets in a program on this computer. Only continue if you started it yourself just now." : `You'll go back to ${asking.host}. Disconnect any time in Settings.`}
      </p>
    </AuthCard>
  );
}
