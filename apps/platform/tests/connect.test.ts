import { describe, expect, it } from "vitest";
import { askFrom, didWords } from "@/lib/connect";

describe("connecting an AI assistant", () => {
  it("passes on what the app asked for and nothing else in the address", () => {
    expect(askFrom("?client_id=abc&state=a%2Bb&code_challenge=xyz&workspace=evil&resource=")).toEqual({ client_id: "abc", state: "a+b", code_challenge: "xyz" });
  });
  it("says what it did in words, also for a tool it doesn't know yet", () => {
    expect(didWords("list_calls")).toBe("Looked through calls");
    expect(didWords("make_agent")).toBe("Make agent");
  });
});
