import { describe, expect, it } from "vitest";
import { PLAN_LINK, billingWanted, connectLink, inWorkspace, minutesLink, numberLink, numberWanted } from "../src/app-links";

const params = (path: string) => new URL(path, "http://x").searchParams;

describe("links into the app", () => {
  it("say which workspace they're for, whatever else they carry", () => {
    expect(params(inWorkspace("/agents/1", "abc")).get("w")).toBe("abc");
    expect(params(inWorkspace(connectLink("calcom"), "abc")).get("connect")).toBe("calcom");
  });
  it("bring back the number that was asked for", () => {
    const q = { country: "AU", kind: "mobile", area: "4" } as const;
    expect(numberWanted(params(numberLink(q)))).toEqual(q);
    expect(numberWanted(params(numberLink()))).toEqual({});
    expect(numberWanted(params("/numbers"))).toBeNull();
    expect(numberWanted(params("/numbers?get=1&country=<b>&type=fax&area=12ab"))).toEqual({});
  });
  it("bring back what's to be paid for", () => {
    expect(billingWanted(params(PLAN_LINK))).toBe("plan");
    expect(billingWanted(params(minutesLink("p100")))).toEqual({ minutes: "p100" });
    expect(billingWanted(params(minutesLink()))).toEqual({ minutes: null });
    expect(billingWanted(params("/settings/billing?checkout=cs_1"))).toBeNull();
  });
});
