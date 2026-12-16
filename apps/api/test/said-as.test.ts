// "Said as" (owner 2026-12-16): each Say / Ask line gets a spoken version once, checked by the builder model (faked
// here; the real one was checked on 14 agents' lines). The owner's text stays; publishing checks what changed;
// a rewrite that loses a number or a {variable} is refused; calls and practice say the spoken version.

import type { INestApplication } from "@nestjs/common";
import { lineFingerprint, saidAsLines, withSaidAs } from "@outreach/core/said-as";
import { getModelToken } from "@nestjs/mongoose";
import { SaidAsService, SaidAsSweep } from "../src/modules/builder/said-as";
import { startApp, withWorkspace } from "./helpers";

async function numberFor(agent: Awaited<ReturnType<typeof withWorkspace>>["agent"], ws: string) {
  const offers = (await agent.post(`${ws}/numbers/search`).send({ country: "AU", kind: "local", area: "2" }).expect(201)).body;
  return (await agent.post(`${ws}/numbers`).send({ country: "AU", kind: "local", area: "2", e164: offers[0].e164 }).expect(201)).body;
}

let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => {
  process.env.ANTHROPIC_API_KEY_EVAL = "test-key";
  ({ app, stop } = await startApp());
});
afterAll(() => stop());

type Out = { id: string; version: number; steps: { id: string; kind: string; text?: string; question?: string }[]; saidAs?: Record<string, { from: string; text: string }> };

describe("said as", () => {
  it("checks changed lines on request and at publish, keeps the owner's text, refuses unsafe rewrites", async () => {
    const { agent, ws } = await withWorkspace(app, "saidas1@example.com");
    const a: Out = (await agent.post(`${ws}/agents`).send({ templateId: "appointment_booking", name: "Desk" }).expect(201)).body;
    const service = app.get(SaidAsService);
    const asked: string[][] = [];
    const lines = saidAsLines(a as never);
    const [first, second] = lines;
    // The model rewrites the first line, and "rewrites" the second dropping its words for a number it made up.
    service.ask = async (_system, user) => {
      const sent: { key: string; text: string }[] = JSON.parse(user.slice(user.lastIndexOf("Check these lines:\n") + 19));
      asked.push(sent.map((l) => l.key));
      return sent.map((l) => ({ key: l.key, text: l.key === first.key ? `So, put simply: ${l.text}` : l.key === second.key ? "Call 555 now." : l.text }));
    };

    const { saidAs } = (await agent.post(`${ws}/agents/${a.id}/said-as`).expect(200)).body;
    expect(asked[0].sort()).toEqual(lines.map((l) => l.key).sort());
    expect(saidAs[first.key]).toEqual({ from: lineFingerprint(first.text), text: `So, put simply: ${first.text}` });
    expect(saidAs[second.key].text).toBe(second.text); // a number nobody wrote: refused, said as written

    // The editor saves it with the draft; nothing is checked again until a line changes.
    const saved: Out = (await agent.patch(`${ws}/agents/${a.id}`).send({ version: a.version, draft: { saidAs } }).expect(200)).body;
    await agent.post(`${ws}/agents/${a.id}/said-as`).expect(200);
    expect(asked).toHaveLength(1);

    // Publish checks only the line that changed since, and the published version carries the spoken lines.
    const step = saved.steps.find((s) => s.id === first.key)!;
    const changed = saved.steps.map((s) => (s.id === first.key ? { ...s, ...(s.kind === "ask" ? { question: "Free audit for your shop." } : { text: "Free audit for your shop." }) } : s));
    const edited: Out = (await agent.patch(`${ws}/agents/${a.id}`).send({ version: saved.version, draft: { steps: changed } }).expect(200)).body;
    expect(step).toBeTruthy();
    const n = await numberFor(agent, ws);
    const withNumber: Out = (await agent.put(`${ws}/agents/${a.id}/number`).send({ version: edited.version, numberId: n.id }).expect(200)).body;
    const live: Out & { unpublishedChanges?: boolean } = (await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: withNumber.version }).expect(201)).body;
    expect(asked[1]).toEqual([first.key]);
    expect(live.saidAs?.[first.key]).toEqual({ from: lineFingerprint("Free audit for your shop."), text: "So, put simply: Free audit for your shop." });
    expect(live.unpublishedChanges).toBeFalsy();
    const said = withSaidAs(live as never) as Out;
    expect(JSON.stringify(said.steps)).toContain("So, put simply: Free audit for your shop.");
  });

  it("a check that fails never stops going live: the lines are said as written", async () => {
    const { agent, ws } = await withWorkspace(app, "saidas2@example.com");
    const a: Out = (await agent.post(`${ws}/agents`).send({ templateId: "appointment_booking", name: "Desk" }).expect(201)).body;
    app.get(SaidAsService).ask = async () => {
      throw new Error("model down");
    };
    const n = await numberFor(agent, ws);
    const withNumber: Out = (await agent.put(`${ws}/agents/${a.id}/number`).send({ version: a.version, numberId: n.id }).expect(200)).body;
    const live: Out = (await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: withNumber.version }).expect(201)).body;
    expect(live.saidAs).toEqual({});
    expect((await agent.post(`${ws}/agents/${a.id}/said-as`).expect(502)).body.error.code).toBe("ai_failed");
  });

  // 2026-12-16: an agent nobody opened in the editor had no spoken versions for a day ("Free gift cards for your
  // restaurant, plus…" read as typed), and 15 of 20 agents had none. The server's sweep checks drafts and live versions.
  it("the sweep gives every draft and live version its spoken lines, without the editor, and never retries the same lines", async () => {
    const { agent, ws } = await withWorkspace(app, "saidas3@example.com");
    const a: Out = (await agent.post(`${ws}/agents`).send({ templateId: "appointment_booking", name: "Desk" }).expect(201)).body;
    const service = app.get(SaidAsService);
    let calls = 0;
    service.ask = async () => {
      calls++;
      throw new Error("model down");
    };
    const n = await numberFor(agent, ws);
    const withNumber: Out = (await agent.put(`${ws}/agents/${a.id}/number`).send({ version: a.version, numberId: n.id }).expect(200)).body;
    await agent.post(`${ws}/agents/${a.id}/publish`).send({ version: withNumber.version }).expect(201);
    const sweep = app.get(SaidAsSweep);
    calls = 0;
    await sweep.sweep();
    const failedOnce = calls;
    await sweep.sweep();
    expect(calls).toBe(failedOnce); // the same lines aren't asked about again

    // A restart (a new sweep) with the model back: the live version and the draft both get their spoken lines.
    const fresh = new SaidAsSweep(service, { isWorker: true } as never, app.get(getModelToken("Agent")), app.get(getModelToken("AgentVersion")), { CAMPAIGNS: "off", NODE_ENV: "test" } as never);
    service.ask = async (_system, user) => JSON.parse(user.slice(user.lastIndexOf("Check these lines:\n") + 19)).map((l: { key: string; text: string }) => ({ key: l.key, text: `Said: ${l.text}` }));
    expect(await fresh.sweep()).toBeGreaterThanOrEqual(2);
    const row = await app.get(getModelToken("Agent")).findById(a.id).lean();
    const version = await app.get(getModelToken("AgentVersion")).findById(row.publishedVersionId).lean();
    const lines = saidAsLines(row.draft);
    expect(Object.keys(row.draft.saidAs ?? {})).toHaveLength(lines.length);
    expect(version.config.saidAs[lines[0].key]).toEqual({ from: lineFingerprint(lines[0].text), text: `Said: ${lines[0].text}` });
    expect(await fresh.sweep()).toBe(0); // nothing left out of date
  });
});
