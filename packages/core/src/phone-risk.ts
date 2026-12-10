// Numbers Minti won't dial (review 2026-12-02: any valid number worldwide could be called, premium-rate ones
// included, and the cost lands on Forktime's carrier account: toll fraud). Uses the full metadata
// (libphonenumber-js/max) for number types, so import this on the server only, never in the web app.

import { parsePhoneNumberFromString } from "libphonenumber-js/max";

/** Types that cost the caller extra or reach no ordinary person. */
const RISKY_TYPES = new Set(["PREMIUM_RATE", "SHARED_COST", "PERSONAL_NUMBER", "PAGER", "UAN", "VOICEMAIL"]);
/** Satellite and international networks (Inmarsat, Iridium, +882/+883 networks, IIN, ITFS…). */
const RISKY_CODES = new Set(["870", "878", "881", "882", "883", "888", "979", "991"]);

/** Why Minti won't call this number, or null when it's an ordinary one. */
export function riskyDestination(e164: string): string | null {
  const code = e164.replace(/^\+/, "");
  if ([...RISKY_CODES].some((c) => code.startsWith(c))) return "Minti doesn't call satellite or international network numbers.";
  const parsed = parsePhoneNumberFromString(e164);
  const type = parsed?.getType();
  if (type && RISKY_TYPES.has(type)) return "Minti doesn't call premium-rate or shared-cost numbers.";
  return null;
}

/** The country and whether it's a mobile (for what the carrier charges: core call-cost). Unknown parts are null. */
export function lineOf(e164: string | null | undefined): { country: string | null; mobile: boolean | null } {
  const parsed = e164 ? parsePhoneNumberFromString(e164) : undefined;
  if (!parsed) return { country: null, mobile: null };
  const type = parsed.getType();
  // NANP numbers are "FIXED_LINE_OR_MOBILE" and cost the same either way.
  return { country: parsed.country ?? null, mobile: type === "MOBILE" ? true : type === "FIXED_LINE" ? false : null };
}
