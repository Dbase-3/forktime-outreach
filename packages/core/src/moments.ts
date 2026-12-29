// Three moments on a call that comes in where the system decides, not the call model (owner 2026-12-25: "yes bro go
// ahead"). The base bench's answering agents got them wrong however the rules were worded: more rules took the score from
// 63 to 59 of 100. The model holds the workflow, the calendar and thirty rules at once, and lost these among them:
//
//  - danger:    someone needs the emergency services now, and was asked for an address.
//  - call_back: they only want someone to ring them, and were asked "what time suits you?" up to a dozen times.
//  - change:    they want to move or cancel a booking that isn't in the calendar, and were booked a second one.
//
// Built like the front desk (front-desk.ts, who-on-line.ts): Jev reads what's happening from their last words, the code
// swaps in a short set of instructions with one job, and counts what's been asked. The model still finds the words, so
// it works in every language and never sounds read out. Pure: the agent does the HTTP.


export type MomentKind = "danger" | "call_back" | "change";
export type Slot = "name" | "number" | "about" | "time" | "change";

/** The moment a call is in. `tries` = how often each detail has been asked for; `going` = they're ringing for help. */
export interface Moment {
  kind: MomentKind;
  tries: Partial<Record<Slot, number>>;
  going?: boolean;
  /** Danger: how many replies have told them to ring for help. */
  told?: number;
  /** Their number is hidden, so a message is no use without one. */
  needsNumber?: boolean;
}

/** Below these, Jev's answer changes nothing. Danger is missed at a cost, so it needs less. */
export const MOMENT_MIN: Record<MomentKind, number> = { danger: 0.5, call_back: 0.6, change: 0.6 };

type Choice = { choice?: string; probabilities?: Record<string, number> } | null | undefined;
type Question = { type: "choice"; instructions: string; criteria: Record<string, string> };

/** What Jev is asked on each of their turns. Two reads in one request. */
export function momentQuestions(business: string, now: Moment | null): Record<"danger" | "wants", Question> {
  const who = `Someone rang ${business || "a business"} and an AI assistant answered. Read the conversation.`;
  return {
    danger: {
      type: "choice",
      instructions: `${who} Going by the caller's LAST line, does anyone need the emergency services (ambulance, fire, police) right now?`,
      criteria: {
        now: "Yes: a person's life or safety is at risk at this moment. For example trouble breathing, heavy bleeding, collapse, a bad reaction, fire, smoke, a smell of gas, sparks or live electricity by water, being threatened or attacked, someone about to hurt themselves.",
        going: "It was an emergency, and they now say they are calling the emergency services, will do it, have done it, or are getting out.",
        no: "No: nobody's life or safety is at risk right now. That covers a job that's urgent for the business (a leak, a blocked drain, a lockout), pain or worry without danger to life, something that happened before, and questions about emergencies in general.",
      },
    },
    wants: {
      type: "choice",
      instructions: `${who} What does the caller want, going by everything they've said and above all their LAST line?`,
      criteria: {
        call_back:
          now?.kind === "call_back"
            ? "Still for someone from the business to ring them. Any answer to what the assistant asks for that call counts: their name, what it's about (\"I want a check-up\"), a time; so does asking when or whether they'll be rung."
            : "Only for someone from the business to ring them back, instead of going through it on this call: they ask to be called back, or can't talk now and want a call later. Not when the caller says they'll ring again themselves, and not a heads-up they'd like before a visit (\"call me when he's close\").",
        change:
          now?.kind === "change"
            ? "Still to have a booking they already had moved, changed or cancelled. That includes giving their name, which booking it is, or the new day they'd like."
            : "To move, change, cancel or check a booking or appointment they ALREADY had before this call. Not one being made on this call, and not a question about whether a new one could be changed later.",
        other: now
          ? "They've changed their mind: they now ask to be booked, or to go through it on this call after all, or for something different altogether."
          : "Anything else: a new booking, a price, a question, an answer to the assistant, a message for someone, asking for a person, selling something, or carrying on with the call.",
      },
    },
  };
}

const sure = (a: Choice, pick: string, min: number) => Boolean(a && a.choice === pick && Number(a.probabilities?.[pick]) >= min);

