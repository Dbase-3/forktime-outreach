// When a campaign may ring someone (Phase 4). Pure: the API's campaign runner
// asks these, and the tests prove them without a clock or a phone.
//
// - Where the person is: guessed from their number. One time zone when the
//   number says so (a country with one zone, a US/Canadian area code we know,
//   an Australian landline prefix); otherwise every zone of their country, and
//   a call is only placed when it's fine in ALL of them (roadmap §2.2: "when
//   it's unknown, call only in the hours that are legal across the whole country").
// - The campaign's own days and hours, in the person's zone (or the
//   workspace's, when the campaign says so).
// - The law, always in the person's zone: Australia Mon–Fri 9am–8pm, Sat
//   9am–5pm, never Sunday or a national public holiday (Telemarketing and
//   Research Calls Industry Standard 2017); the US and Canada 8am–9pm (TCPA).
//   Anywhere else the campaign's own hours decide (owner 2026-12-01: an
//   8am–9pm floor everywhere held a Pakistani test call until morning although
//   the campaign said any hour; only real laws are fixed).

import { parsePhoneNumberFromString } from "libphonenumber-js/min";

/** Where the person probably is. `zones` empty = nothing known: use the workspace's zone. */
export interface Reach {
  country: string | null;
  zones: string[];
  /** One zone, read from the number (not the whole country). */
  exact: boolean;
}

/** The campaign's calling window. `zones` = where its hours are read (the person's, or the workspace's). */
export interface CallWindow {
  days: number[]; // 0 = Sunday
  startHour: number;
  endHour: number; // 24 = midnight
}

// US and Canadian area codes that sit in one time zone (states and provinces split
// between zones are left out on purpose: those numbers get the whole-country rule).
const NANP_ZONE: Record<string, string> = {};
const area = (zone: string, codes: string) => codes.split(" ").forEach((c) => (NANP_ZONE[c] = zone));
// US Eastern
area("America/New_York", "201 202 203 207 212 215 216 223 227 229 234 239 240 248 267 272 276 283 301 302 304 305 313 315 321 326 329 330 332 339 347 351 352 380 386 401 404 407 410 412 413 434 440 443 445 470 475 478 484 508 513 516 518 540 551 561 567 570 571 585 586 603 607 609 610 614 617 631 640 646 656 667 678 680 681 689 703 704 706 716 717 718 724 727 732 734 740 754 757 762 770 772 774 781 786 802 803 804 810 813 814 828 835 838 839 843 845 848 854 856 857 860 862 863 864 878 904 908 910 912 914 917 919 929 934 937 941 947 954 959 973 978 980 984 989");
// US Central
area("America/Chicago", "205 210 214 217 218 224 225 251 254 256 262 281 309 312 314 318 319 320 325 331 334 337 346 361 409 414 417 430 432 447 464 469 479 501 504 507 512 515 563 573 580 601 608 612 615 618 630 636 641 651 660 662 682 708 712 713 715 726 731 737 763 769 773 779 815 816 817 830 832 847 870 872 901 903 913 918 920 936 940 945 952 956 972 979");
// US Mountain (Arizona keeps its own, no daylight saving)
area("America/Denver", "303 307 385 406 435 505 575 719 720 801 915 970 983");
area("America/Phoenix", "480 520 602 623 928");
// US Pacific
area("America/Los_Angeles", "206 209 213 253 279 310 323 341 350 360 408 415 424 425 442 503 509 510 530 559 562 564 619 626 628 650 657 661 669 702 707 714 725 747 760 775 805 818 820 831 840 858 909 916 925 935 949 951 971");
area("Pacific/Honolulu", "808");
area("America/Anchorage", "907");
// Canada
area("America/Toronto", "226 249 263 289 343 354 365 367 382 416 418 437 438 450 468 514 519 548 579 581 613 647 683 705 742 753 819 873 905");
area("America/Vancouver", "236 250 257 604 672 778");
area("America/Edmonton", "368 403 587 780 825");
area("America/Winnipeg", "204 431 584");
area("America/Regina", "306 474 639");
area("America/Halifax", "428 506 782 902");
area("America/St_Johns", "709 879");

