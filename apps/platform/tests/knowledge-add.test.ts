import { describe, expect, it } from "vitest";
import { uploadingLabel, webAddressProblem, withScheme } from "../lib/knowledge-add";

describe("a web address typed without https://", () => {
  it("gets https:// added", () => {
    expect(withScheme("example.com/prices")).toBe("https://example.com/prices");
    expect(withScheme("  www.example.com  ")).toBe("https://www.example.com");
    expect(withScheme("//example.com")).toBe("https://example.com");
  });
  it("is left alone when a scheme was typed", () => {
    expect(withScheme("http://example.com")).toBe("http://example.com");
    expect(withScheme("HTTPS://Example.com/a")).toBe("HTTPS://Example.com/a");
    expect(withScheme("")).toBe("");
  });
  it("is accepted", () => {
    expect(webAddressProblem("example.com/services")).toBeNull();
    expect(webAddressProblem("https://example.com/sitemap.xml")).toBeNull();
    expect(webAddressProblem("")).toBeNull();
  });
  it("still refuses what can't be read, in words that don't ask for https://", () => {
    expect(webAddressProblem("my site")).toBe("That isn't a web address. Type it like example.com/services.");
    expect(webAddressProblem("example")).toMatch(/full domain/);
    expect(webAddressProblem("localhost:3000")).toMatch(/private network/);
    expect(webAddressProblem("ftp://example.com")).toMatch(/Only http and https/);
  });
});

describe("the upload button while it works", () => {
  it("counts files when there are several", () => {
    expect(uploadingLabel(2, 3)).toBe("Uploading 2 of 3…");
    expect(uploadingLabel(1, 1)).toBe("Uploading…");
  });
});
