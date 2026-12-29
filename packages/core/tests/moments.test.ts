import { describe, expect, it } from "vitest";
import { countMoment, emergencyIn, filedAs, mayEnd, ownName, takesCallBack, momentFields, momentNow, momentOf, momentQuestions, momentsOn, slotField, type Moment } from "../src/moments";
import { callInstructions, noteForTurn, type CallSetup } from "../src/call-instructions";
import { dataSchema } from "../src/agent-data";
import { nextStep } from "../src/workflow-run";
import type { Flow, Step } from "../src/types";

const pick = (choice: string, p = 0.9) => ({ choice, probabilities: { [choice]: p } });
const read = (danger: string, wants: string, pd = 0.9, pw = 0.9) => ({ danger: pick(danger, pd), wants: pick(wants, pw) });
const callBack: Moment = { kind: "call_back", tries: {} };

describe("which moment a call is in (Jev's answers, owner 2026-12-25)", () => {
  it("each moment starts on a sure read, and danger wins over the rest", () => {
    expect(momentOf(read("no", "call_back"), null)).toEqual(callBack);
    expect(momentOf(read("no", "change"), null)).toEqual({ kind: "change", tries: {} });
    expect(momentOf(read("now", "call_back"), null)).toEqual({ kind: "danger", tries: {} });
    expect(momentOf(read("now", "other"), { ...callBack, tries: { name: 1 } })).toEqual({ kind: "danger", tries: {} });
  });
  it("an ordinary, unsure or missing read changes nothing", () => {
    expect(momentOf(read("no", "other"), null)).toBeNull();
    expect(momentOf(read("no", "call_back", 0.9, 0.4), null)).toBeNull();
    expect(momentOf(null, null)).toBeNull();
    expect(momentOf(null, callBack)).toBe(callBack);
    expect(momentOf(read("no", "other", 0.9, 0.5), callBack)).toBe(callBack);
  });
  it("it ends when they're sure they want something else, or are safe", () => {
    expect(momentOf(read("no", "other"), callBack)).toBeNull();
    expect(momentOf(read("no", "other"), { kind: "danger", tries: {} })).toBeNull();
    expect(momentOf(read("no", "other", 0.5), { kind: "danger", tries: {} })).toMatchObject({ kind: "danger" });
    expect(momentOf(read("going", "other"), { kind: "danger", tries: {} })).toMatchObject({ kind: "danger", going: true });
  });
  it("only on calls that come in, with Jev", () => {
    expect([momentsOn("inbound", true), momentsOn("inbound", false), momentsOn("outbound", true)]).toEqual([true, false, false]);
    expect(Object.keys(momentQuestions("Bright Smiles", null))).toEqual(["danger", "wants"]);
  });
});

