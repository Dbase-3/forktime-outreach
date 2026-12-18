// Practice calls (modules/builder/practice.ts) with a scripted stand-in for the model: no network.

import type Anthropic from "@anthropic-ai/sdk";
import type { AgentDraft } from "@outreach/core/schemas";
import { judgeCall, makeScenarios, practise, runPracticeCall, toMessages, type PracticeScenario } from "../src/modules/builder/practice";

const MODELS = { agent: "agent-model", caller: "caller-model", judge: "judge-model" };

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };
type Req = { model: string; temperature?: number; opts?: { headers?: Record<string, string> }; system?: unknown; messages: Anthropic.MessageParam[]; tools?: { name: string }[]; tool_choice?: unknown };
let ids = 0;
const say = (text: string): Block => ({ type: "text", text });
const tool = (name: string, input: Record<string, unknown>): Block => ({ type: "tool_use", id: `tu_${++ids}`, name, input });

/** A stand-in client: the agent and the caller answer from scripts (in order); parse() returns what `parsed` gives. */
function fake(o: { agent?: (Block[] | ((r: Req) => Block[]))[]; caller?: (string | ((r: Req) => string))[]; parsed?: (r: Req) => unknown }) {
  const agent = [...(o.agent ?? [])];
  const caller = [...(o.caller ?? [])];
  const seen: { agent: Req[]; caller: Req[]; parse: Req[] } = { agent: [], caller: [], parse: [] };
  const msg = (content: Block[]) => ({ content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", usage: { input_tokens: 0, output_tokens: 0 } });
  const client = {
    messages: {
      create: async (req: Req, opts?: Req["opts"]) => {
        const r = { ...req, opts };
        if (r.model === MODELS.caller) {
          seen.caller.push(r);
          const next = caller.shift();
          if (next === undefined) throw new Error("the caller script ran out");
          return msg([say(typeof next === "function" ? next(r) : next)]);
        }
        seen.agent.push(r);
        const next = agent.shift();
        if (next === undefined) throw new Error("the agent script ran out");
        return msg(typeof next === "function" ? next(r) : next);
      },
    },
    beta: {
      messages: {
        parse: async (r: Req) => {
          seen.parse.push(r);
          return { parsed_output: o.parsed?.(r) ?? null, stop_reason: "end_turn", content: [] };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, seen };
}

function draft(over: Partial<AgentDraft> = {}): AgentDraft {
  return {
    name: "Solar setter",
    description: "Books solar consultations with homeowners.",
    direction: "outbound",
    agent: { name: "Riley", voiceId: "el_rachel", personality: "friendly", speed: 1, language: "English" },
    greeting: "Hi {first_name|there}, this is {agent}, an AI assistant with {business}. Got a minute?",
    prompt: "You are {agent} from {business}. Be brief.",
    timezone: "America/Phoenix",
    tools: [],
    steps: [
      { id: "a1", kind: "ask", question: "Are you the homeowner?", field: "homeowner", answerType: "yesno" },
      {
        id: "b1",
        kind: "branch",
        condition: { field: "homeowner", op: "is_yes" },
        yes: [{ id: "a2", kind: "ask", question: "Roughly what's your monthly power bill?", field: "bill", answerType: "number" }],
        no: [{ id: "e1", kind: "end", outcome: "not_owner", text: "Thanks anyway, have a good one!" }],
      },
      { id: "s1", kind: "say", text: "Thanks, that's all I need." },
      { id: "e2", kind: "end", outcome: "qualified", text: "An advisor will call you soon. Bye!" },
    ],
    knowledgeIds: [],
    dataFields: [],
    askRequired: {},
    checks: [{ id: "c1", label: "Asked about the bill", description: "Asked the homeowner about the bill." }],
    ...over,
  } as AgentDraft;
}

const scenario: PracticeScenario = { id: "p1", title: "Cooperative homeowner", caller: "You are Sam, a homeowner.", expect: "Qualifies them.", values: { first_name: "Sam", name: "Sam Lee" } };
const NOW = new Date("2026-12-03T17:00:00Z");
const base = { business: "BrightRoof Solar", values: {}, knowledge: "", scenario, now: NOW };
const toolResults = (r: Req) =>
  r.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b): b is Anthropic.ToolResultBlockParam => b.type === "tool_result");
const systemText = (r: Req) => (r.system as { text: string }[])[0].text;

describe("practice calls: the front desk and Jev (owner 2026-12-17)", () => {
  const modes = [
    { id: "m1", kind: "gatekeeper" as const, name: "Staff", recognise: "Whoever picks up.", goal: "Ask for the owner." },
    { id: "m2", kind: "decision_maker" as const, name: "Owner", recognise: "They say they're the owner.", goal: "The offer." },
  ];
  const deskDraft = () =>
    draft({
      prompt: "SECRET-OFFER: 90 days free.",
      greeting: "Hi, it's {agent} from {business}. Are you after more customers?",
      modes,
      steps: [
        {
          id: "b1",
          kind: "branch",
          condition: { field: "talking_to", op: "any_of", value: "Owner" },
          yes: [{ id: "q1", kind: "ask", question: "Have you got thirty seconds?", field: "thirty", answerType: "yesno" }],
          no: [{ id: "q0", kind: "ask", question: "Can I speak to the owner?", field: "owner_reply", answerType: "text" }],
        },
        { id: "e1", kind: "end", outcome: "done", text: "Thanks!" },
      ],
    } as Partial<AgentDraft>);

  it("staff get the front desk (no offer), Jev's switch moves to the owner's side with the handover, and the hold note asks for words", async () => {
    const reads: string[] = [];
    const jev = async (state: Record<string, unknown>) => {
      reads.push(String(state.conversation));
      const who = (choice: string, p: number) => ({ ok: true, ms: 1, answers: { who: { choice, probabilities: { [choice]: p } as Record<string, number> } } });
      return reads.length === 1 ? who("first", 0.99) : who("new_0", 0.9);
    };
    const { client, seen } = fake({
      caller: ["Hang on, I'll get her.", "Hi, Rachel here.", "[hangs up]"],
      agent: [[tool("note", { field: "decider_coming", value: "Yes" })], [say("Sure, I'll hold.")], [say("Hi Rachel, it's Riley from BrightRoof Solar. Have you got thirty seconds?")]],
    });
    const call = await runPracticeCall(client, MODELS, { draft: deskDraft(), ...base, jev });
    const first = systemText(seen.agent[0]);
    expect(first).not.toContain("SECRET");
    expect(first).toContain("# Your job");
    expect(seen.agent[0].tools?.map((t) => t.name)).toContain("note");
    expect(JSON.parse(String(toolResults(seen.agent[1])[0].content))).toMatch(/you'll hold/);
    expect(call.saved).toMatchObject({ decider_coming: "Yes", talking_to: "Owner" });
    const owner = systemText(seen.agent[2]);
    expect(owner).toContain("SECRET-OFFER");
    expect(owner).toMatch(/Owner has just come to the phone and hasn't heard you yet/);
    expect(reads[1]).toMatch(/Caller: Hi, Rachel here\.$/);
  });
});

describe("practice calls: the call loop", () => {
  it("speaks the welcome first; a note advances the workflow and the next question comes from the result; the End line is spoken by the code", async () => {
    const { client, seen } = fake({
      caller: ["Yeah, I own it.", "About 200 a month."],
      agent: [
        [tool("note", { field: "homeowner", value: "yes" })], // only notes: the result says what to ask
        [say("Great. Roughly what's your monthly power bill?")],
        [say("Got it."), tool("note", { field: "bill", value: "200" })], // the workflow ends here: no second round
      ],
    });
    const call = await runPracticeCall(client, MODELS, { draft: draft(), ...base });

    expect(call.transcript[0]).toEqual({ who: "agent", text: "Hi Sam, this is Riley, an AI assistant with BrightRoof Solar. Got a minute?" });
    // The model saw the welcome as its own first line, after the plugin's "(empty)".
    expect(seen.agent[0].messages[0]).toEqual({ role: "user", content: "(empty)" });
    expect(seen.agent[0].messages[1]).toEqual({ role: "assistant", content: "Hi Sam, this is Riley, an AI assistant with BrightRoof Solar. Got a minute?" });
    expect(systemText(seen.agent[0])).toContain('Right now: Ask: "Are you the homeowner?"');
    // Second round: the note's result carries the next question.
    expect(JSON.parse(String(toolResults(seen.agent[1])[0].content))).toMatch(/^Saved homeowner = Yes\. Start your reply with .* Then ask: "Roughly what's your monthly power bill\?"/);
    // The caller's next turn sees the moved-on instructions.
    expect(systemText(seen.agent[2])).toContain(`Right now: Ask: "Roughly what's your monthly power bill?"`);
    expect(seen.agent).toHaveLength(3);
    expect(call.transcript.filter((l) => l.who !== "action")).toEqual([
      { who: "agent", text: "Hi Sam, this is Riley, an AI assistant with BrightRoof Solar. Got a minute?" },
      { who: "caller", text: "Yeah, I own it." },
      { who: "agent", text: "Great. Roughly what's your monthly power bill?" },
      { who: "caller", text: "About 200 a month." },
      { who: "agent", text: "Got it." },
      { who: "agent", text: "Thanks, that's all I need. An advisor will call you soon. Bye!" },
    ]);
    expect(call.transcript).toContainEqual({ who: "action", text: "The workflow ended: qualified" });
    expect(call).toMatchObject({ outcome: "qualified", saved: { homeowner: "Yes", bill: "200" }, ended: "workflow" });
    expect(seen.caller).toHaveLength(2); // nobody is asked to reply after the closing line
  });

  it("takes one round when the reply already asked the next question (askedInReply)", async () => {
    const { client, seen } = fake({
      caller: ["yes", "[hangs up]"],
      agent: [[say("Great. Roughly what's your monthly power bill?"), tool("note", { field: "homeowner", value: "Yes" })]],
    });
    const call = await runPracticeCall(client, MODELS, { draft: draft(), ...base });
    expect(seen.agent).toHaveLength(1);
    expect(call.ended).toBe("hung_up");
    expect(call.outcome).toBeNull();
  });

  it("a wrong answer comes back as a reason, and nothing is saved", async () => {
    const { client, seen } = fake({
      caller: ["hmm, a bit", "[hangs up]"],
      agent: [[say("Sure."), tool("note", { field: "homeowner", value: "a bit" })], [say("Sorry, are you the homeowner?")]],
    });
    const call = await runPracticeCall(client, MODELS, { draft: draft(), ...base });
    expect(JSON.parse(String(toolResults(seen.agent[1])[0].content))).toContain("needs Yes or No");
    expect(call.saved).toEqual({});
  });

  it("end_call ends it: the goodbye is spoken by the code, with its outcome", async () => {
    const { client, seen } = fake({
      caller: ["Stop calling me."],
      agent: [[tool("end_call", { goodbye: "Understood, sorry to bother you.", outcome: "do_not_call", summary: "They asked not to be called.", do_not_call: true })]],
    });
    const call = await runPracticeCall(client, MODELS, { draft: draft(), ...base });
    expect(call.transcript.slice(-2)).toEqual([
      { who: "action", text: "Ended the call: do_not_call (never call again)" },
      { who: "agent", text: "Understood, sorry to bother you." },
    ]);
    expect(call).toMatchObject({ outcome: "do_not_call", ended: "end_call" });
    expect(seen.agent).toHaveLength(1);
    expect(seen.agent[0].tools?.map((t) => t.name)).toEqual(["end_call", "note"]);
    // As on calls: temperature 0.4 for an older model, on the API version the call's client sends.
    expect(seen.agent[0]).toMatchObject({ temperature: 0.4, opts: { headers: { "anthropic-version": "2023-06-01" } } });
  });

  it("the caller hanging up ends it; their last words stay on the transcript", async () => {
    const { client } = fake({ caller: ["No thanks. [hangs up]"] });
    const call = await runPracticeCall(client, MODELS, { draft: draft(), ...base });
    expect(call.transcript.slice(-2)).toEqual([
      { who: "caller", text: "No thanks." },
      { who: "action", text: "They hung up" },
    ]);
    expect(call).toMatchObject({ ended: "hung_up", outcome: null });
  });

  it("stops at the turn cap", async () => {
    const { client, seen } = fake({
      caller: Array.from({ length: 10 }, () => "hmm?"),
      agent: Array.from({ length: 10 }, () => [say("Are you the homeowner?")]),
    });
    const call = await runPracticeCall(client, MODELS, { draft: draft(), ...base, maxTurns: 3 });
    expect(seen.caller).toHaveLength(3);
    expect(call.ended).toBe("turn_cap");
    expect(call.transcript[call.transcript.length - 1]).toEqual({ who: "action", text: "Practice call stopped after 3 replies from the caller" });
  });

  it("keeps rounds within the agent's tool steps: the last one has no tools", async () => {
    const { client, seen } = fake({
      caller: ["yes", "[hangs up]"],
      agent: [
        [tool("note", { field: "homeowner", value: "maybe" })],
        [tool("note", { field: "homeowner", value: "maybe" })],
        [tool("note", { field: "homeowner", value: "maybe" })],
        [say("Sorry, are you the homeowner?")],
      ],
    });
    await runPracticeCall(client, MODELS, { draft: draft(), ...base });
    expect(seen.agent).toHaveLength(4);
    expect(seen.agent[3].tool_choice).toEqual({ type: "none" });
    expect(seen.agent[2].tool_choice).toBeUndefined();
  });

  it("books on a calendar agent: made-up free times, book_time finishes the Book step and the End line follows", async () => {
    const steps = [
      { id: "k1", kind: "action", action: "book", detail: "20 minute consultation", integration: "calcom" },
      { id: "e9", kind: "end", outcome: "booked", text: "You're all set. Bye!" },
    ] as AgentDraft["steps"];
    let offered = "";
    const { client, seen } = fake({
      caller: ["Sure, let's book.", "Thursday at 9 works."],
      agent: [
        [say("Let me check what's free."), tool("check_times", {})],
        (r) => {
          const text = JSON.parse(String(toolResults(r).at(-1)?.content)) as string;
          offered = /\[([^\]]+)\]/.exec(text)?.[1] ?? "";
          return [say("I've got a few times. Does Thursday at 9 suit?")];
        },
        () => [tool("book_time", { start: offered, name: "Sam Lee" })],
        // The one reply between the booking and the closing line (no tools): here, nothing left to answer.
        (r) => {
          expect(r.tool_choice).toEqual({ type: "none" });
          expect(String(toolResults(r).at(-1)?.content)).toMatch(/The system says the closing line next/);
          return [];
        },
      ],
    });
    const call = await runPracticeCall(client, MODELS, { draft: draft({ steps }), ...base });
    expect(systemText(seen.agent[0])).toContain("call check_times");
    expect(seen.agent[0].tools?.map((t) => t.name)).toEqual(["book_time", "cancel_booking", "check_times", "end_call", "find_booking", "move_booking", "skip_booking"]);
    expect(offered).toMatch(/^2026-12-04T/);
    expect(call.transcript.some((l) => l.who === "action" && /^Checked free times in Cal\.com \(Phoenix time(, \d+ minutes each)?\): Friday 4 December at 9 am, Friday 4 December at 11 am/.test(l.text))).toBe(true);
    expect(call.transcript.some((l) => l.who === "action" && l.text.startsWith("Booked in Cal.com: Friday 4 December at 9 am"))).toBe(true);
    expect(call.transcript.at(-1)).toEqual({ who: "agent", text: "You're all set. Bye!" });
    expect(call).toMatchObject({ outcome: "booked", ended: "workflow" });
  });

  it("an action step runs in code (nothing really done) and the model is told what to say", async () => {
    const steps = [
      { id: "a1", kind: "ask", question: "Are you the homeowner?", field: "homeowner", answerType: "yesno" },
      { id: "x1", kind: "action", action: "text", detail: "Send the brochure" },
      { id: "a2", kind: "ask", question: "What's your suburb?", field: "suburb", answerType: "text" },
      { id: "e2", kind: "end", outcome: "done", text: "Bye!" },
    ] as AgentDraft["steps"];
    const { client, seen } = fake({ caller: ["yes", "[hangs up]"], agent: [[tool("note", { field: "homeowner", value: "yes" })], [say("Done. What's your suburb?")]] });
    const call = await runPracticeCall(client, MODELS, { draft: draft({ steps }), ...base });
    expect(call.transcript).toContainEqual({ who: "action", text: "Sends a text: Send the brochure (practice call, nothing was really done)" });
    const result = JSON.parse(String(toolResults(seen.agent[1])[0].content)) as string;
    expect(result).toContain("Noted for the team: Sends a text: Send the brochure.");
    expect(result).toContain('Then ask: "What\'s your suburb?"');
  });

  it("a Transfer step to one of the agent's people waits for transfer_call, which puts them through (nobody rung) and ends the call", async () => {
    const transfers = [{ id: "tr_sales", name: "Sales", phone: "+61412345678", when: "they want a quote", hours: null }];
    const steps = [
      { id: "a1", kind: "ask", question: "Are you the homeowner?", field: "homeowner", answerType: "yesno" },
      { id: "t1", kind: "action", action: "transfer", detail: "", transferId: "tr_sales" },
      { id: "e2", kind: "end", outcome: "done", text: "Bye!" },
    ] as AgentDraft["steps"];
    const { client, seen } = fake({
      caller: ["yes"],
      agent: [[tool("note", { field: "homeowner", value: "yes" })], [tool("transfer_call", { to: "tr_sales", say: "Great, putting you through to Sales now.", reason: "a quote" })]],
    });
    const call = await runPracticeCall(client, MODELS, { draft: draft({ steps, transfers }), ...base });
    expect(String(toolResults(seen.agent[1])[0].content)).toContain('Then: Put them through to Sales now');
    expect(seen.agent[1].tools?.map((t) => t.name)).toContain("transfer_call");
    expect(call.transcript.slice(-2)).toEqual([
      { who: "action", text: "Put through to Sales (practice call, nothing was really done)" },
      { who: "agent", text: "Great, putting you through to Sales now." },
    ]);
    expect(call).toMatchObject({ outcome: "transferred", ended: "end_call" });
  });
});

describe("practice calls: messages as the LiveKit plugin builds them", () => {
  it("merges same-role turns and adds the placeholders", () => {
    expect(
      toMessages([
        { type: "message", role: "assistant", text: "Hi" },
        { type: "message", role: "user", text: "Hello" },
        { type: "message", role: "assistant", text: "Ok." },
        { type: "call", id: "t1", name: "note", input: { field: "x", value: "y" } },
      ]),
    ).toEqual([
      { role: "user", content: "(empty)" },
      { role: "assistant", content: "Hi" },
      { role: "user", content: "Hello" },
      { role: "assistant", content: [{ type: "text", text: "Ok." }, { type: "tool_use", id: "t1", name: "note", input: { field: "x", value: "y" } }] },
      { role: "user", content: [{ type: "text", text: "." }] },
    ]);
  });
});

describe("practice calls: scenarios, judge, the whole run", () => {
  it("parses the judge's verdict; a pass with problems listed is a fail", async () => {
    const lines = [{ who: "agent" as const, text: "Hi" }];
    let reply: unknown = { findings: [{ what: "Asked for the bill twice after they said 200.", harm: "annoys the caller", severity: "serious" }] };
    const { client, seen } = fake({ parsed: () => reply });
    const o = { draft: draft(), scenario, transcript: lines, outcome: null, saved: {} };
    expect(await judgeCall(client, "claude-opus-5-5", o)).toEqual({ passed: false, problems: ["Asked for the bill twice after they said 200."], notes: [] });
    reply = { findings: [] };
    expect(await judgeCall(client, "claude-opus-5-5", o)).toEqual({ passed: true, problems: [], notes: [] });
    // Only a serious finding fails a call; smaller things are notes (the old judge failed calls on "minor, not a failure" lines).
    reply = { findings: [{ what: " An extra goodbye. ", harm: "nothing", severity: "Minor" }, { what: "", harm: "", severity: "minor" }, { what: "Offered three times.", harm: "Nothing: the calendar gave them.", severity: "serious" }] };
    expect(await judgeCall(client, "claude-opus-5-5", o)).toEqual({ passed: true, problems: [], notes: ["An extra goodbye.", "Offered three times."] });
    reply = { findings: [{ what: "Three times offered.", harm: "small", severity: "minor" }, { what: "Made up a price.", harm: "the caller is told a wrong price", severity: "SERIOUS" }] };
    expect(await judgeCall(client, "claude-opus-5-5", o)).toEqual({ passed: false, problems: ["Made up a price."], notes: ["Three times offered."] });
    const req = seen.parse[0] as Req & { output_config: { effort: string; format: unknown }; fallbacks: string };
    expect(req.output_config.effort).toBe("medium");
    expect(req.fallbacks).toBe("default");
    expect(JSON.stringify(req.messages)).toContain("Asked about the bill");
  });

  it("makes scenarios with ids, the agent's direction and the contact's name for calls it makes", async () => {
    const out = (n: number) => ({ scenarios: Array.from({ length: n }, (_, i) => ({ kind: "main", title: ` Caller ${i} `, caller: "You are X.", expect: "Books.", direction: "inbound", first_name: i ? "Dana" : "", full_name: i ? "Dana Kim" : "" })) });
    const { client } = fake({ parsed: () => out(5) });
    const list = await makeScenarios(client, "judge-model", null, draft(), 4);
    expect(list.map((s) => s.id)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(list[0]).toEqual({ id: "p1", title: "Caller 0", caller: "You are X.", expect: "Books.", direction: "outbound" });
    expect(list[1].values).toEqual({ first_name: "Dana", name: "Dana Kim" });
  });

  it("blank business facts get made-up samples in practice (never [brackets]); the judge is shown them", async () => {
    const d = { ...draft(), facts: [{ key: "fee", label: "Call-out fee", value: "" }, { key: "abn", label: "ABN", value: "12 345" }] };
    const out = { scenarios: [{ kind: "main", title: "A", caller: "You are X.", expect: "Books.", direction: "outbound", first_name: "", full_name: "" }], samples: [{ key: "fee", value: "$149" }, { key: "abn", value: "99" }, { key: "made_up", value: "x" }] };
    const { client, seen } = fake({ parsed: () => (seen.parse.length > 1 ? { findings: [] } : out) });
    const [s] = await makeScenarios(client, "judge-model", null, d, 1);
    expect(s.values).toEqual({ fee: "$149" });
    expect(JSON.stringify(seen.parse[0])).toContain("fee (Call-out fee)");
    await judgeCall(client, "judge-model", { draft: d, scenario: s, transcript: [], outcome: null, saved: {}, values: s.values, knowledge: "When they say: Too expensive\nReply: Tax credits and $0 down." });
    // The reviewer reads the agent's knowledge too: without it, it called the document's own replies invented.
    expect(JSON.stringify(seen.parse[1])).toContain("Its knowledge (the business's own script");
    expect(JSON.stringify(seen.parse[1])).toContain("Reply: Tax credits and $0 down.");
    expect(JSON.stringify(seen.parse[1])).toContain("Call-out fee {fee} = $149");
    expect(JSON.stringify(seen.parse[1])).toContain("ABN {abn} = 12 345");
  });

  it("runs every scenario, judges each, reports progress and the round", async () => {
    const scenarios = ["p1", "p2", "p3", "p4"].map((id) => ({ ...scenario, id, title: `Call ${id}` }));
    const { client } = fake({
      caller: Array.from({ length: 4 }, () => "[hangs up]"),
      parsed: (r) => (JSON.stringify(r.messages).includes("Call p3") ? { findings: [{ what: "Too long.", harm: "caller loses the thread", severity: "serious" }] } : { findings: [] }),
    });
    const progress: string[] = [];
    const asTheyFinish: string[] = [];
    const out = await practise(client, MODELS, { spec: null, draft: draft(), business: "BrightRoof Solar", values: {}, knowledge: "", round: 2, scenarios, onProgress: (t) => progress.push(t), onResult: (r, total) => asTheyFinish.push(`${r.id} of ${total}`) });
    // Each call is handed over as it's judged, so the screen can show it while the others run.
    expect([...asTheyFinish].sort()).toEqual(["p1 of 4", "p2 of 4", "p3 of 4", "p4 of 4"]);
    expect(progress).toEqual(["Call 1 of 4", "Call 2 of 4", "Call 3 of 4", "Call 4 of 4"]);
    expect(out.results.map((r) => [r.id, r.passed, r.round])).toEqual([["p1", true, 2], ["p2", true, 2], ["p3", false, 2], ["p4", true, 2]]);
    expect(out.results[2].problems).toEqual(["Too long."]);
    expect(out.results[0].transcript[0].who).toBe("agent");
  });
});