/** Countries with more than one zone we call into: every zone a number there could be in (mainland only). */
const COUNTRY_ZONES: Record<string, string[]> = {
  US: ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles"],
  CA: ["America/Halifax", "America/Toronto", "America/Winnipeg", "America/Regina", "America/Edmonton", "America/Vancouver"],
  AU: ["Australia/Sydney", "Australia/Brisbane", "Australia/Adelaide", "Australia/Darwin", "Australia/Perth"],
  NZ: ["Pacific/Auckland"],
  GB: ["Europe/London"],
  IE: ["Europe/Dublin"],
  PK: ["Asia/Karachi"],
  IN: ["Asia/Kolkata"],
  AE: ["Asia/Dubai"],
  SA: ["Asia/Riyadh"],
  SG: ["Asia/Singapore"],
  MY: ["Asia/Kuala_Lumpur"],
  PH: ["Asia/Manila"],
  HK: ["Asia/Hong_Kong"],
  JP: ["Asia/Tokyo"],
  ZA: ["Africa/Johannesburg"],
  NG: ["Africa/Lagos"],
  KE: ["Africa/Nairobi"],
  DE: ["Europe/Berlin"],
  FR: ["Europe/Paris"],
  ES: ["Europe/Madrid"],
  IT: ["Europe/Rome"],
  NL: ["Europe/Amsterdam"],
};

/** Australian landlines by prefix (after +61): 2 NSW/ACT, 3 VIC/TAS, 7 QLD, 8 SA/NT/WA (three zones). */
const AU_PREFIX: Record<string, string[]> = {
  "2": ["Australia/Sydney"],
  "3": ["Australia/Melbourne"],
  "7": ["Australia/Brisbane"],
  "8": ["Australia/Adelaide", "Australia/Darwin", "Australia/Perth"],
};

/** Where an E.164 number probably is. */
export function reachOf(e164: string | null | undefined): Reach {
  const parsed = e164 ? parsePhoneNumberFromString(e164) : undefined;
  const country = parsed?.country ?? null;
  if (!parsed || !country) return { country: null, zones: [], exact: false };
  const national = String(parsed.nationalNumber);
  if (country === "US" || country === "CA") {
    const zone = NANP_ZONE[national.slice(0, 3)];
    if (zone) return { country, zones: [zone], exact: true };
  }
  if (country === "AU") {
    const zones = AU_PREFIX[national[0]];
    if (zones) return { country, zones, exact: zones.length === 1 };
  }
  const zones = COUNTRY_ZONES[country] ?? [];
  return { country, zones, exact: zones.length === 1 };
}

// ---- local time ----

const formatters = new Map<string, Intl.DateTimeFormat>();
const DAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface LocalTime {
  year: number;
  month: number; // 1–12
  day: number;
  weekday: number; // 0 = Sunday
  minutes: number; // since local midnight
  date: string; // YYYY-MM-DD
}

/** The wall clock in `zone` at `at`. A zone the runtime doesn't know reads as UTC. */
export function localTime(at: Date, zone: string): LocalTime {
  let f = formatters.get(zone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    } catch {
      f = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    }
    formatters.set(zone, f);
  }
  const p: Record<string, string> = {};
  for (const part of f.formatToParts(at)) p[part.type] = part.value;
  const year = Number(p.year);
  const month = Number(p.month);
  const day = Number(p.day);
  return { year, month, day, weekday: DAY_INDEX[p.weekday] ?? 0, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute), date: `${p.year}-${p.month}-${p.day}` };
}

/** The instant a wall-clock time happens in `zone` ("2026-12-01T09:00" in Sydney → a Date). */
export function zonedInstant(local: string, zone: string): Date | null {
  const m = local.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return null;
  const wanted = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
  // Guess with the offset at that moment, then correct once (handles daylight saving).
  let t = wanted;
  for (let i = 0; i < 2; i++) {
    const l = localTime(new Date(t), zone);
    const seen = Date.UTC(l.year, l.month - 1, l.day, Math.floor(l.minutes / 60), l.minutes % 60);
    t += wanted - seen;
  }
  return new Date(t);
}

/** A campaign's "start at": an ISO time with its zone, or (older saves) a wall-clock time read in `zone`. */
export function startInstant(startAt: string | null | undefined, zone: string): Date | null {
  if (!startAt) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(startAt)) {
    const t = Date.parse(startAt);
    return Number.isNaN(t) ? null : new Date(t);
  }
  return zonedInstant(startAt, zone);
}

