// Texts and emails to the caller (owner 2026-12-11, AppSumo build step 5): the messages an agent can send the person
// on the call, what the call model is told about them, and the checks that keep an agent from going live with a
// broken one. Pure, so the editor, the API, the call agent and practice calls read the same rules.

import { fill } from "./variables";
import type { CallerMessage, Flow, Step } from "./types";

/** Longest text the owner can write: three message parts. */
export const TEXT_MAX_CHARS = 459;

/** At most this many messages go out on one call (each message once). */
export const MESSAGES_PER_CALL = 3;

/** How many parts a text is sent as (what the phone company charges for). Plain GSM letters: 160, then 153 a part; anything else: 70, then 67. */
export function textParts(text: string): number {
  if (!text) return 0;
  const gsm = /^[\n\r A-Za-z0-9@£$¥èéùìòÇØøÅå_ÆæßÉ!"#%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\[\]~|€]*$/.test(text);
  const [one, each] = gsm ? [160, 153] : [70, 67];
  return text.length <= one ? 1 : Math.ceil(text.length / each);
}

export const isEmailAddress = (s: string | undefined): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test((s ?? "").trim());

/** A Text step that sends one of the agent's messages (not one noted for the team). */
export function messageOfStep(step: Step, messages: CallerMessage[] | undefined): CallerMessage | null {
  if (step.kind !== "action" || step.action !== "text" || !step.messageId) return null;
  return (messages ?? []).find((m) => m.id === step.messageId) ?? null;
}

/** What a message says once the call's values are filled in (a variable with no value is left out). */
export function filledMessage(m: Pick<CallerMessage, "subject" | "body">, values: Record<string, string>): { subject: string; body: string } {
  return { subject: fill(m.subject ?? "", values).replace(/\s+/g, " ").trim().replace(/[\s,;:–-]+$/, ""), body: fill(m.body, values).trim() };
}

const everyStep = (steps: Step[]): Step[] => steps.flatMap((s) => (s.kind === "branch" ? [s, ...everyStep(s.yes), ...everyStep(s.no)] : [s]));

/** A text that may go to another number they give (owner 2026-12-30). */
export const canGoElsewhere = (m: Pick<CallerMessage, "channel" | "anyNumber" | "afterBooking">): boolean => m.channel === "text" && Boolean(m.anyNumber) && !m.afterBooking;

/** The agent has a text like that: send_message then takes a number too. */
export const textsAnyNumber = (messages: CallerMessage[] | undefined): boolean => (messages ?? []).some((m) => canGoElsewhere(m) && m.name.trim() && m.body.trim());

/**
 * What a step that sends a message leaves behind: "Yes" (it went) or "No" (they didn't want it, or it couldn't be sent),
 * for a decision after it, so an ending never says a text is on its way when it isn't (like `booked` after a Book step).
 */
export const MESSAGE_SENT = "message_sent";

/** Everything wrong with the agent's messages, as things the owner fixes (they keep it from going live). */
export function messageIssues(flow: Pick<Flow, "steps"> & Partial<Pick<Flow, "messages">>): { stepId: string | null; message: string }[] {
  const out: { stepId: string | null; message: string }[] = [];
  const list = flow.messages ?? [];
  const names = new Set<string>();
  for (const m of list) {
    const what = m.channel === "email" ? "email" : "text";
    const who = m.name.trim() ? `The ${what} "${m.name.trim()}"` : `A ${what}`;
    if (!m.name.trim()) out.push({ stepId: null, message: "Name every text and email the agent sends: Tools → Texts and emails." });
    else if (names.has(m.name.trim().toLowerCase())) out.push({ stepId: null, message: `Two messages are called "${m.name.trim()}": give each its own name.` });
    names.add(m.name.trim().toLowerCase());
    if (!m.when.trim() && !m.afterBooking) out.push({ stepId: null, message: `Say when ${who.charAt(0).toLowerCase()}${who.slice(1)} is sent.` });
    if (!m.body.trim()) out.push({ stepId: null, message: `${who} has nothing in it yet.` });
    if (m.channel === "email" && !(m.subject ?? "").trim()) out.push({ stepId: null, message: `${who} needs a subject.` });
    if (m.channel === "email" && m.replyTo && !isEmailAddress(m.replyTo)) out.push({ stepId: null, message: `${who}: replies go to an address that isn't an email address.` });
    if (m.channel === "text" && m.body.length > TEXT_MAX_CHARS) out.push({ stepId: null, message: `${who} is too long: a text can be ${TEXT_MAX_CHARS} characters at most.` });
  }
  for (const channel of ["text", "email"] as const) {
    if (list.filter((m) => m.afterBooking && m.channel === channel).length > 1) out.push({ stepId: null, message: `Only one ${channel} can go after every booking. Untick the others.` });
  }
  for (const s of everyStep(flow.steps)) {
    if (s.kind === "action" && s.action === "text" && s.messageId && !list.some((m) => m.id === s.messageId)) out.push({ stepId: s.id, message: "The message this step sent was removed. Pick what it sends." });
  }
  return out;
}

/** The part of the call instructions about texts and emails (the same all call: it's cached). "" with none. */
export function messagesSection(messages: CallerMessage[] | undefined): string {
  const usable = (messages ?? []).filter((m) => m.name.trim() && m.body.trim());
  // Sent by the code when a booking goes through: the model never sends these, it's only told they go.
  const onBooking = usable.filter((m) => m.afterBooking);
  const list = usable.filter((m) => !m.afterBooking);
  const bookingLine = onBooking.length ? `\n- When a booking goes through, ${onBooking.map((m) => `the ${m.channel === "email" ? "email" : "text"} "${m.name.trim()}"`).join(" and ")} ${onBooking.length > 1 ? "go" : "goes"} to them by itself; book_time's result says whether it went. Never send it with send_message.` : "";
  if (!list.length) return onBooking.length ? `# Texts and emails you can send${bookingLine}` : "";
  const gist = (m: CallerMessage) => {
    const b = m.body.replace(/\s+/g, " ").trim();
    return b.length > 160 ? `${b.slice(0, 160)}…` : b;
  };
  return `# Texts and emails you can send
send_message sends the person on this call one of these. Which, and when:
${list.map((m) => `- ${m.name.trim()} (message "${m.id}", ${m.channel === "email" ? "an email" : "a text"}): ${m.when.trim() || "when they ask for it"}. It says: "${gist(m)}"`).join("\n")}
- Send one only when what's happening matches when it's for, or they ask for it. Say what you're sending in a few words; don't read it out unless they ask what it says.
${numbersLine(list)}
- An email goes only to the email already on file for them (under "This call"). With none, it can't be sent: say so plainly. Never ask for their email.
- Say it's sent only when send_message says so. If it couldn't be sent, tell them plainly.${bookingLine}`;
}

/** Which number a text goes to. */
function numbersLine(list: CallerMessage[]): string {
  const free = list.filter(canGoElsewhere).map((m) => `"${m.name.trim()}"`);
  const fixed = "A text goes only to the number of this call. If they want it on another number, say you can only text the number they're on.";
  if (!free.length) return `- ${fixed}`;
  const rest = list.some((m) => m.channel === "text" && !canGoElsewhere(m)) ? ` Any other text goes only to the number of this call.` : "";
  return `- The text ${free.join(" and ")} goes to the number of this call, or to another number they give you for it: that number goes in send_message's number, nowhere else.${rest}
- Read a number they give you back to them in groups and wait for their yes before you send. If they correct it, read the new one back. Never guess a digit you didn't hear: ask for it again.
- A landline can't get texts. If they say this number is one, ask for a cell number instead. If they don't want to give one, that's fine: don't push.`;
}

/** send_message's wording, the same on calls (platform-agent send-message.js) and practice calls. */
export const MESSAGE_TOOL = {
  description:
    "Send the person on this call one of the texts or emails listed under Texts and emails you can send. " +
    "Only when what's happening matches when it's for, or they ask for it, and once per message. " +
    'At a step that sends a message they don\'t want, use message "skip".',
  message: 'Which to send (the id in quotes under Texts and emails you can send), or "skip".',
  email: "Emails only: the email under This call, if there is one (never one you asked for). Empty for a text.",
  /** The next two only for an agent with a text that can go to another number (`textsAnyNumber`). */
  number: "Texts only: another number they gave for this text at any point in this call, all its digits. Empty only when it goes to the number they're on now.",
  confirmed: "true only once you've read that number back to them and they said it's right; false the moment they give it. true when number is empty.",
};

/** What send_message answers until they've heard the number back and said yes (like REFERRAL_READ_BACK). */
export const TEXT_READ_BACK =
  "Not sent yet. Read the number back to them now, in groups of digits, and ask if that's right. Once they say yes, call send_message again with the same number and confirmed true. If they correct it, read the new one back first.";

/** What the model is told when the workflow is at a Text step that sends one of the agent's messages. */
export function messageNow(m: CallerMessage): string {
  const how = m.channel === "email" ? `the email "${m.name.trim()}"` : `the text "${m.name.trim()}"`;
  const email = m.channel === "email" ? " It needs their email address: if This call doesn't list one, ask for it and say it back first." : "";
  const where = canGoElsewhere(m) ? " If they gave another number for it, put that in number; if they said this one, or gave none, leave number empty." : "";
  return `Send them ${how} now: say so in a few words and call send_message with message "${m.id}".${where}${email} If they don't want it, call send_message with message "skip".`;
}

/** The transcript line for a message that went (or didn't). */
export function messageLine(m: Pick<CallerMessage, "name" | "channel">, to: string | null, why?: string): string {
  const what = `${m.channel === "email" ? "email" : "text"} "${m.name.trim()}"`;
  return why ? `Not sent: the ${what} (${why})` : `Sent the ${what}${to ? ` to ${to}` : ""}`;
}

/**
 * The confirmation text an agent that books is offered (owner 2026-12-16: calls never ask for an email, so someone with
 * no email on file hears nothing after the call unless a text confirms it; owners forget to set one up). Written for
 * them, sent by itself after every booking with the booked time; they can edit it or turn it off.
 */
export const BOOKING_TEXT_ID = "msg_booking_text";
export function bookingText(): CallerMessage {
  return {
    id: BOOKING_TEXT_ID,
    name: "Booking confirmation",
    channel: "text",
    when: "",
    afterBooking: true,
    body: "Hi {first_name|there}, you're booked with {business} for {booked_time}. See you then!",
  };
}

/** The agent books on a calendar (a Book step). */
export function booksOnCalendar(flow: Pick<Flow, "steps">): boolean {
  const walk = (steps: Step[]): boolean => steps.some((s) => (s.kind === "action" && s.action === "book") || (s.kind === "branch" && (walk(s.yes) || walk(s.no))));
  return walk(flow.steps);
}

/** A text goes by itself after every booking. */
export function confirmsBookingsByText(flow: Pick<Flow, "messages">): boolean {
  return (flow.messages ?? []).some((m) => m.afterBooking && m.channel === "text" && m.body.trim());
}
