import { describe, expect, it } from "vitest";
import { CALLS_IN_BUILD, HONEST_LINES } from "../src/agent-data";
import { DRAFT_SYSTEM } from "../src/agent-draft";
import { BUILDER_SYSTEM } from "../src/agent-builder";
import { CANT_DO_YET, DOCUMENT_BUILD_RULES, cantDoLine } from "../src/agent-document";
import { LINES_CHECK_SYSTEM } from "../src/call-lines";
import { PLAYBOOKS } from "../src/agent-setup";

// The builder stops writing lines against the base (owner 2026-12-25): one rule text, told to every builder.
describe("every builder is told the same thing about promises, the AI note and calls in", () => {
  it("creation (DRAFT_SYSTEM + the build rules) and Change with AI", () => {
    for (const text of [DRAFT_SYSTEM, BUILDER_SYSTEM]) {
      expect(text).toContain(HONEST_LINES);
      expect(text).toContain(CALLS_IN_BUILD);
    }
    expect(DOCUMENT_BUILD_RULES).toContain(HONEST_LINES);
  });
  it("the line checker no longer asks for an AI sentence (dropped 2026-12-18, left in the checker until now)", () => {
    expect(LINES_CHECK_SYSTEM).not.toMatch(/doesn't end with a short sentence saying it's an AI/);
    expect(LINES_CHECK_SYSTEM).toMatch(/No line says it is an AI, unless/);
  });
  it("the call guide of an agent that answers offers a message, not a call back at a set time", () => {
    expect(cantDoLine(undefined, true)).toMatch(/take a message, which the team gets/);
    expect(cantDoLine(undefined, true)).not.toMatch(/never that the team will get in touch/); // the message is emailed to the business
    expect(cantDoLine(undefined, true)).not.toMatch(/a call back at a time that suits/);
    expect(cantDoLine()).toBe(CANT_DO_YET);
  });
  it("no example text on calls in asks for a call back nothing makes", () => {
    for (const p of Object.values(PLAYBOOKS)) expect(p.example.inbound).not.toMatch(/call (them )?back/);
  });
});
