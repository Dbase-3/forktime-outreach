import { describe, expect, it } from "vitest";
import { safeNext } from "@/lib/safe-next";

const ORIGIN = "https://app.example.com";

describe("where sign-in goes next", () => {
  it("keeps a path on this site, with its query and hash", () => {
    expect(safeNext("/campaigns/abc?tab=2#top", ORIGIN)).toBe("/campaigns/abc?tab=2#top");
    expect(safeNext("/", ORIGIN)).toBe("/");
  });

  it("goes home when there's nothing to go to", () => {
    expect(safeNext(null, ORIGIN)).toBe("/");
    expect(safeNext("", ORIGIN)).toBe("/");
  });

  it("never leaves the site (review W15)", () => {
    for (const next of ["//evil.com", "/\\evil.com", "\\\\evil.com", "/\\/evil.com", "https://evil.com", "http:evil.com", "javascript:alert(1)", "evil.com", " /\\evil.com", "/%5Cevil.com\\", "/\tevil", "/\n/evil.com"]) {
      expect(safeNext(next, ORIGIN), next).toBe("/");
    }
  });

  it("refuses a full address even on this site (only paths are passed)", () => {
    expect(safeNext(`${ORIGIN}/numbers`, ORIGIN)).toBe("/");
  });
});
