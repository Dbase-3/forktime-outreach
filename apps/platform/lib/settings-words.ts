// Choices and plain names for the settings pages (tested in tests/settings-words.test.ts). The calling-hours
// sentence itself lives in settings-text.ts.

/**
 * The hours "Until" can be: only ones after From, so a day that ends before it starts can't be picked. An end
 * that's already saved at or before From stays in the list, so the box shows what's really set.
 */
export function untilHours(start: number, end: number): number[] {
  return Array.from({ length: 24 }, (_, i) => i + 1).filter((h) => h > start || h === end);
}

/** The end to keep when From moves: the same one while it's still later, else an hour after the new From. */
export function endAfterStart(start: number, end: number): number {
  return end > start ? end : Math.min(24, start + 1);
}

/** "Australia" for "AU", in the reader's language; the code itself when this browser can't name it. */
export function countryName(code: string, locale?: string): string {
  try {
    return new Intl.DisplayNames(locale, { type: "region" }).of(code.toUpperCase()) || code;
  } catch {
    return code;
  }
}

/**
 * "Australian dollars" for "aud". The number formatter is asked first because it gives the everyday plural
 * ("Australian dollars"); Intl.DisplayNames gives the formal title ("Australian Dollar") and is the fallback,
 * then the code.
 */
export function currencyName(code: string, locale?: string): string {
  const currency = code.toUpperCase();
  try {
    const plural = new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "name" }).formatToParts(2).find((p) => p.type === "currency")?.value;
    if (plural && plural !== currency) return plural;
  } catch {
    // fall through to the display name
  }
  try {
    return new Intl.DisplayNames(locale, { type: "currency" }).of(currency) || currency;
  } catch {
    return currency;
  }
}
