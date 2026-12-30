// Numbers Minti won't dial (review 2026-12-02: any valid number worldwide could be called, premium-rate ones
// included, and the cost lands on Forktime's carrier account: toll fraud). Uses the full metadata
// (libphonenumber-js/max) for number types, so import this on the server only, never in the web app.

import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";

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

/**
 * A number they gave for a text (owner 2026-12-30), read in the first of `countries` that fits: E.164, or what the call
 * model is told instead. Only numbers in those countries (the call's, the agent's, the business's), so a caller can't
 * have texts sent anywhere in the world. A number that's surely a landline or toll-free is turned down; in the US and
 * Canada a landline looks like a mobile, so there the agent has to ask. `onCall` is the number the call is on: its last
 * digits alone ("555 0142") are that number, and seven digits in the US or Canada get its area code offered (practice
 * calls 2026-12-30: staff read out the shop's own number without it and were asked for the area code four times).
 */
export function readTextNumber(raw: string, countries: string[], onCall?: string | null): { e164: string } | { tell: string } {
  const digits = raw.replace(/\D/g, "");
  if (onCall && digits.length >= 6 && onCall.endsWith(digits)) return cantGetTexts(onCall) ? { tell: LANDLINE } : { e164: onCall };
  for (const country of countries) {
    const parsed = parsePhoneNumberFromString(raw.trim(), country as CountryCode);
    if (!parsed?.isValid()) continue;
    if (!parsed.country || !countries.includes(parsed.country)) return { tell: "that number is in another country, and this can't text there. Tell them plainly and ask for a local number." };
    if (cantGetTexts(parsed.number)) return { tell: LANDLINE };
    return { e164: parsed.number };
  }
  const near = digits.length === 7 && onCall?.startsWith("+1") ? parsePhoneNumberFromString(`${onCall.slice(0, 5)}${digits}`) : undefined;
  if (near?.isValid()) return { tell: `the area code is missing. Ask if it's ${near.formatNational()}, the same area code as this number; once they say yes, send it with that whole number. If it's a different area code, read the whole number back first.` };
  return { tell: "that isn't a whole phone number: some digits are missing or wrong, often the area code. Ask for what's missing, or for them to say it again with the area code, then read the whole number back." };
}

const LANDLINE = "that's a landline or a toll-free number, which can't get texts. Ask for a cell or mobile number.";

/** Surely can't get a text: a landline or a toll-free number (US and Canadian landlines can't be told from mobiles). */
export function cantGetTexts(e164: string): boolean {
  const type = parsePhoneNumberFromString(e164)?.getType();
  return type === "FIXED_LINE" || type === "TOLL_FREE";
}

/** The country and whether it's a mobile (for what the carrier charges: core call-cost). Unknown parts are null. */
export function lineOf(e164: string | null | undefined): { country: string | null; mobile: boolean | null } {
  const parsed = e164 ? parsePhoneNumberFromString(e164) : undefined;
  if (!parsed) return { country: null, mobile: null };
  const type = parsed.getType();
  // NANP numbers are "FIXED_LINE_OR_MOBILE" and cost the same either way.
  return { country: parsed.country ?? null, mobile: type === "MOBILE" ? true : type === "FIXED_LINE" ? false : null };
}
