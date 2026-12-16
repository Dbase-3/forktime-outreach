// Jev (TypeSafe "System One"): calibrated structured answers in one round trip. Forktime's client
// (forktime-core packages/shared/src/lib/jev.js), trimmed to what Minti uses: `choice`.
//
// It NEVER throws and never rejects: every read sits on a live phone turn, so a missing key, a 500 or a slow network
// is "no answer" and the call carries on as before. One kept-alive connection pool: plain fetch dropped the idle socket
// and every read paid a fresh TLS handshake (Forktime measured 1,146 ms cold vs 291 ms warm). `warm()` opens sockets with
// a GET, which the endpoint answers 405: no model call, nothing billed.
const https = require("node:https");

const ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const MODEL = "jev-latest";
const STALE = new Set(["ECONNRESET", "EPIPE", "ECONNABORTED"]);
const AGENT = new https.Agent({ keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 8, maxFreeSockets: 2, scheduling: "lifo", timeout: 60_000 });

const key = () => (process.env.TYPESAFE_API_KEY || "").trim();
const hasKey = () => Boolean(key());

function exchange({ method, body, headers, timeoutMs, request = https.request }) {
  return new Promise((resolve) => {
    let settled = false;
    let req = null;
    let timer = null;
    const done = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...v, reused: Boolean(req && req.reusedSocket) });
    };
    try {
      req = request(ENDPOINT, { method, agent: AGENT, headers }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => done({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", (error) => done({ error }));
      });
    } catch (error) {
      done({ error });
      return;
    }
    timer = setTimeout(() => {
      done({ timedOut: true });
      try {
        req.destroy(new Error("timeout"));
      } catch {
        /* already gone */
      }
    }, timeoutMs);
    req.on("error", (error) => done({ error }));
    req.end(body);
  });
}

/** @returns {Promise<{ok: boolean, ms: number, answers?: object, error?: string}>} */
async function jev(state, questions, { timeoutMs = 900, request } = {}) {
  if (!hasKey()) return { ok: false, ms: 0, error: "no key" };
  const t = Date.now();
  const body = JSON.stringify({ model: MODEL, state, questions });
  const headers = { Authorization: `Bearer ${key()}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) };
  let r = await exchange({ method: "POST", body, headers, timeoutMs, request });
  const left = timeoutMs - (Date.now() - t);
  // A kept-alive socket that was already dead fails before any answer: a pure read, so once more on a fresh one.
  if (r.reused && r.error && (STALE.has(r.error.code) || /socket hang up/i.test(String(r.error.message))) && left > 0) {
    r = await exchange({ method: "POST", body, headers, timeoutMs: left, request });
  }
  const ms = Date.now() - t;
  if (r.timedOut) return { ok: false, ms, error: `timeout after ${timeoutMs} ms` };
  if (r.error) return { ok: false, ms, error: String((r.error && r.error.message) || r.error) };
  let parsed = null;
  try {
    parsed = JSON.parse(r.text);
  } catch {
    /* not JSON */
  }
  if (r.status < 200 || r.status >= 300) return { ok: false, ms, error: `${r.status} ${String((parsed && (parsed.detail || parsed.error)) || r.text || "").slice(0, 160)}` };
  return { ok: true, ms, ...(parsed || {}) };
}

/** Open a connection ahead of a read (fire and forget, never throws, nothing billed). */
function warm() {
  if (!hasKey() || Object.values(AGENT.freeSockets || {}).some((l) => l && l.length)) return;
  exchange({ method: "GET", headers: {}, timeoutMs: 5000 }).catch(() => undefined);
}

module.exports = { jev, warm, hasKey };
