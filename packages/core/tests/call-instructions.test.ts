import { describe, expect, it } from "vitest";
import { CALL_BACK_IN, DANGER_FIRST, NOT_TOLD } from "../src/calls-in";
import { knownDetailsCheck, welcomeAsked, CALL_BACK_RULE, END_CALL_TOOL, GOODBYE_WORDS, goodbyeWords, callBackRule, callInstructions, callOutcomes, historySection, noteForTurn, noteValue, splitForCache, CHANGES_FROM, MEANING, type CallSetup } from "../src/call-instructions";
import { dataSchema } from "../src/agent-data";
import { nextStep } from "../src/workflow-run";
import type { Flow, Step } from "../src/types";

const steps: Step[] = [
  { id: "q1", kind: "ask", question: "How many people, {first_name}?", field: "party", answerType: "number" },
  { id: "e1", kind: "end", outcome: "booked", text: "See you then." },
];
const flow: Pick<Flow, "name" | "agent" | "prompt" | "greeting" | "steps" | "timezone" | "dataFields" | "askRequired"> = {
  name: "Bookings",
  agent: { name: "Mia", voiceId: "v_mia", personality: "friendly", speed: 1, language: "English" },
  prompt: "You are {agent} at {business}. Help with bookings.",
  greeting: "Hi, this is {agent}, the AI assistant. This call is recorded.",
  steps,
  timezone: "Australia/Sydney",
  dataFields: [{ key: "occasion", label: "Occasion", type: "text", description: "Any special occasion", required: false }],
  askRequired: {},
};
const setup = (over: Partial<CallSetup> = {}): CallSetup => ({
  flow,
  business: "Harbour Bistro",
  direction: "inbound",
  values: { agent: "Mia", business: "Harbour Bistro", today: "Thursday 26 November 2026", first_name: "Sam" },
  schema: dataSchema(flow),
  knowledge: { inline: [{ name: "Hours", text: "Open 5 till late." }], searchable: false },
  test: true,
  ...over,
});

