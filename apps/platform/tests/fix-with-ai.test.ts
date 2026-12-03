// "Fix sent" on the report's practice calls (owner 2026-12-03: "I send that to the AI… still in the report those
// buttons exist, their state is not changed").
import { beforeEach, describe, expect, it } from "vitest";
import { carriesFix, fixSentFor, fixWasSent, offerFix, resetFixSent } from "../lib/fix-with-ai";

const TEXT = 'In a practice call ("Happy with bank, then softens") this went wrong: after booking, the agent never asked the statement question. Fix it.';

describe("which practice calls a fix has been sent for", () => {
  beforeEach(() => resetFixSent());

  it("a call is marked only when a message carrying its fix has changed the agent", () => {
    offerFix("build1", ["p2"], TEXT);
    expect(fixSentFor("build1")).toEqual([]); // in the box, not sent yet
    fixWasSent("Make the voice friendlier."); // something else was sent first
    expect(fixSentFor("build1")).toEqual([]);
    fixWasSent(`${TEXT} Also keep it short.`); // the offered text, with a line added
    expect(fixSentFor("build1")).toEqual(["p2"]);
    fixWasSent(TEXT); // nothing is waiting any more
    expect(fixSentFor("build1")).toEqual(["p2"]);
  });

  it("adds to the calls already sent for that build, and keeps builds apart", () => {
    offerFix("build1", ["p2"], TEXT);
    fixWasSent(TEXT);
    offerFix("build1", ["p4", "p2", "p7"], `Fix these. ${TEXT}`);
    fixWasSent(`Fix these. ${TEXT}`);
    expect(fixSentFor("build1")).toEqual(["p2", "p4", "p7"]);
    expect(fixSentFor("build2")).toEqual([]);
    expect(fixSentFor(undefined)).toEqual([]);
  });

  it("knows a sent message from an unrelated one", () => {
    expect(carriesFix(`${TEXT} thanks`, TEXT)).toBe(true);
    expect(carriesFix("Change the greeting.", TEXT)).toBe(false);
    expect(carriesFix("anything", "")).toBe(false);
  });
});
