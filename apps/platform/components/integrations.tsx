"use client";

// Integration logo and the connect drawer, shared by the Integrations page and
// anywhere else a tool is offered (Contacts → Sources, an agent's steps).

import clsx from "clsx";
import { Check, Eye, EyeOff, Loader2, Webhook } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { CATEGORIES, integrationInfo, logoUrl, type IntegrationInfo } from "@outreach/core/integrations";
import { BOOKING_CALENDARS, CRMS, isBookingCalendar, isPlainCalendar } from "@outreach/core/calendar";
import { BOOKING_LENGTHS, cleanBookingHours, type BookingHours } from "@outreach/core/booking-hours";
import { DAY_NAMES } from "@outreach/core/transfer";
import { connectIntegration, connectWithKey, disconnectIntegration, eventTypesOf, setBookingHours, setEventType, signInProviders, startSignIn, type EventTypeOption } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { useApp, useCanManage } from "@/lib/store";
import { Confirm } from "./confirm";
import { Sheet } from "./ui";

/** Logos shipped with the app (`public/integration-logos`), so they show at once: the ones a workspace can connect
 *  today (owner 2026-12-12: fetched from Google's favicon service they "loaded really late"). Others still come from there. */
const SHIPPED_LOGOS = new Set(["calcom", "gohighlevel", "twenty", "google_calendar", "outlook"]);

export function IntegrationLogo({ info, size = "md" }: { info: IntegrationInfo; size?: "sm" | "md" | "lg" }) {
  const shipped = SHIPPED_LOGOS.has(info.id);
  const url = shipped ? `/integration-logos/${info.id}.png` : logoUrl(info);
  const box = { sm: "h-6 w-6 rounded-md", md: "h-9 w-9 rounded-lg", lg: "h-12 w-12 rounded-xl" }[size];
  const px = { sm: 14, md: 20, lg: 28 }[size];
  return (
    <span className={clsx("flex shrink-0 items-center justify-center border border-line bg-white", box)}>
      {url ? (
        // Favicons from Google's service (as the Forktime dashboard does for booking systems).
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" width={px} height={px} className="rounded-sm" loading={shipped ? "eager" : "lazy"} decoding="async" />
      ) : (
        <Webhook size={px - 2} className="text-zinc-700" />
      )}
    </span>
  );
}

let readyOnce: Promise<string[]> | null = null;

/**
 * The calendars this server connects by signing in (Google Calendar, Outlook): null while asking. One that isn't set
 * up on the server is never offered (owner 2026-11-28: show only what really connects).
 */
