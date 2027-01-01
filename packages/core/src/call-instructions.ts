// What the voice model is told on a real call, built from the agent the owner
// made: who it is (their prompt), how to talk on a phone, the facts of this
// call, the workflow protocol and where the call is now, and the knowledge it
// answers from. Pure, so the API, the agent and tests build the same text.

import { CALL_BACK_IN, callsInRules } from "./calls-in";
import { emergencyIn, momentJob, momentNow, type Moment } from "./moments";
import { countryOfZone } from "./phone";
import { MODE_FIELD, currentMode, modeNow, modesOf, modesSection } from "./modes";
import { voiceById } from "./voices";
import { readsSpeechTags, stripSpeechTags } from "./speech-tags";
import { LANGUAGE_INFO } from "./languages";
import { addDays, dateIn, isLiveBooking } from "./calendar";
import { readAnswer } from "./spoken";
import { fill } from "./variables";
import { outcomesOf } from "./flow-tree";
import { noteDate } from "./spoken-day";
import { DATE_FORMAT, UNLESS_HEARD, answerFormat, describePosition, sayNow, type Ahead, type AskStep, type Position } from "./workflow-run";
import { UNLESS_SAID, askedOut, askedOutNow, beforeAsking, besideTheirWords, goneOn, goneOnNow, leftOutLine, questionsSection, type Asked } from "./asked";
import { transferNow, transferOfStep, transfersNow, transfersSection } from "./transfer";
import { messageNow, messageOfStep, messagesSection, textsAnyNumber } from "./caller-messages";
import { referralLine } from "./referral";
import { DECIDER_COMING, DECIDER_NAME, DECIDER_TIME, FRONT_DESK_FIELDS, atFrontDesk, deciderWords, frontDeskNow, frontDeskOf } from "./front-desk";
import type { SchemaField } from "./agent-data";
import type { CallerMessage, Flow, Step } from "./types";

/** Endings any call can reach besides the workflow's own (the model picks one with end_call). */
export const STANDARD_OUTCOMES = ["not_interested", "call_back_later", "do_not_call", "wrong_number", "voicemail", "other"] as const;

/** Knowledge up to this size goes in the instructions; above it, the agent searches. */
export const INLINE_KNOWLEDGE_CHARS = 8000;

export interface CallSetup {
  flow: Pick<Flow, "name" | "agent" | "prompt" | "greeting" | "steps" | "timezone"> & Partial<Pick<Flow, "transfers" | "messages" | "modes">>;
  business: string;
  direction: "inbound" | "outbound";
  /** Variables for this call: agent, business, today, first_name, name, phone, the contact's fields. */
  values: Record<string, string>;
  schema: SchemaField[];
  knowledge: { inline: { name: string; text: string }[]; searchable: boolean };
  test: boolean;
  /** A connected calendar the agent books into during the call (check_times / book_time). */
  calendar?: { provider: string; name: string } | null;
  /** Earlier calls with this person, and why this one is being made (campaign calls). */
  history?: CallHistory | null;
  /** Their time zone (from their number, else the agent's): the clock a call-back time is said in. */
  theirZone?: string | null;
  /** The zone the API worked `values.today` out in (the agent's valid zone, else the workspace's, else UTC): the list of days uses it too. */
  zone?: string | null;
  /** Who rings back when they ask for it: a campaign books the call itself; on any other call the team is told. Missing = "team". */
  callBackBy?: "campaign" | "team" | null;
  /** Jev decides who's on the line (`who-on-line.ts`): the model never notes talking_to and isn't told how to tell. */
  whoByJev?: boolean;
  /** The calendar's free times, fetched when the call was answered (check_times' own words, with the values in brackets). */
  freeTimes?: string | null;
  /** Jev reads the moments the system takes over on calls in (`moments.ts`). */
  momentsByJev?: boolean;
  /** The moment the call is in now, with this call's answers so far (values can hold the contact's own name). */
  moment?: { now: Moment; saved: Record<string, string> } | null;
  /** How often each question has been asked (`asked.ts`). */
  asked?: Asked;
  /** Questions the call went on without (`leftOut`). */
  leftOut?: string[];
}

/** "It's 6:05 pm on Tuesday 1 December their time": a call-back time is worked out from this. Pure. */
export function timeNow(zone: string, now = new Date()): string {
  let z = zone;
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: z });
  } catch {
    z = "UTC";
  }
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: z, hour: "numeric", minute: "2-digit", hour12: true }).format(now).toLowerCase();
  const day = new Intl.DateTimeFormat("en-AU", { timeZone: z, weekday: "long", day: "numeric", month: "long" }).format(now).replace(",", "");
  return `Their time now: ${clock} on ${day} (${dateIn(z, now)}, ${z}).`;
}

/**
 * Busy, or "call me back later" (owner 2026-12-01: Aadeel asked twice for a call back in an hour and
 * was asked the workflow's question both times). Said for every agent, not in the owner's prompt.
 * Only campaign calls book the call back themselves (review 2026-12-02: every call promised "I'll call
 * you back"); on any other call the team is told, so the agent says the team will call.
 */
export function callBackRule(by: CallSetup["callBackBy"] = "team"): string {
  const confirm =
    by === "campaign"
      ? 'Then confirm the time in a few words ("Sure, I\'ll call you back around 3:15") and'
      : 'Then confirm the time in a few words, saying someone from the team will call them back then ("Sure, I\'ll have the team call you back around 3:15"): never say you will call them yourself. Then';
  return `If they're busy, ask you to call back (in any words: "call me back in an hour", "I'm driving", "not a good time, try later"), or the person you need isn't there (a receptionist or someone else answers: ask when that person is free), stop the workflow: don't ask its question, don't pitch. Busy right now is this, not a no, even said with "no thanks" ("No, thank you, I'm busy at the moment"): never note it as not interested and never say goodbye to it. But "not interested" said in any words, busy or not ("I said not interested, I'm busy"), is a no, and so is a no with nothing about time ("we don't need it"). A call back is for talking again later; if what they want is the meeting itself (they name a day for it, or ask what times you have) and you can book it, that's a yes to the meeting: book it, not a call back. If they haven't said when, ask once when suits them. ${confirm} call end_call with outcome call_back_later and the time: call_back_in_minutes for a length of time ("in an hour" = 60), or call_back_at for a day or clock time (their time). If they won't say a time, end with call_back_later and no time.`;
}

/** The rule on a campaign call (it books the call back itself). */
export const CALL_BACK_RULE = callBackRule("campaign");

