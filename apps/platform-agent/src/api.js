"use strict";

// Talking to the platform API. Every request is signed with the shared
// AGENT_RUNTIME_KEY, the same way apps/api/src/common/runtime-signature.ts
// checks it. Reports go in small batches, in order; a call never waits on them.
// Every request has a time limit (review 2026-12-02: a stalled API kept the
// caller in silence for the fetch default of 5 minutes).

const { createHash, createHmac, randomBytes } = require("crypto");

/** How long each kind of request may take before it counts as not answered. */
// A transfer rings for up to 25 s and LiveKit waits for the pickup (core TRANSFER_RING_SEC; the API's own limit is 40 s).
const TIMEOUTS = { setup: 8000, tool: 10000, events: 10000, inbound: 8000, transfer: 55000 };

/**
 * Waits between tries of a batch. The batch that ends the call keeps trying for about a minute
 * (an API restart takes 5–15 s; a lost `ended` means a campaign rings someone who already talked).
 */
const RETRY = { batchWaits: [400, 1200, 3000], endedWaits: [500, 1000, 2000, 4000, 8000, 15000], endedWindowMs: 60000 };

/**
 * The API's limits on a report (apps/api/src/modules/voice/voice.service.ts, `Event`): one event over
 * a limit refuses the whole batch, `ended` included (a call-back asked for in 3 months = 129,600 minutes
 * lost the end of a call).
 */
const LIMITS = { text: 4000, at: 36000, field: 64, value: 500, pathSteps: 500, stepId: 64, action: 40, outcome: 64, summary: 2000, durationSec: 36000, callBackMinutes: 60 * 24 * 60, callBackAt: 40, why: 300 };

const clampNumber = (n, min, max) => (Number.isFinite(n) ? Math.min(Math.max(n, min), max) : min);
const cut = (s, max) => String(s ?? "").slice(0, max);

/** A report trimmed to what the API takes, or null when there's nothing left to send. Pure. */
function fitEvent(e) {
  if (!e || typeof e !== "object") return null;
  switch (e.type) {
    case "answered":
      return Number.isFinite(e.atMs) ? { type: "answered", atMs: e.atMs } : { type: "answered" };
    case "line": {
      const text = cut(e.line && e.line.text, LIMITS.text).trim();
      if (!text) return null;
      const at = e.line.at;
      return { type: "line", line: { who: e.line.who, text, ...(at === undefined ? {} : { at: clampNumber(Number(at), 0, LIMITS.at) }) } };
    }
    case "saved":
      return { type: "saved", field: cut(e.field, LIMITS.field), value: cut(e.value, LIMITS.value) };
    case "step":
      return { type: "step", path: (Array.isArray(e.path) ? e.path : []).slice(0, LIMITS.pathSteps).map((id) => cut(id, LIMITS.stepId)) };
    case "action":
      return { type: "action", action: cut(e.action, LIMITS.action) };
    case "backup_hearing":
      return { type: "backup_hearing", why: cut(e.why, LIMITS.why), ...(Number.isInteger(e.status) && e.status > 0 ? { status: e.status } : {}) };
    case "ended": {
      const out = { ...e, outcome: cut(e.outcome, LIMITS.outcome) || "other", summary: cut(e.summary, LIMITS.summary), durationSec: clampNumber(Number(e.durationSec), 0, LIMITS.durationSec) };
      delete out.callBack;
      const cb = e.callBack;
      // A call-back further out than the API takes is dropped (the API books none past 30 days anyway): the end still goes.
      if (cb && Number.isFinite(cb.inMinutes) && cb.inMinutes > 0 && cb.inMinutes <= LIMITS.callBackMinutes) out.callBack = { inMinutes: cb.inMinutes };
      else if (cb && typeof cb.at === "string" && cb.at.trim() && cb.at.length <= LIMITS.callBackAt) out.callBack = { at: cb.at };
      return out;
    }
    default:
      return e;
  }
}

/** The signature header for one request. Pure apart from the clock and the nonce. */
function sign(key, method, path, body, now = Date.now(), nonce = randomBytes(12).toString("hex")) {
  const t = Math.floor(now / 1000);
  const hash = createHash("sha256").update(body || "").digest("hex");
  const s = createHmac("sha256", key).update(`${t}.${nonce}.${method.toUpperCase()}.${path}.${hash}`).digest("hex");
  return `t=${t},n=${nonce},s=${s}`;
}

