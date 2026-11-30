// A fingerprint of an agent's draft, the same whatever order its keys were saved in:
// stored when it's published, so "has the draft changed since?" is one comparison.

import { createHash } from "node:crypto";

const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v ?? null);

export const draftHash = (draft: unknown) => createHash("sha1").update(stable(draft)).digest("hex");