/** A valid IANA zone, or null. Pure. */
function validZone(zone: string | null | undefined): string | null {
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

/** What we know from earlier calls with this person (the API builds it; owner 2026-11-26: "does the agent know it's a second call?"). */
export interface CallHistory {
  /** This is call number N with them (counting calls they answered). */
  callNumber: number;
  /** When the last answered call was, in words ("3 days ago"), or null. */
  lastCall: string | null;
  /** Answered calls, newest first (at most 5). */
  /** `other` = a different campaign's call, so about something else (owner's supplier call 2027-01-02). */
  calls: { when: string; outcome: string; summary: string; other?: boolean }[];
  /** Answers they gave on earlier calls about the same thing (`key` = the field, so the question that asks it can say so). */
  known: { key?: string; label: string; value: string }[];
  /** Why this call is being made, from whatever started it (a GHL step's "1-week check-in"), or "". */
  purpose: string;
  /** How we got their number, when someone on another call gave it (save_referral); said only if they ask. */
  referral?: string;
}

/** The "Earlier calls" part of the instructions, or "" when there's nothing to say. Pure. */
export function historySection(h: CallHistory | null | undefined): string {
  if (!h || (!h.calls.length && !h.purpose.trim() && !h.referral?.trim())) return "";
  const lines = ["# Earlier calls with them"];
  if (h.calls.length) {
    lines.push(`- This is call ${h.callNumber} with them${h.lastCall ? `; the last one was ${h.lastCall}` : ""}.`);
    lines.push("- What happened, newest first:", ...h.calls.map((c) => `  - ${c.when}${c.other ? " (about something else)" : ""}: ${humanizeOutcome(c.outcome)}.${c.summary ? ` ${c.summary}` : ""}`));
    if (h.known.length) lines.push("- What they told you before:", ...h.known.map((k) => `  - ${k.label}: ${k.value}`));
  } else lines.push("- None that you know of. Someone else from the business may have rung them: if they bring up a call, say you're not sure about that one, never that it didn't happen.");
  if (h.purpose.trim()) lines.push(`- The purpose of this call: ${h.purpose.trim()}`);
  if (referralLine(h.referral)) lines.push(referralLine(h.referral));
  if (h.calls.length) {
    const check = h.known.length ? " When the workflow asks something listed under \"What they told you before\", don't ask it as if for the first time: check it briefly (\"Last time you mentioned …, is that still right?\") and note their answer." : "";
    const separate = h.calls.some((c) => c.other) ? " A call marked \"about something else\" had its own matter: nothing said on it answers a question on this one. Ask this call's questions as new, with no \"last time you said\"; if they bring that call up, you know about it." : "";
    lines.push(`Speak as someone who has talked with them before, and bring up what was said only when it helps.${check}${separate}`);
  }
  return lines.join("\n");
}

const humanizeOutcome = (o: string) => (o ? o.replace(/_/g, " ") : "no outcome");

/**
 * find_booking found nothing. It used to take an email "only if the result asked for it", so the model asked callers
 * for one (never allowed, and only the number they're on and the email on file are ever searched).
 */
export const NO_BOOKING_FOUND =
  "Say you can't see a booking under the number they're calling from, ask what they'd like changed, and say you'll note it. That number is the only thing that can be searched: not another number, a name or an email. So don't ask which one they booked with, and never offer to check another.";

/**
 * The language rule (fixed-language agents, owner 2026-12-01): everything said in the agent's
 * language and its script (the voice reads exactly what it's given), even when the caller mixes in
 * English. Saved answers keep their formats (days by their English names, numbers as digits).
 */
export function speakLine(language: string | undefined, gender?: "female" | "male", others: string[] = []): string {
  const lang = language || "English";
  // Auto language switching (owner 2026-12-01): the model decides, with switch_language, from what the caller says.
  const switching = others.length
    ? ` You also speak ${others.join(" and ")}. If they speak one of those (a whole reply in it, not one borrowed word) or ask for it, call switch_language with that language first, then carry on in it. Otherwise keep to ${lang}.`
    : "";
  if (lang === "English") return `Speak English.${switching}`;
  const script = LANGUAGE_INFO[lang]?.script;
  const sticky = others.includes("English") ? "even if they mix in English words" : "even if they mix in English words or answer in English";
  return `Speak only ${lang}${script ? `, written in ${script}` : ""}, in every reply, ${sticky}: what you write is read aloud by a ${lang} voice. Say numbers, times and dates the way ${lang} speakers say them. Saved answers keep their usual formats (days in English, like "next Friday" or "9 March", numbers as digits, names and emails as spelled).${gender ? ` Your voice is ${gender}: where ${lang} marks the speaker's gender, use the ${gender} forms.` : ""}${switching}`;
}

/**
 * A voice that reads delivery cues (Fish Audio S3 Pro, owner 2026-12-04) may get one now and then in the model's own
 * replies; scripted lines carry their own. Fish's advice: don't overuse them in short text, don't mix conflicting
 * ones. Any other voice is told nothing (and anything bracketed is stripped before it's spoken). Pure.
 *
 * Owner 2026-12-05: the scripted cues never reached the voice. The model re-says each line, and "never put anything
 * else in square brackets" made it drop [break] and <emphasis> every time (0 of 16 offers). Saying that lines' own
 * cues stay where they are: 6 saved Walletly turns × 3, [break] 15 of 18, <emphasis> 16 of 18, [upbeat] 14 of 18; no
 * reply went quiet; ordinary replies kept to at most one [warm] (4 of 20).
 */
export function deliveryCues(provider: string | undefined): string {
  if (!readsSpeechTags(provider)) return "";
  return " Your voice reads short cues in square brackets and a few tags. A line you're given to say may already hold them, like [upbeat], [break] or <emphasis>…</emphasis>: keep every one, exactly where it is, even when you put the line in your own words (they set how your voice says it and are never heard). Apart from those, you may start a sentence with a mood cue like [warm] where it really lifts the moment (a thank-you, good news), at most one in a reply; most replies need none. Never put anything else in square brackets.";
}

/**
 * How free times are offered and picked, added to every check_times result (calls and practice): the one place for it
 * (owner 2026-12-05, a test call: asked for afternoons and was offered 2 am and 4 am as if they fitted; named "Sunday at
 * 2 AM" and was asked "Sunday at 2 am, does that work?"). Replayed on saved Walletly turns: 21 of 30 → 30 of 30.
 */
export const OFFER_TIMES =
  'Offer two or three of these in plain words, each as a day and a time from this list ("Monday at 9 or Tuesday at 11"). Only days listed here are free: never offer another day, and never sum them up as a pattern of days and hours. If none of them fit what they asked for (that day, or mornings or afternoons), say so plainly first ("I don\'t have any afternoons free; the closest I\'ve got are …"): never offer a time as if it fits when it doesn\'t. When they pick one by saying its day or time ("Tuesday at 2"), that\'s their yes: don\'t ask them to confirm it, carry on. Only when they point at one without saying it ("the first one") or it isn\'t clear which, say that day and time back and wait for their yes. Never read out the values in brackets.';

/** What the model is told when the workflow is at a Book step on the connected calendar. */
/** book_time's email: calls never ask for one (owner 2026-12-16); the booking goes out on the number they're on. */
export const BOOK_EMAIL = "Leave empty: the booking goes out on the number they're on and any email on file. Only an email they said themselves without being asked; never ask for one.";

export const BOOK_NOW =
  "Book a time with them now. Say a few words (like \"Let me check what's free\") and call check_times. Offer two or three of the times it returns, never any other, as its result says. Call book_time only once they've picked one. If they don't want to book, call skip_booking.";

/**
 * Calendar first (owner 2026-12-18: "we ask them mornings or afternoons first, then we check… a really bad experience if
 * the next entire week is not available… we should have some visibility on the calendar before offering anything").
 * The free times are fetched when the call is answered (call.js `prefetchTimes`, practice the same), so at the booking
 * they're already in hand (no "let me check" round), and the question right before the booking (an agent's own
 * "mornings or afternoons?") is asked only about what's free.
 */
export const BOOK_WITH_TIMES =
  "Book a time with them now. The calendar's free times are below, already checked: don't call check_times for them. If they've already picked one of these times, book it with book_time now. Otherwise offer two or three of them, never any other. Call check_times only for a day they ask about that isn't below. If they don't want to book, call skip_booking.";
/** Which parts of the day the fetched free times fall in, from their own clock values ("[2026-12-21T09:00…]"). */
export function partsOfDay(freeTimes: string): Set<"morning" | "afternoon"> {
  const parts = new Set<"morning" | "afternoon">();
  for (const m of freeTimes.matchAll(/\[\d{4}-\d{2}-\d{2}T(\d{2}):/g)) parts.add(Number(m[1]) < 12 ? "morning" : "afternoon");
  return parts;
}

/**
 * The question right before the booking, with the free times known: it isn't shown at all, whatever is free; two real
 * times are offered in its place. Shown with a rule beside it ("don't ask it if…"), Haiku 4.5 read it out as written
 * 12 of 12 times (turn-eval 2026-12-18). With both mornings and afternoons free it used to be asked as written: on the
 * owner's prod call (2026-12-18) "mornings or afternoons?" came three times, "do you have both?" got "Yes, which…?",
 * and the times came as six clock times with no day. Now it's one morning and one afternoon, each with its day. No example times here: "Monday at 9 or Tuesday at 2" in
 * this line was offered word for word with Tuesday 2 pm not free (turn-eval, 2 of 4).
 */
export function offerTwo(freeTimes: string): string {
  const both = partsOfDay(freeTimes).size > 1;
  return `name two of the free times below${both ? ", one in the morning and one in the afternoon," : ""} each with the day it's listed under, and ask which of the two suits them (that is the next question, put to what's really free). Never more than three times in a reply, and never a time without its day.`;
}

/**
 * note's "Then ask" (call.js and practice `advance`): the question right before the booking, with the free times all in
 * one part of the day, becomes the two times (a model that noted first read the question from here, turn-eval 0/12).
 */
export function thenAsk(setup: Pick<CallSetup, "flow" | "calendar" | "freeTimes">, step: AskStep, question: string): string {
  if (setup.freeTimes && setup.calendar && bookingRightAfter(setup.flow.steps, step.id, setup.calendar.provider)) {
    return `Then ${offerTwo(setup.freeTimes)} Save what they pick with note, field "${step.field}" (${answerFormat(step)}). Never read out the values in brackets.\n${setup.freeTimes}`;
  }
  return `Then ask: "${question}" Save the answer with note, field "${step.field}" (${answerFormat(step)}). ${UNLESS_SAID}`;
}

/** What to do at the Book step: with the free times already fetched, they come along (no check_times round). */
export function bookNow(freeTimes?: string | null): string {
  return freeTimes ? `${BOOK_WITH_TIMES}\n${freeTimes}\n${OFFER_TIMES}` : BOOK_NOW;
}

/** The Ask step that saves this field, anywhere in the workflow. */
function askOfField(steps: Step[], field: string): Step | undefined {
  for (const s of steps) {
    if (s.kind === "ask" && s.field === field) return s;
    if (s.kind === "branch") {
      const found = askOfField(s.yes, field) ?? askOfField(s.no, field);
      if (found) return found;
    }
  }
  return undefined;
}

/** A lookahead line leads to the question right before the booking: the free times come with it, so it's never asked blind. */
function beforeBookingOf(setup: CallSetup): (field?: string) => boolean {
  const provider = setup.calendar?.provider;
  if (!setup.freeTimes || !provider) return () => false;
  return (field) => {
    const ask = field ? askOfField(setup.flow.steps, field) : undefined;
    return Boolean(ask && bookingRightAfter(setup.flow.steps, ask.id, provider));
  };
}
function timesAhead(setup: CallSetup, ahead: Ahead | null): string {
  if (!ahead || !setup.freeTimes) return "";
  const before = beforeBookingOf(setup);
  const hit = ahead.cases.some((c) => c.then.kind === "ask" && before(c.then.field));
  return hit ? `\nThe calendar's free times now (never offer any other; never read out the values in brackets):\n${setup.freeTimes}` : "";
}

/** True when a live booking is the very next step after this question (the step after it in the same list). */
export function bookingRightAfter(steps: Step[], askId: string, calendar: string): boolean {
  const i = steps.findIndex((s) => s.id === askId);
  if (i >= 0) return Boolean(steps[i + 1] && isLiveBooking(steps[i + 1], calendar));
  return steps.some((s) => s.kind === "branch" && (bookingRightAfter(s.yes, askId, calendar) || bookingRightAfter(s.no, askId, calendar)));
}

/**
 * The one turn between a booking and the closing line (owner 2026-12-04, "add the answer before goodbye turn"). A
 * booking that ends the workflow went straight to the closing line, so a question asked in the same breath as "yes,
 * book it" ("…what email does the confirmation go to?") was never answered: Haiku 4.5 calls book_time without a word
 * (6 of 6 replays, whatever the instructions or the tool's description said). Now book_time's RESULT says this, the
 * model gets that one reply (no tools), and then the call says the closing line. Where it's said matters, measured on
 * four captured booking moments: at the end of the instructions it answered the question 0–1 times in 4 (and, shown
 * the closing line, said it word for word); in the tool result, 4 of 4, and 12 of 12 plain yeses stayed silent.
 */
/** end_call's description: one copy for the call agent (call.js) and practice (practice.ts). */
export const END_CALL_TOOL =
  "End the call when it can't go on: they want to stop, ask you to call back, ask not to be called again, it's a wrong number, or it's voicemail. " +
  "If they asked to be called back, use outcome call_back_later and give the time they asked for (call_back_in_minutes or call_back_at), if they said one. " +
  "If they asked not to be called again (in any words: stop calling, take me off your list, don't ring this number), set do_not_call: they will never be called again. A plain 'not interested' or 'not now' is not that. " +
  "Not for the workflow's own ending, which the system runs. Your goodbye is spoken for you from `goodbye`: the reply that calls end_call has no words of its own, or the goodbye is said twice.";

/**
 * end_call's `goodbye` description. No AI note from the base (owner 2026-12-18: "if the person is talking and came to
 * the end they already know it's an AI, no need to repeat"; it was added on calls out since 2026-12-15, the CEO's
 * framework). An owner who wants it says so in the agent's own instructions or lines.
 */
export const GOODBYE_WORDS = "Your last words: one short, warm sentence.";
/** As `goodbye` is described on a call. A call back's promise is made here, so who makes it is said here (only a campaign's call rings back itself). */
export const goodbyeWords = (by: CallSetup["callBackBy"] = "team"): string =>
  by === "campaign" ? GOODBYE_WORDS : `${GOODBYE_WORDS} If they want a call back, it's the team who will call, not you: say "the team will call you", never "I'll call you".`;

/**
 * The AI note once is enough (owner's test call 2026-12-18: "Before I go, I'm Hannah, an AI assistant for Walletly"
 * said in a goodbye that was talked over, then again in the next one; "why are you repeating that again and again?").
 * Once an agent line has said it, the code leaves it out of any later goodbye and the instructions say so.
 */
export const toldAi = (text: string) => /\bAI assistant\b/i.test(text);
/** A goodbye without its AI sentence ("Lovely. Before I go, I'm Sara, an AI assistant for X. Thanks." → "Lovely. Thanks."). */
export function withoutAiNote(text: string): string {
  return text.replace(/[^.!?]*\bAI assistant\b[^.!?]*[.!?]?/gi, " ").replace(/\s+/g, " ").trim();
}
export const TOLD_AI_ALREADY = "They've already heard on this call that you're an AI assistant: don't say it again, in a goodbye or anywhere else.";

/**
 * Talked over the welcome (owner 2026-12-22, the Walletly campaign's first run): Jason said "Hello, this is Jason" a
 * second into the welcome, it stopped there, and the reply only asked "Have you got 30 seconds?" again: he never heard
 * who was calling or why, and hung up. Sian's "Hello?" came 0.6 s in, the welcome carried on, and the reply asked its
 * question a second time. Whether their first words after the welcome began came over its start (before about 60% of
 * it, at least 1.5 s: who's calling and why), and if so whether it stopped (`cut_off`: the call says it again) or
 * carried on (`talked_over`: it answered them, no reply). Null: they spoke later. Seconds into the call; about 2.6
 * words a second. Decided in code with the owner's OK (2026-12-22): told in the prompt, Haiku 4.5 still asked the
 * question bare (11 of 18) and replied after a welcome that had answered them (12 of 12). Pure.
 */
export function welcomeOverlap(o: { welcomeStartSec: number; callerStartSec: number; welcomeWords: number; stillPlaying: boolean }): "cut_off" | "talked_over" | null {
  const into = o.callerStartSec - o.welcomeStartSec;
  if (into < -0.5 || into >= Math.max(1.5, (0.6 * o.welcomeWords) / 2.6)) return null;
  return o.stillPlaying ? "talked_over" : "cut_off";
}

/**
 * Owner's prod call 2026-12-18: nothing was asked, yet the reply said "you're all set… Aadeel from the team will call you
 * then", then end_call put "I'll see you Monday!" in place of the workflow's closing line. Replayed: the earlier wording
 * ("…answer it now… Otherwise say nothing. Don't repeat the booking, don't say goodbye.") talked in 8 of 16, mostly an
 * invented "the team will call you back then". end_call is also ignored in code while the workflow's ending waits.
 */
export const ANSWER_AFTER_BOOKING =
  "Booked. Unless their last words asked you a question you haven't answered, your reply is empty: no words at all. The system says the closing line next (it confirms the booking and says goodbye) and ends the call, so don't thank them, confirm the time, say what happens next or who will call, or call end_call. If they did ask something, answer only that, in one short sentence, from what you know (or say plainly that you don't know).";

/** Where the call is, in words: the workflow's position, or the booking it's waiting on. */
/**
 * The welcome ends with the question the workflow is on (owner 2026-12-22, the Walletly campaign: the welcome ends "Have
 * you got 30 seconds?" and so does the first step, as the build makes it when the flow depends on the welcome's question).
 * Shown as "Ask: …" beside "a reply to the welcome is not an answer", Haiku 4.5 noted Christian's "Yeah." in silence
 * and said the pitch only in a second round (6/6 in replays, about 3 s of silence after his yes: he hung up); told the
 * welcome asked it, it says the pitch and notes in one reply (12/12; 7/12 while this line still opened with "Save it with
 * note", which led to a silent note). Words compared without cues, variables or case. Pure.
 */
export function welcomeAsked(greeting: string | undefined, position: Position): boolean {
  return position.next.kind === "ask" && !position.say.length && endsWithQuestion(greeting, position.next.question);
}

function endsWithQuestion(greeting: string | undefined, question: string): boolean {
  if (!greeting) return false;
  const words = (t: string) => stripSpeechTags(t).replace(/\{[^}]*\}/g, " ").toLowerCase().replace(/[^\p{L}\p{N}?？؟]+/gu, " ").trim();
  const asked = words(greeting).split(/[?？؟]/).map((q) => q.trim()).filter(Boolean);
  const last = /[?？؟]\s*$/.test(words(greeting)) ? asked.at(-1) : undefined;
  const q = words(question).replace(/[?？؟]/g, "").trim();
  return Boolean(last && q && (last === q || last.endsWith(` ${q}`)));
}

/** What `note` is told about its value, the same on calls and in practice. (In the instructions, a line about noting makes Haiku 4.5 note a "yes" in silence: 8 → 19 of 20.) */
export const NOTE_VALUE = "Their answer, in the field's format. A name they spelled out: exactly the letters they gave, even if you first heard it another way.";
/** Added to NOTE_VALUE on an agent that saves a day (the day goes in as said: spoken-day.ts). */
export const NOTE_DAY = " A day: the words they used for it (\"next Friday\", \"the ninth\"), never a date you worked out.";
/** end_call's `call_back_at`, and check_times' `from`: the day as said too ("call me next Tuesday at three" was filed for a Thursday, 10 of 10). */
export const CALL_BACK_AT = "They asked to be called back at a day or clock time, their time: the day as they said it, never a date you worked out, then the time in 24 hours, like \"next Friday 15:00\", \"tomorrow 09:00\" or \"today 16:30\".";
export const TIMES_FROM = "When they asked about a particular day, that day as they said it, never a date you worked out, like \"next Friday\", \"tomorrow\" or \"the ninth\". Leave out for the next free times.";
/** note's `been`, on an agent that saves a day. Required: left optional it was never filled in, and "it shipped Monday" was saved as the Monday to come in 7 of 7 whole calls (0 of 6 once required). */
export const NOTE_BEEN = "A day: true if it has already happened (\"it left on Friday\", \"we had it the ninth\"), false if it's still to come. Anything else: false.";

/**
 * Beside their words on an agent that saves a day, every turn: Haiku 4.5 knows 2025's calendar by heart and says a day back
 * with its date from there ("next Tuesday, the 7th of January" in 2027), the right list in its instructions or not. Replayed
 * in four different weeks: wrong 54 of 80 before, 22 with the best wording in the instructions, 0 with this.
 */
function daysBeside(setup: CallSetup, now: Date): string {
  if (!setup.schema.some((f) => f.type === "date")) return "";
  const today = todayOf(setup, now);
  const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  // By week, so "next Tuesday" finds the same day here as in spoken-day.ts, and one already past is here too.
  const weeks = ["Last week", "This week", "Next week", "The week after"].map((w, k) => `${w}: ${Array.from({ length: 7 }, (_, d) => dayLabel(addDays(monday, (k - 1) * 7 + d))).join(", ")}.`);
  return `(Note from the system, not said by them. Name a day the way they did, without its date. If they ask for the date, read it here: today is ${dayLabel(today)}. ${weeks.join(" ")})`;
}

/** The note beside their last words for this moment, or "" (`besideTheirWords`, `daysBeside`). A question swapped for real times (right before a booking) isn't quoted. */
export function noteForTurn(setup: CallSetup, position: Position, now = new Date()): string {
  // Beside their words is where Haiku 4.5 obeys "don't ask that again" (asked.ts): the one step to take now.
  if (setup.moment) return `(Note from the system, not said by them. Do only this now: ${momentStep(setup)})`;
  const { next } = position;
  const swapped = next.kind === "ask" && Boolean(setup.freeTimes && setup.calendar && bookingRightAfter(setup.flow.steps, next.step.id, setup.calendar.provider));
  const closed = atFrontDesk(setup.flow, setup.values, setup.direction) || (swapped && !setup.leftOut?.length) ? "" : besideTheirWords(swapped ? { leftOut: setup.leftOut } : setup, position, swapped);
  return [daysBeside(setup, now), closed].filter(Boolean).join("\n");
}

function rightNow(setup: CallSetup, position: Position): string {
  const next = position.next;
  const beforeBooking = next.kind === "ask" && setup.freeTimes && setup.calendar && bookingRightAfter(setup.flow.steps, next.step.id, setup.calendar.provider);
  if (next.kind === "ask" && !beforeBooking && askedOut(setup.asked, next.step)) return askedOutNow(next.step);
  if (next.kind === "ask" && !beforeBooking && goneOn(setup.asked, setup.flow.steps, next.step)) return goneOnNow(next.step);
  if (next.kind === "ask" && welcomeAsked(setup.flow.greeting, position)) {
    return `The welcome you just said ended with "${next.question}", so it has been asked: their reply to the welcome is the answer to it (field "${next.step.field}", ${answerFormat(next.step)}).`;
  }
  if (next.kind === "action" && setup.calendar && isLiveBooking(next.step, setup.calendar.provider)) {
    const say = position.say.length ? `${sayNow(position.say.map((s) => s.text))} Then: ` : "";
    return `${say}${bookNow(setup.freeTimes)}`;
  }
  if (next.kind === "ask" && setup.freeTimes && setup.calendar && bookingRightAfter(setup.flow.steps, next.step.id, setup.calendar.provider)) {
    const say = position.say.length ? `${sayNow(position.say.map((s) => s.text))} Then ` : "";
    const two = offerTwo(setup.freeTimes);
    const offer = `${say}${two.charAt(0).toUpperCase()}${two.slice(1)}`;
    return `${offer} Save what they pick with note, field "${next.step.field}" (${answerFormat(next.step)}). If nothing below fits what they ask for, say so plainly and offer the closest. Never offer a time that isn't below, and never read out the values in brackets.\n${setup.freeTimes}`;
  }
  const target = next.kind === "action" ? transferOfStep(next.step, setup.flow.transfers) : null;
  if (target) {
    const say = position.say.length ? `${sayNow(position.say.map((s) => s.text))} Then: ` : "";
    return `${say}${transferNow(target)}`;
  }
  const message = next.kind === "action" ? messageOfStep(next.step, setup.flow.messages) : null;
  if (message) {
    const say = position.say.length ? `${sayNow(position.say.map((s) => s.text))} Then: ` : "";
    return `${say}${messageNow(message)}`;
  }
  return next.kind === "ask" && /[?？؟]/.test(next.question) ? `${describePosition(setup.asked?.[next.step.id] ? { ...position, say: [] } : position)} ${beforeAsking(setup.asked, next.step)}` : describePosition(position);
}

export function callOutcomes(flow: Pick<Flow, "steps">): string[] {
  return [...new Set([...outcomesOf(flow), ...STANDARD_OUTCOMES])];
}

const PERSONALITY: Record<Flow["agent"]["personality"], string> = {
  friendly: "warm and casual, putting people at ease",
  professional: "polite and to the point",
  upbeat: "energetic and positive",
  calm: "slow, patient and reassuring",
};

/**
 * While the call is with the first person (staff), right under "Right now": someone new coming on is noted alone.
 * In "# Who you may be talking to" only, the model greeted the owner who came on after a hold with the staff side's
 * pitch and an improvised question, noting the switch in the same reply (replays of the owner's test call
 * 2026-12-15: 0/6 twice).
 */
/** While the call is with the first person (staff): the names of the others they may turn out to be. */
function othersThanFirst(flow: CallSetup["flow"], values: Record<string, string>): string[] {
  const modes = modesOf(flow);
  if (modes.length < 2 || currentMode(flow, values)?.id !== modes[0].id) return [];
  return modes.slice(1).map((m) => m.name.trim()).filter(Boolean);
}

function newVoice(flow: CallSetup["flow"], values: Record<string, string>): string {
  const modes = modesOf(flow);
  if (modes.length < 2 || currentMode(flow, values)?.id !== modes[0].id) return "";
  return `\n- Once they've gone to get someone and you're holding, the next new voice (even just "hi") is that person: your whole reply is note "${MODE_FIELD}" as them, with no words; its result gives your words to them. Someone saying they'll fetch them ("hang on, I'll grab him") isn't them yet.`;
}

/** How the agent answers what they just said before the workflow's next line (owner 2026-12-16: "it didn't acknowledge me,
 *  it read the next line like a robot"; and "keep it open like a book": a principle, no example phrases, any language).
 *  Without it Haiku 4.5 noted in silence and read note's "Say:" word for word: 9 of 36 replays reacted, 36 of 36 with it.
 *  Only in note's result (REACT_FIRST): in the lookahead line or the cached section it made the model note first and speak
 *  in a second round (the hold step, "they're not available": 11/12 in one round before, 1-3/12 with it there). */
export const REACTION = "a few words of your own that react to what they actually said and how they said it, as someone really listening would, in the language you're speaking with them (never a stock word you could say to anything, never the same one twice in a call, and no facts or claims you weren't given, about them, others or the offer)";
/** An answer is what they mean, not the question's words (owner 2026-12-16: "Who does not want repeat customers?" was
 *  asked again three times, "why is this agent so rigid"). A principle, no example answers: any language, any way of saying it.
 *  Shown only under Right now, and only when the answer must become Yes/No or a choice: anywhere else (the cached section,
 *  a text answer) it made the model note first and speak in a second round (the hold step: 11/12 in one round before, 0-2/12). */
export const MEANING = "An answer can come in any form, a question back or a joke too: when what they mean is plain, that is their answer. A question asking to hear more (how it works, what happens next) isn't a yes yet: answer it from what you know, then ask again. Ask again only when you really can't tell, never the same thing in other words or to confirm what they plainly meant.";
/** Put before note's "Say:" / "Then ask:" (call.js and practice.ts `advance`). */
/** "Never two in a row": lines written with their own opener ("Oh, great. It's about…", "Sure, thanks, I'll hold.") got a
 *  reaction on top ("Good to hear. Oh, great. …", the owner's call 2026-12-16). */
export const REACT_FIRST = `Start your reply with ${REACTION}. Then the lines below, joined on naturally, in the same reply. If the lines below open with a reaction of their own, yours replaces it: never two in a row.`;

/** The next line for each answer, in words for the model (from `lookahead`). */
function describeAhead(ahead: Ahead, checks = "", picks = false, themselves: string[] = [], beforeBooking: (field?: string) => boolean = () => false, freeTimes = "", askedByWelcome = false): string {
  const check = checks ? `; but ${checks}, since you already have it` : "";
  const line = (c: Ahead["cases"][number]) => {
    const lead = c.when === "any answer" ? "- Whatever they answer:" : `- If ${c.when}:`;
    if (c.then.kind === "end") return `${lead} call note only, with no words (the call is ending and the system says goodbye).`;
    if (c.then.kind === "wait") return `${lead} call note and wait; its result says what's next.`;
    // The question right before the booking, with the free times known (calendar first, 2026-12-18): a "say" line here
    // was read as written, "mornings or afternoons?" with only mornings free (0/8 in turn-eval), whatever followed it.
    if (beforeBooking(c.then.field)) {
      const first = c.then.say.length ? `say "${c.then.say.join(" ")}", then ` : "";
      return `${lead} ${first}${offerTwo(freeTimes)} Then call note.`;
    }
    const words = [...c.then.say, c.then.question].join(" ");
    // A line that isn't a question ("Sure, thanks, I'll hold.", while staff fetch the owner): said with "ending with
    // the question", the model said it and never noted (owner's test call 2026-12-15, replayed 0/6), so the
    // workflow stayed on the staff side and the owner never heard the offer.
    if (!/[?？؟]/.test(c.then.question)) return `${lead} say "${words}"${check ? ` (${check.slice(6)})` : ""}, then call note in that same reply. That line isn't a question, so the note is what ends your reply: never leave it out.`;
    const heard = c.then.say.length ? `; before the question, ${UNLESS_HEARD}` : "";
    return `${lead} say "${words}" (ending with the question${heard}${check}), then call note.`;
  };
  // Every answer leads to the same line: one case, so there's nothing to be unsure about (owner's test call 2026-12-16:
  // "Who does not want repeat customers?" shown as "If Yes" / "If No" with the same line was asked again, 4/6 in replays).
  const same = ahead.cases.length > 1 && ahead.cases.every((c) => c.then.kind !== "end" && JSON.stringify(c.then) === JSON.stringify(ahead.cases[0].then));
  const cases = same ? [{ ...ahead.cases[0], when: "any answer" }] : ahead.cases;
  // Busy isn't a no (the CEO's test call 2026-12-15: "No, thank you. I'm busy at the moment." was noted Not interested
  // and got the goodbye, 6/6 in replays; the call-back rule in "On the phone" alone: 4/6). Shown where an answer ends the call.
  const busy = ahead.cases.some((c) => c.then.kind === "end")
    ? [`- If they're busy right now, even with a "no thanks" ("No, thank you, I'm busy at the moment"): that's none of these, so no note: ask when's a better time for a couple of minutes (a call back, see On the phone): the time they give for that is when to call them back, never a time to book. "Not interested", busy or not, is still a no.`]
    : [];
  // The person who answers may be the one asked for (2026-12-16, the owner's call: "Can I speak to the owner?" asked as Yes/No,
  // "Sure. Go ahead. I'm on." noted Yes and answered "I'll hold"; "Yeah, I'm the owner." 1/4 in replays). The rule in
  // "# Who you may be talking to" alone loses to the Yes/No in front of it, so it's one of the answers here.
  // Naming the field matters: "You've got her. What's up?" was understood ("Thanks for picking up…") but noted as a Yes
  // to "Can I speak to the owner?", which leads to "I'll hold" (4/6; 6/6 naming it). "Whether it's them" was asked as
  // "is the owner around?"; "whether you're speaking with the owner" is asked as that. Keep it SHORT: a longer, emphatic
  // version ("that is not an answer to …, so never note …") took staff's "You can tell me the offer" from 3/4 to 0/4,
  // and "note only "talking_to"" made staff's plain "Yeah, always" also note talking_to = Staff in silence (4/4 → 1/4)
  // until the line ended with "Anything else is an answer as usual."
  const people = themselves.map((n) => `"${n}"`).join(" or ");
  const them = themselves.length
    ? [`- If they say they are ${people} themselves: note "${MODE_FIELD}" = that name alone (not "${ahead.field}"), with no words; its result gives your words to them. If they only say go ahead, ask whether you're speaking with ${people}. Anything else is an answer as usual.`]
    : [];
  const when = askedByWelcome ? "They've been asked it, so reply to their answer in one turn: first say" : "Once you've asked it and they answer it, reply in one turn (a reply to anything else, like the welcome, is not an answer: then just ask it, with no note): first say";
  return [`${when} the words out loud (a word to acknowledge, in place of any the line below opens with: never two in a row; then the line below in your own words, dropping any part they've already heard, like who you are), then call note with their answer to "${ahead.field}". Words first, then the note. But if your instructions say to read this answer back, this turn is only the read-back: no note, no next line until they confirm.`, ...cases.map(line), ...them, ...busy, ...(picks ? [`- ${MEANING}`] : [])].join("\n");
}

/**
 * The question being asked now, or next, was answered on an earlier call: said right where the
 * line is, because the "Earlier calls" section alone didn't stop the model asking it cold
 * (turn-eval 2026-12-01: 8 of 8 asked as new).
 */
function askedBefore(history: CallHistory | null | undefined, position: Position, ahead?: Ahead | null): string {
  const known = new Map((history?.known ?? []).filter((k) => k.key).map((k) => [k.key as string, k.value]));
  if (!known.size) return "";
  const fields = new Set<string>();
  if (position.next.kind === "ask" && position.next.step.field) fields.add(position.next.step.field);
  for (const c of ahead?.cases ?? []) if (c.then.kind === "ask" && c.then.field) fields.add(c.then.field);
  const hits = [...fields].filter((f) => known.has(f));
  if (!hits.length) return "";
  return `\n${hits.map((f) => `They answered "${f}" on an earlier call: "${known.get(f)}". When you get to that question, don't ask it as if it's new: check it in your own words, like "Last time you said ${known.get(f)}, is that still right?", then stop and wait for their reply. No note in that turn: once they reply, note the answer they give (the old one if they confirm it, or the new one).`).join("\n")}`;
}

/** The contact's own details a question might ask for, as the call already has them. */
const KNOWN_DETAILS: { key: string; label: string; check: (v: string, inbound: boolean) => string }[] = [
  { key: "name", label: "name", check: (v) => `a question for their name becomes "I have you as ${v}, is that right?"` },
  { key: "phone", label: "phone number", check: (_, inbound) => `a question for their phone number becomes "Is the number ${inbound ? "you're calling from" : "I'm calling"} the best one to reach you on?"` },
];

/**
 * The call already has their name, email or phone (the contact's details) and a question is coming:
 * said right at the line, like `askedBefore`. A general rule elsewhere changed nothing (turn-eval
 * 2026-12-02: 16 of 20 still asked "Can I take your name?" of someone greeted by name; owner's
 * Hindi test call, where Aadeel hung up on it).
 */
function knownDetails(values: Record<string, string>, position: Position, ahead: Ahead | null | undefined, inbound: boolean, messages?: CallerMessage[]): string {
  const asking = position.next.kind === "ask" || (ahead?.cases ?? []).some((c) => c.then.kind === "ask");
  const check = asking ? knownDetailsCheck(values, inbound, messages) : "";
  return check ? `\n${check}` : "";
}

/**
 * The check itself, also added to `note`'s "Then ask" result (a reply that only noted reads that
 * next, not the instructions). "" when the call has none of their details.
 */
/** "a question for their name becomes …; …" for the details this call has, or "". */
function knownChecks(values: Record<string, string>, inbound: boolean): string {
  return KNOWN_DETAILS.filter((d) => values[d.key]?.trim()).map((d) => d.check(values[d.key].trim(), inbound)).join("; ");
}

export function knownDetailsCheck(values: Record<string, string>, inbound = false, messages?: CallerMessage[]): string {
  const have = KNOWN_DETAILS.filter((d) => values[d.key]?.trim());
  if (!have.length) return "";
  return `You already have their ${have.map((d) => `${d.label} (${values[d.key].trim()})`).join(", ")}. So whatever line you say next, never ask for one of those as if you didn't know: ${have.map((d) => d.check(values[d.key].trim(), inbound)).join("; ")}. Say that instead of the question, in your own words and language, then stop and wait for their reply (if you've just said it, say nothing more). Once they confirm, note that value; if they correct it, note what they say. Other questions are asked as written${values.phone?.trim() && textsAnyNumber(messages) ? TEXT_NUMBER_QUESTION : ""}.`;
}

/** An agent whose text can go to another number: asking where to send it isn't asking for their phone number, and a number they gave stands (it was asked about the call's own number instead, and the text went there: practice 2026-12-30). */
const TEXT_NUMBER_QUESTION = ", and so is one about which number to text: this number or another. If they've already given a number for the text, that's the one: read it back instead of asking about this one";

/** With the list of days. The second half: left to itself it says a wrong date out loud in the same breath as saving the day. */
const DAYS_RULE =
  "Work out any day they name (\"next Monday\", \"this Friday\") from this list, never in your head. Say it back by the name they gave it (\"after the weekend, got it\"): no date number unless they gave one or the line you were given has it.";

/** "Tuesday 5 January". */
const dayLabel = (iso: string) => new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${iso}T12:00:00Z`)).replace(",", "");

/**
 * Today and the next two weeks, each with its weekday and its YYYY-MM-DD value.
 * Given "today" alone, the call model worked weekdays out wrong (2026-11-28 test:
 * "next Monday" from a Saturday came out as 1 December in 4 of 5 runs).
 */
export function comingDays(timeZone: string, now = new Date(), count = 14): string {
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: zone });
  } catch {
    zone = "UTC";
  }
  const today = dateIn(zone, now);
  const days = Array.from({ length: count }, (_, i) => addDays(today, i + 1));
  return [`Today is ${dayLabel(today)} (${today}). The days after it:`, ...days.map((d) => `  - ${dayLabel(d)}: ${d}`)].join("\n");
}

/**
 * "Say only what you were given" and "never promise anything after this call" (2026-12-04, owner: "we should be able
 * to hit 100%"): practice calls on the Website sales template failed 5–6 in 10 on the call model filling gaps
 * (a call length, who rings from which number, "they'll answer that clearly", "the team will email you"). The old
 * rule ended "If you don't know, say the team will follow up", which taught the follow-up promise itself. Replaying
 * the nine bad turns 3 times each (apps/api/scripts/turn-replay.cjs): 25 of 27 replies failed before, 6 after
 * (with the template describing its designer call). The receptionist case is the call-back rule's "isn't there".
 */
/**
 * Where the part of the instructions that changes during a call begins (the call's clock and values, Right now).
 * Everything before it is the same on every turn, so the agent caches it (apps/platform-agent/src/llm-cache.js).
 */
export const CHANGES_FROM = "# This call";

/** The instructions split where they start changing: [same all call, changes each turn]. No marker = all of it changes. */
export function splitForCache(text: string): [string, string] {
  const i = text.lastIndexOf(`\n\n${CHANGES_FROM}\n`);
  return i < 0 ? ["", text] : [text.slice(0, i), text.slice(i + 2)];
}

/** What else the call can arrange besides a call back, for the "never promise" rule ("The" when nothing). */
function arranges(flow: Partial<Pick<Flow, "transfers" | "messages">>): string {
  const also = [transfersSection(flow.transfers) ? "putting them through (see Putting calls through)" : "", messagesSection(flow.messages) ? "sending the texts and emails under Texts and emails you can send" : ""].filter(Boolean);
  return also.length ? `Besides ${also.join(" and ")}, the` : "The";
}

/**
 * The front desk's instructions (front-desk.ts): whoever picked up before the decider, on a call we place. Only who's
 * calling, the welcome as said and Minti's own job (the decider on the line, or their name and a good time): none of the
 * agent's instructions, knowledge, offer or owner-side workflow, so there's nothing to give staff however they push
 * (owner 2026-12-17). Its own short instructions, cached like the rest up to CHANGES_FROM.
 */
function frontDeskInstructions(setup: CallSetup, now: Date): string {
  const { flow, values } = setup;
  const desk = frontDeskOf(flow)!;
  const who = deciderWords(flow);
  const names = desk.deciders.map((m) => `"${m.name.trim()}"`).join(" or ");
  const welcome = fill(flow.greeting || "", values).trim();
  const tell = desk.deciders.map((m) => m.recognise.trim()).filter(Boolean).join(" ");
  const voice = voiceById(flow.agent.voiceId);
  const callBack = setup.callBackBy === "campaign" ? "say you'll call back then" : "say someone from the team will call back then (never that you will call yourself)";
  const switching = setup.whoByJev
    ? `- Who you're talking to is worked out for you from what they say: never note ${MODE_FIELD}. When ${who} comes on, your instructions change.`
    : `- The moment they say they are ${who} themselves ("speaking", "that's me"), or someone new comes on after you were holding, note ${MODE_FIELD} as ${names}, with no words: its result gives your words to them. Someone saying they'll get them isn't them yet.`;
  return [
    `# On the phone
You are speaking on a live phone call as ${values.agent}, calling from ${setup.business}. Be ${PERSONALITY[flow.agent.personality]}. ${speakLine(flow.agent.language, voice.gender, (flow.agent.alsoSpeaks ?? []).filter((l) => l && l !== flow.agent.language))}
- One short sentence at a time, then let them talk. One question at a time.
- Plain spoken words only: no lists, no symbols.${deliveryCues(voice.provider)}
- If they ask, you are an AI assistant, and the call is recorded. Never claim to be a person.
- Never say the same sentence twice on a call: when you come back to something, use other words.
- Never promise anything after this call except a call back: no emails, information sent or anyone getting in touch. Asked to send something, say plainly this call can't, and ask for a good time to call back instead.`,
    `# Your job
Whoever picked up is ${desk.staff.name.trim().toLowerCase()} until they say otherwise${tell ? ` (${who}: ${tell})` : ""}. You called to speak with ${who}, and that is your only job here: get ${who} on the line or, if they aren't there or can't come, their name and a good time to reach them.
Your welcome, already said: "${welcome}"
- Ask for ${who}. If they go to get them, put you through or say they'll be free in a few minutes, say you'll hold and note ${DECIDER_COMING} = Yes in that same reply, then stay quiet until someone speaks.
- ${who.charAt(0).toUpperCase() + who.slice(1)} isn't there, is busy or can't come, or they offer to take a message: ask their name, then when's a good time to reach them, one at a time, noting ${DECIDER_NAME} and ${DECIDER_TIME} as they say them (note nothing else here). Then thank them, ${callBack}, and call end_call with outcome call_back_later and that time. If they won't say, thank them and end with call_back_later and no time.
- You have nothing to tell anyone here beyond your welcome: you don't have the details, and they're for ${who}. Asked what it's about, for details or a price, to explain it, or to leave a message, however they put it or push (even "tell me or I'll hang up"): in a few words, it's about what your welcome asked and it's for ${who}; then ask again for ${who}, or their name and a good time. Never anything more.
- Asked if it's a sales call: yes, briefly, then the same.
- The person who picked up is too busy to talk or asks you to call back: ask when, once, then end_call with call_back_later and that time (their time, worked out from Their time now).
- A no ("not interested", "we're fine") ends it: thank them and end_call with not_interested, nothing more offered. Asked not to be called again (stop calling, take us off your list): end_call with do_not_call set. A wrong number: end_call with wrong_number.
${switching}
- Your goodbye comes from end_call's goodbye: the reply that calls end_call has no words of its own.`,
    `${CHANGES_FROM}
- You called them.
- You're talking to: ${desk.staff.name.trim()}
- ${comingDays(validZone(setup.zone) || validZone(flow.timezone) || "UTC", now)}
  ${DAYS_RULE} A time with no day ("after three") is today if it's still ahead, else tomorrow, and say which.
- ${timeNow(setup.theirZone || setup.zone || setup.flow.timezone || "UTC", now)}${setup.test ? "\n- This is a test call by the business owner. Act exactly as on a real call." : ""}`,
    `Right now: ${frontDeskNow(flow, values)}`,
  ].join("\n\n");
}

