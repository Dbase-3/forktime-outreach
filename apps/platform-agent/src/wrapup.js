"use strict";

// When a call ends without a summary (they hung up, or the workflow's own
// ending ran), the model reads the transcript once: a short summary, an
// outcome if none was filed, and any listen-for fields still missing.
// Everything it returns is checked; anything that doesn't fit is dropped.
// A call that ended on "call me back in an hour" also gets the time they asked
// for (owner 2026-12-01: Aadeel hung up after asking twice, and nobody called back), and
// "don't call me again" said before they hung up puts them on the do-not-call list, as end_call's do_not_call does.

const { comingDays, timeNow, theirToday } = require("@outreach/core/call-instructions");
const { dayAndTime } = require("@outreach/core/spoken-day");
const { fill } = require("@outreach/core/variables");
const { openFields } = require("@outreach/core/workflow-run");

/**
 * What the calendar did, when the agent books (2026-12-04: Cal.com refused both tries, the agent had said "let me book
 * that in for you", and the wrap-up filed the call as meeting_booked with "scheduled for Tuesday at 9 am"). The
 * transcript only has words; this says what really happened.
 */
function bookingNote(booking) {
  if (!booking) return "";
  return booking.booked
    ? `\nA booking went through on this call: ${booking.when || "a time was booked"}.`
    : "\nNo booking went through on this call (the calendar took none), whatever was said about booking: the outcome must not be one that means something was booked, and the summary must not say a time was booked or scheduled. A time they picked for the meeting is not a call back.";
}

function wrapUpPrompt(lines, cfg, fields, booking = null) {
  const transcript = lines.map((l) => `${l.who === "agent" ? cfg.voice.name : "Them"}: ${l.text}`).join("\n");
  const zone = cfg.theirZone || cfg.zone || (cfg.flow && cfg.flow.timezone) || "UTC";
  const days = fields.some((f) => f.type === "date");
  const choices = cfg.choices || {};
  const kind = (f) => (f.type === "date" ? "the day in their own words" : f.type === "yesno" ? "Yes or No" : choices[f.key] && choices[f.key].length ? `one of ${JSON.stringify(choices[f.key])}` : f.type);
  // A workflow question as they heard it ("It's about order 1042. Has it shipped?").
  const wanted = fields.map((f) => `"${f.key}": ${f.from === "step" ? `their answer to "${fill(f.description || f.label, cfg.values || {})}"` : f.description || f.label} (${kind(f)})`).join(", ");
  return `Below is a phone call between ${cfg.voice.name}, the AI assistant for ${cfg.business}, and ${cfg.direction === "inbound" ? "a caller" : "a person they called"}. The call is over. It may have ended early, part-way through: file it as it stands.

${transcript}

Reply with one JSON object and nothing else, however little was said:
{"outcome": one of ${JSON.stringify(cfg.outcomes)}, "summary": two short factual sentences about who they were and what happened, "data": {${wanted ? "only the ones below they answered" : ""}},${days ? ' "been": [],' : ""} "call_back": null, "do_not_call": false}
${wanted ? `For "data", leaving out every one they didn't answer or weren't clear about: {${wanted}}\n` : ""}Use only what was said. If they hung up before anything was settled, the outcome is "other".${bookingNote(booking)}
"do_not_call" is true only if they asked not to be called again, in any words (stop calling me, take me off your list, don't ring this number): they will never be called again. A plain "not interested" or "not now" is not that: false.
If they asked to be called back, the outcome is "call_back_later". If the call ended on a call back (they asked for one, or said when you should ring again or when the person you need will be there: "she's in after 3", "maybe in 3 hours"), "call_back" is {"in_minutes": a number} for a length of time ("in an hour" = 60) or {"at": "the day as they said it, then the time in 24 hours"} for a day or clock time, their time, like {"at": "next Friday 15:00"}, {"at": "tomorrow 09:00"} or {"at": "today 16:30"}: never a date you worked out. A time picked or offered for a meeting or booking is never a call back, also when it didn't go through ("the team will confirm a time" isn't one either): then "call_back" is null.
${timeNow(zone)}
${comingDays(zone)}
A day goes in "data" the way they said it ("next Friday", "the ninth"), and in the summary too: never with a date you worked out.${days ? ' "been" lists the keys in "data" whose day had already happened ("it left on Friday"); a day still to come isn\'t in it.' : ""}`;
}

