// Small rules for the "add knowledge" forms (tested in tests/knowledge-add.test.ts).

import { publicUrlProblem } from "@outreach/core/knowledge";

/** People type "example.com/prices": the address as the reader needs it, with https:// added when no scheme was typed. */
export function withScheme(typed: string): string {
  const url = typed.trim();
  if (!url || /^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url;
  return `https://${url.replace(/^\/+/, "")}`;
}

/**
 * What's wrong with a typed web address, or null. Something that isn't an address at all gets its own words: the
 * shared message says "it should start with https://", which we now add for them.
 */
export function webAddressProblem(typed: string): string | null {
  const url = withScheme(typed);
  if (!url) return null;
  try {
    new URL(url);
  } catch {
    return "That isn't a web address. Type it like example.com/services.";
  }
  return publicUrlProblem(url);
}

/** The Add files button while it works: "Uploading 2 of 3…" (one file: "Uploading…"). */
export function uploadingLabel(n: number, of: number): string {
  return of > 1 ? `Uploading ${n} of ${of}…` : "Uploading…";
}
