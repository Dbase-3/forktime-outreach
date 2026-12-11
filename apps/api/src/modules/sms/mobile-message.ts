// Mobile Message (mobilemessage.com.au): texts to Australian mobiles for a fraction of Telnyx's rate (owner
// 2026-12-12). One-way: replies don't reach us. API (as Forktime uses it, verified 2026-07-14):
// POST https://api.mobilemessage.com.au/v1/messages, Basic auth, body {messages: [{to, message, sender, custom_ref?}]},
// `to` in international form without "+"; answer {status, results: [{message_id, status, cost}]}; 429 past 5 requests
// in flight.

const API_URL = "https://api.mobilemessage.com.au/v1/messages";
const BACKOFF_MS = [0, 500, 1500];

export class MobileMessageError extends Error {}

/** Send one text; Mobile Message's id for it. Retries a busy (429) or failing (5xx) answer twice. */
export async function sendMobileMessage(o: { username: string; password: string; sender: string; to: string; text: string; ref?: string }): Promise<string> {
  const auth = Buffer.from(`${o.username}:${o.password}`).toString("base64");
  const body = JSON.stringify({ messages: [{ to: o.to.replace(/^\+/, ""), message: o.text, sender: o.sender, ...(o.ref ? { custom_ref: o.ref } : {}) }] });
  let last = "";
  for (const wait of BACKOFF_MS) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const res = await fetch(API_URL, { method: "POST", headers: { authorization: `Basic ${auth}`, "content-type": "application/json" }, body, signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    if (res.status === 429 || res.status >= 500) {
      last = `${res.status}`;
      continue;
    }
    let data: { status?: string; results?: { message_id?: string; status?: string }[]; error?: string; message?: string } = {};
    try {
      data = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    const r = data.results?.[0];
    if (!res.ok || !r || (r.status && !/^(success|queued|sent|accepted|delivered)$/i.test(r.status))) {
      throw new MobileMessageError(`Mobile Message refused it (${res.status}${r?.status ? ` ${r.status}` : ""}${data.error || data.message ? `: ${data.error || data.message}` : ""})`);
    }
    return r.message_id ?? "";
  }
  throw new MobileMessageError(`Mobile Message didn't answer (${last})`);
}