export function useSignInReady(): string[] | null {
  const [ready, setReady] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    readyOnce ??= signInProviders().catch(() => ((readyOnce = null), []));
    void readyOnce.then((r) => live && setReady(r));
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

export function ConnectSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { integrations } = useApp();
  // Connecting, disconnecting and picking the calendar are for owners and admins (the API answers 403 to members).
  const canManage = useCanManage();
  const info = id ? integrationInfo(id) : undefined;
  const conn = info ? integrations.find((i) => i.id === info.id && i.connected) : undefined;
  const [account, setAccount] = useState("");
  const [apiKey, setApiKey] = useState("");
  // The pasted key is hidden like a password; the eye lets them check what they pasted.
  const [showKey, setShowKey] = useState(false);
  const keyId = useId();
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => (setApiKey(""), setShowKey(false), setAccountId(""), setError("")), [id]);
  // A tool from the wider catalog that can't be connected yet (an older agent's step can still name one).
  const unavailable = Boolean(info) && !info?.apiKey && !info?.oauth && info?.id !== "webhook";
  const ready = Boolean(info?.apiKey) && apiKey.trim().length >= 8 && (!info?.apiKey?.account || info.apiKey.account.optional || accountId.trim().length > 0);
  const connect = async () => {
    if (!info) return;
    setBusy(true);
    setError("");
    try {
      if (info.oauth) {
        await startSignIn(info.id); // leaves for Google or Microsoft; they send the owner back to Integrations
        return;
      } else if (info.apiKey) {
        await connectWithKey(info.id, apiKey.trim(), accountId.trim() || undefined);
        setApiKey("");
        setAccountId("");
      } else {
        await connectIntegration(info.id, account.trim() || `${info.name} account`);
        setAccount("");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Couldn't reach ${info.name}. Try again.`);
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    if (!info) return;
    setBusy(true);
    setError("");
    try {
      await disconnectIntegration(info.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Couldn't disconnect ${info.name}. Try again.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={Boolean(id)}
      onClose={onClose}
      title={info?.name ?? ""}
      footer={
        info &&
        (!canManage ? (
          <p className="text-center text-sm text-fg-3">Only owners and admins can connect or disconnect tools.</p>
        ) : conn ? (
          <Confirm
            trigger={<button type="button" className="btn-ghost w-full text-rose-700 hover:bg-rose-500/10 dark:text-rose-400" disabled={busy}>{busy ? <Loader2 size={15} className="animate-spin" /> : null} Disconnect</button>}
            title={`Disconnect ${info.name}?`}
            body={`Agents' steps that use ${info.name} (booking, looking up or saving to it) stop working on calls until it's connected again.`}
            action="Disconnect"
            danger
            onConfirm={() => void disconnect()}
          />
        ) : unavailable ? null : (
          <button type="button" className="btn-primary w-full" onClick={() => void connect()} disabled={busy || (Boolean(info.apiKey) && !ready)}>
            {busy ? (
              <>
                <Loader2 size={15} className="animate-spin" /> {info.oauth ? `Opening ${info.id === "outlook" ? "Microsoft" : "Google"}…` : "Checking the key…"}
              </>
            ) : (
              <>{info.oauth ? `Sign in with ${info.id === "outlook" ? "Microsoft" : "Google"}` : `Connect ${info.name}`}</>
            )}
          </button>
        ))
      }
    >
      {info && (
        <div className="space-y-5">
          <div className="flex items-center gap-3">
            <IntegrationLogo info={info} size="lg" />
            <div>
              <div className="font-medium">{info.name}</div>
              <div className="text-sm text-fg-3">{CATEGORIES.find((c) => c.id === info.category)?.label}</div>
            </div>
          </div>
          {conn && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-300">
              <Check size={15} /> Connected to <span className="font-medium">{conn.account}</span>
            </div>
          )}
          <div>
            <h3 className="metric-label mb-2">What agents can do with it</h3>
            <ul className="space-y-1.5">
              {info.does.map((d) => (
                <li key={d} className="flex items-start gap-2 text-sm text-fg-2">
                  <Check size={14} className="mt-0.5 shrink-0 text-fg-4" /> {d}
                </li>
              ))}
            </ul>
          </div>
          {conn && <WhatNext info={info} onGo={onClose} />}
          {conn && (info.apiKey || info.oauth) && (BOOKING_CALENDARS as readonly string[]).includes(info.id) && <EventTypePicker provider={info.id} current={conn.eventType ?? null} readOnly={!canManage} plain={isPlainCalendar(info.id)} />}
          {conn && isPlainCalendar(info.id) && <BookingHoursEditor provider={info.id} current={conn.booking ?? null} readOnly={!canManage} />}
          {canManage && !conn && info.oauth && <p className="text-sm text-fg-3">{info.oauth.help}</p>}
          {canManage && !conn && info.apiKey && (
            // Not a <label> around it: a button inside a label gets its click twice.
            <div>
              <label className="label" htmlFor={keyId}>{info.apiKey.label}</label>
              <div className="flex items-center gap-1.5">
                <input
                  id={keyId}
                  className="field min-w-0 flex-1 font-mono"
                  type={showKey ? "text" : "password"}
                  autoComplete="off"
                  spellCheck={false}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && ready && !busy && void connect()}
                  placeholder={info.apiKey.placeholder}
                />
                <button type="button" className="btn-icon h-9 w-9 shrink-0" aria-label={showKey ? "Hide key" : "Show key"} onClick={() => setShowKey((v) => !v)}>
                  {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <span className="hint block">{info.apiKey.help} It&rsquo;s checked with {info.name} and stored encrypted.</span>
            </div>
          )}
          {canManage && !conn && info.apiKey?.account && (
            <label className="block">
              <span className="label">{info.apiKey.account.label}</span>
              <input
                className="field font-mono"
                autoComplete="off"
                spellCheck={false}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && ready && !busy && void connect()}
                placeholder={info.apiKey.account.placeholder}
              />
              <span className="hint block">{info.apiKey.account.help}</span>
            </label>
          )}
          {error && <p className="text-sm text-rose-700 dark:text-rose-300" role="alert">{error}</p>}
          {/* Nothing to fill in for a tool that can't connect yet (it used to ask for an account name the server then refused). */}
          {unavailable && !conn && <p className="text-sm text-fg-2">{info.name} isn&rsquo;t available yet.</p>}
          {canManage && !conn && info.id === "webhook" && (
            <label className="block">
              <span className="label">Send each call to</span>
              <input className="field font-mono" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="https://your-server.com/calls" />
            </label>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** What to do once a tool is connected: connecting alone changes nothing on calls until an agent uses it. */
function WhatNext({ info, onGo }: { info: IntegrationInfo; onGo: () => void }) {
  const calendar = isBookingCalendar(info.id);
  const crm = (CRMS as readonly string[]).includes(info.id);
  if (!calendar && !crm) return null;
  return (
    <div className="rounded-lg border border-line bg-subtle px-3 py-3">
      <h3 className="metric-label mb-1.5">What next</h3>
      <div className="space-y-1.5 text-sm text-fg-2">
        {calendar && <p>Open an agent and add a Book step, or ask Change with AI to &ldquo;book appointments in {info.name}&rdquo;.</p>}
        {crm && <p>Ask an agent&rsquo;s Change with AI to &ldquo;save callers to {info.name} at the end&rdquo;, or sync your contacts from it on Contacts → Sources.</p>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link href="/agents" className="btn-secondary" onClick={onGo}>Open agents</Link>
        {crm && <Link href="/contacts" className="btn-secondary" onClick={onGo}>Sync contacts</Link>}
      </div>
    </div>
  );
}

/** Which calendar (on Cal.com: which booking type, their "event type") calls book into. */
function EventTypePicker({ provider, current, readOnly, plain }: { provider: string; current: { id: string | number; name: string; minutes: number } | null; readOnly: boolean; plain?: boolean }) {
  const [types, setTypes] = useState<EventTypeOption[] | null>(null);
  const [error, setError] = useState("");
  // The pick saves at once; "Saved" shows for a couple of seconds so that's visible.
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(savedTimer.current), []);
  // "Event type" is Cal.com's own word; ours is "booking type". The others book into calendars.
  const name = integrationInfo(provider)?.name ?? "that account";
  const things = provider === "calcom" ? "booking types" : "calendars";
  useEffect(() => {
    let live = true;
    eventTypesOf(provider)
      .then((t) => live && setTypes(t))
      .catch((err) => live && setError(err instanceof ApiError ? err.message : `Couldn't load your ${things}.`));
    return () => {
      live = false;
    };
  }, [provider, things]);
  const pick = (id: string | number) => {
    setError("");
    setSaved(false);
    clearTimeout(savedTimer.current);
    setEventType(provider, id)
      .then(() => {
        setSaved(true);
        savedTimer.current = setTimeout(() => setSaved(false), 2500);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't save that."));
  };
  return (
    <label className="block">
      <span className="label">Calls book into</span>
      {types === null && !error ? (
        <div className="field flex items-center gap-2 text-fg-3">
          <Loader2 size={14} className="animate-spin" /> {current ? current.name : `Loading your ${things}…`}
        </div>
      ) : (
        <select className="field" value={String(current?.id ?? "")} onChange={(e) => pick((types ?? []).find((t) => String(t.id) === e.target.value)?.id ?? e.target.value)} disabled={readOnly || !types?.length}>
          {!current && <option value="">Pick a calendar</option>}
          {(types ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {plain ? t.name : `${t.name} (${t.minutes} min)`}
            </option>
          ))}
        </select>
      )}
      <span className="hint block">{types && !types.length ? (provider === "calcom" ? `Add a booking type in ${name} first (Cal.com calls it an event type), then reopen this.` : `Add a calendar in ${name} first, then reopen this.`) : plain ? "Agents offer free times in the hours below, around what's already in this calendar, and book the one the caller picks." : "Agents offer free times from this calendar and book the one the caller picks."}</span>
      <span className="mt-1 block min-h-4 text-xs text-fg-3" role="status">{saved && !error ? "Saved" : ""}</span>
      {error && <span className="mt-2 block text-sm text-rose-700 dark:text-rose-300">{error}</span>}
    </label>
  );
}

/** Monday first, as people read a week. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const NOTICE = [
  { minutes: 0, label: "No notice" },
  { minutes: 60, label: "1 hour" },
  { minutes: 120, label: "2 hours" },
  { minutes: 240, label: "4 hours" },
  { minutes: 1440, label: "1 day" },
  { minutes: 2880, label: "2 days" },
];

/**
 * When calls may book into a Google or Outlook calendar (they have no availability of their own): the days, the
 * hours (in the workspace's time zone), how long a booking is, and how soon the earliest one can be. Saved on Save.
 */
function BookingHoursEditor({ provider, current, readOnly }: { provider: string; current: BookingHours | null; readOnly: boolean }) {
  const { settings } = useApp();
  const zone = current?.zone || settings.timezone;
  const [h, setH] = useState<BookingHours>(() => cleanBookingHours(current, zone));
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState("");
  const startOk = h.to > h.from && h.days.length > 0;
  const changed = JSON.stringify(cleanBookingHours(current, zone)) !== JSON.stringify(h);
  const edit = (next: Partial<BookingHours>) => (setH({ ...h, ...next }), setState("idle"));
  const save = async () => {
    setError("");
    setState("saving");
    try {
      await setBookingHours(provider, { minutes: h.minutes, days: h.days, from: h.from, to: h.to, noticeMinutes: h.noticeMinutes });
      setState("saved");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save the hours.");
      setState("idle");
    }
  };
  return (
    <div className="space-y-3">
      <div>
        <h3 className="metric-label mb-1">When calls can book</h3>
        <p className="text-sm text-fg-3">{(zone.split("/").pop() ?? zone).replace(/_/g, " ")} time. Anything already in the calendar is never offered.</p>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
        {WEEK.map((d) => (
          <button
            key={d}
            type="button"
            disabled={readOnly}
            aria-pressed={h.days.includes(d)}
            onClick={() => edit({ days: h.days.includes(d) ? h.days.filter((x) => x !== d) : [...h.days, d].sort((a, b) => a - b) })}
            className={clsx("rounded-full border px-3 py-1.5 text-sm transition", h.days.includes(d) ? "border-accent bg-accent/10 text-accent" : "border-line text-fg-2 hover:bg-subtle")}
          >
            {DAY_NAMES[d].slice(0, 3)}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2 text-sm text-fg-2">
        <input type="time" className="field h-9 w-auto" value={h.from} disabled={readOnly} onChange={(e) => e.target.value && edit({ from: e.target.value })} aria-label="From" />
        to
        <input type="time" className="field h-9 w-auto" value={h.to} disabled={readOnly} onChange={(e) => e.target.value && edit({ to: e.target.value })} aria-label="To" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="label">Each booking</span>
          <select className="field" value={h.minutes} disabled={readOnly} onChange={(e) => edit({ minutes: Number(e.target.value) })}>
            {[...new Set([...BOOKING_LENGTHS, h.minutes])].sort((a, b) => a - b).map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label">Earliest booking</span>
          <select className="field" value={h.noticeMinutes} disabled={readOnly} onChange={(e) => edit({ noticeMinutes: Number(e.target.value) })}>
            {[...new Set([...NOTICE.map((n) => n.minutes), h.noticeMinutes])].sort((a, b) => a - b).map((m) => (
              <option key={m} value={m}>
                {NOTICE.find((n) => n.minutes === m)?.label ?? `${m} min`} {m ? "from now" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!startOk && <p className="text-sm text-rose-700 dark:text-rose-400">{h.days.length ? "Bookings end after they start: pick a later end time." : "Pick at least one day."}</p>}
      {error && <p className="text-sm text-rose-700 dark:text-rose-300" role="alert">{error}</p>}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn-secondary h-9" disabled={!changed || !startOk || state === "saving"} onClick={() => void save()}>
            {state === "saving" ? <Loader2 size={14} className="animate-spin" /> : state === "saved" && !changed ? <Check size={14} /> : null}
            {state === "saved" && !changed ? "Saved" : "Save hours"}
          </button>
          {/* Unlike the calendar above, hours wait for Save; closing the panel would drop them without a word. */}
          <span className="text-xs text-amber-700 dark:text-amber-400" role="status">{changed && state !== "saving" ? "Not saved yet" : ""}</span>
        </div>
      )}
    </div>
  );
}
