// Fixed-language agents (owner 2026-12-01): an agent's spoken lines are translated into its
// language (model faked here: the real one is checked with turn-eval), and an agent whose lines
// or voice don't match its language can't go live.

import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import type { Line } from "@outreach/core/translate";
import { Types, type Model } from "mongoose";
import { Translator } from "../src/modules/builder/translator";
import { startApp, withWorkspace } from "./helpers";

let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => {
  process.env.ANTHROPIC_API_KEY_EVAL = "test-key";
  ({ app, stop } = await startApp());
});
afterAll(() => stop());

/** "Hindi" = each line tagged, variables kept (or, for a broken model, dropped). */
const fakeHindi = (keepVariables = true) => async (lines: Line[]) => lines.map((l) => ({ key: l.key, text: `${keepVariables ? l.text : l.text.replace(/\{[^}]+\}/g, "")} [हिंदी]` }));

describe("translating an agent into its language", () => {
  it("translates every spoken line and marks the language; refuses a translation that drops {variables}", async () => {
    const w = await withWorkspace(app, "lang1@example.com", { sample: true });
    const agent = ((await w.agent.get(`${w.ws}/agents`)).body as { id: string; version: number }[])[0];
    const greeting = "Thanks for calling {business}. How can I help?";
    await w.agent.patch(`${w.ws}/agents/${agent.id}`).send({ version: agent.version, draft: { greeting } }).expect(200);
    const translator = app.get(Translator);
    const calls: string[] = [];
    translator.ask = async (lines, from, to) => (calls.push(`${from}->${to}`), fakeHindi()(lines));
    const { draft } = (await w.agent.post(`${w.ws}/agents/${agent.id}/translate`).send({ language: "Hindi" }).expect(200)).body;
    expect(calls).toEqual(["English->Hindi"]);
    expect(draft.textsIn).toBe("Hindi");
    expect(draft.greeting).toBe(`${greeting} [हिंदी]`);
    expect(JSON.stringify(draft.steps)).toMatch(/\[हिंदी\]/);

    translator.ask = async (lines) => fakeHindi(false)(lines);
    expect((await w.agent.post(`${w.ws}/agents/${agent.id}/translate`).send({ language: "Hindi" }).expect(502)).body.error.message).toMatch(/\{variables\}/);
    await w.agent.post(`${w.ws}/agents/${agent.id}/translate`).send({ language: "Klingon" }).expect(422);
  });

  it("an agent set to Hindi with English lines, or a voice that can't speak Hindi, can't go live", async () => {
    const w = await withWorkspace(app, "lang2@example.com", { sample: true });
    const agents: Model<{ draft: Record<string, unknown> }> = app.get(getModelToken("Agent"));
    const list = (await w.agent.get(`${w.ws}/agents`)).body as { id: string; agent: Record<string, unknown> }[];
    const a = list.find((x) => x.agent && (x as unknown as { status: string }).status === "live") ?? list[0];
    await agents.updateOne({ _id: new Types.ObjectId(a.id) }, { $set: { "draft.agent.language": "Hindi", "draft.agent.voiceId": "fish_sarah" } });
    const fresh = (await w.agent.get(`${w.ws}/agents`)).body.find((x: { id: string }) => x.id === a.id);
    const issues = (await w.agent.post(`${w.ws}/agents/${a.id}/publish`).send({ version: fresh.version }).expect(422)).body.error.details.issues.join(" ");
    expect(issues).toMatch(/written in English, but it speaks Hindi/);
    expect(issues).toMatch(/Sarah doesn't speak Hindi/);
  });
});
