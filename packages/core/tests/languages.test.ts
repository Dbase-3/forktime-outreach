import { describe, expect, it } from "vitest";
import { speakLine } from "../src/call-instructions";
import { greetingIsHonest } from "../src/disclosure";
import { flowIssues } from "../src/flow-tree";
import { listenFor } from "../src/languages";
import { applyTranslations, linesOf, variablesIn } from "../src/translate";
import { askedInReply } from "../src/workflow-run";
import type { Step } from "../src/types";

const steps: Step[] = [
  { id: "s1", kind: "say", text: "Thanks for picking up, {first_name}." },
  { id: "q1", kind: "ask", question: "Do you want to book a check-up?", field: "wants", answerType: "yesno" },
  { id: "b", kind: "branch", condition: { field: "wants", op: "is_yes" }, yes: [{ id: "e1", kind: "end", outcome: "booked", text: "Great, see you soon!" }], no: [{ id: "e2", kind: "end", outcome: "not_now", text: "No problem, bye." }] },
];
const flow = { greeting: "Hi {first_name}, this is {agent}, the AI assistant at {business}. This call is recorded.", steps };

describe("translating an agent's lines", () => {
  it("lists every spoken line, branches included, in order", () => {
    expect(linesOf(flow).map((l) => l.key)).toEqual(["greeting", "s1", "q1", "e1", "e2"]);
    expect(variablesIn("Hi {first_name}, {agent} at { business }")).toEqual(["{agent}", "{business}", "{first_name}"]);
  });

  it("applies translations that keep the variables; keeps the rest, and says which", () => {
    const hindi = [
      { key: "greeting", text: "नमस्ते {first_name}, मैं {agent} हूँ, {business} की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है।" },
      { key: "s1", text: "फ़ोन उठाने के लिए धन्यवाद।" }, // dropped {first_name}: not used
      { key: "q1", text: "क्या आप चेक-अप बुक करना चाहेंगे?" },
      { key: "e1", text: "बढ़िया, जल्द मिलते हैं!" },
    ];
    const { flow: out, kept } = applyTranslations(flow, hindi, "Hindi");
    expect(out.textsIn).toBe("Hindi");
    expect(out.greeting).toMatch(/^नमस्ते \{first_name\}/);
    expect(greetingIsHonest(out.greeting)).toBe(true);
    expect(kept).toEqual(["s1", "e2"]);
    expect((out.steps[0] as { text: string }).text).toBe("Thanks for picking up, {first_name}.");
    expect(((out.steps[2] as { yes: { text: string }[] }).yes[0]).text).toBe("बढ़िया, जल्द मिलते हैं!");
  });
});

describe("a fixed-language agent can't go live half-translated or with a voice that can't speak it", () => {
  const agent = (language: string, voiceId: string) => ({ name: "Ava", voiceId, personality: "friendly" as const, speed: 1, language });
  it("flags English lines on a Hindi agent, and an English-only voice", () => {
    const messages = (f: Parameters<typeof flowIssues>[0]) => flowIssues(f).map((i) => i.message);
    expect(messages({ ...flow, agent: agent("Hindi", "fish_ananya") }).join(" ")).toMatch(/written in English, but it speaks Hindi/);
    expect(messages({ ...flow, agent: agent("Hindi", "fish_sarah"), textsIn: "Hindi" }).join(" ")).toMatch(/Sarah doesn't speak Hindi/);
    expect(messages({ ...flow, agent: agent("Hindi", "el_eryn"), textsIn: "Hindi" }).join(" ")).not.toMatch(/speak/); // ElevenLabs is multilingual
    expect(messages({ ...flow, agent: agent("English", "el_eryn") }).join(" ")).not.toMatch(/written in|speak/);
  });
});

describe("languages on the call", () => {
  it("listens for the agent's language plus English; tells the model the script", () => {
    expect(listenFor("English")).toEqual(["en"]);
    expect(listenFor("Urdu")).toEqual(["ur", "en"]);
    expect(speakLine("English")).toBe("Speak English.");
    expect(speakLine("Urdu")).toMatch(/^Speak only Urdu, written in Urdu script \(Nastaliq\)/);
  });
  it("knows the disclosure in Urdu, Persian and Danish", () => {
    expect(greetingIsHonest("السلام علیکم، میں عائشہ ہوں، اے آئی اسسٹنٹ۔ یہ کال ریکارڈ ہو رہی ہے۔")).toBe(true);
    expect(greetingIsHonest("سلام، من دستیار هوشمند هستم. این تماس ضبط می‌شود.")).toBe(true);
    expect(greetingIsHonest("Hej, jeg er en AI-assistent. Opkaldet optages.")).toBe(true);
    expect(greetingIsHonest("السلام علیکم، میں عائشہ ہوں۔")).toBe(false);
  });
  it("sees a question asked in Hindi or Urdu (any script, Arabic question mark)", () => {
    expect(askedInReply("ठीक है। क्या आप चेक-अप बुक करना चाहेंगे?", "क्या आप चेक-अप बुक करना चाहेंगे?")).toBe(true);
    expect(askedInReply("ٹھیک ہے۔ کیا آپ اپوائنٹمنٹ بک کرنا چاہیں گے؟", "کیا آپ اپوائنٹمنٹ بک کرنا چاہیں گے؟")).toBe(true);
    expect(askedInReply("ठीक है। आपका नाम क्या है?", "क्या आप चेक-अप बुक करना चाहेंगे?")).toBe(false);
  });
});
