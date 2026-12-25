// The opening and closings an owner picks before a build (owner 2026-12-05): suggestions written, checked and fixed
// once; a line heard in a voice. A fake AI client and a fake voice service: no real spend.

import type { INestApplication } from "@nestjs/common";
import { BuilderService } from "../src/modules/builder/builder.service";
import { chosenLinesOf } from "../src/modules/builder/document.controller";
import { startApp, withWorkspace } from "./helpers";

const opt = (text: string, style: string) => ({ style, text, why: `${style} works.` });
let app: INestApplication;
let stop: () => Promise<void>;
const seen: { model: string; user: string; system: string; thinking?: unknown }[] = [];
let verdict: { id: string; broken: string; pass: boolean }[] = [];

beforeAll(async () => {
  process.env.ANTHROPIC_API_KEY_EVAL = "sk-test-not-real";
  process.env.FISH_API_KEY = "fish-test-not-real";
  ({ app, stop } = await startApp());
  const fake = {
    beta: {
      messages: {
        parse: async (p: { model: string; system: { text: string }[]; messages: { content: string }[]; thinking?: unknown }) => {
          const user = p.messages[0].content;
          const system = p.system.map((b) => b.text).join("\n");
          seen.push({ model: p.model, user, system, thinking: p.thinking });
          if (/You check lines/.test(system)) return { stop_reason: "end_turn", parsed_output: { lines: verdict } };
          if (/Rewrite this opening to be noticeably shorter/.test(user)) return { stop_reason: "end_turn", parsed_output: { text: "Hi {first_name|there}, {agent} from {business}. Got a sec?" } };
          if (/You suggest hooks/.test(system)) return { stop_reason: "end_turn", parsed_output: { hooks: [{ label: "Free month", text: "Your first month is on us." }, { label: "", text: " " }] } };
          if (/broke a rule/.test(user)) return { stop_reason: "end_turn", parsed_output: { lines: [{ id: "n1", text: "No worries at all, thanks for your time." }] } };
          if (/Write only the three openings/.test(user))
            return { stop_reason: "end_turn", parsed_output: { direction: "outbound", language: "English", openings: [opt("Hi {first_name|there}, it's {agent} from {business}. Got thirty seconds?", "Warm"), opt("B", "Direct"), opt("C", "Curious")], recommended: 2 } };
          return { stop_reason: "end_turn", parsed_output: { success: [opt("S0", "Warm"), opt("S1", "Clear"), opt("S2", "Brief")], notNow: [opt("N0", "Gracious"), opt("We'll email you the details.", "Brief"), opt("N2", "Easy")], recommended: { success: 1, notNow: 0 } } };
        },
      },
    },
  };
  (app.get(BuilderService) as unknown as { client: () => unknown }).client = () => fake;
});
afterAll(async () => {
  await stop();
  delete process.env.ANTHROPIC_API_KEY_EVAL;
  delete process.env.FISH_API_KEY;
});

describe("which of the builder's questions the script already answers (2026-12-25)", () => {
  afterEach(() => {
    delete process.env.TYPESAFE_API_KEY;
    jest.restoreAllMocks();
  });
  it("reads the script and the documents every agent uses; without an answer it asks them all", async () => {
    const { agent, ws } = await withWorkspace(app, "known@example.com");
    const ask = "areas_covered,public_holidays,not_a_question";
    expect((await agent.post(`${ws}/agent-lines/known`).send({ text: "We cover Mesa.", ask }).expect(200)).body).toEqual({ known: [] }); // no Jev key
    process.env.TYPESAFE_API_KEY = "ts-test-not-real";
    await agent.post(`${ws}/knowledge`).send({ kind: "text", name: "Website", content: "Closed on public holidays.", availableToAll: true });
    const sent: { state: { text: string }; questions: Record<string, unknown> }[] = [];
    jest.spyOn(global, "fetch").mockImplementation(async (_u, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ answers: { areas_covered: { choice: "says", probabilities: { says: 0.9 } }, public_holidays: { choice: "says", probabilities: { says: 0.5 } } } }), { status: 200 });
    });
    expect((await agent.post(`${ws}/agent-lines/known`).send({ text: "We cover Mesa.", ask }).expect(200)).body).toEqual({ known: ["areas_covered"] });
    expect(sent[0].state.text).toMatch(/We cover Mesa\.[\s\S]*Closed on public holidays\./);
    expect(Object.keys(sent[0].questions)).toEqual(["areas_covered", "public_holidays"]);
    // An uploaded script is read the same way.
    expect((await agent.post(`${ws}/agent-lines/known`).field("ask", ask).attach("file", Buffer.from("We cover Tempe."), "script.txt").expect(200)).body).toEqual({ known: ["areas_covered"] });
    expect(sent[1].state.text).toMatch(/We cover Tempe\./);
  });
});

