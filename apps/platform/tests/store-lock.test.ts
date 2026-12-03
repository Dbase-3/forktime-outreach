import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getState, loadWorkspace, onBuildingRefused, setFlowLocked, update } from "@/lib/store";

// An agent being built is read-only (owner 2026-12-03): no edit to it may reach the API, and a save the server
// refuses with 409 "building" is dropped (the server's copy shown), never treated as stale and never sent again.

type Sent = { method: string; path: string; body: unknown };
const sent: Sent[] = [];
let answer: (req: Sent) => { status: number; body: unknown };

const agent = (over: Record<string, unknown> = {}) => ({ id: "a1", name: "Solar agent", description: "", prompt: "", greeting: "Hi", steps: [], version: 3, ...over });
const bootstrap = { workspace: { id: "w1", name: "Acme", role: "owner", version: 1, settings: {} }, flows: [agent()], numbers: [], knowledge: [], fieldDefs: [], sources: [], campaigns: [], integrations: [], counts: { contacts: 0, calls: 0 } };
const nameNow = () => getState()?.flows.find((f) => f.id === "a1")?.name;
const rename = (name: string) => update((s) => ({ ...s, flows: s.flows.map((f) => (f.id === "a1" ? { ...f, name } : f)) }));

beforeEach(async () => {
  vi.useFakeTimers();
  sent.length = 0;
  answer = () => ({ status: 200, body: bootstrap });
  vi.stubGlobal("fetch", async (url: string, init: { method?: string; body?: string } = {}) => {
    const req = { method: init.method ?? "GET", path: url.replace("/api/v1/w/w1", ""), body: init.body ? JSON.parse(init.body) : undefined };
    sent.push(req);
    const res = answer(req);
    return { ok: res.status < 400, status: res.status, text: async () => JSON.stringify(res.body) };
  });
  await loadWorkspace("w1");
  sent.length = 0;
});

afterEach(() => {
  setFlowLocked("a1", false);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("an agent that is being built", () => {
  it("drops a change to its draft: the screen keeps the old value and nothing is sent", async () => {
    setFlowLocked("a1", true);
    rename("Changed while building");
    expect(nameNow()).toBe("Solar agent");
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual([]);
  });

  it("saves as usual once it's unlocked", async () => {
    setFlowLocked("a1", true);
    setFlowLocked("a1", false);
    answer = () => ({ status: 200, body: agent({ name: "Renamed", version: 4 }) });
    rename("Renamed");
    expect(nameNow()).toBe("Renamed");
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(["PATCH /agents/a1"]);
  });

  it("takes the server's copy when a save is refused as 'building', says so to the editor, and doesn't send it again", async () => {
    const told: string[] = [];
    const stop = onBuildingRefused((id) => told.push(id));
    answer = (req) =>
      req.method === "PATCH"
        ? { status: 409, body: { error: { code: "building", message: "This agent is still being built." } } }
        : { status: 200, body: agent({ name: "As the build left it", version: 7 }) };
    rename("Typed before the lock was known");
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(["PATCH /agents/a1", "GET /agents/a1"]);
    expect(told).toEqual(["a1"]);
    expect(nameNow()).toBe("As the build left it");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(2);
    stop();
  });
});
