// Did someone who rang leave something for the business to read or act on? (Owner 2026-12-25: "yes… add the message
// email".) A call back already emailed the owners; a message sat in Calls until somebody looked, so "the team will get
// back to you" was only true by luck. Measured on 204 bench calls (2026-12-25): every message, table request and booking
// change found, no emergency, booking or "I'll have a think" mistaken for one apart from two bookings. Agents name their endings freely (message_taken, supplier_message, info_only…),
// so the ending can't say it: Jev reads the finished call once. Pure: the API does the HTTP.

import { MESSAGE_SENT } from "./caller-messages";
import type { TranscriptLine } from "./types";

/** Below this the call counts as no message. */
export const MESSAGE_MIN = 0.6;

export const MESSAGE_QUESTION = {
  type: "choice" as const,
  instructions: "This is a finished call: someone rang a business and an AI assistant answered. When the call ended, was there something from the caller for the people at the business to read or act on?",
  criteria: {
    message: "Yes: the caller left a message or a request the assistant couldn't settle itself, and it was taken down or going to be passed on. For example a message for the owner, a question for the team to answer, a table or job to confirm, a booking to change by hand, a supplier's or salesperson's details to pass on.",
    nothing: "No: the call settled it (a booking was made on the call, a question was answered), or the caller left nothing to pass on: they rang off, said they'd ring again or think about it, dialled the wrong number, turned down leaving a message, or were told to call the emergency services.",
  },
};

/** The call as Jev reads it: who said what, the end kept when it's long. */
export function messageTranscript(lines: Pick<TranscriptLine, "who" | "text">[], max = 9000): string {
  return lines
    .filter((l) => l.text?.trim())
    .map((l) => `${l.who === "agent" ? "Assistant" : l.who === "caller" ? "Caller" : "System"}: ${l.text.trim()}`)
    .join("\n")
    .slice(-max);
}

export function isMessage(answer: { choice?: string; probabilities?: Record<string, number> } | null | undefined): boolean {
  return answer?.choice === "message" && Number(answer.probabilities?.message) >= MESSAGE_MIN;
}

/** Without Jev: something was noted and nothing was booked. */
export function looksLikeMessage(saved: Record<string, unknown> | null | undefined): boolean {
  const noted = Object.entries(saved ?? {}).filter(([k, v]) => k !== "booked" && k !== "booked_time" && k !== MESSAGE_SENT && String(v ?? "").trim());
  return noted.length > 0 && saved?.booked !== "Yes";
}
