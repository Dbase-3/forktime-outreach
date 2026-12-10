// Plain words for settings (tested in tests/settings-text.test.ts).

import { daysWords } from "@outreach/core/campaign";
import { hourLabel } from "@outreach/core/format";

/** An end hour: 24 is the end of the day ("midnight"), which hourLabel would call "12 pm". */
export function endLabel(hour: number): string {
  return hour === 24 ? "midnight" : hourLabel(hour);
}

/** Hours from start to end of a day's window (0 when the end isn't after the start). */
export function windowHours(start: number, end: number): number {
  return Math.max(0, end - start);
}

/** "Weekdays, 9 am – 7 pm · 50 hours a week", or what's wrong with it. */
export function callingHoursLabel(days: number[], start: number, end: number): string {
  const hours = windowHours(start, end);
  if (days.length === 0) return "No calling days: campaigns with set hours can't start.";
  if (hours === 0) return "The end isn't after the start: campaigns with set hours can't start.";
  return `${daysWords(days)}, ${hourLabel(start)} – ${endLabel(end)} · ${hours * new Set(days).size} hours a week`;
}
