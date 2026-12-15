import { describe, expect, it } from "vitest";
import { importedWords, isCsvFile, listsFromText, phoneCountryHint, syncNames } from "../lib/contact-words";

describe("lists typed into one box", () => {
  it("splits on commas and tidies each name", () => {
    expect(listsFromText("VIP, March leads ,  Sydney")).toEqual(["VIP", "March leads", "Sydney"]);
  });
  it("drops blanks and a name typed twice", () => {
    expect(listsFromText("VIP, , VIP,")).toEqual(["VIP"]);
    expect(listsFromText("  ")).toEqual([]);
  });
});

describe("is it a CSV file", () => {
  it("takes .csv whatever the computer calls its kind", () => {
    expect(isCsvFile("leads.csv", "text/csv")).toBe(true);
    expect(isCsvFile("LEADS.CSV", "application/vnd.ms-excel")).toBe(true); // Windows with Excel installed
    expect(isCsvFile("export", "text/csv")).toBe(true);
  });
  it("refuses spreadsheets and anything else", () => {
    expect(isCsvFile("leads.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe(false);
    expect(isCsvFile("leads.numbers", "")).toBe(false);
    expect(isCsvFile("photo.png", "image/png")).toBe(false);
  });
});

describe("what an import did, in a sentence", () => {
  it("counts the people and names the list", () => {
    expect(importedWords(248, "March leads")).toBe("248 people added to “March leads”.");
    expect(importedWords(1, "March leads")).toBe("1 person added to “March leads”.");
    expect(importedWords(1234, "")).toBe("1,234 people added.");
  });
  it("says so when nobody new came in", () => {
    expect(importedWords(0, "March leads")).toBe("Nobody new was added.");
  });
});

describe("which country a number without a code is read in", () => {
  it("follows the workspace's time zone", () => {
    expect(phoneCountryHint("Australia/Brisbane")).toBe("Numbers without a country code are read as Australian numbers.");
    expect(phoneCountryHint("America/New_York")).toBe("Numbers without a country code are read as US numbers.");
    expect(phoneCountryHint("Europe/London")).toBe("Numbers without a country code are read as UK numbers.");
  });
});

describe("the tools contacts can really be synced from", () => {
  it("names only the ones that can be connected and are a contacts source", () => {
    const names = syncNames();
    for (const real of ["GoHighLevel", "Twenty"]) expect(names).toContain(real);
    for (const later of ["HubSpot", "Salesforce", "Google Sheets", "Cal.com"]) expect(names).not.toContain(later);
    expect(names).toMatch(/ or [^,]+$/);
  });
});
