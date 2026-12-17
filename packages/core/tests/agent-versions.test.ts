import { describe, expect, it } from "vitest";
import { agentChanges, workflowChange } from "../src/agent-versions";
import type { AgentDraft } from "../src/schemas";
import type { Step } from "../src/types";

const steps: Step[] = [
  { id: "a", kind: "say", text: "Hi" },
  { id: "b", kind: "branch", condition: { field: "x", op: "is", value: "Yes" } as never, yes: [{ id: "c", kind: "end", outcome: "done", text: "Bye" }], no: [] },
];
const draft = (over: Partial<AgentDraft> = {}): Partial<AgentDraft> => ({
  name: "Desk",
  greeting: "Hello",
  prompt: "Be nice",
  agent: { name: "Sara", voiceId: "fish_sarah", personality: "friendly", speed: 1.05, language: "English" },
  steps,
  knowledgeIds: [],
  dataFields: [],
  askRequired: {},
  checks: [],
  tools: [],
  ...over,
});

describe("agentChanges", () => {
  it("names nothing when nothing changed, whatever the key order", () => {
    const a = draft();
    const b = JSON.parse(JSON.stringify({ ...a, agent: { language: "English", speed: 1.05, personality: "friendly", voiceId: "fish_sarah", name: "Sara" } }));
    expect(agentChanges(a, b)).toEqual([]);
  });

  it("names each card that changed, in the editor's order", () => {
    const after = draft({ prompt: "Be brief", greeting: "Hi there", agent: { ...draft().agent!, voiceId: "el_mark", speed: 1 }, checks: [{ id: "k", text: "Booked" } as never] });
    expect(agentChanges(draft(), after)).toEqual(["Welcome message", "Instructions", "Voice", "Speaking speed", "Success checks"]);
  });

  it("treats a missing list and an empty one as the same", () => {
    expect(agentChanges(draft({ afterCall: undefined, facts: undefined }), draft({ afterCall: [], facts: [] }))).toEqual([]);
  });

  it("ignores what follows the lines on its own (said-as, translations, brief, time zone)", () => {
    expect(agentChanges(draft(), draft({ saidAs: { a: { from: "x", text: "Hi!" } }, brief: "new", timezone: "Asia/Karachi" }))).toEqual([]);
  });

  it("counts workflow steps added, changed and removed, nested ones included", () => {
    const after: Step[] = [
      { id: "a", kind: "say", text: "Hello" },
      { id: "b", kind: "branch", condition: { field: "x", op: "is", value: "Yes" } as never, yes: [{ id: "d", kind: "end", outcome: "done", text: "Bye" }], no: [{ id: "e", kind: "say", text: "Ok" }] },
    ];
    expect(workflowChange(steps, after)).toBe("Workflow: 2 steps added, 1 changed, 1 removed");
    expect(agentChanges(draft(), draft({ steps: after }))).toEqual(["Workflow: 2 steps added, 1 changed, 1 removed"]);
  });

  it("says steps moved when only the order changed", () => {
    expect(workflowChange(steps, [steps[1], steps[0]])).toBe("Workflow: steps moved");
    expect(workflowChange(steps, steps)).toBeNull();
  });
});
