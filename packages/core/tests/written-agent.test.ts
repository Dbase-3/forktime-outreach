import { describe, expect, it } from "vitest";
import { CALLS_IN_BUILD, HONEST_LINES, NO_EMAIL_ASKS } from "../src/agent-data";
import { EditError } from "../src/agent-edits";
import { AgentDraftSchema } from "../src/schemas";
import { WrittenAgent, writingGuide, writtenAgent } from "../src/written-agent";

const NOW = { now: new Date("2026-12-29T00:00:00Z"), timezone: "Australia/Sydney" };
const base = { name: "Desk", summary: "Answers calls.", direction: "inbound" as const, greeting: "Hi", prompt: "You are {agent}.", steps: [{ kind: "end" as const, outcome: "done", text: "Bye" }] };
const make = (more: object = {}) => writtenAgent(WrittenAgent.parse({ ...base, ...more }), NOW);

describe("an agent written by the person's own assistant", () => {
  it("the guide carries the rules every builder is told, and the workspace's own things", () => {
    const g = writingGuide({ business: "Harbour Dental", timezone: "Asia/Karachi", fields: [{ key: "city", label: "City", type: "text" }], connected: ["calcom"] });
    for (const rule of [HONEST_LINES, CALLS_IN_BUILD, NO_EMAIL_ASKS]) expect(g).toContain(rule);
    expect(g).toMatch(/Harbour Dental[\s\S]*city \(City, text\)[\s\S]*calcom \([^)]*connected/);
    expect(g).toMatch(/every agent here: Asia\/Karachi/);
    // Only calendars this server can connect are named: Outlook needs its own sign-in app.
    expect(g).not.toMatch(/outlook|google_calendar/i);
    expect(writingGuide({ business: "", timezone: "UTC", fields: [], connected: [], signIn: ["google_calendar"] })).toMatch(/google_calendar \([^)]*not connected/);
    expect(g).not.toMatch(/ElevenLabs|Fish Audio|Soniox|Anthropic/);
  });
  it("is an agent Minti accepts, with only the essentials given", () => {
    const { draft, guide, contactFields } = make();
    expect(AgentDraftSchema.safeParse(draft).success).toBe(true);
    expect([guide, contactFields]).toEqual(["", []]);
  });
  it("nests decisions four deep, and refuses what isn't part of a step", () => {
    let steps: object[] = base.steps;
    for (let i = 0; i < 4; i++) steps = [{ kind: "branch", condition: { field: "x", op: "is_yes" }, yes: steps, no: [] }];
    expect(WrittenAgent.safeParse({ ...base, steps }).success).toBe(true);
    expect(WrittenAgent.safeParse({ ...base, steps: [{ kind: "say", text: "Hi", wait: 3 }] }).success).toBe(false);
  });
  it("gives the voice the language it speaks, and leaves out data an Ask already saves", () => {
    const { draft } = make({ language: "Hindi", steps: [{ kind: "ask", question: "?", field: "City", answerType: "text" }, ...base.steps], dataFields: [{ label: "City", type: "text", description: "", required: false }, { label: "Mood", type: "choice", description: "", required: false, choices: ["good", "bad"] }] });
    expect(draft.agent).toMatchObject({ language: "Hindi" });
    expect(draft.agent.voiceId).not.toBe("fish_sarah");
    expect(draft.textsIn).toBe("Hindi");
    expect(draft.dataFields).toEqual([expect.objectContaining({ key: "mood", choices: ["good", "bad"] })]);
  });
  it("ids of its own for people and messages, and never a fact over {business}", () => {
    const { draft } = make({ people: [{ kind: "gatekeeper", name: "Staff" }, { kind: "decision_maker", name: "Owner" }], sends: [{ name: "Confirmation", channel: "text", body: "See you", afterBooking: true }] });
    expect(draft.modes!.map((m) => m.name)).toEqual(["Staff", "Owner"]);
    expect(draft.messages![0]).toMatchObject({ id: expect.any(String), afterBooking: true });
    expect(() => make({ facts: [{ key: "business", value: "Other" }] })).toThrow(EditError);
  });
});