describe("suggested lines before a build (owner 2026-12-05)", () => {
  it("writes openings and closings at once, checks every line, and rewrites only the ones that break a rule", async () => {
    const { agent, ws } = await withWorkspace(app, "lines@example.com", { name: "Walletly" });
    verdict = [
      { id: "o0", broken: "", pass: true },
      { id: "n1", broken: "Promises an email the description doesn't mention", pass: false },
      { id: "s2", broken: "", pass: false }, // failed with no rule named: not rewritten
    ];
    seen.length = 0;
    const res = await agent.post(`${ws}/agent-lines`).send({ brief: "Call our customers to thank them and book a setup call." }).expect(200);
    expect(res.body).toMatchObject({ direction: "outbound", language: "English", recommended: { opening: 2, success: 1, notNow: 0 } });
    expect(res.body.openings.map((o: { style: string }) => o.style)).toEqual(["Warm", "Direct", "Curious"]);
    expect(res.body.notNow[1].text).toBe("No worries at all, thanks for your time.");
    expect(res.body.success[2].text).toBe("S2");
    expect(res.body.rewritten).toEqual(["n1: Promises an email the description doesn't mention"]);
    // Two writes at once (openings, closings), then the check with no thinking, then one rewrite.
    expect(seen.map((s) => s.model)).toEqual(["claude-sonnet-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-sonnet-5-5"]);
    expect(seen[2].thinking).toEqual({ type: "disabled" });
    expect(seen[0].user).toMatch(/Business: Walletly/);
  });

  // The builder's Hook & welcome step (owner 2026-12-12): the welcome is written there, the endings after Review.
  it("writes only the openings (carrying the hook), or only the closings without another AI use", async () => {
    const { agent, ws } = await withWorkspace(app, "lines-half@example.com");
    verdict = [];
    seen.length = 0;
    const brief = "Sell our booking system to restaurants.\n\nThe hook (the owner's offer: say it early): Free gift cards.";
    const o = await agent.post(`${ws}/agent-lines`).send({ brief, only: "openings" }).expect(200);
    expect(o.body.openings).toHaveLength(3);
    expect(o.body.success).toEqual([]);
    expect(seen.filter((x) => /Write only/.test(x.user))).toHaveLength(1);
    expect(seen[0].user).toMatch(/every opening carries the hook/);
    seen.length = 0;
    const c = await agent.post(`${ws}/agent-lines`).send({ brief: "Call our customers to thank them.", only: "closings" }).expect(200);
    expect(c.body.openings).toEqual([]);
    expect(c.body.success).toHaveLength(3);
    expect(seen.filter((x) => /Write only the three openings/.test(x.user))).toHaveLength(0);
    expect((await agent.post(`${ws}/agent-lines`).send({ brief, only: "sideways" })).status).toBe(422);
  });

  it("suggests more hooks from what's set up, and refuses a goal it doesn't know", async () => {
    const { agent, ws } = await withWorkspace(app, "lines-hooks@example.com", { name: "Tovo" });
    seen.length = 0;
    const res = await agent.post(`${ws}/agent-lines/hooks`).send({ who: "restaurants", direction: "outbound", goal: "sell", brief: "Sell our booking system.", people: ["Owner"], have: ["Free gift cards"], round: 1 }).expect(200);
    expect(res.body).toEqual({ hooks: [{ id: "ai1_0", label: "Free month", text: "Your first month is on us." }] });
    expect(seen[0].user).toMatch(/Business: Tovo/);
    expect(seen[0].user).toMatch(/- Free gift cards/);
    expect((await agent.post(`${ws}/agent-lines/hooks`).send({ who: "restaurants", direction: "outbound", goal: "world_peace" })).status).toBe(422);
  });

  it("a long document is cut for the suggestions; nothing to go on is refused", async () => {
    const { agent, ws } = await withWorkspace(app, "lines-doc@example.com");
    verdict = [];
    seen.length = 0;
    await agent.post(`${ws}/agent-lines`).send({ text: `Call script. ${"Say hello to them. ".repeat(3000)}` }).expect(200);
    expect(seen[0].user.length).toBeLessThan(21_000);
    expect((await agent.post(`${ws}/agent-lines`).send({ brief: "hi" })).status).toBe(422);
  });

  it("hears a line in a voice, filled in, and the same line again costs nothing", async () => {
    const { agent, ws } = await withWorkspace(app, "lines-say@example.com");
    const calls: { url: string; body: { text: string; reference_id?: string } }[] = [];
    const real = global.fetch;
    global.fetch = (async (url: string, init: { body: string }) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(Buffer.from("ID3fake"), { status: 200 });
    }) as never;
    try {
      const line = { voiceId: "fish_sarah", text: "[warm] Hi {first_name|there}, it's {agent} from {business}.", agent: "Hannah", business: "Walletly" };
      const res = await agent.post(`${ws}/agent-lines/say`).send(line).expect(200);
      expect(res.headers["content-type"]).toMatch(/audio\/mpeg/);
      expect(calls).toHaveLength(1);
      // Fish keeps its cue; the placeholders are filled with sample values.
      expect(calls[0].url).toBe("https://api.fish.audio/v1/tts");
      expect(calls[0].body.text).toBe("[warm] Hi Sarah, it's Hannah from Walletly.");
      await agent.post(`${ws}/agent-lines/say`).send(line).expect(200);
      expect(calls).toHaveLength(1);
      // An ElevenLabs voice without its key on this server: a clear message, not a crash.
      const el = await agent.post(`${ws}/agent-lines/say`).send({ ...line, voiceId: "el_eryn" });
      expect([el.status, el.body.error.code]).toEqual([503, "voice_off"]);
    } finally {
      global.fetch = real;
    }
  });
});

