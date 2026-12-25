// Small wording rules for the Calls page and the call drawer (review 2026-12-16). Pure, so they're tested.

import { unclearNumber } from "@outreach/core/phone";

const DAY = 86_400_000;

/** 2 → "2nd", 3 → "3rd", 11 → "11th", 21 → "21st". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** Which try of a campaign this call was, said only from the second on (a first try is just a call). */
export function tryLabel(attempt: number | undefined): string | null {
  return attempt && attempt > 1 ? `${ordinal(attempt)} try` : null;
}

/**
 * The name over the other side's lines in a transcript. On a call to us they're the caller; on a call we
 * placed nobody "called", so it's their first name when we know it, else "They".
 */
export function otherSideLabel(direction: "inbound" | "outbound", contactName?: string | null): string {
  if (direction === "inbound") return "Caller";
  return contactName?.trim().split(/\s+/)[0] || "They";
}

/**
 * The exact time to show after "3 d ago" in the calls list, for calls older than a day (a relative time alone
 * can't be matched to a diary or a phone bill). Past a week the list already shows the date, so this adds only
 * the time (and the year once it isn't this one). Null for the last 24 hours.
 */
export function exactWhen(iso: string, now = new Date(), locale?: string): string | null {
  const at = new Date(iso);
  const age = now.getTime() - at.getTime();
  if (Number.isNaN(age) || age < DAY) return null;
  if (age < 7 * DAY) return at.toLocaleString(locale, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const time = at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  return at.getFullYear() === now.getFullYear() ? time : `${at.getFullYear()}, ${time}`;
}

/**
 * Who the call was with, as the calls list names it: the contact, else their number ("+61 412 555 019"), else
 * why there's none. A browser test call has no number; a call to us from a hidden number has none either.
 * `show` formats a number for the screen (`displayNumber` from core phone).
 */
export function whoOnCall(
  call: { direction: "inbound" | "outbound"; theirNumber?: string; theirNumberRaw?: string; test?: boolean },
  contactName: string | null | undefined,
  show: (e164: string) => string,
): string {
  if (contactName?.trim()) return contactName.trim();
  if (call.theirNumber) return show(call.theirNumber);
  if (call.theirNumberRaw) return unclearNumber(call.theirNumberRaw);
  if (call.test) return "Test in the browser";
  return call.direction === "inbound" ? "Hidden number" : "Unknown number";
}
