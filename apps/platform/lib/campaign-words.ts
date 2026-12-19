// Plain words about a campaign for its page (tested in tests/campaign-words.test.ts).

import { zoneCity } from "@outreach/core/calendar";
import { daysWords } from "@outreach/core/campaign";
import { hourLabel } from "@outreach/core/format";
import type { Campaign } from "@outreach/core/types";

/**
 * A set start time as the page's summary writes it ("Tue 22 Dec, 9:30 am"): in `zone` and named ("… Brisbane time"),
 * the zone the start box uses (core startZone); without one, this browser's time.
 */
export function startAtWords(iso: string, locale?: string, zone?: string): string {
  const t = new Date(iso).toLocaleString(locale, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", ...(zone ? { timeZone: zone } : {}) });
  return zone ? `${t} ${zoneCity(zone)} time` : t;
}

/**
 * The start time a draft is waiting for, or null. Pressing Start on such a campaign rings nobody yet: the engine
 * lines everyone up for that time, so the button says Schedule. A time that has passed is a start check's problem.
 */
export function scheduledStart(c: Pick<Campaign, "status" | "mode" | "startAt">, now = new Date()): string | null {
  return c.status === "draft" && c.mode === "once" && c.startAt && new Date(c.startAt).getTime() > now.getTime() ? c.startAt : null;
}

/**
 * What pressing Start (or Resume, or Schedule) does, said before real phones ring. With "Call any time" the days and
 * hours don't apply, so they're never named (it used to say "only weekdays, 9 am to 6 pm" whatever was set).
 */
export function startWords(o: {
  agentName: string;
  mode: Campaign["mode"];
  /** People it would call now; said only when everyone is called once. */
  count: number;
  /** The line it rings from, as words: a number, or "the Minti line (…)". */
  from: string;
  anyTime?: boolean;
  days: number[];
  startHour: number;
  endHour: number;
  /** A set start time still ahead (call everyone once). */
  startAt?: string | null;
  /** The zone the start time is typed in (core startZone): it's said in it. */
  startZone?: string;
  /** "One time zone" (owner 2026-12-18): its name ("Brisbane"); unset = each person's own. */
  oneZone?: string | null;
}): string {
  const who = o.mode === "once" ? `${o.count.toLocaleString()} ${o.count === 1 ? "person" : "people"}` : "people as they become due,";
  const starting = o.mode === "once" && o.startAt ? `, starting ${startAtWords(o.startAt, undefined, o.startZone)}` : "";
  const named = daysWords(o.days);
  // "Weekdays" reads as a word mid-sentence; "Mon, Wed, Fri" keeps its capitals.
  const days = o.days.length === 7 ? "every day" : `only on ${/^[A-Z][a-z]+s$/.test(named) ? named.toLowerCase() : named}`;
  const when = o.anyTime ? "at any time, any day" : `${days}, ${hourLabel(o.startHour)} to ${o.endHour === 24 ? "midnight" : hourLabel(o.endHour)}${o.oneZone ? ` on ${o.oneZone} time for everyone` : " in each person's time zone"}`; // "Whose time" (owner 2026-12-18)
  return `${o.agentName.trim() || "The agent"} will ring ${who} from ${o.from}${starting}, ${when}. These are real calls. You can pause any time.`;
}

/** The folded "Retries, voicemail and pace" row, said in a few words so nothing set is hidden. */
export function paceSummary(c: Pick<Campaign, "attempts" | "voicemail" | "concurrent">): string {
  const retries = c.attempts <= 1 ? "No retries" : `${c.attempts - 1} ${c.attempts === 2 ? "retry" : "retries"}`;
  return `${retries} · ${c.voicemail === "leave_message" ? "leaves a voicemail" : "hangs up on voicemail"} · ${c.concurrent} ${c.concurrent === 1 ? "call" : "calls"} at a time`;
}

/** Is this start check about the campaign's own agent as it stands (no number, a draft, problems to fix)? Those are fixed on the agent's page. */
export function concernsAgent(issue: string): boolean {
  return issue.startsWith("The agent (");
}
