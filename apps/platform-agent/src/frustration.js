"use strict";

// Frustration on a call (owner 2026-12-12, Forktime's detector ported; rules and wording in
// @outreach/core/frustration). Each caller turn is read on the side, in the background; once it arms, the next turn
// gets a quick second look before the reply. When it goes ahead, the instructions (not the code) carry the reply:
// apologise once, then put them through to someone taking calls now or offer a call back.

const { llm } = require("@livekit/agents");
const { FRUSTRATION, addRead, frustrationAlert, frustrationLine, frustrationTarget, isArmed, newFrustration, parseScore, vetoAllows, vetoPrompt, vetoed, frustrationPrompt } = require("@outreach/core/frustration");

/** One short question to the side model; "" when it fails or takes longer than `timeoutMs`. Never throws. */
async function askSide(llmModel, prompt, timeoutMs, log = console) {
  try {
    const chatCtx = llm.ChatContext.empty();
    chatCtx.addMessage({ role: "user", content: prompt });
    const read = (async () => {
      let reply = "";
      for await (const chunk of llmModel.chat({ chatCtx })) reply += (chunk.delta && chunk.delta.content) || "";
      return reply;
    })();
    read.catch(() => undefined); // a read that loses the race may fail later: nobody's waiting for it
    const timeout = new Promise((resolve) => setTimeout(() => resolve(""), timeoutMs));
    return await Promise.race([read, timeout]);
  } catch (err) {
    log.warn(`[Frustration] side read failed: ${err.message}`);
    return "";
  }
}

class FrustrationWatch {
  /** `call` gives: sideModel(), lines, cfg, log, ended/transferred/hangingUp, reportLine(text), setAlert(text). */
  constructor(call, ask = askSide) {
    this.call = call;
    this.ask = ask;
    this.state = newFrustration();
  }

  /**
   * A caller turn, before the reply. Armed: the second look (≤ 700 ms, a failure goes ahead), then act. Every turn
   * is read in the background for the next one. Never throws.
   */
  async onCallerTurn(text, now = Date.now()) {
    const said = String(text || "").trim();
    const c = this.call;
    if (!said || this.state.acted || c.ended || c.transferred || c.hangingUp) return false;
    this.state = { ...this.state, turns: this.state.turns + 1 };
    const lines = [...c.lines, { who: "caller", text: said }];
    if (isArmed(this.state, now)) {
      const reply = await this.ask(c.sideModel(), vetoPrompt(c.lines, said, c.cfg.direction), FRUSTRATION.vetoTimeoutMs, c.log);
      if (vetoAllows(reply)) return this.act();
      this.state = vetoed(this.state, now);
      c.log.log("[Frustration] armed, but the second look said no");
    }
    void this.read(lines);
    return false;
  }

  async read(lines) {
    const reply = await this.ask(this.call.sideModel(), frustrationPrompt(lines, this.call.cfg.direction), 5000, this.call.log);
    this.state = addRead(this.state, parseScore(reply));
  }

  act() {
    const c = this.call;
    const zone = c.cfg.flow.timezone || c.cfg.zone || "UTC";
    const target = frustrationTarget(c.cfg.flow.transfers, zone);
    this.state = { ...this.state, acted: target ? "transfer" : "call_back" };
    c.log.log(`[Frustration] acting: ${this.state.acted}${target ? ` to ${target.name}` : ""}`);
    c.reportLine(frustrationLine(target));
    return c.setAlert(frustrationAlert(target)).then(() => true);
  }
}

module.exports = { FrustrationWatch, askSide };
