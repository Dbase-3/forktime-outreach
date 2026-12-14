import { describe, expect, it } from "vitest";
import { chosenLinesBrief, lineId, linesCheckMessage, sampleLine, speakingSeconds, tidyLineSet, withChosenLines, type LineSetT } from "../src/call-lines";
import { draftUserMessage } from "../src/agent-draft";
import type { Step } from "../src/types";

const opt = (text: string, style = "Warm") => ({ style, text, why: "Because." });
const set = (over: Partial<LineSetT> = {}): LineSetT => ({
  direction: "outbound",
  language: "English",
  openings: [opt("Hi {first_name|there}, it's {agent} from {business}. Got thirty seconds?"), opt("B", "Direct"), opt("C", "Curious")],
  success: [opt("S0"), opt("S1"), opt("S2")],
  notNow: [opt("N0"), opt("N1"), opt("N2")],
  recommended: { opening: 1, success: 2, notNow: 0 },
  ...over,
});

describe("the owner's chosen lines (owner 2026-12-05)", () => {
  it("keeps three of each and a recommended index that exists", () => {
    const t = tidyLineSet(set({ openings: [opt(" A "), opt("B"), opt("C"), opt("D")], recommended: { opening: 7, success: -1, notNow: 2 } }));
    expect(t.openings.map((o) => o.text)).toEqual(["A", "B", "C"]);
    expect(t.recommended).toEqual({ opening: 0, success: 0, notNow: 2 });
  });

  it("drops empty suggestions, and a short list keeps a recommended index in it", () => {
    const t = tidyLineSet(set({ success: [opt("S0"), opt("  ")], recommended: { opening: 0, success: 1, notNow: 0 } }));
    expect(t.success).toHaveLength(1);
    expect(t.recommended.success).toBe(0);
  });

  it("says about how long a line takes, cues aside", () => {
    expect(speakingSeconds("[warm] Hi Sarah, it's Ava from Walletly. I'm calling to say thank you. Have you got thirty seconds?")).toBe(7); // 17 words
    expect(speakingSeconds("Hi")).toBe(1);
  });

  it("shows a line as it will be heard", () => {
    expect(sampleLine("Hi {first_name|there}, it's {agent} from {business}. You're set for {booked_time}.", { agent: "Ava", business: "Walletly" })).toBe("Hi Sarah, it's Ava from Walletly. You're set for Thursday at 2 pm.");
  });

  it("puts the greeting in exactly, and the not-now closing on every not_interested ending, nested ones too", () => {
    const steps: Step[] = [
      { id: "a", kind: "ask", question: "Got a minute?", field: "ok", answerType: "yesno" } as Step,
      {
        id: "b",
        kind: "branch",
        condition: { field: "ok", op: "is_no" },
        yes: [{ id: "c", kind: "end", outcome: "not_interested", text: "Model's goodbye." } as Step],
        no: [{ id: "d", kind: "end", outcome: "meeting_booked", text: "Booked line." } as Step],
      } as Step,
    ];
    const out = withChosenLines({ greeting: "Model greeting", steps, prompt: "p" }, { greeting: "Hi {first_name|there}, it's {agent}.", success: "S", notNow: "No worries at all, thanks for your time." });
    expect(out.greeting).toBe("Hi {first_name|there}, it's {agent}.");
    const branch = out.steps[1] as Extract<Step, { kind: "branch" }>;
    expect((branch.yes[0] as Extract<Step, { kind: "end" }>).text).toBe("No worries at all, thanks for your time.");
    expect((branch.no[0] as Extract<Step, { kind: "end" }>).text).toBe("Booked line."); // success is the build's to place
    expect(out.prompt).toBe("p");
  });

  it("leaves not_interested endings alone when no not-now line was picked", () => {
    const steps: Step[] = [{ id: "c", kind: "end", outcome: "not_interested", text: "Model's goodbye." } as Step];
    expect((withChosenLines({ greeting: "g", steps }, { greeting: "G", success: "", notNow: "" }).steps[0] as Extract<Step, { kind: "end" }>).text).toBe("Model's goodbye.");
  });

  it("tells the build the lines, and only the closings that were picked", () => {
    const brief = chosenLinesBrief({ greeting: "G line", success: "", notNow: "N line" });
    expect(brief).toContain("greeting: G line");
    expect(brief).toContain("N line");
    expect(brief).not.toContain("reaches its goal");
    const msg = draftUserMessage({ mode: "agent", brief: "Call my customers", business: "Walletly", fields: [], lines: { greeting: "G line", success: "S line", notNow: "" } });
    expect(msg).toContain("Use them word for word");
    expect(msg).toContain("S line");
    expect(draftUserMessage({ mode: "agent", brief: "Call my customers", business: "Walletly", fields: [] })).not.toContain("word for word");
  });

  it("gives every line an id for the check", () => {
    expect(lineId("openings", 2)).toBe("o2");
    const m = linesCheckMessage("Call my customers", set());
    expect(m).toContain("o0 [opening, outbound]: Hi {first_name|there}");
    expect(m).toContain("n2 [notNow, outbound]: N2");
  });
});