describe("one detail at a time, never over and over", () => {
  const now = (m: Moment, saved: Record<string, string> = {}) => momentNow(m, saved, [], "the emergency services on 999");
  it("a caller who answers nothing is asked five times at most, then let go", () => {
    let m = callBack;
    const asked: string[] = [];
    for (let i = 0; i < 8; i++) {
      const next = countMoment(m, {}, []);
      if (next === m) break;
      asked.push(Object.keys(next.tries).find((k) => (next.tries as Record<string, number>)[k] !== (m.tries as Record<string, number>)[k])!);
      m = next;
    }
    expect(asked).toEqual(["name", "name", "about", "number", "number"]);
    expect(now(m)).toMatch(/end the call now, .*end_call with outcome call_back_later.*Don't ask .* again/);
  });
  it("what's saved is skipped; all saved = finish", () => {
    expect(now(callBack)).toMatch(/take a message so the team can ring you.*nothing about when.*then ask their name\./i);
    expect(now({ kind: "call_back", tries: { name: 1 } }, { caller_name: "Priya" })).toMatch(/Then ask what it's about\./);
    expect(now({ kind: "call_back", tries: { name: 1 } }, { caller_name: "Priya", call_about: "a crown", call_back_number: "this one" })).toMatch(/^End the call now/);
  });
  it("the name goes under the agent's own name question", () => {
    expect(slotField("name", ["service", "full_name"])).toBe("full_name");
    expect(momentFields(callBack, ["service"])).toEqual(["caller_name", "call_about", "call_back_number", "call_back_time"]);
    expect(momentFields({ kind: "danger" }, ["service"])).toEqual([]);
  });
});

it("someone in danger isn't hung up on until they're getting help", () => {
  expect([mayEnd(null), mayEnd(callBack), mayEnd({ kind: "danger", tries: {} }), mayEnd({ kind: "danger", tries: {}, going: true })]).toEqual([true, true, false, true]);
});

it("a call that ends with someone in danger is filed as an emergency; one that went on is filed as it ended", () => {
  const danger: Moment = { kind: "danger", tries: {} };
  expect([filedAs(danger, "other"), filedAs({ ...danger, going: true }, null)]).toEqual(["emergency", "emergency"]);
  expect([filedAs(null, "booked"), filedAs(callBack, "call_back_later"), filedAs(null, null)]).toEqual(["booked", "call_back_later", null]);
});

it("a hidden number is asked for", () => {
  const m: Moment = { ...callBack, needsNumber: true };
  expect(momentFields(m, [])).toEqual(["caller_name", "call_about", "call_back_number", "call_back_time"]);
  expect(momentNow(m, { caller_name: "Priya", call_about: "a crown" }, [], "")).toMatch(/ask the best number to ring them on/);
});

it("told to ring for help and won't: answered honestly, then let go so the phone is free", () => {
  let m: Moment = { kind: "danger", tries: {} };
  const said: string[] = [];
  for (let i = 0; i < 5; i++) { said.push(momentNow(m, {}, [], "the emergency services on 911")); m = countMoment(m, {}, []); }
  expect(said[1]).toMatch(/nobody from the business can make this safe/);
  expect(said[4]).toMatch(/end_call/);
  expect(mayEnd(m)).toBe(true);
});

it("the agent's own name isn't taken for theirs, until they've been asked twice", () => {
  expect(ownName(callBack, "caller_name", "ava", "Ava", [])).toMatch(/^Not saved/);
  expect(ownName(callBack, "call_about", "Ava", "Ava", [])).toBeNull();
  expect(ownName(callBack, "caller_name", "Nicole", "Ava", [])).toBeNull();
  expect(ownName({ ...callBack, tries: { name: 2 } }, "caller_name", "Ava", "Ava", [])).toBeNull();
});

it("an agent that takes messages keeps its own questions once they've started; one that books always hands over", () => {
  expect([takesCallBack(true, { name: "Raj" }), takesCallBack(false, {}), takesCallBack(false, { name: "Raj" })]).toEqual([true, true, false]);
});

describe("the emergency number is the one where they are, or none", () => {
  it.each([["AU", "000"], ["GB", "999"], ["US", "911"], ["CA", "911"], ["NZ", "111"], ["FR", "112"]])("%s", (country, n) => expect(emergencyIn(country)).toContain(n));
  it("a place we can't tell gets no number", () => {
    expect(emergencyIn(null)).toBe("their local emergency services");
    expect(emergencyIn("PK")).toBe("their local emergency services");
  });
});

describe("the instructions in a moment: one job, nothing of the agent's", () => {
  const steps: Step[] = [
    { id: "q1", kind: "ask", question: "What's the address?", field: "address", answerType: "text" },
    { id: "e1", kind: "end", outcome: "done", text: "Thanks." },
  ];
  const flow = {
    name: "Plumber", prompt: "SECRET-PROMPT", greeting: "Hi.", steps, timezone: "Australia/Brisbane", dataFields: [], askRequired: {}, modes: [],
    agent: { name: "Ava", voiceId: "fish_sarah", personality: "friendly", speed: 1, language: "English" },
  } as unknown as Flow;
  const setup = (now: Moment | null, zone?: string): CallSetup => ({
    flow, business: "Rapid Plumbing", direction: "inbound", values: { agent: "Ava", business: "Rapid Plumbing" }, schema: dataSchema(flow), choices: {}, knowledge: { inline: [], searchable: false },
    momentsByJev: true, moment: now ? { now, saved: {} } : null, ...(zone ? { zone } : {}),
  } as unknown as CallSetup);
  const at = nextStep(steps, {}, new Set());

  it("danger: the number for the business's country, no workflow and no questions", () => {
    const text = callInstructions(setup({ kind: "danger", tries: {} }), at);
    expect(text).toMatch(/Right now: Your whole reply, .*triple zero \(000\)/);
    expect(text).not.toMatch(/SECRET-PROMPT|What's the address/);
    expect(noteForTurn(setup({ kind: "danger", tries: {} }), at)).toMatch(/Do only this now: Your whole reply/);
  });
  it("UTC says nothing about where they are, so no number is given", () => {
    const text = callInstructions({ ...setup({ kind: "danger", tries: {} }, "UTC"), flow: { ...flow, timezone: "UTC" } as Flow }, at);
    expect(text).toMatch(/their local emergency services/);
    expect(text).not.toMatch(/000/);
  });
  it("a call back never promises a time; a change never says it's done", () => {
    expect(callInstructions(setup(callBack), at)).toMatch(/can't see when they'll ring/);
    expect(callInstructions(setup({ kind: "change", tries: {} }), at)).toMatch(/nothing has been changed/);
  });
  it("out of a moment the agent's own instructions are back", () => {
    expect(callInstructions(setup(null), at)).toMatch(/SECRET-PROMPT/);
  });
});