describe("callInstructions", () => {
  // No AI note from the base (owner 2026-12-18: "they already know it's an AI, no need to repeat"): said only when asked,
  // or when the owner's own instructions or lines say it.
  it("never adds an AI note to goodbyes, on calls it makes or answers; says it's an AI when asked", () => {
    for (const direction of ["outbound", "inbound"] as const) {
      const out = callInstructions(setup({ direction }), nextStep(steps, {}));
      expect(out).not.toContain("Before I go");
      expect(out).toContain("If they ask, you are an AI assistant");
    }
    expect(GOODBYE_WORDS).toBe("Your last words: one short, warm sentence.");
    // Only a campaign's call rings back itself: anywhere else the goodbye promises the team's call.
    expect(goodbyeWords("campaign")).toBe(GOODBYE_WORDS);
    expect(goodbyeWords("team")).toMatch(/the team who will call, not you/);
    expect(goodbyeWords(null)).toMatch(/the team who will call, not you/);
    expect(END_CALL_TOOL).toMatch(/^End the call when it can't go on/);
  });

  it("has the owner's prompt filled in, the call's facts, the current step and the knowledge", () => {
    const text = callInstructions(setup(), nextStep(steps, { first_name: "Sam" }));
    expect(text).toMatch(/^You are Mia at Harbour Bistro\./);
    expect(text).toMatch(/They called you\./);
    expect(text).toMatch(/first_name: Sam/);
    expect(text).toMatch(/Right now: Ask: "How many people, Sam\?" Save the answer with note, field "party" \(digits only\)\./);
    expect(text).toMatch(/occasion: Any special occasion/);
    expect(text).toMatch(/<document name="Hours">\nOpen 5 till late\./);
    expect(text).toMatch(/test call/);
  });

  it("shows the next line for each answer, so the reply and the note go in one turn", () => {
    const ahead = {
      field: "keen",
      cases: [
        { when: "Yes", then: { kind: "ask" as const, say: ["Love it."], question: "Which day suits?" } },
        { when: "No", then: { kind: "end" as const } },
        { when: "Maybe", then: { kind: "wait" as const } },
        // A line that isn't a question (staff fetching the owner): the note must still come (2026-12-15, replayed 0/6).
        { when: "Getting them", then: { kind: "ask" as const, say: [], question: "Sure, thanks, I'll hold." } },
      ],
    };
    const text = callInstructions(setup(), nextStep(steps, { first_name: "Sam" }), ahead);
    expect(text).toMatch(/Once you've asked it and they answer it, reply in one turn \(a reply to anything else, like the welcome, is not an answer: then just ask it, with no note\): first say the words out loud .*then call note with their answer to "keen"\. Words first, then the note\./);
    expect(text).toMatch(/- If Yes: say "Love it\. Which day suits\?" \(ending with the question; before the question, leave out .*\), then call note\./);
    expect(text).toMatch(/- If No: call note only, with no words \(the call is ending and the system says goodbye\)\./);
    expect(text).toMatch(/- If Maybe: call note and wait; its result says what's next\./);
    expect(text).toMatch(/- If Getting them: say "Sure, thanks, I'll hold\.", then call note in that same reply\. That line isn't a question, so the note is what ends your reply: never leave it out\./);
    expect(callInstructions(setup(), nextStep(steps, {}))).not.toMatch(/they answer it, reply in one turn/);
    // Busy isn't a no where a no ends the call (the CEO's call 2026-12-15: "No, thank you. I'm busy at the moment." got the goodbye).
    expect(text).toMatch(/- If they're busy right now, even with a "no thanks" .*that's none of these, so no note: ask when's a better time/);
    const noEnd = { ...ahead, cases: ahead.cases.filter((c) => c.then.kind !== "end") };
    expect(callInstructions(setup(), nextStep(steps, { first_name: "Sam" }), noEnd)).not.toMatch(/If they're busy right now/);
    expect(callInstructions(setup({ direction: "outbound" }), nextStep(steps, {}))).toMatch(/Busy right now is this, not a no, even said with "no thanks"/);
  });

  it("an answer is what they mean: one line when every answer leads to it, and the meaning rule only where it must become Yes/No or a choice (owner 2026-12-16)", () => {
    const same = { kind: "ask" as const, say: ["We help restaurants."], question: "Can I speak to the owner?" };
    const ahead = { field: "keen", cases: [{ when: "Yes", then: same }, { when: "No", then: same }] };
    const yesno: Step[] = [{ id: "k", kind: "ask", question: "Looking for more repeat customers?", field: "keen", answerType: "yesno" }];
    const text = callInstructions(setup(), nextStep(yesno, {}), ahead);
    expect(text).toMatch(/- Whatever they answer: say "We help restaurants\. Can I speak to the owner\?"/);
    expect(text).not.toMatch(/- If Yes:/);
    expect(text).toContain(`- ${MEANING}`);
    // A text answer takes whatever they say: no meaning rule (it made the model note first and speak a round later).
    const free: Step[] = [{ id: "k", kind: "ask", question: "Still holding?", field: "keen", answerType: "text" }];
    expect(callInstructions(setup(), nextStep(free, {}), ahead)).not.toContain(MEANING);
    // Nothing in it is a phrase to copy.
    expect(MEANING).not.toMatch(/"/);
  });

  it("points to search when the knowledge is too big to include", () => {
    const text = callInstructions(setup({ knowledge: { inline: [], searchable: true } }), nextStep(steps, {}));
    expect(text).toMatch(/call search_knowledge first/);
  });

  it("offers the workflow's endings plus the standard ones", () => {
    expect(callOutcomes(flow)).toEqual(["booked", "not_interested", "call_back_later", "do_not_call", "wrong_number", "voicemail", "other"]);
  });
});

describe("the list of days uses the zone `today` was worked out in (review 2026-12-02)", () => {
  // 23:30 UTC on Thursday 26 November = Friday 27 November in Sydney.
  const now = new Date("2026-11-26T23:30:00Z");
  const days = (over: Partial<CallSetup>, f = flow) => callInstructions(setup({ flow: f, ...over }), nextStep(steps, {}), null, now);

  it("a blank agent zone: the API's zone (the workspace's), not UTC", () => {
    const text = days({ zone: "Australia/Sydney" }, { ...flow, timezone: "" });
    expect(text).toMatch(/Today is Friday 27 November \(2026-11-27\)/);
  });
  it("an invalid agent zone: the API's zone too", () => {
    expect(days({ zone: "Australia/Sydney" }, { ...flow, timezone: "Mars/Olympus" })).toMatch(/Today is Friday 27 November \(2026-11-27\)/);
  });
  it("no zone sent (an older API): the agent's zone, else UTC, as before", () => {
    expect(days({})).toMatch(/Today is Friday 27 November/);
    expect(days({}, { ...flow, timezone: "" })).toMatch(/Today is Thursday 26 November \(2026-11-26\)/);
    expect(days({ zone: "Not/AZone" }, { ...flow, timezone: "" })).toMatch(/Today is Thursday 26 November/);
  });
});

describe("who calls back when they ask (review 2026-12-02: only campaign calls book a call back)", () => {
  const OLD_RULE =
    // 2026-12-16: a meeting they ask times for is booked, not a call back (Haiku 5.5 bench). 2026-12-16: busy isn't a no, even with "no thanks" (the CEO's call). 2026-12-04: "or the person you need isn't there" added (a receptionist was promised the team would reach out).
    "If they're busy, ask you to call back (in any words: \"call me back in an hour\", \"I'm driving\", \"not a good time, try later\"), or the person you need isn't there (a receptionist or someone else answers: ask when that person is free), stop the workflow: don't ask its question, don't pitch. Busy right now is this, not a no, even said with \"no thanks\" (\"No, thank you, I'm busy at the moment\"): never note it as not interested and never say goodbye to it. But \"not interested\" said in any words, busy or not (\"I said not interested, I'm busy\"), is a no, and so is a no with nothing about time (\"we don't need it\"). A call back is for talking again later; if what they want is the meeting itself (they name a day for it, or ask what times you have) and you can book it, that's a yes to the meeting: book it, not a call back. If they haven't said when, ask once when suits them. Then confirm the time in a few words (\"Sure, I'll call you back around 3:15\") and call end_call with outcome call_back_later and the time: call_back_in_minutes for a length of time (\"in an hour\" = 60), or call_back_at for a day or clock time (their time). If they won't say a time, end with call_back_later and no time.";

  it("a campaign call keeps the rule word for word: \"I'll call you back\"", () => {
    expect(CALL_BACK_RULE).toBe(OLD_RULE);
    expect(callBackRule("campaign")).toBe(OLD_RULE);
    expect(callInstructions(setup({ direction: "outbound", callBackBy: "campaign" }), nextStep(steps, {}))).toContain(OLD_RULE);
  });
  it("a test call out (and a setup without the field): the team calls back, never \"I\"", () => {
    for (const s of [setup({ direction: "outbound", callBackBy: "team" }), setup({ direction: "outbound" })]) {
      const text = callInstructions(s, nextStep(steps, {}));
      expect(text).not.toContain(OLD_RULE);
      expect(text).toMatch(/someone from the team will call them back then \("Sure, I'll have the team call you back around 3:15"\): never say you will call them yourself\. Then call end_call with outcome call_back_later and the time/);
    }
    expect(callBackRule()).toBe(callBackRule("team"));
  });
});

describe("calls that come in: the base's own rules (owner 2026-12-25)", () => {
  const text = (over: Partial<CallSetup>) => callInstructions(setup(over), nextStep(steps, {}));
  it("danger first, nothing guessed, and a call back takes a name and a reason", () => {
    const t = text({ direction: "inbound" });
    for (const rule of [DANGER_FIRST, NOT_TOLD, CALL_BACK_IN]) expect(t).toContain(rule);
    expect(t).not.toContain(callBackRule("team"));
  });
  it("calls out are told none of it (extra lines there make a yes to the welcome a silent note)", () => {
    const t = text({ direction: "outbound" });
    for (const rule of [DANGER_FIRST, NOT_TOLD, CALL_BACK_IN]) expect(t).not.toContain(rule);
  });
  it("says who rang whom when it checks their number", () => {
    const values = { phone: "+61412555019" };
    expect(knownDetailsCheck(values, true)).toContain("Is the number you're calling from the best one");
    expect(knownDetailsCheck(values)).toContain("Is the number I'm calling the best one");
  });
});

describe("noteValue", () => {
  it("puts answers in the field's format or says what's wrong", () => {
    expect(noteValue({ type: "yesno", label: "Happy" }, "yeah sure")).toEqual({ ok: true, value: "Yes" });
    expect(noteValue({ type: "yesno", label: "Happy" }, "maybe")).toMatchObject({ ok: false });
    expect(noteValue({ type: "number", label: "Party" }, "about eight")).toEqual({ ok: true, value: "8" });
    expect(noteValue({ type: "number", label: "Party" }, "1,200")).toEqual({ ok: true, value: "1200" });
    expect(noteValue({ type: "choice", label: "Kind", choices: ["Booking", "Cancel"] }, "a booking please")).toEqual({ ok: true, value: "Booking" });
    expect(noteValue({ type: "choice", label: "Kind", choices: ["Booking", "Cancel"] }, "lunch")).toMatchObject({ ok: false });
    expect(noteValue({ type: "date", label: "Day" }, "next Friday")).toMatchObject({ ok: false });
    expect(noteValue({ type: "date", label: "Day" }, "2026-12-04")).toEqual({ ok: true, value: "2026-12-04" });
    expect(noteValue({ type: "text", label: "Note" }, "  ")).toMatchObject({ ok: false });
  });
});

describe("earlier calls with them", () => {
  it("says which call this is, what happened, what they said and why we're calling", () => {
    const text = historySection({ callNumber: 2, lastCall: "7 days ago", calls: [{ when: "Tue 1 Dec", outcome: "not_now", summary: "Sam is looking at a Kluger, budget around 40k." }], known: [{ label: "Budget", value: "40000" }], purpose: "1-week check-in" });
    expect(text).toContain("This is call 2 with them; the last one was 7 days ago.");
    expect(text).toContain("Tue 1 Dec: not now. Sam is looking at a Kluger");
    expect(text).toContain("  - Budget: 40000");
    expect(text).toContain("The purpose of this call: 1-week check-in");
    expect(text).toMatch(/don't ask it as if for the first time/);
  });
  it("another campaign's call was about something else: nothing from it is checked as this call's answer", () => {
    const text = historySection({ callNumber: 2, lastCall: "yesterday", calls: [{ when: "Fri 1 Jan", outcome: "date_confirmed", summary: "Order 1001 ships on Saturday.", other: true }], known: [], purpose: "" });
    expect(text).toContain("Fri 1 Jan (about something else): date confirmed. Order 1001 ships on Saturday.");
    expect(text).toMatch(/nothing said on it answers a question on this one/);
    expect(text).not.toMatch(/What they told you before|is that still right/);
  });
  it("a first call: only the purpose, if there is one; otherwise nothing", () => {
    expect(historySection({ callNumber: 1, lastCall: null, calls: [], known: [], purpose: "New lead from the website" })).toBe("# Earlier calls with them\n- None that you know of. Someone else from the business may have rung them: if they bring up a call, say you're not sure about that one, never that it didn't happen.\n- The purpose of this call: New lead from the website");
    expect(historySection({ callNumber: 1, lastCall: null, calls: [], known: [], purpose: "" })).toBe("");
    expect(historySection(null)).toBe("");
  });
});

describe("the instructions are laid out for prompt caching (owner 2026-12-11)", () => {
  it("everything before 'This call' is the same from turn to turn: the clock, saved answers and Right now come after it", () => {
    const first = callInstructions(setup(), nextStep(steps, { first_name: "Sam" }), null, new Date("2026-11-26T06:00:00Z"));
    const later = callInstructions(setup({ values: { ...setup().values, party: "4" } }), nextStep(steps, { first_name: "Sam", party: "4" }), null, new Date("2026-11-26T06:07:00Z"));
    const [same1, changes1] = splitForCache(first);
    const [same2, changes2] = splitForCache(later);
    expect(same1).toBe(same2);
    expect(same1).toContain("# What you know");
    expect(same1).not.toMatch(/Right now:|It's now|party/);
    expect(changes1.startsWith(CHANGES_FROM)).toBe(true);
    expect(changes1).toMatch(/Right now: Ask: "How many people, Sam\?"/);
    expect(changes1).not.toBe(changes2);
    expect(`${same1}\n\n${changes1}`).toBe(first);
  });

  it("text without the marker is all treated as changing", () => {
    expect(splitForCache("just words")).toEqual(["", "just words"]);
  });
});

describe("the AI note once (owner's test call 2026-12-18: said in two goodbyes, \"why are you repeating that?\")", () => {
  it("finds it and takes it out of a goodbye, leaving the rest", async () => {
    const { toldAi, withoutAiNote } = await import("../src/call-instructions");
    expect(toldAi("Before I go, I'm Hannah, an AI assistant for Walletly.")).toBe(true);
    expect(toldAi("Thanks so much, Abir.")).toBe(false);
    expect(withoutAiNote("Lovely, I'll call back then. Before I go, I'm Sara, an AI assistant for Fork Time. Thanks.")).toBe("Lovely, I'll call back then. Thanks.");
    expect(withoutAiNote("Before I go, I'm Sara, an AI assistant for Fork Time.")).toBe("");
    expect(withoutAiNote("Thanks for your time!")).toBe("Thanks for your time!");
  });
});

describe("calendar first (owner 2026-12-18: look at the calendar before asking mornings or afternoons)", async () => {
  const { bookNow, bookingRightAfter, partsOfDay, thenAsk, BOOK_NOW, BOOK_WITH_TIMES } = await import("../src/call-instructions");
  const { lookahead } = await import("../src/workflow-run");
  const book: Step[] = [
    { id: "w", kind: "ask", question: "Would you like a quick set-up session?", field: "wants", answerType: "yesno" },
    {
      id: "b1", kind: "branch", condition: { field: "wants", op: "is_yes", value: "" },
      yes: [
        { id: "t", kind: "ask", question: "Do mornings or afternoons suit you better?", field: "time_of_day", answerType: "text" },
        { id: "bk", kind: "action", action: "book", detail: "Set-up session", integration: "calcom" },
        { id: "e1", kind: "end", outcome: "booked", text: "Booked for {booked_time}." },
      ],
      no: [{ id: "e2", kind: "end", outcome: "not_interested", text: "No worries." }],
    },
  ] as Step[];
  const calFlow = { ...flow, steps: book };
  const TIMES = "Free times in Brisbane time (30 minutes each), with the value to book each one in brackets:\nMonday 21 December: 9 am [2026-12-21T09:00:00+10:00], 10 am [2026-12-21T10:00:00+10:00]";
  const calSetup = (freeTimes: string | null) => setup({ flow: calFlow, schema: dataSchema(calFlow), calendar: { provider: "calcom", name: "Cal.com" }, freeTimes });

  it("books with the fetched times in hand, or checks first without them", () => {
    expect(bookNow(null)).toBe(BOOK_NOW);
    expect(bookNow(TIMES)).toContain(BOOK_WITH_TIMES);
    expect(bookNow(TIMES)).toContain("[2026-12-21T09:00:00+10:00]");
    const at = nextStep(book, { wants: "Yes", time_of_day: "Morning" });
    expect(callInstructions(calSetup(TIMES), at)).toContain("already checked: don't call check_times");
    expect(callInstructions(calSetup(null), at)).toContain("call check_times");
  });

  it("finds the question right before a booking, inside a branch too", () => {
    expect(bookingRightAfter(book, "t", "calcom")).toBe(true);
    expect(bookingRightAfter(book, "w", "calcom")).toBe(false);
    expect(bookingRightAfter(book, "t", "gohighlevel")).toBe(false);
  });

  it("all free times in one part of the day: the question isn't shown, two real times are offered instead", () => {
    const atTime = nextStep(book, { wants: "Yes" });
    const out = callInstructions(calSetup(TIMES), atTime);
    expect(out).toContain("Name two of the free times below");
    expect(out).toContain('field "time_of_day"');
    expect(out).toContain("Monday 21 December: 9 am");
    expect(out).not.toContain("Do mornings or afternoons suit you better?");
    // One question earlier: the line that leads to it offers the times, never the question.
    const atWants = nextStep(book, {});
    const early = callInstructions(calSetup(TIMES), atWants, lookahead(book, {}, new Set(), atWants));
    expect(early).toContain("- If Yes: name two of the free times below");
    expect(early).toContain("The calendar's free times now");
    expect(early).not.toContain("Do mornings or afternoons suit you better?");
  });

  it("mornings and afternoons both free: still no question, one morning and one afternoon, each with its day", () => {
    const BOTH = `${TIMES}\nTuesday 22 December: 2 pm [2026-12-22T14:00:00+10:00]`;
    expect([...partsOfDay(BOTH)].sort()).toEqual(["afternoon", "morning"]);
    const atTime = nextStep(book, { wants: "Yes" });
    const out = callInstructions(calSetup(BOTH), atTime);
    expect(out).toContain("Name two of the free times below, one in the morning and one in the afternoon,");
    expect(out).toContain("never a time without its day");
    expect(out).not.toContain("Do mornings or afternoons suit you better?");
    expect(callInstructions(calSetup(TIMES), atTime)).not.toContain("one in the morning and one in the afternoon");
    const atWants = nextStep(book, {});
    const early = callInstructions(calSetup(BOTH), atWants, lookahead(book, {}, new Set(), atWants));
    expect(early).toContain("- If Yes: name two of the free times below, one in the morning and one in the afternoon,");
    expect(early).not.toContain("Do mornings or afternoons suit you better?");
    expect(thenAsk({ flow: calFlow, calendar: { provider: "calcom", name: "Cal.com" }, freeTimes: BOTH }, book[1].kind === "branch" ? (book[1].yes[0] as never) : (null as never), "Do mornings or afternoons suit you better?")).toContain("one in the morning and one in the afternoon");
  });

  it("without fetched times nothing changes", () => {
    const atTime = nextStep(book, { wants: "Yes" });
    const atWants = nextStep(book, {});
    expect(callInstructions(calSetup(null), atTime)).toContain('Ask: "Do mornings or afternoons suit you better?"');
    expect(callInstructions(calSetup(null), atTime)).not.toContain("free times below");
    expect(callInstructions(calSetup(null), atWants, lookahead(book, {}, new Set(), atWants))).not.toContain("The calendar's free times now");
  });
});

describe("the welcome asks the step's question (Walletly campaign, 2026-12-22)", () => {
  const steps = [
    { id: "a1", kind: "ask", field: "good_time", question: "Have you got 30 seconds?", answerType: "yesno" },
    { id: "s1", kind: "say", text: "We've launched Fork Time." },
    { id: "a2", kind: "ask", field: "book", question: "Can I book you a quick session?", answerType: "yesno" },
  ] as Step[];
  const at = (saved: Record<string, string>) => nextStep(steps, saved, new Set(Object.keys(saved).length ? ["a1"] : []));
  it("same question at the end of the welcome, whatever the cues, names and case", () => {
    expect(welcomeAsked("Hi {first_name}, it's Hannah from Walletly. [friendly] Have you got 30 seconds?", at({}))).toBe(true);
    expect(welcomeAsked("Hi, it's Hannah. Just quickly, have you got 30 seconds?", at({}))).toBe(true);
  });
  it("not when the welcome ends otherwise, asks something else, or a line comes first", () => {
    expect(welcomeAsked("Have you got 30 seconds? Great.", at({}))).toBe(false);
    expect(welcomeAsked("Hi, it's Hannah. Is now a good time?", at({}))).toBe(false);
    expect(welcomeAsked("Hi, it's Hannah. Have you got 30 seconds?", at({ good_time: "Yes" }))).toBe(false);
    expect(welcomeAsked(undefined, at({}))).toBe(false);
  });
  it("Right now says it has been asked and the welcome rule is left out", () => {
    const flow = { name: "W", agent: { personality: "friendly", language: "English" }, prompt: "", greeting: "Hi, it's {agent}. Have you got 30 seconds?", steps, timezone: "Australia/Brisbane", dataFields: [], askRequired: {} } as unknown as Flow;
    const setup = { flow, business: "Walletly", direction: "outbound", values: { agent: "Hannah" }, schema: dataSchema(flow), knowledge: { inline: [], searchable: false }, test: false } as unknown as CallSetup;
    const text = callInstructions(setup, at({}));
    expect(text).toContain(`Right now: The welcome you just said ended with "Have you got 30 seconds?", so it has been asked`);
    expect(text).not.toContain("A reply to the welcome message");
    expect(callInstructions({ ...setup, flow: { ...flow, greeting: "Hi, it's {agent}. Is now a good time?" } }, at({}))).toContain("A reply to the welcome message");
  });
});

describe("talked over the welcome (Walletly's first run, 2026-12-22)", () => {
  it("only words over its start count, and say whether it stopped", async () => {
    const { welcomeOverlap } = await import("../src/call-instructions");
    const words = 30; // ~11.5 s: the first ~6.9 s count
    // Jason: a second in, the welcome stopped.
    expect(welcomeOverlap({ welcomeStartSec: 2.4, callerStartSec: 3.5, welcomeWords: words, stillPlaying: false })).toBe("cut_off");
    // Sian: 0.6 s in, it carried on to the end.
    expect(welcomeOverlap({ welcomeStartSec: 4.0, callerStartSec: 4.6, welcomeWords: words, stillPlaying: true })).toBe("talked_over");
    // Already talking as it began.
    expect(welcomeOverlap({ welcomeStartSec: 2.0, callerStartSec: 1.7, welcomeWords: words, stillPlaying: false })).toBe("cut_off");
    // A "yes" near its end, or after it: they heard who and why.
    expect(welcomeOverlap({ welcomeStartSec: 2.0, callerStartSec: 10.5, welcomeWords: words, stillPlaying: false })).toBeNull();
    expect(welcomeOverlap({ welcomeStartSec: 2.0, callerStartSec: 14, welcomeWords: words, stillPlaying: false })).toBeNull();
    // Earlier words (their hello before it) aren't over it.
    expect(welcomeOverlap({ welcomeStartSec: 2.0, callerStartSec: 0.4, welcomeWords: words, stillPlaying: false })).toBeNull();
    // A short welcome still gives 1.5 s.
    expect(welcomeOverlap({ welcomeStartSec: 2.0, callerStartSec: 3.2, welcomeWords: 5, stillPlaying: true })).toBe("talked_over");
  });
});

// Haiku 4.5 says a day back with its date in 2025; beside their last words is where it takes the real one (2027-01-02).
describe("the days beside their last words", () => {
  const at = nextStep(steps, {}, new Set());
  const dated = { ...flow, dataFields: [{ key: "ship_date", label: "Ship date", type: "date" as const, description: "", required: false }] };
  const on = (now: string) => noteForTurn(setup({ flow: dated, schema: dataSchema(dated), zone: "Asia/Karachi" }), at, new Date(now));

  it("only on an agent that saves a day", () => {
    expect(noteForTurn(setup(), at)).toBe("");
    expect(on("2027-01-02T05:00:00Z")).toMatch(/Name a day the way they did, without its date/);
  });

  it("by week, so \"next Tuesday\" is the day spoken-day.ts saves, with the days just gone", () => {
    const saturday = on("2027-01-02T05:00:00Z");
    expect(saturday).toContain("today is Saturday 2 January.");
    expect(saturday).toMatch(/This week: Monday 28 December, [^.]*Sunday 3 January\. Next week: Monday 4 January, Tuesday 5 January/);
    expect(on("2027-02-17T05:00:00Z")).toMatch(/Next week: Monday 22 February, Tuesday 23 February/);
    // A Sunday ends its week; a Monday starts one.
    expect(on("2027-01-03T05:00:00Z")).toMatch(/Next week: Monday 4 January/);
    expect(on("2027-01-04T05:00:00Z")).toMatch(/Last week: Monday 28 December[^.]*\. This week: Monday 4 January/);
  });
});
