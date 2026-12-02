// "Open Get a number when Numbers shows": set by the return from Stripe Checkout when the workspace has no
// number of its own yet, read once by the Numbers page. In memory, not in the address: Checkout's own
// redirect was still settling and put back a `?included=1` the page had already cleaned off.

let asked = false;

export function askToPickNumber(): void {
  asked = true;
}

/** True once after `askToPickNumber`, or when the address asks (`?included=1`, Home's card). */
export function takePickRequest(): boolean {
  const fromAddress = new URLSearchParams(window.location.search).get("included") === "1";
  const was = asked || fromAddress;
  asked = false;
  if (fromAddress) window.history.replaceState(null, "", window.location.pathname);
  return was;
}

// The same for "carry on putting this agent live" (owner 2026-12-03): Checkout comes back with
// next=/agents/<id>?golive=1[&back=…]; the return turns it into this note and a clean address.
let resume: { agentId: string; back: string | null } | null = null;

/** From the Checkout return: `next` was an agent's go-live path. Returns the clean path to go to, else null. */
export function resumeGoLiveFrom(next: string): string | null {
  const url = new URL(next, "http://x");
  const m = url.pathname.match(/^\/agents\/([a-f0-9]{24})$/);
  if (!m || url.searchParams.get("golive") !== "1") return null;
  const back = url.searchParams.get("back");
  resume = { agentId: m[1], back: back && back.startsWith("/") && !back.startsWith("//") ? back : null };
  return url.pathname;
}

/** Once, on the agent's page: carry on going live (and where to go after), from Checkout or the address. */
export function takeGoLive(agentId: string): { back: string | null } | null {
  if (resume && resume.agentId === agentId) {
    const r = resume;
    resume = null;
    return { back: r.back };
  }
  const params = new URLSearchParams(window.location.search);
  if (params.get("golive") !== "1") return null;
  const back = params.get("back");
  params.delete("golive");
  params.delete("back");
  window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
  return { back: back && back.startsWith("/") && !back.startsWith("//") ? back : null };
}
