import { describe, expect, it } from "vitest";
import { speakLine } from "../src/call-instructions";
import { flowIssues } from "../src/flow-tree";
import { listenFor } from "../src/languages";
import { applyTranslations, flowIn, languagesOf, linesHash, linesOf, variablesIn } from "../src/translate";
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
    expect(out.greeting).toBe(hindi[0].text);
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
  it("sees a question asked in Hindi or Urdu (any script, Arabic question mark)", () => {
    expect(askedInReply("ठीक है। क्या आप चेक-अप बुक करना चाहेंगे?", "क्या आप चेक-अप बुक करना चाहेंगे?")).toBe(true);
    expect(askedInReply("ٹھیک ہے۔ کیا آپ اپوائنٹمنٹ بک کرنا چاہیں گے؟", "کیا آپ اپوائنٹمنٹ بک کرنا چاہیں گے؟")).toBe(true);
    expect(askedInReply("ठीक है। आपका नाम क्या है?", "क्या आप चेक-अप बुक करना चाहेंगे?")).toBe(false);
  });
  it("Mandarin (no spaces between words): sees the question asked, and not a different one (review 2026-12-02: always 'asked')", () => {
    const q = "请问您的电子邮件地址是什么？";
    expect(askedInReply("好的，谢谢。请问您的电子邮件地址是什么？", q)).toBe(true);
    expect(askedInReply("好的。您的电子邮件地址是什么？", q)).toBe(true); // in its own words, a little shorter
    expect(askedInReply("好的，谢谢您。您明天方便来店里吗？", q)).toBe(false);
    expect(askedInReply("好的，谢谢。请问您贵姓？", "您想预约哪一天？")).toBe(false);
    expect(askedInReply("好的，记下了。", q)).toBe(false); // no question at all
    expect(askedInReply("Sure. 您想预约哪一天?", "您想预约哪一天？")).toBe(true); // Latin question mark, mixed text
  });
});

describe("switching language mid-call (owner 2026-12-01: carry on in the caller's language)", () => {
  const hindiLines = [
    { key: "greeting", text: "नमस्ते {first_name}, मैं {agent} हूँ, {business} की एआई असिस्टेंट। यह कॉल रिकॉर्ड की जा रही है।" },
    { key: "s1", text: "फ़ोन उठाने के लिए धन्यवाद, {first_name}।" },
    { key: "q1", text: "क्या आप चेक-अप बुक करना चाहेंगे?" },
    { key: "e1", text: "बढ़िया, जल्द मिलते हैं!" },
    { key: "e2", text: "कोई बात नहीं, अलविदा।" },
  ];
  const base = { ...flow, agent: { name: "Ava", voiceId: "el_eryn", personality: "friendly" as const, speed: 1, language: "English", alsoSpeaks: ["Hindi"] } };
  const ready = { ...base, translations: { Hindi: { lines: hindiLines, from: linesHash(base) } } };

  it("speaks its own language first, then the others (never its own twice)", () => {
    expect(languagesOf(base)).toEqual(["English", "Hindi"]);
    expect(languagesOf({ agent: { ...base.agent, alsoSpeaks: ["English", "Hindi", ""] } })).toEqual(["English", "Hindi"]);
    expect(languagesOf({ agent: { ...base.agent, alsoSpeaks: undefined } })).toEqual(["English"]);
  });

  it("in Hindi: the prepared lines, Hindi as its language, English kept so it can switch back", () => {
    const hi = flowIn(ready, "Hindi");
    expect(hi.agent.language).toBe("Hindi");
    expect(hi.agent.alsoSpeaks).toEqual(["English"]);
    expect(hi.textsIn).toBe("Hindi");
    expect((hi.steps[1] as { question: string }).question).toBe("क्या आप चेक-अप बुक करना चाहेंगे?");
    expect(hi.steps.map((s) => s.id)).toEqual(flow.steps.map((s) => s.id)); // same workflow, same place
    expect(flowIn(ready, "English")).toBe(ready);
    expect(flowIn(base, "Hindi")).toBe(base); // nothing prepared: as it is
  });

  it("can't go live with a language whose lines aren't prepared, are out of date, or a voice that can't speak it", () => {
    const messages = (f: Parameters<typeof flowIssues>[0]) => flowIssues(f).map((i) => i.message).join(" ");
    expect(messages(base)).toMatch(/lines aren't ready in Hindi/);
    expect(messages(ready)).not.toMatch(/Hindi/);
    const edited = { ...ready, greeting: `${ready.greeting} Hello!` };
    expect(messages(edited)).toMatch(/changed since they were prepared in Hindi/);
    expect(messages({ ...ready, agent: { ...ready.agent, voiceId: "fish_sarah" } })).toMatch(/Sarah doesn't speak Hindi/);
  });

  it("tells the model when to switch, and that answering in English after a switch from English is a switch back", () => {
    expect(speakLine("English")).toBe("Speak English.");
    expect(speakLine("English", undefined, ["Hindi"])).toMatch(/^Speak English\. You also speak Hindi\. If they speak one of those .* call switch_language/);
    const hindi = speakLine("Hindi", "female", ["English"]);
    expect(hindi).toMatch(/even if they mix in English words:/);
    expect(hindi).not.toMatch(/or answer in English/);
    expect(speakLine("Hindi", "female")).toMatch(/or answer in English/); // a fixed Hindi agent stays in Hindi
  });
});