/**
 * Jev's answers → the moment the call is in now. Null = none, the workflow carries on. Danger wins over everything. A
 * read that's missing or unsure keeps the call where it is: a call back half taken isn't dropped for a slow answer.
 */
export function momentOf(answers: { danger?: Choice; wants?: Choice } | null | undefined, now: Moment | null): Moment | null {
  if (!answers) return now;
  const { danger, wants } = answers;
  if (sure(danger, "now", MOMENT_MIN.danger)) return now?.kind === "danger" ? { ...now, going: false } : { kind: "danger", tries: {} };
  if (now?.kind === "danger") return sure(danger, "no", 0.7) ? null : { ...now, going: sure(danger, "going", 0.5) || now.going };
  for (const kind of ["call_back", "change"] as const) {
    if (sure(wants, kind, MOMENT_MIN[kind])) return now?.kind === kind ? now : { kind, tries: {} };
  }
  if (now && sure(wants, "other", 0.7)) return null;
  return now;
}

// ─── What the call model is told while a moment lasts ─────────────────────────────────────────────

const SLOTS: Record<MomentKind, Slot[]> = { danger: [], call_back: ["name", "about", "number"], change: ["name", "number", "change"] };
/** On a call back the number is always checked; on a change only a hidden one is asked for (the booking has theirs). */
const slotsOf = (m: Pick<Moment, "kind" | "needsNumber">) => SLOTS[m.kind].filter((s) => s !== "number" || m.kind === "call_back" || m.needsNumber);
/** How often each detail is asked for. A name is worth a second go: without it nobody knows who to ring. */
const LIMIT: Record<Slot, number> = { name: 2, number: 2, about: 1, time: 1, change: 1 };
const ASK: Record<Slot, string> = {
  name: "their name",
  number: "whether the number they're calling from is the best one to ring them on",
  about: "what it's about",
  time: "",
  change: "which booking it is and what they'd like instead",
};
const NAME_FIELD = /^(contact_?|full_?|caller_?|customer_?)?name$/i;
const FIELD: Record<Exclude<Slot, "name">, string> = { number: "call_back_number", about: "call_about", time: "call_back_time", change: "booking_change" };

/** Where a detail is saved: the agent's own name question when it has one, so its answer isn't asked for again. */
export function slotField(slot: Slot, fields: Iterable<string>): string {
  return slot === "name" ? ([...fields].find((f) => NAME_FIELD.test(f)) ?? "caller_name") : FIELD[slot];
}

/** The fields `note` takes in this moment. */
export const momentFields = (m: Pick<Moment, "kind" | "needsNumber">, fields: Iterable<string>): string[] =>
  // A time they give unasked is worth having; asking for one only brought "so when will they ring?" (bench 2026-12-25).
  [...slotsOf(m), ...(m.kind === "call_back" ? (["time"] as const) : [])].map((s) => slotField(s, [...fields]));

/** What the transcript says when the system takes a moment over (the business reads it). */
export const MOMENT_LINE: Record<MomentKind, string> = {
  danger: "Someone may be in danger: told them to call the emergency services",
  call_back: "They only want a call back: taking their details",
  change: "No booking found under their number: taking a note of the change",
};

export const MOMENT_REFUSAL = "Not now: do only what your instructions say for this moment.";

/**
 * "Ava, when will they ring?" was saved as the caller's name (bench 2026-12-25). The agent's own name is refused until
 * they've been asked twice: a caller can share it. Returns what note answers, or null when the value is fine.
 */
export function ownName(m: Moment, field: string, value: string, agent: string | undefined, fields: Iterable<string>): string | null {
  const same = Boolean(agent?.trim()) && value.trim().toLowerCase() === agent!.trim().toLowerCase();
  return same && field === slotField("name", fields) && (m.tries.name ?? 0) < LIMIT.name ? `Not saved: ${agent} is your name, they were speaking to you. Ask theirs.` : null;
}

