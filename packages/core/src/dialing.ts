// When a campaign may ring someone (Phase 4). Pure: the API's campaign runner
// asks these, and the tests prove them without a clock or a phone.
//
// The campaign's own days and hours are read in the workspace's zone or, if
// selected and the number identifies a single zone, in the contact's zone.

import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import { readTimezone } from "./timezones";

/** Where the person probably is. `zones` empty = nothing known: use the workspace's zone. */
export interface Reach {
  country: string | null;
  zones: string[];
  /** One zone, read from the number (not the whole country). */
  exact: boolean;
}

/** The campaign's calling window. */
export interface CallWindow {
  days: number[]; // 0 = Sunday
  startHour: number;
  endHour: number; // 24 = midnight
}

// US and Canadian area codes that sit in one time zone (states and provinces split
// between zones are left out on purpose: those numbers have no single known zone).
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
// Single-zone codes the lists above missed (review 2026-12-02: an Oklahoma City lead fell back to the workspace's
// zone and could be called at night). Split codes (ID 208/986, FL 850/448, NE 308, TN 423's edges) stay out on purpose:
// a number there falls back to the workspace's zone, as before.
area("America/New_York", "220 231 252 260 269 317 336 419 463 502 517 574 616 743 765 859 865");
area("America/Chicago", "228 270 274 316 364 402 405 531 534 539 557 620 629 659 785 806 931 938 985");
area("America/Los_Angeles", "458 541");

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
  // More countries that sit in one zone (2026-12-04: a Walletly list had Danish, Thai, Hungarian, Dominican and
  // Aruban numbers that fell back to the workspace's zone). Countries spanning zones (Mexico, Brazil, Russia,
  // Indonesia…) stay out on purpose: their numbers don't say which.
  DK: ["Europe/Copenhagen"], SE: ["Europe/Stockholm"], NO: ["Europe/Oslo"], FI: ["Europe/Helsinki"], BE: ["Europe/Brussels"],
  CH: ["Europe/Zurich"], AT: ["Europe/Vienna"], PL: ["Europe/Warsaw"], CZ: ["Europe/Prague"], SK: ["Europe/Bratislava"],
  HU: ["Europe/Budapest"], GR: ["Europe/Athens"], RO: ["Europe/Bucharest"], IL: ["Asia/Jerusalem"], TR: ["Europe/Istanbul"],
  CY: ["Asia/Nicosia"], MT: ["Europe/Malta"], LU: ["Europe/Luxembourg"], HR: ["Europe/Zagreb"], SI: ["Europe/Ljubljana"],
  QA: ["Asia/Qatar"], KW: ["Asia/Kuwait"], BH: ["Asia/Bahrain"], OM: ["Asia/Muscat"], JO: ["Asia/Amman"], LB: ["Asia/Beirut"], EG: ["Africa/Cairo"],
  BD: ["Asia/Dhaka"], LK: ["Asia/Colombo"], NP: ["Asia/Kathmandu"], TH: ["Asia/Bangkok"], VN: ["Asia/Ho_Chi_Minh"], KR: ["Asia/Seoul"],
  TW: ["Asia/Taipei"], MO: ["Asia/Macau"], GH: ["Africa/Accra"], MA: ["Africa/Casablanca"],
  DO: ["America/Santo_Domingo"], AW: ["America/Aruba"], PR: ["America/Puerto_Rico"], JM: ["America/Jamaica"], TT: ["America/Port_of_Spain"],
  GP: ["America/Guadeloupe"], MQ: ["America/Martinique"], CR: ["America/Costa_Rica"], PA: ["America/Panama"], CO: ["America/Bogota"],
  PE: ["America/Lima"], FJ: ["Pacific/Fiji"],
};

/**
 * Australian landlines by prefix (national digits after +61; the longest match wins). 2 NSW/ACT, 3 VIC/TAS, 7 QLD;
 * 8 is three zones, told apart by the next two digits (from Google libphonenumber's place names per prefix, checked
 * 2026-12-18): 08 5x/6x/9x Western Australia, 08 70–78 and 81–88 South Australia, 08 79 and 89 the Northern
 * Territory (Darwin, Alice Springs), 08 80 Broken Hill (NSW, on Adelaide time). Mobiles (4) and 13/1300/1800
 * numbers carry no place. Google's own time zone table was not used: it reads 08 as "Adelaide or Perth", has no
 * Darwin, and puts every mobile in Sydney.
 */
const TWEED_HEADS = [
  "75506 75507 75508 75513 755183 755184 755185 7552 75530 755330 755338 755339 75534 75535",
  "75536 755514 75559 75565 75566 75568 75569 75576 75586 75587 75589 75590 75593 75598",
  "75599 75601 756028 756035 756041 756057 756065 756070 756073 756074 756084 756089 756096 756102",
  "756104 756115 756125 756129 756152 756161 756193 756222 756232 756241 756250 756311 75633 75643",
  "756450 756454 756455 756456 756457 756480 756481 756482 7565800 7565803 75659 756629 756630 756631",
  "756632 756633 756668 75669 756772 756773 756885 756886",
].join(" ");

const AU_PREFIX: Record<string, string[]> = {
  "2": ["Australia/Sydney"],
  "3": ["Australia/Melbourne"],
  "7": ["Australia/Brisbane"],
  "85": ["Australia/Perth"],
  "86": ["Australia/Perth"],
  "89": ["Australia/Perth"],
  ...Object.fromEntries(["870", "871", "872", "873", "874", "875", "876", "877", "878", "881", "882", "883", "884", "885", "886", "887", "888"].map((p) => [p, ["Australia/Adelaide"]])),
  "879": ["Australia/Darwin"],
  "889": ["Australia/Darwin"],
  "880": ["Australia/Broken_Hill"],
  // Tweed Heads' exchange (07 55/56) serves Tweed Heads in NSW (daylight saving) and Coolangatta in Queensland
  // (none): its numbers can't tell which, so they're left to the campaign's "can't tell" zone.
  ...Object.fromEntries(TWEED_HEADS.split(" ").map((p) => [p, ["Australia/Brisbane", "Australia/Sydney"]])),
};

