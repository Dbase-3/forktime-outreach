// Frustration on a call (owner 2026-12-12, Forktime's detector): reads on the side, a second look once armed, and
// the instructions (not the code) carry the reply.
import { describe, expect, it } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { FrustrationWatch } = require("../src/frustration");

function fakeCall(over = {}) {
  const c = { lines: [], log: { log() {}, warn() {} }, cfg: { flow: { timezone: "Australia/Sydney", transfers: [] } }, ended: false, transferred: null, hangingUp: false, said: [], alert: "", sideModel: () => ({}), reportLine: (t) => c.said.push(t), setAlert: async (t) => void (c.alert = t), ...over };
  return c;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("FrustrationWatch", () => {
  it("reads each caller turn in the background, arms after 3 bad reads in 6, then acts on the second look", async () => {
    const call = fakeCall({ cfg: { flow: { timezone: "Australia/Sydney", transfers: [{ id: "t1", name: "Sam", phone: "+61400000000", when: "x", hours: null }] } } });
    const scores = ["0.1", "0.2", "0.1", "0.7", "0.8", "0.6"];
    const asked = [];
    const w = new FrustrationWatch(call, async (_m, prompt) => (asked.push(prompt), /upset=/.test(prompt) ? "upset=0.8 human=0.9" : scores.shift() ?? "0"));
    for (let i = 0; i < 6; i++) {
      expect(await w.onCallerTurn(`turn ${i}`)).toBe(false);
      await flush();
    }
    expect(await w.onCallerTurn("this is useless, get me a person")).toBe(true);
    expect(call.alert).toMatch(/transfer_call with to "t1"/);
    expect(call.said).toEqual(["Caller sounded frustrated: offering to put them through to Sam"]);
    // Once a call.
    expect(await w.onCallerTurn("still?")).toBe(false);
    expect(w.state.acted).toBe("transfer");
  });

  it("a second look that says no holds it off; nobody to put through means a call back", async () => {
    const call = fakeCall();
    let veto = "upset=0.1 human=0.1";
    const w = new FrustrationWatch(call, async (_m, prompt) => (/upset=/.test(prompt) ? veto : "0.9"));
    for (let i = 0; i < 6; i++) {
      await w.onCallerTurn(`turn ${i}`, 0);
      await flush();
    }
    expect(await w.onCallerTurn("hmm", 1000)).toBe(false);
    expect(w.state.vetoes).toBe(1);
    expect(await w.onCallerTurn("hmm", 2000)).toBe(false); // cooling off
    veto = "";
    expect(await w.onCallerTurn("seriously", 1000 + 60_000)).toBe(true); // an unreadable look goes ahead
    expect(call.alert).toMatch(/call_back_later/);
  });

  it("does nothing once the call is closing or put through", async () => {
    const w = new FrustrationWatch(fakeCall({ hangingUp: true }), async () => "1");
    expect(await w.onCallerTurn("hello")).toBe(false);
    expect(w.state.turns).toBe(0);
  });
});