/** The details still to get, and the one they were asked for last. `saved` = this call's answers so far. */
function slotsLeft(m: Moment, saved: Record<string, string>, fields: string[]) {
  const got = (s: Slot) => Boolean(saved[slotField(s, fields)]?.trim());
  const open = slotsOf(m).filter((s) => !got(s));
  // The last one asked for that hasn't been answered: their last words may be the answer.
  const waiting = [...open].reverse().find((s) => (m.tries[s] ?? 0) > 0) ?? null;
  return { waiting, next: open.find((s) => s !== waiting && (m.tries[s] ?? 0) < LIMIT[s]) ?? null, again: waiting && (m.tries[waiting] ?? 0) < LIMIT[waiting] };
}

/** A reply in this moment has asked for the next detail: counted, so nothing is asked for over and over. Pure. */
export function countMoment(m: Moment, saved: Record<string, string>, fields: string[]): Moment {
  if (m.kind === "danger") return { ...m, told: (m.told ?? 0) + 1 };
  const { waiting, next, again } = slotsLeft(m, saved, fields);
  const asked = again ? waiting : next;
  return asked ? { ...m, tries: { ...m.tries, [asked]: (m.tries[asked] ?? 0) + 1 } } : m;
}

/** What they're told when they ask when they'll be rung, unless the business says something about it. */
const CANT_SAY_WHEN = "They'll get your message, but I can't see when they'll ring, sorry.";

/** How a call that ended with someone in danger is filed, whatever ending the model named: the business is emailed about it. */
export const EMERGENCY_OUTCOME = "emergency";
/** The outcome a call is filed under. Someone who turned out to be safe, and went on with the call, keeps the call's own. */
export const filedAs = <T extends string | null>(m: Moment | null | undefined, outcome: T): T | typeof EMERGENCY_OUTCOME => (m?.kind === "danger" ? EMERGENCY_OUTCOME : outcome);

/** Told this often to ring for help and still not going: the call ends, so their phone is free for it. */
const TOLD_ENOUGH = 4;

/** The one thing to do now, under "Right now", beside their last words and in note's result. */
export function momentNow(m: Moment, saved: Record<string, string>, fields: string[], emergency: string): string {
  if (m.kind === "danger") {
    if (m.going) return "They're getting help. Let them go at once: call end_call with outcome other, its goodbye a few calm words telling them to go and get help. If their last words ask something, the goodbye answers it first: the emergency services will tell them what to do.";
    if ((m.told ?? 0) >= TOLD_ENOUGH) return `They've been told several times. Call end_call with outcome other: its goodbye says you're letting them go so their phone is free to call ${emergency}.`;
    if (m.told) return `Answer what they've just said, honestly and in a few words: nobody from the business can make this safe, only ${emergency} can, and once it's safe they can ring back about the rest. Then ask them to make that call now. New words, not the ones you've used.`;
    return `Your whole reply, with nothing before it: tell them to call ${emergency} now, and to get away from it first if it could hurt them where they are. One or two short, calm sentences.`;
  }
  // Lines to say, not words to avoid: told never to say it, Haiku 4.5 still promised "they'll get back to you" and
  // "they'll sort it out" in most calls (bench 2026-12-25); a line it's given, it says.
  const finish =
    m.kind === "call_back"
      ? `end the call now, with no more questions: call end_call with outcome call_back_later. Its goodbye, in the language you're speaking: first the answer if their last words ask something (when or whether they'll be rung: "${CANT_SAY_WHEN}"), then "I'll pass on that you'd like a call about [what it's about]. Thanks for calling, bye."`
      : `end the call now, with no more questions: call end_call with outcome other. Its goodbye, in the language you're speaking: first a short answer if their last words ask something, then "I've noted that you'd like [the change]. Your booking stays as it is until someone here changes it. Thanks for calling, bye."`;
  const { waiting, next, again } = slotsLeft(m, saved, fields);
  const first = Object.keys(m.tries).length
    ? ""
    : m.kind === "change"
      ? "say you can't see a booking under the number they're calling from, so nothing has been changed; then "
      : "say, in the language you're speaking, \"Of course, I'll take a message so the team can ring you.\" and nothing about when; then ";
  const ask = (s: Slot) => (s === "number" && m.needsNumber ? "the best number to ring them on (theirs is hidden)" : ASK[s]);
  const doNext = (s: Slot | null) => (s ? `${first}ask ${ask(s)}` : finish);
  const upper = (t: string) => t.replace(/^./, (c) => c.toUpperCase());
  if (!waiting) return next ? `Answer what they've just asked, if anything. Then ${doNext(next)}. Anything they've already told you on this call, note instead of asking.` : `${upper(finish)}.`;
  const go = next ? `answer what they've just asked, if anything, then ${doNext(next)}` : finish;
  return `You've asked ${ask(waiting)}. If their last words tell you, note it and in the same reply ${go}. If they don't: ${again ? "answer what they said, then ask once more, in other words" : `${go}. Don't ask ${ask(waiting)} again, that question is closed`}.`;
}