/** Right now in a moment the system has taken over (also note's result there). */
export function momentStep(setup: CallSetup): string {
  const zone = validZone(setup.zone) || validZone(setup.flow.timezone);
  // A zone that isn't a place (UTC) says nothing about which emergency number is theirs.
  const country = zone?.includes("/") && !zone.startsWith("Etc/") ? countryOfZone(zone) : null;
  return setup.moment ? momentNow(setup.moment.now, setup.moment.saved, setup.schema.map((f) => f.key), emergencyIn(country)) : "";
}

/** A moment's own short instructions (moments.ts), like the front desk's: one job, nothing of the agent's to pull it away. */
function momentInstructions(setup: CallSetup, now: Date): string {
  const { flow, values, moment } = setup;
  const voice = voiceById(flow.agent.voiceId);
  const got = Object.entries(moment!.saved).filter(([, v]) => v?.trim());
  return [
    `# On the phone
You are speaking on a live phone call as ${values.agent}, the AI assistant for ${setup.business}. They rang you. Be ${moment!.now.kind === "danger" ? "calm and quick" : PERSONALITY[flow.agent.personality]}. ${speakLine(flow.agent.language, voice.gender, (flow.agent.alsoSpeaks ?? []).filter((l) => l && l !== flow.agent.language))}
- One or two short sentences, then let them talk. Plain spoken words only.${moment!.now.kind === "danger" ? "" : deliveryCues(voice.provider)}
- If they ask, you are an AI assistant, and the call is recorded.
- Never say the same sentence twice on a call. Never ask for an email.
- Your goodbye comes from end_call's goodbye: the reply that calls end_call has no words of its own.`,
    momentJob(moment!.now.kind, setup.business, values.agent),
    // The business's own words ("we ring back within the hour") win over "I can't see when".
    moment!.now.kind !== "danger" && setup.knowledge.inline.length
      ? `# What the business says (only to answer what they ask; none of it is something to do now)\n${setup.knowledge.inline.map((d) => `<document name="${d.name}">\n${d.text}\n</document>`).join("\n")}`
      : "",
    `${CHANGES_FROM}
- ${comingDays(validZone(setup.zone) || validZone(flow.timezone) || "UTC", now)}
- ${timeNow(setup.theirZone || setup.zone || flow.timezone || "UTC", now)}${got.length ? `\n- Told on this call: ${got.map(([k, v]) => `${k} = ${v}`).join("; ")}` : ""}`,
    `Right now: ${momentStep(setup)}`,
  ].filter(Boolean).join("\n\n");
}

