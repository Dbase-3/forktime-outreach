// Live transfer (owner 2026-12-11, AppSumo build step 3): the people an agent puts callers through to, when
// each takes calls, the extension pressed once they pick up, and what the call model is told about them.
// Pure, so the editor, the API, the call agent and practice calls read the same rules.

import { toE164 } from "./phone";
import type { Flow, Step, TransferHours, TransferTarget } from "./types";

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Weekdays, nine to five: what a new transfer starts with. */
export const OFFICE_HOURS: TransferHours = { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" };

/** A call put through to a person ends an hour after they pick up (their phone leg and the agent both stop). */
export const TRANSFER_MAX_SEC = 60 * 60;

/** How long a transfer rings before it counts as not answered (seconds). */
export const TRANSFER_RING_SEC = 25;

/** "09:30" → 570, or null. */
export function minutesOf(clock: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** The weekday (0 = Sunday) and minutes past midnight at `now` in `zone` (UTC if the zone is unknown). */
function clockIn(zone: string, now: Date): { day: number; minutes: number } {
  let tz = zone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { day: DAY_SHORT.indexOf(get("weekday")), minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/** Do these hours take calls at this weekday and minute? No hours = always. */
function openAt(hours: TransferHours | null | undefined, day: number, minutes: number): boolean {
  if (!hours) return true;
  const from = minutesOf(hours.from);
  const to = minutesOf(hours.to);
  if (from === null || to === null) return false;
  const on = (d: number) => hours.days.includes(((d % 7) + 7) % 7);
  if (from === to) return on(day); // all day
  if (from < to) return on(day) && minutes >= from && minutes < to;
  // Past midnight: the evening of an open day, or the early hours after one.
  return (on(day) && minutes >= from) || (on(day - 1) && minutes < to);
}

/** Is this person taking calls now, in the agent's time zone? */
export function transferOpen(target: Pick<TransferTarget, "hours">, zone: string, now = new Date()): boolean {
  const { day, minutes } = clockIn(zone, now);
  return openAt(target.hours, day, minutes);
}

/** "9 am", "5:30 pm" from "HH:MM". */
export function clockWords(clock: string): string {
  const m = minutesOf(clock) ?? 0;
  const h = Math.floor(m / 60);
  const min = m % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${min ? `:${String(min).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}

/** "Mon–Fri", "Mon, Wed, Fri", "Every day". */
export function daysWords(days: number[]): string {
  const set = [...new Set(days)].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
  if (set.length === 7) return "Every day";
  if (!set.length) return "No days";
  // A run of days in week order starting Monday (so Sat–Sun reads as a weekend, Mon–Fri as the week).
  const order = [1, 2, 3, 4, 5, 6, 0];
  const idx = set.map((d) => order.indexOf(d)).sort((a, b) => a - b);
  const run = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  if (run && idx.length >= 3) return `${DAY_SHORT[order[idx[0]]]}–${DAY_SHORT[order[idx[idx.length - 1]]]}`;
  return idx.map((i) => DAY_SHORT[order[i]]).join(", ");
}

/** "Mon–Fri, 9 am to 5 pm" or "Any time". */
export function hoursLabel(hours: TransferHours | null | undefined): string {
  if (!hours) return "Any time";
  if (hours.from === hours.to) return `${daysWords(hours.days)}, all day`;
  return `${daysWords(hours.days)}, ${clockWords(hours.from)} to ${clockWords(hours.to)}`;
}

/** When they next take calls, in words ("Monday at 9 am"), looking a week ahead in 15-minute steps; null if never. */
export function nextOpenWords(target: Pick<TransferTarget, "hours">, zone: string, now = new Date()): string | null {
  if (!target.hours) return null;
  for (let step = 1; step <= 7 * 96; step++) {
    const at = new Date(now.getTime() + step * 15 * 60_000);
    const { day, minutes } = clockIn(zone, at);
    if (!openAt(target.hours, day, minutes)) continue;
    const clock = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    const today = clockIn(zone, now).day;
    const when = day === today && step < 96 ? "today" : day === (today + 1) % 7 && step < 192 ? "tomorrow" : DAY_NAMES[day];
    return `${when} at ${clockWords(clock)}`;
  }
  return null;
}

/** What a typed extension becomes: digits, * and #; a comma or "w" waits half a second. "" when there's none. */
export function cleanExtension(raw: string | undefined): string {
  return (raw ?? "").toLowerCase().replace(/,/g, "w").replace(/[^0-9*#w]/g, "").slice(0, 20);
}

/**
 * What's pressed once they pick up: a second's wait first (a phone system's greeting starts as it answers), unless
 * the owner set their own waits. "" when there's no extension.
 */
export function dtmfOf(extension: string | undefined): string {
  const ext = cleanExtension(extension);
  if (!/[0-9*#]/.test(ext)) return "";
  return ext.startsWith("w") ? ext : `ww${ext}`;
}

/** A Transfer step that puts the caller through to one of the agent's people (not one noted for the team). */
export function transferOfStep(step: Step, transfers: TransferTarget[] | undefined): TransferTarget | null {
  if (step.kind !== "action" || step.action !== "transfer" || !step.transferId) return null;
  return (transfers ?? []).find((t) => t.id === step.transferId) ?? null;
}

/** Everything wrong with the agent's transfers, as things the owner fixes (they keep it from going live). */
export function transferIssues(flow: Pick<Flow, "steps"> & Partial<Pick<Flow, "transfers">>): { stepId: string | null; message: string }[] {
  const out: { stepId: string | null; message: string }[] = [];
  const list = flow.transfers ?? [];
  const names = new Set<string>();
  for (const t of list) {
    const who = t.name.trim() || "A transfer";
    if (!t.name.trim()) out.push({ stepId: null, message: "Name everyone calls are put through to: Tools → Put calls through." });
    else if (names.has(t.name.trim().toLowerCase())) out.push({ stepId: null, message: `Two transfers are called "${t.name.trim()}": give each its own name.` });
    names.add(t.name.trim().toLowerCase());
    if (!t.phone.trim() || toE164(t.phone, "US") !== t.phone.trim()) out.push({ stepId: null, message: `${who}'s phone number isn't a full number with its country code (like +61 4…).` });
    if (!t.when.trim()) out.push({ stepId: null, message: `Say when calls go through to ${who}.` });
    if (t.hours && (!t.hours.days.length || minutesOf(t.hours.from) === null || minutesOf(t.hours.to) === null)) out.push({ stepId: null, message: `${who}'s hours need at least one day and a start and end time.` });
  }
  for (const s of everyStep(flow.steps)) {
    if (s.kind === "action" && s.action === "transfer" && s.transferId && !list.some((t) => t.id === s.transferId)) out.push({ stepId: s.id, message: "The person this step put callers through to was removed. Pick who it puts them through to." });
  }
  return out;
}

/** Every step, decisions' branches included. */
const everyStep = (steps: Step[]): Step[] => steps.flatMap((s) => (s.kind === "branch" ? [s, ...everyStep(s.yes), ...everyStep(s.no)] : [s]));

/** The part of the call instructions about putting calls through (the same all call: it's cached). "" with nobody to put through to. */
export function transfersSection(transfers: TransferTarget[] | undefined): string {
  const list = (transfers ?? []).filter((t) => t.name.trim() && t.phone.trim());
  if (!list.length) return "";
  return `# Putting calls through
You can put the caller through to a person with transfer_call. Who, and when:
${list.map((t) => `- ${t.name.trim()} (to "${t.id}"): ${t.when.trim() || "when they ask for them"}. Takes calls: ${hoursLabel(t.hours)}.`).join("\n")}
- Put them through only when what they need matches one of these, or they ask for that person or team. Say who you're putting them through to; never offer anyone not listed. This holds even where a document says calls can't be put through.
- If "This call" says they aren't taking calls now, don't try: say when they're back and offer to take a message or arrange a call back.
- If a transfer doesn't go through, tell them plainly and offer to take a message or arrange a call back.`;
}

/** Who is taking calls right now, for the part of the instructions that changes ("" with nobody listed). */
export function transfersNow(transfers: TransferTarget[] | undefined, zone: string, now = new Date()): string {
  const list = (transfers ?? []).filter((t) => t.name.trim() && t.phone.trim());
  if (!list.length) return "";
  const lines = list.map((t) => {
    if (transferOpen(t, zone, now)) return `${t.name.trim()} is taking calls now`;
    const back = nextOpenWords(t, zone, now);
    return `${t.name.trim()} isn't taking calls now${back ? ` (back ${back})` : ""}`;
  });
  return `- Putting calls through: ${lines.join("; ")}.`;
}

/** transfer_call's wording, the same on calls (platform-agent put-through.js) and practice calls. */
export const TRANSFER_TOOL = {
  description:
    "Put the caller through to one of the people listed under Putting calls through: a person picks up and takes the call from there. " +
    "Only when what they need matches who it's for, or they ask for that person or team, and only someone taking calls now. " +
    'What you say as you put them through is spoken for you from `say`: the reply that calls transfer_call has no words of its own. At a Transfer step they don\'t want, use to "skip".',
  to: 'Who to put them through to (the id in quotes under Putting calls through), or "skip".',
  say: 'What you say as you put them through: one short sentence, like "Sure, I\'ll put you through to Sales now." Empty for skip.',
  reason: "What they need, in a few words.",
};

/** What the model is told when the workflow is at a Transfer step to one of the agent's people. */
export function transferNow(target: TransferTarget): string {
  return `Put them through to ${target.name.trim()} now: one short sentence saying so, then call transfer_call with to "${target.id}". If they don't want to be put through, call transfer_call with to "skip".`;
}

/** What the call model is told when a transfer didn't go through (the agent's own `why`). */
export function transferFailedWords(name: string, why: string, back?: string | null): string {
  const what =
    why === "closed"
      ? `${name} isn't taking calls right now${back ? `; they're back ${back}` : ""}.`
      : why === "busy"
        ? `${name}'s line is busy.`
        : why === "no_answer"
          ? `${name} didn't pick up.`
          : why === "plan"
            ? `Putting calls through isn't available on this test call (the free plan).`
            : `The call to ${name} didn't go through.`;
  return `${what} Tell them in a few words, then offer to take a message for ${name} or to arrange a call back.`;
}