/** One signed request with a time limit. Throws with `status` when the API refused it, `timeout` when it didn't answer. */
async function signedRequest({ baseUrl, key, fetchImpl }, method, path, payload, timeoutMs) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  let res;
  let text;
  try {
    res = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: { "x-runtime-signature": sign(key, method, path, body), ...(body ? { "content-type": "application/json" } : {}) },
      body: body || undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (err) {
    if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
      const late = new Error(`${method} ${path}: no answer in ${timeoutMs} ms`);
      late.timeout = true;
      throw late;
    }
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createApi({ baseUrl, key, callId, fetchImpl = fetch, log = console, timeouts = TIMEOUTS, retry = RETRY, wait = sleep, now = Date.now }) {
  const base = `/runtime/calls/${callId}`;
  const send = (method, path, payload, timeoutMs = timeouts.tool) => signedRequest({ baseUrl, key, fetchImpl }, method, path, payload, timeoutMs);

  // ---- Reports, batched ----
  let queue = [];
  let chain = Promise.resolve();
  let timer = null;
  let closed = false;

  /** Send one batch, trying again while the API is down; the batch with `ended` keeps trying for about a minute. */
  async function deliver(batch) {
    let events = batch;
    const final = events.some((e) => e.type === "ended");
    const waits = final ? retry.endedWaits : retry.batchWaits;
    const started = now();
    let alone = false;
    for (let i = 0; ; i++) {
      const left = final ? retry.endedWindowMs - (now() - started) : timeouts.events;
      try {
        await send("POST", `${base}/events`, { events }, Math.max(1000, Math.min(timeouts.events, left)));
        return;
      } catch (err) {
        if (err.status === 409) return log.warn(`[Api] events refused, the call is already over: ${err.message}`);
        if (err.status && err.status < 500) {
          // One event it won't take refuses the whole batch: the end of the call still goes, on its own.
          if (final && !alone && events.length > 1) {
            log.warn(`[Api] events refused (${err.message}); sending the end of the call alone`);
            events = events.filter((e) => e.type === "ended");
            alone = true;
            i = -1;
            continue;
          }
          return log.warn(`[Api] events refused: ${err.message}`);
        }
        const pause = waits[Math.min(i, waits.length - 1)];
        const giveUp = final ? now() - started + pause >= retry.endedWindowMs : i >= waits.length;
        if (giveUp) return log.warn(`[Api] events not delivered${final ? " (the end of the call)" : ""}: ${err.message}`);
        await wait(pause);
      }
    }
  }

  function flush() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!queue.length) return chain;
    const events = queue;
    queue = [];
    chain = chain.then(() => deliver(events)).catch((err) => log.warn(`[Api] events: ${err && err.message}`));
    return chain;
  }

  return {
    setup: () => send("GET", base, undefined, timeouts.setup),
    search: (query) => send("POST", `${base}/search`, { query }),
    /** Free times on the call's calendar, in words: { text }. */
    freeTimes: (from) => send("POST", `${base}/calendar/times`, from ? { from } : {}),
    /** The caller's upcoming bookings, in words: { text }. */
    myBookings: () => send("POST", `${base}/calendar/mine`, {}),
    /** Move ({change:"move", id, start}) or cancel ({change:"cancel", id, reason}) one of them: { ok, text, when }. */
    changeBooking: (change) => send("POST", `${base}/calendar/change`, change),
    /** Save the caller and the answers so far to a connected CRM: { text } (what happened). */
    saveToCrm: (provider, saved) => send("POST", `${base}/crm`, { provider, saved }),
    /** Book a time: { ok, text, when }. A refusal is words for the model, not an error. */
    book: (booking) => send("POST", `${base}/calendar/book`, booking),
    /** Put the caller through to one of the agent's people: { ok: true } once they pick up, else { ok: false, why, back }. */
    message: (message, email, number) => send("POST", `${base}/message`, { message, email: email || "", ...(number ? { number } : {}) }, timeouts.tool),
    referral: (r) => send("POST", `${base}/referral`, r, timeouts.tool),
    transfer: (to, reason) => send("POST", `${base}/transfer`, { to, reason: reason || "" }, timeouts.transfer),
    /** Queue a report; it goes within a second, or at once for the end of the call. */
    report(event) {
      if (closed) return;
      const fitted = fitEvent(event);
      if (!fitted) return;
      queue.push(fitted);
      if (fitted.type === "ended") {
        closed = true;
        return flush();
      }
      if (!timer) timer = setTimeout(flush, 800);
      return undefined;
    },
    flush,
  };
}

/**
 * A call to a bought number has arrived (owner 2026-12-02): ask the API which call it is.
 * Resolves to {callId} or {refuse: reason}; throws when the API can't be reached or doesn't answer in time.
 */
async function startInbound({ baseUrl, key, fetchImpl = fetch, timeoutMs = TIMEOUTS.inbound }, { to, from, room }) {
  return signedRequest({ baseUrl, key, fetchImpl }, "POST", "/runtime/inbound", { to, from: from || "", room }, timeoutMs);
}

module.exports = { sign, createApi, startInbound, fitEvent, TIMEOUTS, RETRY, LIMITS };
