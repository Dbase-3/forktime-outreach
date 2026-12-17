import { describe, expect, it } from "vitest";
import { choiceLists, dataSchema } from "../src/agent-data";
import { unaskedDecisions } from "../src/agent-advice";
import { callInstructions, noteValue, type CallSetup } from "../src/call-instructions";
import { flowIssues } from "../src/flow-tree";
import { MODE_FIELD, MODE_KINDS, currentMode, modeIssues, modesSection, newMode, startingValues } from "../src/modes";
import { EditError, setModes, type EditableAgent } from "../src/agent-edits";
import { AgentModeSchema } from "../src/schemas";
import { lookahead, nextStep } from "../src/workflow-run";
import type { AgentMode, Flow, Step } from "../src/types";

// One agent with modes (owner 2026-12-12): staff pick up, the owner may come on; the workflow branches on who.
const staff: AgentMode = { ...newMode("gatekeeper"), id: "m_staff" };
const owner: AgentMode = { ...newMode("decision_maker"), id: "m_owner" };
const steps: Step[] = [
  {
    id: "b1",
    kind: "branch",
    condition: { field: MODE_FIELD, op: "any_of", value: "Owner" },
    yes: [
      { id: "q1", kind: "ask", question: "Do you take large bookings?", field: "large_bookings", answerType: "yesno" },
      { id: "e1", kind: "end", outcome: "interested", text: "Thanks, we'll be in touch." },
    ],
    no: [
      { id: "q2", kind: "ask", question: "When is the owner usually in?", field: "owner_back", answerType: "text" },
      { id: "e2", kind: "end", outcome: "call_back_later", text: "Thanks, I'll try then." },
    ],
  } as Step,
];
const flow = { steps, modes: [staff, owner], dataFields: [], askRequired: {} };
// Staff (a gatekeeper) first on a call we place gets the front desk (front-desk.test.ts); these check the shared
// instructions every other first person still gets, so their first person is someone else.
const first: AgentMode = { ...staff, kind: "custom" };

