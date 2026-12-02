import { describe, expect, it } from "vitest";
import { FACT_KEY, addFact, factKey, findFact, setFactValue } from "@/lib/facts";

describe("a business fact's key from its label", () => {
  it("is snake case, letters first, within the API's pattern", () => {
    expect(factKey("ABN")).toBe("abn");
    expect(factKey("Call-back number")).toBe("call_back_number");
    expect(factKey("  Head office (Sydney)  ")).toBe("head_office_sydney");
    expect(factKey("Café hours")).toBe("cafe_hours");
    expect(factKey("1300 number")).toBe("fact_1300_number");
    expect(factKey("!!!")).toBe("fact");
    for (const label of ["ABN", "Call-back number", "1300 number", "!!!", "x".repeat(200), "Ünïcödé — ok"]) expect(factKey(label)).toMatch(FACT_KEY);
  });

  it("never takes a key in use or one every call fills in", () => {
    expect(factKey("ABN", ["abn"])).toBe("abn_2");
    expect(factKey("ABN", ["abn", "abn_2"])).toBe("abn_3");
    expect(factKey("Phone")).toBe("phone_2");
    expect(factKey("Business")).toBe("business_2");
    expect(factKey("Company", ["company"])).toBe("company_2"); // a contact field
  });

  it("stays the same when the label changes later", () => {
    const facts = addFact([], "Call-back number", "1300 000 000");
    expect(facts).toEqual([{ key: "call_back_number", label: "Call-back number", value: "1300 000 000" }]);
    const renamed = facts.map((f) => ({ ...f, label: "Number to call back" }));
    expect(setFactValue(renamed, { key: "call_back_number", label: "Whatever" }, "1300 111 111")).toEqual([{ key: "call_back_number", label: "Number to call back", value: "1300 111 111" }]);
  });
});

describe("filling in what the build left blank", () => {
  it("sets an existing fact's value", () => {
    const facts = [{ key: "abn", label: "ABN", value: "" }];
    expect(setFactValue(facts, { key: "abn", label: "ABN" }, "12 345 678 901")).toEqual([{ key: "abn", label: "ABN", value: "12 345 678 901" }]);
  });

  it("adds the fact with the build's key when the agent doesn't have it", () => {
    expect(setFactValue([], { key: "complaints_email", label: "Complaints email" }, "a@b.co")).toEqual([{ key: "complaints_email", label: "Complaints email", value: "a@b.co" }]);
  });

  it("remakes a key the API wouldn't take, and finds it again by label", () => {
    const facts = setFactValue([], { key: "Bad Key!", label: "Licence number" }, "L-1");
    expect(facts).toEqual([{ key: "licence_number", label: "Licence number", value: "L-1" }]);
    expect(findFact(facts, { key: "Bad Key!", label: "licence number" })?.value).toBe("L-1");
    expect(setFactValue(facts, { key: "Bad Key!", label: "Licence number" }, "L-2")).toEqual([{ key: "licence_number", label: "Licence number", value: "L-2" }]);
  });

  it("finds a valid key only by key", () => {
    expect(findFact([{ key: "abn", label: "ABN", value: "1" }], { key: "acn", label: "ABN" })).toBeUndefined();
  });
});
