import { callSummaryEmail, codeEmail, minutesEmail } from "../src/modules/auth/emails";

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

describe("the call summary email", () => {
  const o = { to: "a@example.com", workspace: "Joe's <Diner>", agent: "Front desk", who: "Sam <script>", number: "+61412345678", direction: "inbound" as const, when: "Fri 11 Dec, 3:15 pm", duration: "1 min 34 s", outcome: "Callback requested", summary: "Wants a table for <8>.", notes: ["Asked to be called back around 5 pm their time. Please call them."], answers: [{ label: "Party size", value: "8" }], callUrl: "https://app.example.com/calls?open=abc", appUrl: "https://app.example.com" };

  it("leads with what needs doing, escapes what callers said, and links to the call", () => {
    const m = callSummaryEmail(o);
    expect(m.subject).toBe("Joe's <Diner>: Sam <script> called Front desk · Callback requested");
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("Sam &lt;script&gt;");
    expect(m.html).toContain("Wants a table for &lt;8&gt;.");
    expect(m.html).toContain('href="https://app.example.com/calls?open=abc"');
    expect(m.text.startsWith("Asked to be called back")).toBe(true);
    expect(m.text).toContain("Party size: 8");
  });

  it("says so when it's a sample, and words a call out the other way round", () => {
    const m = callSummaryEmail({ ...o, direction: "outbound", sample: true, notes: [], answers: [] });
    expect(m.subject).toBe("[Sample] Joe's <Diner>: Front desk spoke with Sam <script> · Callback requested");
    expect(m.html).toContain("Sample call summary");
    expect(m.text).not.toContain("What they said");
  });
});