/** The longest key of `table` that starts `digits`. */
function longestPrefix<T>(table: Record<string, T>, digits: string): T | undefined {
  for (let n = digits.length; n > 0; n--) {
    const hit = table[digits.slice(0, n)];
    if (hit) return hit;
  }
  return undefined;
}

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
    const zones = longestPrefix(AU_PREFIX, national);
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

// ---- may we call now, and when next ----

export interface CallRules {
  window: CallWindow;
  zone: string;
}

/** Whether `at` falls inside the configured campaign window. */
export function canCallAt(at: Date, rules: CallRules): boolean {
  const { days, startHour, endHour } = rules.window;
  const { weekday, minutes } = localTime(at, rules.zone);
  return days.includes(weekday) && minutes >= startHour * 60 && minutes < endHour * 60;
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
  const key = JSON.stringify([start, rules.window, rules.zone, horizonDays]);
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

/** Where a contact's clock came from: their own time zone, their number, the campaign's zone for unknown people, or nowhere. */
export type ZoneFrom = "contact" | "number" | "fallback";

/** A campaign's choice for people whose time zone can't be told: a zone to call them in, or "skip" them. */
export const SKIP_UNKNOWN_ZONE = "skip";
/**
 * "Call them on USA hours" (owner 2026-12-04, for the Walletly / CloudWaitress campaigns): Central sits between the
 * coasts (9 to 6 Central = 10 to 7 Eastern, 7 to 4 Pacific). The editor offers it; a campaign's own default is the
 * workspace's zone (unset), since a local business calling local customers mostly wants that.
 */
export const DEFAULT_UNKNOWN_ZONE = "America/Chicago";

/**
 * The one rule for a person's clock. In order (owner 2026-12-18: "nothing is better to deduce a time zone than a
 * phone number… that column could have data in any format"): their number when it pins one zone (US/Canada area
 * codes, Australian landlines by range, one-zone countries), else a time zone set on them (picked on their contact,
 * or a column the owner chose with "Use as time zone"), else `unknown` (the campaign's "If we can't tell where they
 * are": a zone, or "skip" = null, not called). Until 2026-12-18 their own time zone came first, like Genesys';
 * mobiles still need it, since they carry no place. Pure.
 */
/**
 * Whose clock a campaign calls someone on (owner 2026-12-18, "Whose time": "at a time only one can be true"). Each
 * person's own (`contactTimezone` on, the default): `contactZone`, with the campaign's `unknownZone` (else the
 * workspace's) for people it can't place, or null = skip them. One time zone (`contactTimezone` off): everyone on
 * `unknownZone`, else the workspace's. Pure.
 */
export function campaignZone(cfg: { contactTimezone?: boolean; unknownZone?: string }, person: { timezone?: string | null; phoneE164?: string | null }, workspaceZone: string): string | null {
  if (cfg.contactTimezone === false) return (cfg.unknownZone && cfg.unknownZone !== SKIP_UNKNOWN_ZONE && readTimezone(cfg.unknownZone)) || workspaceZone;
  return contactZone(person, cfg.unknownZone || workspaceZone).zone;
}

/**
 * The time zone a "call everyone once" campaign's start time is typed and shown in (owner 2026-12-21: a start typed as
 * 10 am in a browser in Pakistan was saved as 10 am Pakistan time, 4 pm in Sydney, past that day's 10 to 1): its one
 * time zone, else the zone for people it can't place, else the workspace's.
 */
export function startZone(cfg: { unknownZone?: string }, workspaceZone: string): string {
  return (cfg.unknownZone && cfg.unknownZone !== SKIP_UNKNOWN_ZONE && readTimezone(cfg.unknownZone)) || workspaceZone;
}

/** The wall clock of `at` in `zone` as "YYYY-MM-DDTHH:mm" (a datetime-local box's value). */
export function wallClock(at: Date, zone: string): string {
  const l = localTime(at, zone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${l.date}T${pad(Math.floor(l.minutes / 60))}:${pad(l.minutes % 60)}`;
}

/**
 * When someone waiting in a campaign will really be rung: not before their due time or now, and inside the campaign's
 * days and hours in their zone, as the runner checks before each call (not with "Call any time" or Call now). Null: no
 * day and hour fits. Progress showed the due time alone, e.g. the start time at 4 pm their time with hours of 10 to 1.
 */
export function realCallTime(o: { at: Date; now: Date; anyTime: boolean; callNow?: boolean; window: CallWindow; zone: string }): Date | null {
  const from = o.at.getTime() > o.now.getTime() ? o.at : o.now;
  if (o.anyTime || o.callNow) return from;
  return nextCallTime(from, { window: o.window, zone: o.zone });
}

export function contactZone(person: { timezone?: string | null; phoneE164?: string | null }, unknown: string): { zone: string | null; from: ZoneFrom | null } {
  const r = reachOf(person.phoneE164);
  if (r.zones.length === 1) return { zone: r.zones[0], from: "number" };
  const own = readTimezone(person.timezone);
  if (own) return { zone: own, from: "contact" };
  if (unknown === SKIP_UNKNOWN_ZONE) return { zone: null, from: null };
  return { zone: readTimezone(unknown) ?? "UTC", from: "fallback" };
}
