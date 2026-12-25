// Phone numbers as the dialler needs them: E.164 ("+61412555019"), read in the
// workspace's country when typed locally ("0412 555 019"). Used to skip numbers
// that can't be dialled and to match the do-not-call list whatever way a number
// was written. Pure.

import { isSupportedCountry, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";
import { ZONE_COUNTRY } from "./zone-countries";

/**
 * The workspace's country, from its time zone. Any place's zone is read (tzdata's table, `zone-countries.ts`);
 * only zones that aren't a place ("UTC", "Etc/GMT+5") fall back to Australia (AU and US first; owner 2026-11-26).
 * It used to know eight zones and read every other one as Australia: a Dubai or Berlin workspace parsed locally
 * typed numbers as Australian and was shown prices in AUD.
 */
export function countryOfZone(timezone: string): CountryCode {
  if (timezone.startsWith("Australia/")) return "AU";
  if (timezone.startsWith("US/")) return "US";
  if (timezone.startsWith("Canada/")) return "CA";
  if (timezone === "NZ" || timezone === "NZ-CHAT") return "NZ";
  if (timezone === "GB" || timezone === "GB-Eire") return "GB";
  const country = ZONE_COUNTRY.get(timezone);
  return country && isSupportedCountry(country) ? (country as CountryCode) : "AU";
}

/** "+61412555019", or null when it can't be a real number. */
export function toE164(raw: string | undefined, country: CountryCode = "AU"): string | null {
  if (!raw?.trim()) return null;
  const parsed = parsePhoneNumberFromString(raw.trim(), country);
  return parsed && parsed.isValid() ? parsed.number : null;
}

/** The do-not-call list as E.164, so "0412 555 019" and "+61 412 555 019" match. */
export function dncSet(numbers: string[], country: CountryCode = "AU"): Set<string> {
  const out = new Set<string>();
  for (const n of numbers) {
    const e = toE164(n, country);
    if (e) out.add(e);
  }
  return out;
}

/** An E.164 number in parts, as CRMs like Twenty keep it: "+61400111222" → AU, "+61", "400111222". */
export function phoneParts(e164: string): { country: string; callingCode: string; national: string } | null {
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return null;
  return { country: parsed.country ?? "", callingCode: `+${parsed.countryCallingCode}`, national: String(parsed.nationalNumber) };
}

/** "+61251541386" → "(02) 5154 1386": how people in its own country write it. The number itself if it can't be read. */
export function localNumber(e164: string): string {
  return parsePhoneNumberFromString(e164)?.formatNational() ?? e164;
}

/** "+14375633151" → "+1 437 563 3151", for showing a number. The number itself if it can't be read. */
export function displayNumber(e164: string): string {
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;
}

/** What phone networks send for a hidden number: the words ANONYMOUS, RESTRICTED, UNAVAILABLE, UNKNOWN, BLOCKED typed on a keypad. */
const HIDDEN_ON_KEYPAD = new Set(["266696687", "7378742833", "86282452253", "8656696", "2562533"]);

/** The digits of a caller's number that couldn't be read as a real one, for the team to see; null for a hidden number. Never dial, text or book on it. */
export function unreadDigits(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 && !HIDDEN_ON_KEYPAD.has(digits) ? digits : null;
}

/** How a number that couldn't be read is shown. */
export const unclearNumber = (digits: string) => `Unclear number: ${digits}`;
