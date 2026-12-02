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
