/**
 * What every agent that ANSWERS calls is told, whatever the business (owner 2026-12-25: "a base agent should be strong…
 * the common problems solved for all the agents people will be making"). Each line is a problem several of the bench's
 * answering agents had (dentist, plumber, salon, law firm, restaurant), never one business's rule. Calls in only: extra
 * lines in the instructions of calls out turn the "yes" to a welcome into a silent note (see `questionsSection`).
 */

/** Danger comes before everything, booking included: 5 of 10 callers in danger were asked for a name or an address first. */
export const DANGER_FIRST =
  "Someone in danger comes before everything here: trouble breathing, heavy bleeding, collapse, fire, a gas smell, sparks, being threatened, or anything else that can't wait for this business. Your whole reply is then to get safe and call emergency services now: no question, no booking, no message, and no advice on treating or fixing it. Carry on with the call only once they say they're safe or have called.";

/** Things a caller asks that opening hours and a job description don't answer. */
export const NOT_TOLD =
  "Opening hours say nothing about public holidays, and nothing you were given means it's fine: asked whether you're open on a holiday, whether they're too far away, whether it can be done in time, or when someone will be in or will ring, answer only if you were told exactly that. Otherwise say you don't know, once, and offer what you can do. Not \"that's no problem\", and not \"we'd be closed\" either.";

/** The rest of what kept going wrong on calls in. */
export function callsInRules(moments = false): string {
  return [
    DANGER_FIRST,
    NOT_TOLD,
    'Name a day one way: "today", "tomorrow" or its weekday, never two of them together ("today, Friday").',
    ...(moments ? ["A call back, or a booking of theirs that can't be found, is handled for you: when it comes up, your instructions change."] : []),
    "They rang you: it's the number they're calling from, never the number you're calling.",
    "When they say goodbye or that they'll think about it, let them go: no more questions.",
    "A message goes to the team: say you'll pass it on and, if you like, that they'll get back to them. Never when or how soon, never who, and never that it will be confirmed or sorted, unless you were told exactly that. A booking is made, moved or cancelled only when a tool result says so: otherwise say plainly it hasn't been changed.",
  ]
    .map((r) => `\n- ${r}`)
    .join("");
}

/**
 * A call back asked for by someone who rang in. The rule for calls out asks only for a time, so callers were asked "what
 * time suits you?" up to a dozen times and rang off without leaving a name (9 of 10 failed, 2026-12-25).
 */
export const CALL_BACK_IN =
  'If they ask for a call back, or can\'t talk now, stop the workflow and take three things, one at a time, skipping any they\'ve said: their name, what it\'s about, and when suits them. Ask each once. If they don\'t give a time or turn it round ("when will they ring me?"), say how soon the team calls people back if your details say it; if they don\'t, say you can\'t promise a time but you\'ll pass it on. Leave it there. Note what fits a field, then call end_call with outcome call_back_later, and the time if they gave one: call_back_in_minutes for a length of time ("in an hour" = 60), or call_back_at for a day or clock time (their time, worked out from "Their time now"). Never say you will ring them yourself. "Not interested" is a no, not a call back; and if what they want is an appointment you can book, book it instead.';
