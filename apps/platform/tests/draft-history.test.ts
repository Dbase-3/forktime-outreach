import { describe, expect, it } from "vitest";
import { GROUP_MS, emptyHistory, record, redo, undo, type DraftHistory } from "../lib/draft-history";
import type { Flow } from "@outreach/core/types";

const flow = (over: Partial<Flow> = {}): Flow =>
  ({ id: "a", name: "Desk", status: "draft", greeting: "Hi", prompt: "Be nice", steps: [], version: 1, updatedAt: "x", ...over }) as unknown as Flow;

/** Apply a patch the way the editor does (a merge), and record it. */
function step(h: DraftHistory, f: Flow, patch: Partial<Flow>, now: number): [DraftHistory, Flow] {
  const next = { ...f, ...patch };
  return [record(h, next, now), next];
}

describe("draft history", () => {
  it("undoes and redoes whole edits, grouping fast typing into one step", () => {
    let f = flow();
    let h = record(emptyHistory(), f, 0);
    [h, f] = step(h, f, { greeting: "Hi t" }, 5_000);
    [h, f] = step(h, f, { greeting: "Hi there" }, 5_000 + GROUP_MS / 2); // same word: joins
    [h, f] = step(h, f, { prompt: "Be brief" }, 9_000);
    expect(h.past).toHaveLength(2);

    let u = undo(h, f)!;
    f = { ...f, ...u.patch };
    expect(f).toMatchObject({ greeting: "Hi there", prompt: "Be nice" });
    h = record(u.history, f, 10_000); // the editor records the applied undo: not a new step
    expect(h.past).toHaveLength(1);
    expect(h.future).toHaveLength(1);

    u = undo(h, f)!;
    f = { ...f, ...u.patch };
    expect(f.greeting).toBe("Hi");
    expect(undo(u.history, f)).toBeNull();

    const r = redo(u.history, f)!;
    expect({ ...f, ...r.patch }.greeting).toBe("Hi there");
  });

  it("ignores what isn't an edit (version, save time, said-as)", () => {
    const f = flow();
    const h = record(emptyHistory(), f, 0);
    expect(record(h, { ...f, version: 2, updatedAt: "y", unpublishedChanges: true, saidAs: { s: { from: "x", text: "Hi!" } } } as Flow, 50)).toBe(h);
  });

  it("empties a part the earlier draft didn't have, so the save clears it", () => {
    let f = flow();
    let h = record(emptyHistory(), f, 0);
    [h, f] = step(h, f, { afterCall: [{ id: "x" }] as never, business: "Acme" }, 5_000);
    const u = undo(h, f)!;
    expect(u.patch).toMatchObject({ afterCall: [], business: "" });
  });

  it("a new edit after an undo drops what could be redone", () => {
    let f = flow();
    let h = record(emptyHistory(), f, 0);
    [h, f] = step(h, f, { greeting: "A" }, 5_000);
    const u = undo(h, f)!;
    f = { ...f, ...u.patch };
    h = record(u.history, f, 6_000);
    [h, f] = step(h, f, { greeting: "B" }, 9_000);
    expect(h.future).toHaveLength(0);
    expect(redo(h, f)).toBeNull();
  });
});
