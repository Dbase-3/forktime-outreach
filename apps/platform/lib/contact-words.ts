// Small rules and plain words for the Contacts page (tested in tests/contact-words.test.ts).

import { CRMS } from "@outreach/core/calendar";
import { AVAILABLE_INTEGRATIONS } from "@outreach/core/integrations";
import { countryOfZone } from "@outreach/core/phone";

/** "VIP, March leads" → the lists a contact is in: trimmed, no blanks, each once. */
export function listsFromText(text: string): string[] {
  return [...new Set(text.split(",").map((g) => g.trim()).filter(Boolean))];
}

/**
 * Only CSV can be imported. The name decides: Windows with Excel installed calls a .csv file
 * "application/vnd.ms-excel", so the kind the computer reports is only trusted when it says CSV.
 */
export function isCsvFile(name: string, type: string): boolean {
  return /\.csv$/i.test(name) || type === "text/csv";
}

/** What a finished import did: "248 people added to “March leads”." */
export function importedWords(created: number, list: string): string {
  if (created === 0) return "Nobody new was added.";
  const where = list.trim() ? ` to “${list.trim()}”` : "";
  return `${created.toLocaleString()} ${created === 1 ? "person" : "people"} added${where}.`;
}

/** How each country the workspace can be in is said before "numbers". */
const COUNTRY_WORD: Record<string, string> = { AU: "Australian", NZ: "New Zealand", GB: "UK", CA: "Canadian", US: "US", IN: "Indian", PK: "Pakistani" };

/** A number typed without a country code is read in the workspace's country (from its time zone, like the server does). */
export function phoneCountryHint(timezone: string): string {
  const country = countryOfZone(timezone);
  return `Numbers without a country code are read as ${COUNTRY_WORD[country] ?? country} numbers.`;
}

/**
 * The tools contacts really sync from today, as words ("GoHighLevel or Twenty"): ones a workspace can connect that
 * also pull people in. The rest of the catalog is for later and is never named on screen.
 */
export function syncNames(): string {
  const names = AVAILABLE_INTEGRATIONS.filter((i) => i.syncsContacts && (CRMS as readonly string[]).includes(i.id)).map((i) => i.name);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0] ?? "your CRM";
}
