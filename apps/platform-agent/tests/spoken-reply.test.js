import { describe, expect, it } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { spokenReply } = require("../src/call");
const words = (t) => ({ id: "x", delta: { role: "assistant", content: t } });
const tool = { id: "x", delta: { role: "assistant", toolCalls: [{ name: "note" }] } };
const streamOf = (chunks) => new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(x); c.close(); } });
async function run(first, second) {
  let asked = 0;
  let kept = "";
  let dropped = 0;
  const out = [];
  const again = async () => (asked++, streamOf(second || []));
  for await (const c of spokenReply(streamOf(first), { again, onText: (t) => (kept += t), onDropped: () => dropped++ })) out.push(c);
  return { said: out.map((c) => (typeof c === "string" ? c : c.delta.content || "")).join(""), tools: out.filter((c) => c.delta && c.delta.toolCalls).length, asked, kept, dropped };
}

describe("a reply never says the model's own notes (2026-12-25)", () => {
  it("an ordinary reply passes through untouched, chunk for chunk", async () => {
    const chunks = [words("[warm] Hi "), words("there."), tool];
    const got = [];
    for await (const c of spokenReply(streamOf(chunks), { again: async () => null })) got.push(c);
    expect(got).toEqual(chunks);
  });
  it("only thinking: asked for once more, and the second answer is said", async () => {
    expect(await run([words("<think"), words("ing> The user wants")], [words("Sure, Tuesday works.")])).toEqual({ said: "Sure, Tuesday works.", tools: 0, asked: 1, kept: "Sure, Tuesday works.", dropped: 1 });
  });
  it("only thinking twice: stops there", async () => {
    expect(await run([words("<thinking>a")], [words("<thinking>b")])).toMatchObject({ said: "", asked: 1, dropped: 2 });
  });
  it("thinking beside a real tool call or real words: not asked again", async () => {
    expect(await run([words("<thinking>a</thinking>"), tool])).toMatchObject({ said: "", tools: 1, asked: 0 });
    expect(await run([words("Bye now. <call>end_call</call>")])).toMatchObject({ said: "Bye now. ", asked: 0, dropped: 1 });
  });
});
