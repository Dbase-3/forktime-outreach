import { describe, expect, it } from "vitest";
import { isMessage, looksLikeMessage, messageTranscript } from "../src/left-message";

describe("did a caller leave a message", () => {
  it("only a sure yes counts", () => {
    expect(isMessage({ choice: "message", probabilities: { message: 0.93 } })).toBe(true);
    expect(isMessage({ choice: "message", probabilities: { message: 0.55 } })).toBe(false);
    expect(isMessage({ choice: "nothing", probabilities: { message: 0.1 } })).toBe(false);
    expect(isMessage(undefined)).toBe(false);
  });
  it("without Jev: something noted and nothing booked", () => {
    expect(looksLikeMessage({ message: "Ring Kyle" })).toBe(true);
    expect(looksLikeMessage({ message: "Ring Kyle", booked: "No", booked_time: "" })).toBe(true);
    expect(looksLikeMessage({ name: "Sam", booked: "Yes" })).toBe(false);
    expect(looksLikeMessage({ booked: "No", booked_time: "" })).toBe(false);
    expect(looksLikeMessage(undefined)).toBe(false);
  });
  it("keeps the end of a long call", () => {
    const text = messageTranscript([...Array.from({ length: 500 }, () => ({ who: "agent" as const, text: "One more long line about the weather." })), { who: "caller", text: "Tell them I rang." }]);
    expect(text.length).toBeLessThanOrEqual(9000);
    expect(text.endsWith("Caller: Tell them I rang.")).toBe(true);
  });
});
