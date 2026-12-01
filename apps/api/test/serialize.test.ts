import { inTimeOrder } from "../src/common/serialize";

describe("transcript lines in the order they started (owner's Hindi test call, 2026-12-01)", () => {
  it("puts a line that started earlier first, keeps untimed lines after the line before them, and is stable", () => {
    const stored = [
      { who: "agent", text: "welcome", at: 1 },
      { who: "caller", text: "yes", at: 7.8 },
      { who: "caller", text: "spoke over the agent", at: 20.8 },
      { who: "agent", text: "long line", at: 10.7 },
      { who: "action", text: "Saved interest" },
      { who: "caller", text: "SEO", at: 25.7 },
      { who: "agent", text: "same start", at: 25.7 },
    ];
    expect(inTimeOrder(stored).map((l) => l.text)).toEqual(["welcome", "yes", "long line", "Saved interest", "spoke over the agent", "SEO", "same start"]);
  });
});
