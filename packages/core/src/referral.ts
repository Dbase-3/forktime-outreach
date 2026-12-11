// A number someone on the call gives for the person we need (owner 2026-12-12, "the Jay number"): staff say
// "try the owner on 0412 …", the agent saves it with save_referral, the API makes it a contact with notes and,
// on a campaign call, queues a call to it. On that call the agent knows how it got the number, and says so only
// if they ask. Wording here is shared by the call agent and practice.

/** At most this many numbers saved on one call (a caller reading out a phone book isn't a referral). */
export const REFERRALS_PER_CALL = 3;

/** The contact fields a referral fills (made as workspace fields the first time). */
export const REFERRAL_FIELDS = [
  { key: "referred_by", label: "Referred by" },
  { key: "referral_notes", label: "Referral notes" },
] as const;

/** The list referred people are filed in, so they're easy to find. */
export const REFERRAL_LIST = "Referrals";

export const REFERRAL_TOOL = {
  description:
    "Save a phone number someone on this call gives you for the person you need (the owner's mobile, a manager's direct line), so that person gets a call. Only a number they said for someone else, never the number this call is on. Don't ask for a number they haven't offered more than once. The result says what to do next and whether a call to it is arranged: promise only what it says.",
  confirmed: "true only once you've read the number back to them and they said it's right; false the moment they give it.",
  name: "The person the number is for, as they said it (\"Mark\"), or \"\" if they didn't say.",
  phone: "The number exactly as they confirmed it, digits only or with the country code.",
  role: "Who that person is (\"owner\", \"manager\"), or \"\".",
  given_by: "Who gave you the number, as they said it (\"Jay, front of house\"), or \"\".",
  notes: "Anything they said that helps the call (\"best after 3 pm\", \"he's away till Monday\"), or \"\".",
};

/** What an unconfirmed save_referral gets back: nothing is saved until they've heard the number and said yes. */
export const REFERRAL_READ_BACK =
  "Not saved yet. Read the number back to them now, digit by digit in groups, with the name it's for, and ask if that's right. Once they say yes, call save_referral again with confirmed true.";

/** "Jay (front of house) at Luigi's gave this number on a call on Sat 12 Dec": stored on the contact and the queued call. */
export function referralWords(o: { givenBy: string; at: string; when: string }): string {
  const by = o.givenBy.trim() || "Someone";
  return `${by}${o.at.trim() ? ` at ${o.at.trim()}` : ""} gave this number on a call on ${o.when}`.slice(0, 300);
}

/** The line in "Earlier calls" on the call to a referred number: known, but said only when asked. */
export function referralLine(referral: string | null | undefined): string {
  const r = (referral ?? "").trim();
  if (!r) return "";
  return `- How you got their number: ${r}. Say it only if they ask how you got their number or who gave it to you; don't open with it.`;
}