// ---- the law ----

/** Easter Sunday (Gregorian, anonymous algorithm) as month and day. */
function easter(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  return { month: Math.floor((h + l - 7 * m + 114) / 31), day: ((h + l - 7 * m + 114) % 31) + 1 };
}

const isoDay = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/** Australia's national public holidays in a year (state-only days are not included). */
export function auHolidays(year: number): Set<string> {
  const e = easter(year);
  const sunday = Date.UTC(year, e.month - 1, e.day);
  const shift = (days: number) => new Date(sunday + days * 86_400_000).toISOString().slice(0, 10);
  return new Set([isoDay(year, 1, 1), isoDay(year, 1, 26), shift(-2), shift(1), isoDay(year, 4, 25), isoDay(year, 12, 25), isoDay(year, 12, 26)]);
}

const holidayCache = new Map<number, Set<string>>();

/** Countries whose calling hours are set by law (and so apply whatever a campaign says). */
export const LEGAL_HOURS_COUNTRIES: Record<string, string> = { US: "the US", CA: "Canada", AU: "Australia" };

/** The legal calling hours for a local day in `country`, as minutes [from, to), or null (no calls that day). No law: the whole day. */
export function legalHours(country: string | null, local: Pick<LocalTime, "weekday" | "date" | "year">): [number, number] | null {
  if (country === "AU") {
    let h = holidayCache.get(local.year);
    if (!h) holidayCache.set(local.year, (h = auHolidays(local.year)));
    if (local.weekday === 0 || h.has(local.date)) return null;
    return local.weekday === 6 ? [9 * 60, 17 * 60] : [9 * 60, 20 * 60];
  }
  if (country === "US" || country === "CA") return [8 * 60, 21 * 60]; // TCPA
  return [0, 24 * 60]; // no calling-hours law: the campaign's hours decide
}

// ---- may we call now, and when next ----

export interface CallRules {
  window: CallWindow;
  /** Where the window's hours are read: the person's zones, or the workspace's. */
  windowZones: string[];
  reach: Reach;
  /** Used when the number tells us nothing. */
  fallbackZone: string;
}

/** May this person be rung at `at`? Inside the campaign's days and hours, and the law's, in every zone they might be in. */
export function canCallAt(at: Date, rules: CallRules): boolean {
  const personZones = rules.reach.zones.length ? rules.reach.zones : [rules.fallbackZone];
  const windowZones = rules.windowZones.length ? rules.windowZones : personZones;
  const { days, startHour, endHour } = rules.window;
  for (const zone of windowZones) {
    const l = localTime(at, zone);
    if (!days.includes(l.weekday) || l.minutes < startHour * 60 || l.minutes >= endHour * 60) return false;
  }
  for (const zone of personZones) {
    const l = localTime(at, zone);
    const legal = legalHours(rules.reach.country, l);
    if (!legal || l.minutes < legal[0] || l.minutes >= legal[1]) return false;
  }
  return true;
}

const STEP = 15 * 60_000;
const nextCache = new Map<string, number | null>();

/**
 * The first moment from `from` on when the person may be rung (`from` itself if
 * it's fine now), checked every 15 minutes up to `horizonDays` ahead; null if
 * never (no day and hour fits).
 */
export function nextCallTime(from: Date, rules: CallRules, horizonDays = 14): Date | null {
  if (canCallAt(from, rules)) return from;
  const start = Math.ceil(from.getTime() / STEP) * STEP;
  const key = JSON.stringify([start, rules.window, rules.windowZones, rules.reach.country, rules.reach.zones, rules.fallbackZone, horizonDays]);
  if (nextCache.has(key)) {
    const hit = nextCache.get(key)!;
    return hit === null ? null : new Date(hit);
  }
  let found: number | null = null;
  for (let t = start; t <= start + horizonDays * 86_400_000; t += STEP) {
    if (canCallAt(new Date(t), rules)) {
      found = t;
      break;
    }
  }
  if (nextCache.size > 20_000) nextCache.clear();
  nextCache.set(key, found);
  return found === null ? null : new Date(found);
}

/** Every day, every hour: a campaign set to "Call any time" (the law still applies where there is one). */
export const ANY_TIME: CallWindow = { days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 };

