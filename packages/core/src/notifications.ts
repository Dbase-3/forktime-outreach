// What the business hears about its calls (owner 2026-12-11, AppSumo build step 4): a summary email
// after every call, the call-back request email, and webhooks that get every finished call.
// Pure rules; the API sends (apps/api/src/modules/notifications), Settings edits them.

import { reached } from "./dialing";

/** Which calls get a summary email: none, calls to the business's numbers, or every answered call (campaigns too). */
export type CallEmails = "off" | "calls_in" | "all";

export interface NotificationPrefs {
  callEmails: CallEmails;
  /** On a call no campaign made: "Please call them back" when a caller asks for it, and any message a caller leaves. */
  callBacks: boolean;
  /** Who gets them; empty = the workspace's owners and admins. */
  recipients: string[];
}

export const DEFAULT_NOTIFICATIONS: NotificationPrefs = { callEmails: "off", callBacks: true, recipients: [] }; // off until a workspace turns it on (owner 2026-12-11)
export const RECIPIENTS_MAX = 10;
/** Summary and message emails a workspace sends in a day (a big campaign on "every call" would flood an inbox). */
export const CALL_EMAILS_PER_DAY = 200;
export const WEBHOOKS_MAX = 10;

export const CALL_EMAIL_CHOICES: { value: CallEmails; label: string; hint: string }[] = [
  { value: "calls_in", label: "Calls to your numbers", hint: "Every call your agents answer." },
  { value: "all", label: "Every answered call", hint: "Calls your agents answer and campaign calls someone picked up." },
  { value: "off", label: "Off", hint: "No summary emails. Calls are still in Calls." },
];

/** Stored preferences with the defaults filled in (workspaces from before have none). */
export function notificationsOf(raw: Partial<NotificationPrefs> | null | undefined): NotificationPrefs {
  const callEmails = raw?.callEmails && ["off", "calls_in", "all"].includes(raw.callEmails) ? raw.callEmails : DEFAULT_NOTIFICATIONS.callEmails;
  return { callEmails, callBacks: raw?.callBacks ?? DEFAULT_NOTIFICATIONS.callBacks, recipients: Array.isArray(raw?.recipients) ? raw.recipients.slice(0, RECIPIENTS_MAX) : [] };
}

/** Whether a finished call gets a summary email. Test calls never do (Settings has "Send me a sample"). */
export function wantsSummary(prefs: NotificationPrefs, call: { test?: boolean | null; direction?: string | null; endReason?: string | null }): boolean {
  if (call.test || prefs.callEmails === "off" || !reached(call.endReason)) return false;
  return prefs.callEmails === "all" || call.direction === "inbound";
}

/** Where a workspace sends its finished calls. `agentIds` empty = every agent. */
export interface WebhookEndpoint {
  id: string;
  url: string;
  agentIds: string[];
  enabled: boolean;
  /** The last delivery: when, the answer's status (0 = no answer), and why it failed. */
  last: { at: string; status: number; ok: boolean; error: string | null } | null;
  createdAt: string;
}

/** Whether an endpoint gets this agent's calls. */
export function webhookWants(hook: Pick<WebhookEndpoint, "enabled" | "agentIds">, agentId: string): boolean {
  return hook.enabled && (!hook.agentIds.length || hook.agentIds.includes(agentId));
}

/** "Fri 11 Dec, 3:15 pm" in a zone. */
export function callTimeLabel(at: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")}, ${get("hour")}:${get("minute")} ${get("dayPeriod").toLowerCase()}`;
}

/** "2 min 05 s", "45 s". */
export function durationLabel(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}
