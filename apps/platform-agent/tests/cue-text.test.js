import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { ReadableStream } from "node:stream/web";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { TEXT_FILTERS } = require("../src/cue-text");
// LiveKit's own filters, as the session runs them (not on the package's public list).
const { applyTextTransforms } = require(join(dirname(require.resolve("@livekit/agents")), "voice/transcription/text_transforms.cjs"));

/** Feeds the pieces one at a time; says what came out and how many pieces had gone in when the first full sentence was out. */
async function run(pieces, filters = TEXT_FILTERS) {
  let sent = 0;
  const source = new ReadableStream(
    {
      async pull(c) {
        await new Promise((r) => setTimeout(r, 1));
        if (sent >= pieces.length) return c.close();
        c.enqueue(pieces[sent++]);
      },
    },
    { highWaterMark: 0 },
  );
  let text = "";
  let sentenceAt = null;
  for await (const piece of applyTextTransforms(source, filters)) {
    text += piece;
    if (sentenceAt == null && /[.!?]\s/.test(text)) sentenceAt = sent;
  }
  return { text, sentenceAt };
}
const words = (s) => s.match(/\S+\s*/g);
const PITCH = "[upbeat] Lovely, I'll be quick. We've launched Fork Time, [break] and it's free <emphasis>for life</emphasis>. [friendly] Can I book you a quick 10-minute setup to show you?";

describe("cues on their way to the voice", () => {
  it("a reply that opens with a cue isn't held until the model has finished", async () => {
    const pieces = words(PITCH);
    const { text, sentenceAt } = await run(pieces);
    expect(text).toBe(PITCH);
    expect(sentenceAt).toBeLessThan(12);
    // What LiveKit's filter does on its own: nothing until the end.
    expect((await run(pieces, ["filter_markdown", "filter_emoji"])).sentenceAt).toBe(pieces.length);
  });

  it("keeps cues whole however they're cut into pieces", async () => {
    expect((await run([...PITCH])).text).toBe(PITCH);
    expect((await run(["Hi [war", "m", "] there", ". [break]"])).text).toBe("Hi [warm] there. [break]");
  });

  it("still takes out markdown and emoji", async () => {
    expect((await run(words("[warm] It's **free** for life 🎉 see [our site](https://example.com) today."))).text).toBe("[warm] It's free for life  see our site today.");
    expect((await run([..."See [our site](https://example.com) today."])).text).toBe("See our site today.");
  });

  it("a bracket that never closes doesn't lose the words", async () => {
    expect((await run(["Well [", "so it goes on"])).text).toBe("Well [so it goes on");
  });
});
