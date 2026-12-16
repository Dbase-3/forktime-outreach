import { describe, expect, it } from "vitest";
import { latestSaver } from "../lib/latest-saver";

/** A save that only finishes when the test says so. */
function slowServer() {
  const sent: string[] = [];
  const waiting: (() => void)[] = [];
  let version = 1;
  const versions: number[] = [];
  return {
    sent,
    versions,
    save: (value: string) =>
      new Promise<void>((done) => {
        sent.push(value);
        versions.push(version);
        waiting.push(() => {
          version += 1;
          done();
        });
      }),
    answer: async () => {
      waiting.shift()?.();
      await new Promise((r) => setTimeout(r, 0));
    },
    open: () => waiting.length,
  };
}

describe("latestSaver (knowledge text editor)", () => {
  it("never has two saves on their way, and the next one carries the new version", async () => {
    const server = slowServer();
    const saver = latestSaver(server.save);
    saver.push("Mon");
    void saver.flush();
    saver.push("Mon–Fri");
    void saver.flush(); // typing stopped again while the first save is still out
    expect(server.open()).toBe(1);
    await server.answer();
    expect(server.sent).toEqual(["Mon", "Mon–Fri"]);
    expect(server.versions).toEqual([1, 2]);
    await server.answer();
    expect(saver.dirty()).toBe(false);
  });

  it("is dirty while letters typed during a save are unsaved, so the box isn't refilled", async () => {
    const server = slowServer();
    const caught: boolean[] = [];
    const saver = latestSaver(server.save, { saved: (c) => caught.push(c) });
    saver.push("Open 9");
    void saver.flush();
    saver.push("Open 9–5"); // typed while "Open 9" is on its way
    await server.answer();
    expect(saver.dirty()).toBe(true);
    expect(caught).toEqual([false]);
    await server.answer();
    expect(saver.dirty()).toBe(false);
    expect(caught).toEqual([false, true]);
    expect(server.sent.at(-1)).toBe("Open 9–5");
  });

  it("stays dirty after a failed save and saves the latest text on the next try", async () => {
    let fail = true;
    const sent: string[] = [];
    const errors: unknown[] = [];
    const saver = latestSaver(
      async (v: string) => {
        sent.push(v);
        if (fail) throw new Error("offline");
      },
      { failed: (e) => errors.push(e) },
    );
    saver.push("a");
    await saver.flush();
    expect(errors).toHaveLength(1);
    expect(saver.dirty()).toBe(true);
    fail = false;
    saver.push("ab");
    await saver.flush();
    expect(sent).toEqual(["a", "ab"]);
    expect(saver.dirty()).toBe(false);
  });

  it("does nothing when nothing was typed", async () => {
    const server = slowServer();
    const saver = latestSaver(server.save);
    await saver.flush();
    expect(server.sent).toEqual([]);
  });
});
