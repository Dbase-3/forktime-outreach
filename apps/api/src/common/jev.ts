// Jev (TypeSafe "System One") for practice calls: the same read real calls make (apps/platform-agent/src/jev.js), so
// Rehearsal and the base bench switch from staff to the decider the way calls do (owner 2026-12-17). Never throws:
// a missing key, an error or a slow answer is "no answer", and the practice call carries on as before.

const ENDPOINT = "https://api.typesafe.ai/v1/systemone";

export type JevChoice = { choice: string; probabilities?: Record<string, number> };
export type JevResult = { ok: boolean; ms: number; answers?: Record<string, JevChoice>; error?: string };

const key = () => (process.env.TYPESAFE_API_KEY || "").trim();

/** Whether practice reads who's on the line with Jev (`JEV_WHO=off` turns it off, like on calls). */
export const jevReady = (): boolean => Boolean(key()) && process.env.JEV_WHO !== "off";

export async function jev(state: Record<string, unknown>, questions: Record<string, unknown>, timeoutMs = 3000): Promise<JevResult> {
  if (!key()) return { ok: false, ms: 0, error: "no key" };
  const t = Date.now();
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${key()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "jev-latest", state, questions }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    const parsed = (() => {
      try {
        return JSON.parse(text) as Record<string, unknown>;
      } catch {
        return null;
      }
    })();
    if (!res.ok) return { ok: false, ms: Date.now() - t, error: `${res.status} ${String(parsed?.detail ?? parsed?.error ?? text).slice(0, 160)}` };
    return { ok: true, ms: Date.now() - t, ...(parsed ?? {}) } as JevResult;
  } catch (err) {
    return { ok: false, ms: Date.now() - t, error: (err as Error).message };
  }
}
