import { describe, expect, it } from "vitest";
import { flowFromTemplate } from "@outreach/core/templates";
import type { Flow } from "@outreach/core/types";
import { DATA_GROUPS, SETUP_GROUPS, TOOL_GROUPS, aboutLine, dataGroups, liveState, numberChip, setupGroups, startOpen, toolCount, toolGroups } from "../lib/editor-view";

const ZONE = "Australia/Sydney";
const blank = (): Flow => ({ ...flowFromTemplate(null, new Date("2026-12-16T00:00:00Z"), ZONE), direction: "outbound", greeting: "Hi, this is {agent}.", prompt: "" });
const ctx = { numbers: [{ id: "n1", display: "(02) 5550 1234" }], workspaceZone: ZONE };

describe("the Setup tab's cards", () => {
  it("a closed card says what's set in one line", () => {
    const flow: Flow = {
      ...blank(),
      direction: "both",
      business: "Fork Time",
      prompt: "You are friendly and brief.",
      numberId: "n1",
      timezone: "America/Toronto",
      modes: [
        { id: "a", kind: "gatekeeper", name: "Staff", recognise: "", goal: "" },
        { id: "b", kind: "decision_maker", name: "Owner", recognise: "", goal: "" },
      ],
      facts: [{ key: "abn", label: "ABN", value: "12 345" }],
    };
    const g = setupGroups(flow, ctx);
    expect(g.instructions.summary).toBe("5 words");
    expect(g.facts).toEqual({ summary: "1 fact", problem: undefined });
    expect(g.people.summary).toBe("Staff, then Owner");
    expect(numberChip(flow, ctx.numbers)).toEqual({ text: "(02) 5550 1234", missing: false });
    expect(aboutLine(flow)).toBe("Makes and answers calls · speaks for Fork Time"); // agents have no time zone of their own (2026-12-18)
    expect(g.voice.summary).toContain(flow.agent.name);
    expect(g.welcome.summary).toBe("“Hi, this is {agent}.”");
  });

  it("a blank agent: nothing written yet, nothing to fix in Setup; the number (Overview, header) says it's missing", () => {
    const g = setupGroups(blank(), ctx);
    expect(g.instructions.summary).toBe("Not written yet");
    expect(g.facts.summary).toBe("None yet");
    expect(aboutLine(blank())).toBe("Makes calls"); // the workspace's own zone isn't named
    expect(SETUP_GROUPS.filter((k) => setupGroups(blank(), ctx)[k].problem)).toEqual([]);
    expect(numberChip(blank(), ctx.numbers)).toEqual({ text: "No number", missing: true });
  });

  it("says which version calls use", () => {
    expect(liveState({ status: "draft" })).toBe("Not live yet. Test calls use what you see here.");
    expect(liveState({ status: "draft", publishedVersion: 2 })).toMatch(/^Not taking calls\. It was live as version 2/);
    expect(liveState({ status: "live", publishedVersion: 3 })).toBe("Calls use version 3, the same as you see here.");
    expect(liveState({ status: "live", publishedVersion: 3, unpublishedChanges: true })).toBe("Calls use version 3. Your edits since then wait for Publish changes.");
  });

  it("flags a missing welcome, and a fact the agent says with no value", () => {
    const flow: Flow = { ...blank(), greeting: " ", prompt: "Our ABN is {abn}.", facts: [{ key: "abn", label: "ABN", value: "" }] };
    const g = setupGroups(flow, ctx);
    expect(g.welcome.problem).toBe("Needs a welcome message");
    expect(g.voice.problem).toBeUndefined();
    expect(g.facts.problem).toBe("1 fact needs a value");
  });

  it("a person with no name (it can't go live) flags Who it talks to", () => {
    const flow: Flow = { ...blank(), modes: [{ id: "a", kind: "custom", name: "", recognise: "", goal: "" }] };
    expect(setupGroups(flow, ctx).people.problem).toBeTruthy();
  });
});

describe("which cards start open", () => {
  it("only those with something to fix: all closed otherwise, so every title fits on one screen", () => {
    expect(startOpen(SETUP_GROUPS, setupGroups(blank(), ctx))).toEqual([]);
    expect(startOpen(SETUP_GROUPS, setupGroups({ ...blank(), greeting: "" }, ctx))).toEqual(["welcome"]);
  });
});

describe("the Data and Tools tabs' cards", () => {
  it("count what's there", () => {
    const flow: Flow = { ...blank(), dataFields: [{ key: "callback_time", label: "Callback time", type: "text", description: "", required: false }] };
    const d = dataGroups(flow, []);
    expect(d.listened.summary).toBe("1 field");
    expect(d.checks.summary).toBe(flow.checks.length ? `${flow.checks.length} check${flow.checks.length === 1 ? "" : "s"}` : "None yet");
    expect(startOpen(DATA_GROUPS, d)).toEqual([]);
  });

  it("the call link card says where the link stands", () => {
    expect(toolGroups(blank(), "none").link.summary).toBe("Not made yet");
    expect(toolGroups(blank(), "running").link.summary).toBe("On");
    expect(toolGroups(blank(), "paused").link.summary).toBe("Paused");
    expect(toolGroups(blank(), "draft").link.summary).toBe("Off");
    expect(toolGroups(blank()).link.summary).toBe(""); // still loading: no line rather than a guess
    expect(toolGroups({ ...blank(), direction: "inbound" }, "none").link.summary).toBe("Only for agents that make calls");
    expect(startOpen(TOOL_GROUPS, toolGroups(blank(), "none"))).toEqual([]);
  });

  it("counts tools", () => {
    const flow: Flow = { ...blank(), tools: [{ id: "x", name: "Check availability", kind: "integration", integration: "calcom", description: "" } as never] };
    expect(toolGroups(flow).own.summary).toBe("1 tool");
    expect(toolCount(flow)).toBe(1);
  });

  it("an after-call save to a CRM that isn't connected flags After the call", () => {
    const flow: Flow = { ...blank(), afterCall: [{ id: "a", kind: "save_contact", integration: "gohighlevel", fields: [], detail: "" } as never] };
    expect(dataGroups(flow, []).after.problem).toBe("GoHighLevel isn't connected");
    expect(dataGroups(flow, ["gohighlevel"]).after.problem).toBeUndefined();
  });
});