describe("changing one picked line", () => {
  it("Shorter / Warmer / More direct rewrite just that line", async () => {
    const { agent, ws } = await withWorkspace(app, "lines-tweak@example.com");
    const res = await agent.post(`${ws}/agent-lines/tweak`).send({ brief: "Call our customers.", kind: "openings", text: "Hi {first_name|there}, it's {agent} from {business}. Have you got thirty seconds?", how: "shorter" }).expect(200);
    expect(res.body).toEqual({ text: "Hi {first_name|there}, {agent} from {business}. Got a sec?" });
    expect((await agent.post(`${ws}/agent-lines/tweak`).send({ brief: "x", kind: "openings", text: "Hi there", how: "louder" })).status).toBe(422);
  });
});

describe("the lines sent with a document", () => {
  it("are read from JSON or a form's JSON string; anything else means none", () => {
    const lines = { greeting: "Hi there", success: "Thanks", notNow: "" };
    expect(chosenLinesOf({ lines })).toEqual(lines);
    expect(chosenLinesOf({ lines: JSON.stringify(lines) })).toEqual(lines);
    expect(chosenLinesOf({ lines: "{oops" })).toBeNull();
    expect(chosenLinesOf({ lines: { greeting: "" } })).toBeNull();
    expect(chosenLinesOf({})).toBeNull();
  });
});