export function callInstructions(setup: CallSetup, position: Position, ahead?: Ahead | null, now = new Date()): string {
  const { flow, values, schema } = setup;
  if (setup.moment) return momentInstructions(setup, now);
  if (atFrontDesk(flow, values, setup.direction)) return frontDeskInstructions(setup, now);
  const inbound = setup.direction === "inbound";
  const persona = fill(flow.prompt, values).trim();
  const facts = Object.entries(values)
    .filter(([k, v]) => v && !["agent", "business", MODE_FIELD, DECIDER_COMING].includes(k))
    .map(([k, v]) => `- ${k}: ${v}`)
    .join("\n");
  const listen = schema.filter((f) => f.from === "listen" && f.key !== MODE_FIELD && !FRONT_DESK_FIELDS.includes(f.key));
  const talkingTo = modeNow(flow, values);
  const known = knownDetails(values, position, ahead, inbound, flow.messages);
  // The welcome asked the question the workflow is on: "a reply to the welcome isn't an answer" would contradict Right now.
  const askedByWelcome = welcomeAsked(flow.greeting, position);
  // Who takes put-through calls now: their hours are in the agent's time zone.
  const openNow = transfersNow(flow.transfers, validZone(flow.timezone) || validZone(setup.zone) || "UTC", now);
  const transferLine = openNow ? `\n${openNow}` : "";
  const knowledge = setup.knowledge.inline.length
    ? setup.knowledge.inline.map((d) => `<document name="${d.name}">\n${d.text}\n</document>`).join("\n")
    : "";

  // Everything the same for the whole call first, what changes turn by turn last (owner 2026-12-11, prompt
  // caching): the agent caches up to CHANGES_FROM, so the time, the call's values and Right now come after it.
  return [
    persona,
    `# On the phone
You are speaking on a live phone call as ${values.agent}, the AI assistant for ${setup.business}. Be ${PERSONALITY[flow.agent.personality]}. ${speakLine(flow.agent.language, voiceById(flow.agent.voiceId).gender, (flow.agent.alsoSpeaks ?? []).filter((l) => l && l !== flow.agent.language))}
- Keep each reply to one or two short sentences, then let them talk. One question at a time.
- Asked the same thing again, they didn't follow your answer: say it more plainly, in other words. Never say the same sentence twice on a call.
- Plain spoken words only: no lists, no symbols, no markdown. Say times and prices the way people say them.${deliveryCues(voiceById(flow.agent.voiceId).provider)}
- If they ask, you are an AI assistant, and the call is recorded. Never claim to be a person.
- Say only what you were given: these instructions, the workflow's lines, your documents and tool results. Never fill a gap with a guess, however likely it sounds: not a price, how the service works or what it includes, how long something takes, who will call or from which number, what a meeting will cover or what anyone will tell them there, how a confirmation arrives, or where their number came from. Asked how it works, say what you were given, even if that's one sentence, and stop there. If you don't know, say so plainly ("I don't have that detail"), and if a call or meeting with the team is being set up, that they can ask it there. Asked again for the same thing, don't say it a second time: say it's a fair thing to want, and let them choose what to do.
- Never ask for their email, and never spell one out to check it, whatever a step or rule says: an email can't be got right by voice. A booking goes out on the number they're on.
- Never promise anything after this call that no tool or instruction arranges: no emails, texts, information sent, follow-ups, anyone getting in touch, or the team having something ready for them, also when they turn you down. Asked for one (something in writing, a number to ring, someone to call them), say plainly this call can't do that, then offer what it can. ${inbound ? '"I\'ll pass that on and they\'ll get back to you" is fine after a message, never when or how soon.' : '"I\'ll note that" is fine; "they can follow up" and "they\'ll get back to you" are not.'} ${arranges(flow)} one thing you can arrange is a call back at a time that suits them (see below). Never say something is booked, saved or sent unless a tool result told you it was.
- Answer what they ask honestly, even when it's awkward ("Is this a sales call?" Yes, it is), then carry on.
- ${inbound ? CALL_BACK_IN : callBackRule(setup.callBackBy === "campaign" ? "campaign" : "team")}${inbound ? callsInRules(setup.momentsByJev) : ""}`,
    modesSection(flow, setup.whoByJev),
    historySection(setup.history),
    `# The workflow
The call follows a workflow that the system runs. You never pick the next step yourself.
- When they answer the current question, save it with note. If "Right now" shows what comes after their answer, give it in that same reply: a few words to acknowledge, the next line, and the note. Otherwise call note first and wait: its result tells you what to say.
- Only note what they told you in answer to that question.${askedByWelcome ? "" : " A reply to the welcome message (like \"yes, now's fine\") doesn't answer the current question: just ask it, with no note."} Until they've answered, there's nothing to note: never note a placeholder like "waiting for answer" or "unknown".
- When your instructions say to read an answer back or spell it out, do it, then stop and wait for their reply. Call note, and say the next line, once they've confirmed it.
- Never ask a follow-up question of your own. Say each line in your own natural words, keeping its meaning, but leave out anything they've already heard on this call (if you've introduced yourself, don't do it again).
- An answer that points at something you know is still an answer: for a phone number, "this number" or "the one you're calling" means the phone number of this call (note that number if it's listed under This call, otherwise note their words); for their name, "you know my name" or "it's on there" means the name listed under This call (note that name; if none is listed, ask for it).
- If they answer a question that comes later, note that too, so it isn't asked again.${questionsSection(flow, setup.direction === "inbound")}
- If they change an earlier answer, note the new answer.
- If they ask something, answer it briefly first, then come back to the current step. That holds when the question comes with an answer ("Sure, what's new?"): note the answer, answer the question in a sentence, then say the next line. Never skip a question to get to the next line.
- When the workflow ends, the system says the closing line and hangs up for you.
- Call end_call yourself only when the call can't go on: they want to stop, ask you to call back, ask not to be called again, it's a wrong number, or it's voicemail.${
      listen.length
        ? `\n- Also listen for these, and note them whenever they come up:\n${listen.map((f) => `  - ${f.key}: ${f.description || f.label}`).join("\n")}`
        : ""
    }`,
    setup.calendar
      ? `# Booking
You can book into ${setup.calendar.name}. check_times gives the free times; book_time books one.
- Only offer free times you were given (by check_times, or listed under Right now). Never say a time is booked until book_time says so.
- Never ask them for a day or time yourself ("does a time this week work?", "when suits you?"): when they're open to it, the workflow's next line moves toward the booking, and the booking step offers real times.
- If none of the times suit them, ask what day or time would, and check that.
- Book in the name they gave you; ask for it if you don't have it.
- To check, move or cancel a booking they already have: find_booking, then move_booking (to a time from check_times) or cancel_booking. Repeat the day and time back before changing anything.`
      : "",
    transfersSection(flow.transfers),
    messagesSection(flow.messages),
    knowledge ? `# What you know\nAnswer questions from these documents only.\n${knowledge}` : setup.knowledge.searchable ? "# What you know\nFor questions about the business, call search_knowledge first and answer from what it returns." : "",
    `${CHANGES_FROM}
- ${setup.direction === "inbound" ? "They called you." : "You called them."}${talkingTo ? `\n- ${talkingTo}` : ""}
- Business: ${setup.business}
- ${comingDays(validZone(setup.zone) || validZone(setup.flow.timezone) || "UTC", now)}
  ${DAYS_RULE}
- ${timeNow(setup.theirZone || setup.zone || setup.flow.timezone || "UTC", now)}${transferLine}
${facts}${setup.test ? "\n- This is a test call by the business owner. Act exactly as on a real call." : ""}`,
    `Right now: ${leftOutLine(setup.leftOut)}${rightNow(setup, position)}${known}${ahead && !(position.next.kind === "ask" && (askedOut(setup.asked, position.next.step) || goneOn(setup.asked, setup.flow.steps, position.next.step))) ? `\n${describeAhead(ahead, knownChecks(values, setup.direction === "inbound"), position.next.kind === "ask" && (position.next.step.answerType === "yesno" || position.next.step.answerType === "choice"), setup.whoByJev ? [] : othersThanFirst(setup.flow, values), beforeBookingOf(setup), setup.freeTimes ?? "", askedByWelcome)}${timesAhead(setup, ahead)}` : ""}${setup.whoByJev ? "" : newVoice(setup.flow, values)}${askedBefore(setup.history, position, ahead)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Today on the clock the instructions count days from (the first line of `comingDays`). */
export const todayOf = (setup: Pick<CallSetup, "zone"> & { flow: Pick<CallSetup["flow"], "timezone"> }, now = new Date()): string => dateIn(validZone(setup.zone) || validZone(setup.flow.timezone) || "UTC", now);

/** Today where they are: a call back is asked for on their clock (the line with their time now). */
export const theirToday = (setup: Pick<CallSetup, "zone" | "theirZone"> & { flow: Pick<CallSetup["flow"], "timezone"> }, now = new Date()): string => todayOf({ ...setup, zone: validZone(setup.theirZone) ?? setup.zone }, now);

/** A noted answer, checked and put in the field's format. Unclear answers come back with a reason for the model. */
export function noteValue(field: Pick<SchemaField, "type" | "label"> & { choices?: string[] }, said: string, today = "", been = false): { ok: true; value: string } | { ok: false; reason: string } {
  const raw = String(said ?? "").trim().slice(0, 500);
  if (!raw) return { ok: false, reason: "The answer is empty. Ask again." };
  if (field.type === "yesno") {
    const v = readAnswer({ answerType: "yesno" }, raw);
    return v === "Yes" || v === "No" ? { ok: true, value: v } : { ok: false, reason: `"${field.label}" needs Yes or No. If what they said plainly means one of them, note that word; ask only if it doesn't.` };
  }
  if (field.type === "choice" && field.choices?.length) {
    const v = readAnswer({ answerType: "choice", choices: field.choices }, raw);
    if (field.choices.includes(v)) return { ok: true, value: v };
    // Words inside exactly one choice ("manager" for "Owner or manager"): that one, not "ask which one" on the call.
    const plain = (t: string) => ` ${t.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim()} `;
    const inside = plain(raw).trim().length >= 5 ? field.choices.filter((c) => plain(c).includes(plain(raw))) : [];
    return inside.length === 1 ? { ok: true, value: inside[0] } : { ok: false, reason: `"${field.label}" must be one of: ${field.choices.join(", ")}. Note the one that fits what they said, in exactly those words; ask only if none does.` };
  }
  if (field.type === "number") {
    const v = readAnswer({ answerType: "number" }, raw.replace(/,/g, ""));
    return /^-?\d+(\.\d+)?$/.test(v) ? { ok: true, value: v } : { ok: false, reason: `"${field.label}" needs a number. Ask for it.` };
  }
  if (field.type === "date") {
    const value = noteDate(raw, today, been);
    return value ? { ok: true, value } : { ok: false, reason: `Not saved: "${raw}" can't be read as one day. Note "${field.label}" again as ${DATE_FORMAT}.` };
  }
  return { ok: true, value: raw };
}
