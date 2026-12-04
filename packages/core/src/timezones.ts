// Time zones for the agent picker: every IANA zone the browser knows, labelled
// with its current UTC offset, plus what time it is there now.

const FALLBACK = ["UTC", "Australia/Sydney", "Australia/Melbourne", "Australia/Perth", "Pacific/Auckland", "Asia/Singapore", "Asia/Kolkata", "Asia/Karachi", "Asia/Dubai", "Europe/London", "Europe/Paris", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Toronto"];

export function allTimezones(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  const list = intl.supportedValuesOf?.("timeZone") ?? FALLBACK;
  return list.includes("UTC") ? list : ["UTC", ...list];
}

/** "GMT+11", "GMT-5", "GMT+5:30". */
export function offsetLabel(zone: string, at = new Date()): string {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName");
    return part?.value === "GMT" ? "GMT+0" : part?.value ?? "";
  } catch {
    return "";
  }
}

export function timeIn(zone: string, at = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-AU", { timeZone: zone, hour: "numeric", minute: "2-digit", weekday: "short" }).format(at);
  } catch {
    return "";
  }
}

/** "Australia/Sydney" -> "Sydney (Australia)". */
export function zoneName(zone: string): string {
  const parts = zone.split("/");
  if (parts.length === 1) return zone;
  return `${parts[parts.length - 1].replace(/_/g, " ")} (${parts[0]})`;
}

// ---- A contact's time zone (owner 2026-12-04: "a clean solution", contacts all over the world) ----

let canonical: Map<string, string> | null = null;

/** The runtime's zone for a name it accepts, in its current spelling ("Australia/South" → "Australia/Adelaide"), or null. */
function knownZone(name: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

// Old names the runtime still accepts but reports as themselves: the current name, so every contact reads the same.
const RENAMED: Record<string, string> = {
  "Australia/South": "Australia/Adelaide", "Australia/North": "Australia/Darwin", "Australia/West": "Australia/Perth", "Australia/NSW": "Australia/Sydney",
  "Australia/ACT": "Australia/Sydney", "Australia/Canberra": "Australia/Sydney", "Australia/Victoria": "Australia/Melbourne", "Australia/Queensland": "Australia/Brisbane",
  "Australia/Tasmania": "Australia/Hobart", "Canada/Pacific": "America/Vancouver", "Canada/Mountain": "America/Edmonton", "Canada/Central": "America/Winnipeg",
  "Canada/Eastern": "America/Toronto", "Canada/Atlantic": "America/Halifax", "Canada/Newfoundland": "America/St_Johns", "US/Eastern": "America/New_York",
  "US/Central": "America/Chicago", "US/Mountain": "America/Denver", "US/Pacific": "America/Los_Angeles", "US/Alaska": "America/Anchorage", "US/Hawaii": "Pacific/Honolulu",
  "US/Arizona": "America/Phoenix", "Antarctica/South_Pole": "Pacific/Auckland", "NZ": "Pacific/Auckland", "Asia/Calcutta": "Asia/Kolkata", "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Katmandu": "Asia/Kathmandu", "Asia/Rangoon": "Asia/Yangon", "Europe/Kiev": "Europe/Kyiv", "GB": "Europe/London", "Singapore": "Asia/Singapore", "Hongkong": "Asia/Hong_Kong",
};

/**
 * A time zone as people write it, in one standard form (an IANA name), or null when it can't be read. Accepts zone
 * names in any case and old spellings ("australia/sydney", "Canada/Pacific"), and whole-hour UTC offsets ("GMT+10",
 * "UTC-5", "+03:00"), which are read as fixed offsets (no daylight saving). Abbreviations like "EST" or "CST" are NOT
 * read: several places share them, and a wrong guess rings someone at night. Pure.
 */
export function readTimezone(raw: string | null | undefined): string | null {
  const text = String(raw ?? "").trim();
  if (!text || text.length > 64) return null;
  if (/^(utc|gmt|z|zulu|etc\/utc|etc\/gmt)$/i.test(text)) return "UTC";
  const offset = /^(?:utc|gmt)?\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/i.exec(text);
  if (offset) {
    const hours = Number(offset[2]);
    const minutes = Number(offset[3] ?? 0);
    if (minutes || hours > 14) return null; // half-hour offsets have no fixed IANA zone; ask for the place instead
    if (hours === 0) return "UTC";
    return `Etc/GMT${offset[1] === "+" ? "-" : "+"}${hours}`; // IANA's Etc zones count the other way round
  }
  const name = text.replace(/\s+/g, "_");
  if (!canonical) canonical = new Map(allTimezones().map((z) => [z.toLowerCase(), z]));
  const renamed = RENAMED[name] ?? Object.entries(RENAMED).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  // Only "Area/Place" names beyond that: the runtime also takes "EST", "CST6CDT" and the like (EST came back as
  // America/Panama), which several places share.
  const known = renamed ?? canonical.get(name.toLowerCase()) ?? (name.includes("/") ? knownZone(name) : null);
  if (!known) return null;
  return RENAMED[known] ?? known;
}
