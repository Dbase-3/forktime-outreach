import { describe, expect, it } from "vitest";
import { flowFromTemplate } from "@outreach/core/templates";
import type { Flow } from "@outreach/core/types";
import { alsoSetUp, needsAttention, toolCount } from "../lib/editor-view";

const blank = (): Flow => ({ ...flowFromTemplate(null, new Date("2026-12-16T00:00:00Z"), "Australia/Sydney"), direction: "outbound" });

describe("the simple view's 'Also set up' line", () => {
  it("a blank agent says only which way it calls", () => {
    expect(alsoSetUp(blank(), "Australia/Sydney")).toEqual(["Makes calls"]);
  });

  it("names what the builder filled in, and the time zone only when it isn't the workspace's", () => {
    const flow: Flow = {
      ...blank(),
      direction: "both",
      business: "Fork Time",
      modes: [
        { id: "a", kind: "gatekeeper", name: "Staff", recognise: "", goal: "" },
        { id: "b", kind: "decision_maker", name: "Owner", recognise: "", goal: "" },
      ],
      agent: { ...blank().agent, alsoSpeaks: ["Hindi"] },
      timezone: "America/Toronto",
      transfers: [{ id: "t", name: "Sales", number: "+14375550100", when: "" } as never],
    };
    expect(alsoSetUp(flow, "Australia/Sydney")).toEqual([
      "Makes and answers calls",
      "Speaks for Fork Time",
      "2 people it talks to",
      "Also speaks Hindi",
      "Toronto time",
      "1 data field", // "Talking to", which two people bring: the Data tab counts it too
      "1 tool",
    ]);
    expect(toolCount(flow)).toBe(1);
  });
});

describe("parts of all settings that show in the simple view anyway", () => {
  it("nothing on a blank agent", () => {
    expect(needsAttention(blank(), [])).toEqual({ people: false, languages: false, tools: false });
  });

  it("a person with no name (it can't go live) shows Who it talks to", () => {
    const flow: Flow = { ...blank(), modes: [{ id: "a", kind: "custom", name: "", recognise: "", goal: "" }] };
    expect(needsAttention(flow, []).people).toBe(true);
  });

  it("a tool that isn't connected shows the Tools tab", () => {
    const flow: Flow = { ...blank(), tools: [{ id: "x", name: "Check availability", kind: "integration", integration: "calcom", description: "" } as never] };
    expect(needsAttention(flow, []).tools).toBe(true);
    expect(needsAttention(flow, ["calcom"]).tools).toBe(false);
  });
});
