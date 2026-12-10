import { describe, expect, it } from "vitest";
import { callInstructions, splitForCache, type CallSetup } from "../src/call-instructions";
import { dataSchema } from "../src/agent-data";
import { flowIssues } from "../src/flow-tree";
import { TransferTargetSchema } from "../src/schemas";
import { cleanExtension, dtmfOf, hoursLabel, nextOpenWords, transferIssues, transferOpen, transfersNow } from "../src/transfer";
import { nextStep } from "../src/workflow-run";
import type { Flow, Step, TransferTarget } from "../src/types";

const sales: TransferTarget = { id: "tr_sales", name: "Sales", phone: "+61412345678", extension: "204", when: "they want a quote or to buy", hours: { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" } };
const night: TransferTarget = { id: "tr_night", name: "On-call", phone: "+61298765432", when: "a burst pipe or flooding", hours: { days: [5], from: "22:00", to: "06:00" } };
const anyTime: TransferTarget = { id: "tr_desk", name: "Front desk", phone: "+12025550143", when: "they ask for a person", hours: null };
const SYD = "Australia/Sydney";
// Sydney is UTC+11 in December.
const at = (iso: string) => new Date(iso);

describe("transfer hours", () => {
  it("is open inside the window on its days, in the agent's zone", () => {
    expect(transferOpen(sales, SYD, at("2026-12-14T00:30:00Z"))).toBe(true); // Mon 11:30 am Sydney
    expect(transferOpen(sales, SYD, at("2026-12-14T06:00:00Z"))).toBe(false); // Mon 5 pm: the end is exclusive
    expect(transferOpen(sales, SYD, at("2026-12-12T23:30:00Z"))).toBe(false); // Sun 10:30 am
    expect(transferOpen(anyTime, SYD, at("2026-12-12T23:30:00Z"))).toBe(true);
  });

  it("runs past midnight when it ends before it starts", () => {
    expect(transferOpen(night, SYD, at("2026-12-18T12:00:00Z"))).toBe(true); // Fri 11 pm
    expect(transferOpen(night, SYD, at("2026-12-18T17:00:00Z"))).toBe(true); // Sat 4 am, after Friday night
    expect(transferOpen(night, SYD, at("2026-12-18T20:00:00Z"))).toBe(false); // Sat 7 am
    expect(transferOpen(night, SYD, at("2026-12-17T12:00:00Z"))).toBe(false); // Thu 11 pm
  });

  it("says the hours and when they're next open", () => {
    expect(hoursLabel(sales.hours)).toBe("Mon–Fri, 9 am to 5 pm");
    expect(hoursLabel(night.hours)).toBe("Fri, 10 pm to 6 am");
    expect(hoursLabel({ days: [0, 6], from: "10:30", to: "10:30" })).toBe("Sat, Sun, all day");
    expect(hoursLabel(null)).toBe("Any time");
    expect(nextOpenWords(sales, SYD, at("2026-12-12T23:30:00Z"))).toBe("tomorrow at 9 am"); // Sunday morning
    expect(nextOpenWords(sales, SYD, at("2026-12-14T06:30:00Z"))).toBe("tomorrow at 9 am"); // Monday evening
    expect(nextOpenWords(sales, SYD, at("2026-12-18T07:00:00Z"))).toBe("Monday at 9 am"); // Friday evening
    expect(nextOpenWords(anyTime, SYD)).toBeNull();
  });
});

describe("extensions", () => {
  it("keeps what a phone system can be sent and waits a second before pressing it", () => {
    expect(cleanExtension("ext. 204")).toBe("204");
    expect(cleanExtension("1,,204#")).toBe("1ww204#");
    expect(dtmfOf("204")).toBe("ww204");
    expect(dtmfOf("www3")).toBe("www3");
    expect(dtmfOf("")).toBe("");
    expect(dtmfOf("ww")).toBe("");
    expect(TransferTargetSchema.safeParse({ ...sales, extension: "20 4" }).success).toBe(false);
  });
});

describe("transferIssues", () => {
  const step = (transferId?: string): Step => ({ id: "s1", kind: "action", action: "transfer", detail: "", transferId });
  it("asks for a full number, a name and when; a step's removed person is flagged", () => {
    const issues = transferIssues({ steps: [step("tr_gone")], transfers: [{ ...sales, phone: "0412 345 678" }, { ...anyTime, name: "", when: " " }] }).map((i) => i.message);
    expect(issues.some((m) => /Sales's phone number isn't a full number/.test(m))).toBe(true);
    expect(issues.some((m) => /Name everyone/.test(m))).toBe(true);
    expect(issues.some((m) => /Say when calls go through/.test(m))).toBe(true);
    expect(issues.some((m) => /was removed/.test(m))).toBe(true);
  });
  it("is quiet for good transfers, and a Transfer step with its person needs no details", () => {
    const flow = { steps: [step("tr_sales"), { id: "e", kind: "end", outcome: "done", text: "Bye." } as Step], greeting: "Hi.", transfers: [sales] };
    expect(transferIssues(flow)).toEqual([]);
    expect(flowIssues(flow).filter((i) => i.stepId === "s1")).toEqual([]);
    // A Transfer step without a person (older agents) still needs its details, as before.
    expect(flowIssues({ ...flow, steps: [step(), flow.steps[1]] }).some((i) => i.stepId === "s1")).toBe(true);
  });
});

describe("what the call model is told", () => {
  const steps: Step[] = [
    { id: "q", kind: "ask", question: "What can I help with?", field: "need", answerType: "text" },
    { id: "t", kind: "action", action: "transfer", detail: "", transferId: "tr_sales" },
    { id: "e", kind: "end", outcome: "done", text: "Bye." },
  ];
  const flow: Pick<Flow, "name" | "agent" | "prompt" | "greeting" | "steps" | "timezone" | "dataFields" | "askRequired" | "transfers"> = {
    name: "Desk",
    agent: { name: "Mia", voiceId: "el_eryn", personality: "friendly", speed: 1, language: "English" },
    prompt: "You are {agent}.",
    greeting: "Hi.",
    steps,
    timezone: SYD,
    dataFields: [],
    askRequired: {},
    transfers: [sales, night],
  };
  const setup = (over: Partial<CallSetup> = {}): CallSetup => ({ flow, business: "Bondi Plumbing", direction: "inbound", values: { agent: "Mia", business: "Bondi Plumbing" }, schema: dataSchema(flow), knowledge: { inline: [], searchable: false }, test: false, ...over });
  const monday = at("2026-12-14T00:30:00Z");

  it("lists who calls go through to in the cached part, and who's taking calls now after it", () => {
    const text = callInstructions(setup(), nextStep(steps, {}), null, monday);
    const [fixed, changing] = splitForCache(text);
    expect(fixed).toMatch(/# Putting calls through/);
    expect(fixed).toMatch(/- Sales \(to "tr_sales"\): they want a quote or to buy\. Takes calls: Mon–Fri, 9 am to 5 pm\./);
    expect(fixed).toMatch(/Besides putting them through/);
    expect(fixed).not.toMatch(/is taking calls now/);
    expect(changing).toMatch(/Putting calls through: Sales is taking calls now; On-call isn't taking calls now \(back Friday at 10 pm\)\./);
  });

  it("at a Transfer step, Right now says to put them through", () => {
    const text = callInstructions(setup(), nextStep(steps, { need: "a quote" }), null, monday);
    expect(text).toMatch(/Right now: Put them through to Sales now: .*transfer_call with to "tr_sales"/);
  });

  it("an agent with nobody to put through to is told nothing about it", () => {
    const text = callInstructions(setup({ flow: { ...flow, transfers: [] } }), nextStep(steps, {}), null, monday);
    expect(text).not.toMatch(/Putting calls through|transfer_call/);
    expect(transfersNow([], SYD)).toBe("");
  });
});
