import { describe, expect, it } from "vitest";
import { unclearNumber, unreadDigits } from "../src/phone";

describe("a caller's number that can't be read", () => {
  it("keeps its digits", () => {
    expect(unreadDigits("20425924")).toBe("20425924");
    expect(unreadDigits("+99 (0) 1234-567")).toBe("9901234567");
    expect(unclearNumber("20425924")).toBe("Unclear number: 20425924");
  });
  it("is nothing for a hidden number or a scrap", () => {
    for (const raw of ["", "anonymous", "unknown", "+266696687", "7378742833", "0", "12345", "1234567890123456"]) expect(unreadDigits(raw)).toBeNull();
  });
});
