import { codeEmail, minutesEmail } from "../src/modules/auth/emails";

describe("the sign-in code email", () => {
  it("copies as just the six digits: the gap between the halves is spacing, not a character", () => {
    const { html } = codeEmail({ code: "779737", to: "a@example.com", appUrl: "https://app.example.com" });
    const box = html.match(/font-size:34px[^>]*>([\s\S]*?)<\/td>/)?.[1] ?? "";
    expect(box.replace(/<[^>]+>/g, "")).toBe("779737");
  });
});

describe("the minutes emails", () => {
  const o = { to: "a@example.com", workspace: "Joe's <Diner>", usedMin: 205, includedMin: 250, renews: "Saturday 2 January", appUrl: "https://app.example.com" };
  it("running low: what's left, when they renew, and that a call already going finishes", () => {
    const m = minutesEmail({ ...o, level: "low" });
    expect(m.subject).toBe("Joe's <Diner>: 45 call minutes left this month");
    expect(m.text).toContain("Joe's <Diner> has used 205 of its 250 call minutes this month: 45 left.");
    expect(m.text).toContain("wait until Saturday 2 January");
    expect(m.html).toContain("Joe&#39;s &lt;Diner&gt;"); // what a person typed is escaped
    expect(m.html).not.toContain("<Diner>");
  });
  it("used up: calls wait for the renewal and campaigns carry on by themselves", () => {
    const m = minutesEmail({ ...o, level: "out", usedMin: 250 });
    expect(m.subject).toBe("Joe's <Diner>: this month's call minutes are used up");
    expect(m.text).toContain("Phone calls and campaigns are waiting until Saturday 2 January");
    expect(m.html).toContain("https://app.example.com/settings/billing");
  });
});