/**
 * What the wrap-up still looks for: the listen-for fields, and the workflow's own questions when the call didn't reach
 * the workflow's ending (2027-01-02: "it ships next Tuesday" said before the agent knew it had the right person, or just
 * before they hung up, was in the transcript and the summary and never in the answers). Only questions this call could
 * have reached (core `openFields`), and never a phone or email: on real calls it wrote "not provided" there. Pure.
 */
function stillMissing(schema, saved, steps, endedByWorkflow) {
  const open = new Set(endedByWorkflow ? [] : openFields(steps, saved).filter((k) => !/phone|mobile|e-?mail/i.test(k)));
  return schema.filter((f) => !saved[f.key] && (f.from === "listen" || open.has(f.key)));
}

/** The useful parts of the model's reply, or null. Pure. */
function parseWrapUp(reply, cfg, fields, now = new Date()) {
  const match = /\{[\s\S]*\}/.exec(String(reply || ""));
  if (!match) return null;
  let raw;
  try {
    raw = JSON.parse(match[0]);
  } catch {
    // Not JSON after all: the call is filed without a summary.
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const data = {};
  for (const f of fields) {
    const v = raw.data && raw.data[f.key];
    if (v !== null && v !== undefined && String(v).trim()) data[f.key] = String(v).trim().slice(0, 500);
  }
  return {
    outcome: cfg.outcomes.includes(raw.outcome) ? raw.outcome : null,
    callBack: callBackOf(raw.call_back, theirToday({ ...cfg, flow: cfg.flow || {} }, now)),
    doNotCall: raw.do_not_call === true,
    summary: typeof raw.summary === "string" ? raw.summary.trim().slice(0, 1200) : null,
    data,
    been: Array.isArray(raw.been) ? raw.been.map(String) : [],
  };
}

/** A call-back ask from a tool or a wrap-up: {inMinutes} or {at: "YYYY-MM-DD HH:MM"}, or null. They give the day as it was said; `today` (theirs) turns it into a date. Pure. */
function callBackOf(raw, today = "") {
  if (!raw || typeof raw !== "object") return null;
  const minutes = Number(raw.in_minutes ?? raw.inMinutes);
  if (Number.isFinite(minutes) && minutes > 0) return { inMinutes: Math.round(minutes) };
  const at = dayAndTime(typeof raw.at === "string" ? raw.at : "", today);
  return at ? { at } : null;
}

/** Never throws; null when it can't. */
async function wrapUp({ llmModel, lines, cfg, fields, ChatContext, booking = null, timeoutMs = 12000, log = console }) {
  try {
    const chatCtx = ChatContext.empty();
    chatCtx.addMessage({ role: "user", content: wrapUpPrompt(lines, cfg, fields, booking) });
    const read = (async () => {
      let reply = "";
      for await (const chunk of llmModel.chat({ chatCtx })) reply += (chunk.delta && chunk.delta.content) || "";
      return reply;
    })();
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs));
    const reply = await Promise.race([read, timeout]);
    if (reply === null) log.warn(`[WrapUp] no reply in ${timeoutMs} ms`);
    const parsed = parseWrapUp(reply, cfg, fields);
    if (reply && !parsed) log.warn(`[WrapUp] unreadable reply: ${String(reply).slice(0, 200)}`);
    return parsed;
  } catch (err) {
    log.warn(`[WrapUp] failed: ${err.message}`);
    return null;
  }
}

module.exports = { stillMissing, wrapUp, parseWrapUp, wrapUpPrompt, callBackOf };
