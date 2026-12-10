// The do-not-call list's edits (Settings → Calling; tested in tests/do-not-call.test.ts). Numbers are kept in E.164
// when they can be read, so the list shows them one way and finds duplicates written differently. Entries saved
// before (written any way) stay as they are; the server reads them the same way (`dncSet` in core).

import { displayNumber, toE164 } from "@outreach/core/phone";

type CountryCode = NonNullable<Parameters<typeof toE164>[1]>;

export interface DncEntry {
  /** As stored. */
  raw: string;
  /** E.164 when it can be read. */
  e164: string | null;
  /** How it's shown. */
  label: string;
}

export function dncEntries(list: string[], country: CountryCode): DncEntry[] {
  return list.map((raw) => {
    const e164 = toE164(raw, country);
    return { raw, e164, label: e164 ? displayNumber(e164) : raw };
  });
}

export interface AddResult {
  list: string[];
  added: number;
  already: number;
  /** What couldn't be read as a phone number, as typed. */
  unreadable: string[];
}

/** Adds every number in `text` (one per line, or separated by commas or semicolons). */
export function addNumbers(list: string[], text: string, country: CountryCode): AddResult {
  const known = new Set(list.map((raw) => toE164(raw, country) ?? raw.trim()));
  const out = [...list];
  let added = 0;
  let already = 0;
  const unreadable: string[] = [];
  for (const piece of text.split(/[\n,;]+/)) {
    const raw = piece.trim();
    if (!raw) continue;
    const e164 = toE164(raw, country);
    if (!e164) {
      unreadable.push(raw);
      continue;
    }
    if (known.has(e164)) {
      already++;
      continue;
    }
    known.add(e164);
    out.push(e164);
    added++;
  }
  return { list: out, added, already, unreadable };
}

export function removeNumber(list: string[], raw: string): string[] {
  return list.filter((x) => x !== raw);
}

/** Entries matching a search: by digits (any spelling) or by the text as typed. */
export function searchEntries(entries: DncEntry[], query: string): DncEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  // A national spelling ("0412 345") starts with a 0 the international one doesn't have.
  const digits = q.replace(/\D/g, "").replace(/^0+/, "");
  return entries.filter((e) => (digits.length >= 3 && (e.e164 ?? e.raw).replace(/\D/g, "").includes(digits)) || e.label.toLowerCase().includes(q) || e.raw.toLowerCase().includes(q));
}