/** Whether end_call may run. Someone in danger isn't hung up on until they're on their way to help, or have been told enough times that the line is better free. */
export const mayEnd = (m: Moment | null | undefined): boolean => m?.kind !== "danger" || Boolean(m.going) || (m.told ?? 0) >= TOLD_ENOUGH;

/** The moment's job, in place of the agent's own instructions, workflow and knowledge. */
export function momentJob(kind: MomentKind, business: string, agent = ""): string {
  const own = agent ? ` "${agent}" is your name: they're speaking to you, it's never theirs.` : "";
  if (kind === "danger") {
    return `# Your job
Someone on this call may be in danger. Nothing else matters now: get them to the emergency services.
- No questions, no booking, no message, no details to take.
- Never say how to treat, fix or switch off anything: the emergency services do that.`;
  }
  if (kind === "call_back") {
    return `# Your job
They want someone from ${business} to ring them, and don't want to go through it now. That's your only job: who they are, what it's about and the number to ring, for the team. A time they'd like, if they say one, goes in the note too. Note only what they said; what they haven't said, you don't note.${own}
- You take a message; the team reads it after the call. Asked when or whether they'll be rung: what the business says about that below, if anything. If it says nothing: "${CANT_SAY_WHEN}" Asked again: the same in fewer, other words.
- Offer nothing else: no booking, no times. A question the business answers below: answer it in a few words. Any other: say you'll add it to the message.
- One question in a reply, and never one they've left unanswered twice.`;
  }
  return `# Your job
They want to change a booking they already have. The calendar was checked just now under the number they're calling from, and there's no booking there. It can't be looked up any other way: not by name, email or another number.
- Your only job is a note for the team: who they are, and what they'd like changed.${own}
- Note the change once they've said what they'd like instead (a new day or time, or to cancel it).
- Asked to look under a name or another number: you can only look under the number they're calling from, and there's nothing there. Never offer times, never make a new booking, and never say it's moved, cancelled or sorted, or that it will be.
- Asked what happens next: until someone from the business changes it, the booking stays as it is; you'll pass the note on. One question in a reply.`;
}

const EMERGENCY: Record<string, string> = { US: "911", CA: "911", MX: "911", AU: "triple zero (000)", NZ: "111", GB: "999", IE: "999", HK: "999", IN: "112", ZA: "112" };
const EU = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IT LV LT LU MT NL PL PT RO SK SI ES SE NO IS CH".split(" "));
/** Who to ring in an emergency there. A place we can't tell, or aren't sure of, gets no number: a wrong one costs time. */
export const emergencyIn = (country: string | null): string => {
  const n = country ? (EMERGENCY[country] ?? (EU.has(country) ? "112" : null)) : null;
  return n ? `the emergency services on ${n}` : "their local emergency services";
};

/** Calls that come in, when Jev can be asked. */
export const momentsOn = (direction: "inbound" | "outbound", jev: boolean): boolean => direction === "inbound" && jev;

/**
 * Whether a call back is the system's to take. An agent that books pulls them towards a time, so always. One that takes
 * messages (a law firm, a restaurant with no calendar) already does this with the business's own questions: only when
 * they ask before any of those is answered. "Call me back on this number", said mid-message, cut them off (bench 2026-12-25).
 */
export const takesCallBack = (calendar: boolean, saved: Record<string, string>): boolean => calendar || !Object.values(saved).some((v) => v?.trim());

/** They have a booking after all: the reply is told, and the workflow's own tools change it. */
export const bookingFound = (text: string) => `Their bookings were looked up just now, so don't call find_booking. ${text}\nAsk which one they mean if it isn't clear, then help them change it.`;