/** Why this person can't be rung at `at`: the campaign's days and hours, or the law where they are. Null: they can. */
export function whyNotNow(at: Date, rules: CallRules): "campaign_hours" | "legal_hours" | null {
  if (canCallAt(at, rules)) return null;
  return canCallAt(at, { ...rules, window: ANY_TIME, windowZones: [] }) ? "campaign_hours" : "legal_hours";
}

// ---- after a call ----

/** End reasons where nobody (or no person) was reached: these may be tried again. */
export const NOT_REACHED = ["no_answer", "busy", "failed", "voicemail"] as const;
export const reached = (endReason: string | null | undefined) => !(NOT_REACHED as readonly string[]).includes(endReason ?? "");

export type AfterAttempt = { state: "waiting"; nextAttemptAt: Date } | { state: "done"; result: string };

/** What happens to someone after one try: another try later (not reached, tries left), or done. */
export function afterAttempt(o: { endReason: string; outcome: string; attempt: number; attempts: number; retryHours: number; now: Date }): AfterAttempt {
  if (!reached(o.endReason) && o.attempt < o.attempts) return { state: "waiting", nextAttemptAt: new Date(o.now.getTime() + o.retryHours * 3_600_000) };
  return { state: "done", result: reached(o.endReason) ? o.outcome || "done" : o.endReason };
}

/** The current round of an "on a schedule" campaign in `zone`: its key, and when its calls may start. */
export function scheduleRound(every: "day" | "week" | "month", time: string, now: Date, zone: string): { key: string; startsAt: Date | null } {
  const l = localTime(now, zone);
  let date = l.date;
  if (every === "week") {
    const back = (l.weekday + 6) % 7; // the week starts on Monday
    date = new Date(Date.UTC(l.year, l.month - 1, l.day - back)).toISOString().slice(0, 10);
  } else if (every === "month") date = `${l.date.slice(0, 8)}01`;
  return { key: every === "month" ? date.slice(0, 7) : date, startsAt: zonedInstant(`${date}T${time}`, zone) };
}

// ---- call-backs (owner 2026-12-01: "can you call me back after 1 hour?" was ignored and never called back) ----

/** What the agent heard about when to call back: a length of time, or a day and clock time in their zone. */
export interface CallBackAsk {
  inMinutes?: number | null;
  at?: string | null; // "YYYY-MM-DD HH:MM", their local time
}

/** The earliest and latest a call-back is booked for (a few minutes is a hang-up, not a call-back). */
export const CALL_BACK_MIN_MINUTES = 5;
export const CALL_BACK_MAX_DAYS = 30;

/**
 * When to call back, from what they asked: `inMinutes` from now, or `at` read in their `zone`. Too soon
 * moves to the minimum; a time already past, or further off than the maximum, gives null (no time).
 */
export function callBackTime(ask: CallBackAsk | null | undefined, zone: string, now: Date): Date | null {
  if (!ask) return null;
  const min = now.getTime() + CALL_BACK_MIN_MINUTES * 60_000;
  const max = now.getTime() + CALL_BACK_MAX_DAYS * 86_400_000;
  let t: number | null = null;
  if (typeof ask.inMinutes === "number" && Number.isFinite(ask.inMinutes) && ask.inMinutes > 0) t = now.getTime() + Math.round(ask.inMinutes) * 60_000;
  else if (ask.at) {
    const m = ask.at.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/);
    const at = m ? zonedInstant(`${m[1]}T${m[2].padStart(2, "0")}:${m[3]}`, zone) : null;
    // Said "at 5" a minute ago: still that time, so up to 10 minutes past counts as now.
    if (at && at.getTime() > now.getTime() - 10 * 60_000) t = at.getTime();
  }
  if (t === null || t > max) return null;
  return new Date(Math.max(t, min));
}

/** A call-back time in words, in their zone: "Tue 1 Dec, 3:15 pm". */
export function callBackLabel(at: Date, zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-AU", { timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(at).replace(/^(\w+),/, "$1").replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toLowerCase()}`);
  } catch {
    return at.toISOString();
  }
}

/** The person's zone for clock times: their number's zone when it has one, else `fallback`. */
export function zoneOfNumber(e164: string | null | undefined, fallback: string): string {
  const r = reachOf(e164);
  return r.zones.length === 1 ? r.zones[0] : fallback;
}