describe("modes", () => {
  it("start as the first, and the workflow follows who it's talking to", () => {
    const start = startingValues(flow, {});
    expect(start[MODE_FIELD]).toBe("Staff");
    expect(currentMode(flow, start)?.id).toBe("m_staff");
    expect(nextStep(steps, start).next).toMatchObject({ kind: "ask", step: { id: "q2" } });
    // They say they're the owner: noted, and the next line is the owner's.
    const now = { ...start, [MODE_FIELD]: "Owner" };
    expect(currentMode(flow, now)?.id).toBe("m_owner");
    expect(nextStep(steps, now).next).toMatchObject({ kind: "ask", step: { id: "q1" } });
    // A value already there (a call back to the owner) wins.
    expect(startingValues(flow, { [MODE_FIELD]: "Owner" })[MODE_FIELD]).toBe("Owner");
  });

  it("is a choice field the model notes, never an unasked decision", () => {
    expect(dataSchema(flow).find((f) => f.key === MODE_FIELD)).toMatchObject({ type: "choice", choices: ["Staff", "Owner"], from: "listen" });
    expect(unaskedDecisions(flow)).toEqual([]);
    expect(unaskedDecisions({ steps })).toEqual([MODE_FIELD]); // without modes it would be dead
    expect(flowIssues({ ...flow, greeting: "Hi" }).map((i) => i.message)).toEqual([]);
  });

  it("puts every mode in the cached part, and who it is now in This call", () => {
    const setup = {
      flow: { name: "Prospector", agent: { name: "Ava", voiceId: "el_eryn", personality: "friendly", speed: 1, language: "English" }, prompt: "You call restaurants.", greeting: "Hi", steps, timezone: "Australia/Sydney", modes: [first, owner] },
      values: startingValues(flow, { agent: "Ava", business: "Fork Time" }),
      schema: dataSchema(flow),
      business: "Fork Time",
      knowledge: { inline: [], searchable: false },
      direction: "outbound",
    } as unknown as CallSetup;
    const text = callInstructions(setup, nextStep(steps, setup.values));
    const [fixed, changing] = [text.slice(0, text.indexOf("# This call")), text.slice(text.indexOf("# This call"))];
    expect(fixed).toContain("# Who you may be talking to");
    expect(fixed).toContain("## Owner\nHow to tell:");
    expect(fixed).not.toContain("You're talking to");
    expect(changing).toContain("You're talking to: Staff");
    expect(text).not.toMatch(/talking_to: Staff/); // not repeated as a value
    expect(text).not.toMatch(/Also listen for these[\s\S]*talking_to/);
  });

  // Owner's test call 2026-12-15: staff fetched the owner, the owner said "hi", and the model greeted them with the
  // staff side's pitch while noting the switch in the same reply. On the staff side, Right now says the new voice is
  // noted alone; once with the owner it's gone. A loose name inside one person's name is that person.
  it("while with staff, someone new coming on is noted alone, right under Right now", () => {
    const setup = (values: Record<string, string>) =>
      ({
        flow: { name: "Prospector", agent: { name: "Ava", voiceId: "el_eryn", personality: "friendly", speed: 1, language: "English" }, prompt: "", greeting: "Hi", steps, timezone: "Australia/Sydney", modes: [first, owner] },
        values: startingValues(flow, { agent: "Ava", business: "Fork Time", ...values }),
        schema: dataSchema(flow),
        business: "Fork Time",
        knowledge: { inline: [], searchable: false },
        direction: "outbound",
      }) as unknown as CallSetup;
    const withStaff = setup({});
    const staffText = callInstructions(withStaff, nextStep(steps, withStaff.values));
    expect(staffText.slice(staffText.indexOf("Right now:"))).toMatch(/next new voice \(even just "hi"\) is that person: your whole reply is note "talking_to" as them, with no words/);
    const withOwner = setup({ [MODE_FIELD]: "Owner" });
    const ownerText = callInstructions(withOwner, nextStep(steps, withOwner.values));
    expect(ownerText.slice(ownerText.indexOf("Right now:"))).not.toMatch(/next new voice/);
    const field = { type: "choice" as const, label: "Talking to", choices: ["Staff", "Owner or manager"] };
    expect(noteValue(field, "manager")).toEqual({ ok: true, value: "Owner or manager" });
    expect(noteValue(field, "or")).toMatchObject({ ok: false });
  });

  // The owner's call 2026-12-16: "Can I speak to the owner?" as a Yes/No, "Sure. Go ahead. I'm on." noted Yes and got
  // "I'll hold" (replays: "Yeah, I'm the owner." 1/4). While with staff, their being the owner is one of the answers
  // under Right now, next to the question; once with the owner it isn't.
  it("while with staff, every question's answers include their being the owner themselves", () => {
    const setup = (values: Record<string, string>) =>
      ({
        flow: { name: "Prospector", agent: { name: "Ava", voiceId: "el_eryn", personality: "friendly", speed: 1, language: "English" }, prompt: "", greeting: "Hi", steps, timezone: "Australia/Sydney", modes: [first, owner] },
        values: startingValues(flow, { agent: "Ava", business: "Fork Time", ...values }),
        schema: dataSchema(flow),
        business: "Fork Time",
        knowledge: { inline: [], searchable: false },
        direction: "outbound",
      }) as unknown as CallSetup;
    const text = (values: Record<string, string>) => {
      const s = setup(values);
      const pos = nextStep(steps, s.values);
      const t = callInstructions(s, pos, lookahead(steps, s.values, new Set(), pos));
      return t.slice(t.indexOf("Right now:"));
    };
    expect(text({})).toMatch(/If they say they are "Owner" themselves: note "talking_to" = that name alone \(not "owner_back"\), with no words/);
    expect(text({})).toMatch(/If they only say go ahead, ask whether you're speaking with "Owner"\. Anything else is an answer as usual\./);
    expect(text({ [MODE_FIELD]: "Owner" })).not.toMatch(/If they say they are/);
  });

  it("are checked before going live", () => {
    expect(modeIssues({ modes: [owner] })).toEqual([]); // one person is fine
    expect(modeIssues({ modes: [staff, { ...owner, name: "staff" }] })).toContain('Two kinds of person are called "staff": give each its own name.');
    expect(modeIssues({ modes: [staff, { ...owner, goal: " " }] })).toEqual(["Say what the agent does with Owner."]);
    expect(modesSection({ modes: [] })).toBe("");
    expect(AgentModeSchema.safeParse(staff).success).toBe(true);
  });
});

describe("setModes (Change with AI)", () => {
  const base = { name: "A", description: "", direction: "outbound", agent: {}, greeting: "", prompt: "", steps: [], dataFields: [], askRequired: {}, checks: [], tools: [], knowledgeIds: [], afterCall: [] } as unknown as EditableAgent;

  it("fills blank wording from the kind and keeps ids for names already there", () => {
    const first = setModes(base, [{ kind: "gatekeeper" }, { kind: "decision_maker", name: "Owner" }]);
    expect(first.agent.modes?.map((m) => m.name)).toEqual(["Staff", "Owner"]);
    expect(first.agent.modes?.[0].goal).toBe(MODE_KINDS.gatekeeper.goal);
    const again = setModes(first.agent, [{ kind: "decision_maker", name: "owner", goal: "Pitch." }, { kind: "gatekeeper" }]);
    expect(again.agent.modes?.[0].id).toBe(first.agent.modes?.[1].id);
    expect(again.agent.modes?.[0].goal).toBe("Pitch.");
  });

  it("refuses a duplicate, and an empty list removes them", () => {
    expect(() => setModes(base, [{ kind: "customer" }, { kind: "custom", name: "customer" }])).toThrow(EditError);
    expect(setModes(base, []).agent.modes).toEqual([]);
  });

  // Owner 2026-12-12: "we call the owners directly, there's no staff". One box stays; every call is with them.
  it("one person: told who every call is with and what to do, no switching", () => {
    const solo = { steps, modes: [owner], dataFields: [], askRequired: {} };
    expect(modesSection(solo)).toBe(`# Who you're talking to\nYour calls are with: Owner (${owner.recognise}).\nWhat to do: ${owner.goal}`);
    expect(dataSchema(solo).find((f) => f.key === MODE_FIELD)).toBeUndefined();
    expect(startingValues(solo, {})).toEqual({});
    expect(currentMode(solo, {})).toBeNull();
    expect(modeIssues(solo)).toEqual([]);
    // "How it tells" isn't needed when there's no one to tell apart.
    expect(modeIssues({ modes: [{ ...owner, recognise: "" }] })).toEqual([]);
    const set = setModes({ modes: [] } as unknown as EditableAgent, [{ kind: "decision_maker" }]);
    expect(set.said).toBe("Every call is with: Owner");
    expect(set.agent.modes).toHaveLength(1);
  });
});

// Bench 2026-12-15: practice and real calls built their choice lists from data fields and Ask steps only, so
// talking_to had none and "Raj Mehta, owner" was saved as typed: the workflow never moved to the owner's side.
describe("choiceLists", () => {
  it("gives talking_to its people, so a free-text name is refused and the owner's side follows", () => {
    const nested: Step[] = [{ ...steps[0], yes: [{ id: "q9", kind: "ask", question: "Which day?", field: "day", answerType: "choice", choices: ["Mon", "Tue"] }, ...(steps[0] as Extract<Step, { kind: "branch" }>).yes] } as Step];
    const lists = choiceLists({ ...flow, steps: nested });
    expect(lists[MODE_FIELD]).toEqual(["Staff", "Owner"]);
    expect(lists.day).toEqual(["Mon", "Tue"]);
    const def = dataSchema(flow).find((f) => f.key === MODE_FIELD)!;
    const note = (said: string) => noteValue({ ...def, choices: lists[MODE_FIELD] }, said);
    // Read to one of the people (what the workflow branches on), or refused so the model picks one.
    expect(note("Raj Mehta, owner")).toEqual({ ok: true, value: "Owner" });
    expect(note("Kevin").ok).toBe(false);
  });

  it("one person: no talking_to list", () => {
    expect(choiceLists({ ...flow, modes: [owner] })[MODE_FIELD]).toBeUndefined();
  });
});
