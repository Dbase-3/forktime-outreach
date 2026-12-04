import { describe, expect, it } from "vitest";
import { readsSpeechTags, speechTagStripper, stripSpeechTags, withoutSpeechTags } from "../src/speech-tags";
import { deliveryCues } from "../src/call-instructions";
import type { Step } from "../src/types";

describe("delivery cues: Fish Audio S3 Pro reads them, nothing else (owner 2026-12-04)", () => {
  it("strips [cues] and scoped tags, keeping the words and tidy spacing", () => {
    expect(stripSpeechTags("[warm, friendly, smiling] Hi there, it's Hannah. [light] Have you got 30 seconds?")).toBe("Hi there, it's Hannah. Have you got 30 seconds?");
    expect(stripSpeechTags("it's yours <emphasis>free for life</emphasis>.")).toBe("it's yours free for life.");
    expect(stripSpeechTags("<slow>Just to confirm, that's sam@x.com.</slow> [light] Is that correct?")).toBe("Just to confirm, that's sam@x.com. Is that correct?");
    expect(stripSpeechTags("[break] We've also built two tools.")).toBe("We've also built two tools.");
    expect(stripSpeechTags("No cues here, {first_name|there}.")).toBe("No cues here, {first_name|there}.");
  });

  it("only Fish voices read them", () => {
    expect(readsSpeechTags("fish")).toBe(true);
    expect(readsSpeechTags("elevenlabs")).toBe(false);
    expect(readsSpeechTags(undefined)).toBe(false);
  });

  it("a stream holds a cue split across pieces and lets text without one straight through", () => {
    const s = speechTagStripper();
    expect(s.push("Hi there. [li")).toBe("Hi there. ");
    expect(s.push("ght] Have you got")).toBe("Have you got");
    expect(s.push(" 30 seconds? [not a cue because it never closes and runs on far too long to be one at all, really]")).toContain("30 seconds?");
    expect(s.end()).toBe("");
  });

  it("an agent's lines lose their cues for a voice that doesn't read them, translations too", () => {
    const steps: Step[] = [
      { id: "s1", kind: "say", text: "[upbeat] It's called Fork Time." },
      { id: "b1", kind: "branch", condition: { field: "x", op: "is_yes" }, yes: [{ id: "a1", kind: "ask", question: "[friendly] Can I book you?", field: "y", answerType: "yesno" }], no: [{ id: "e1", kind: "end", outcome: "done", text: "[warm] Thanks!" }] },
    ];
    const out = withoutSpeechTags({ greeting: "[warm] Hi there.", steps, translations: { Hindi: { from: "h", lines: [{ key: "greeting", text: "[warm] नमस्ते" }] } } });
    expect(out.greeting).toBe("Hi there.");
    expect(JSON.stringify(out.steps)).not.toMatch(/\[(upbeat|friendly|warm)\]/);
    expect(out.translations!.Hindi.lines[0].text).toBe("नमस्ते");
  });

  it("the call model is told it may use a rare cue only on a Fish voice", () => {
    expect(deliveryCues("fish")).toMatch(/at most one in a reply; most replies need none/);
    expect(deliveryCues("elevenlabs")).toBe("");
  });
});
