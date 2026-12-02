"use strict";

/**
 * The platform's voice agent: runs any agent a customer builds in the editor.
 * A LiveKit worker with its own name (PLATFORM_AGENT_NAME), so it only joins
 * rooms the platform API sends it to, never the outreach or Forktime calls.
 *
 *   pnpm dev:platform-agent      (from the repo root; reads apps/platform-agent/.env)
 */

const { env, VOICE } = require("./config");
require("events").EventEmitter.defaultMaxListeners = 100;

const { ServerOptions, cli, defineAgent } = require("@livekit/agents");
const silero = require("@livekit/agents-plugin-silero");

/** The call this room is for, from the dispatch. Null when it isn't one of ours. Pure. */
function callIdFrom(raw) {
  try {
    const meta = JSON.parse(raw || "");
    return meta && meta.kind === "platform" && typeof meta.callId === "string" && /^[a-f0-9]{24}$/.test(meta.callId) ? meta.callId : null;
  } catch {
    // Not JSON: not a call this agent was sent to.
    return null;
  }
}

/** A call to one of Lisna's bought numbers, sent here by the "lisna" dispatch rule. Pure. */
function isInbound(raw) {
  try {
    const meta = JSON.parse(raw || "");
    return Boolean(meta && meta.kind === "platform" && meta.inbound === true);
  } catch {
    return false;
  }
}

/** The number called and the caller's, from a SIP participant. Pure. */
function sipNumbers(participant) {
  const a = (participant && participant.attributes) || {};
  return { to: a["sip.trunkPhoneNumber"] || "", from: a["sip.phoneNumber"] || "" };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The call's setup, tried again when the API doesn't answer (it may be mid-restart): 3 tries over ~3 s.
 * Throws the last error when every try failed.
 */
async function setupWithRetry(api, { waits = [1000, 2000], wait = sleep, log = console } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await api.setup();
    } catch (err) {
      if (i >= waits.length) throw err;
      log.warn(`[Platform] setup try ${i + 1} failed (${err.message}); trying again`);
      await wait(waits[i]);
    }
  }
}

/**
 * No setup after every try: never leave the person in silence. A caller to one of our numbers hears the
 * "not taking calls" line and is hung up on (sayAndHangUp deletes the room); a phone we rang is hung up
 * on; every call is filed as failed (the API ignores a second ended). Never throws.
 */
async function giveUpOnSetup({ ctx, api, inbound, phone, sayAndHangUp, log = console }) {
  try {
    if (inbound) await sayAndHangUp(ctx);
    else if (phone && typeof ctx.deleteRoom === "function") await ctx.deleteRoom().catch((err) => log.warn(`[Platform] hang-up: ${err.message}`));
  } catch (err) {
    log.warn(`[Platform] hang-up after no setup: ${err && err.message}`);
  }
  try {
    await api.report({ type: "ended", outcome: "failed", summary: "The call couldn't be set up.", endReason: "failed", durationSec: 0 });
    await api.flush();
  } catch (err) {
    log.warn(`[Platform] couldn't file the failed call: ${err && err.message}`);
  }
}

const agent = defineAgent({
  prewarm: async (proc) => {
    proc.userData.vad = await silero.VAD.load(VOICE.vad);
    console.log(`[Platform] ready (${env.agentName()})`);
  },

  entry: async (ctx) => {
    // Required here: the plugins open clients when loaded.
    const { createApi } = require("./api");
    const { PlatformCall } = require("./call");
    await ctx.connect();
    let callId = callIdFrom(ctx.job.metadata) || callIdFrom(ctx.room.metadata);
    // A call to a bought number: the caller is already here; the API says which call it is.
    let caller = null;
    if (!callId && isInbound(ctx.job.metadata)) {
      caller = await ctx.waitForParticipant();
      const { to, from } = sipNumbers(caller);
      try {
        const res = await require("./api").startInbound({ baseUrl: env.apiUrl(), key: env.runtimeKey() }, { to, from, room: ctx.room.name });
        if (res.callId) callId = res.callId;
        else console.warn(`[Platform] call to ${to}: not answered (${res.refuse})`);
      } catch (err) {
        console.error(`[Platform] call to ${to}: ${err.message}`);
      }
      if (!callId) {
        await require("./not-active").sayAndHangUp(ctx); // one sentence, then hang up
        ctx.shutdown("inbound refused");
        return;
      }
    }
    if (!callId) {
      console.error(`[Platform] room ${ctx.room.name} has no call; leaving`);
      ctx.shutdown("unknown call");
      return;
    }
    const api = createApi({ baseUrl: env.apiUrl(), key: env.runtimeKey(), callId });
    // A phone call: the phone's participant, whoever else joins (the owner may listen in from the browser).
    const { phoneIdentityFrom } = require("./phone");
    const phone = caller ? caller.identity : phoneIdentityFrom(ctx.job.metadata) || phoneIdentityFrom(ctx.room.metadata);
    let cfg;
    try {
      cfg = await setupWithRetry(api);
    } catch (err) {
      console.error(`[Platform] call ${callId}: no setup (${err.message}); hanging up`);
      await giveUpOnSetup({ ctx, api, inbound: Boolean(caller), phone: Boolean(phone), sayAndHangUp: require("./not-active").sayAndHangUp });
      ctx.shutdown("no setup");
      return;
    }
    console.log(`[Platform] call ${callId}: ${cfg.flow.name}${cfg.test ? " (test)" : ""}`);
    const participant = caller || (await ctx.waitForParticipant(phone || undefined));
    const call = new PlatformCall({ ctx, api, cfg, vad: ctx.proc.userData.vad });
    ctx.addShutdownCallback(async () => {
      await call.finalize("failed").catch(() => undefined);
    });
    try {
      await call.start(participant, { phone: Boolean(phone), answered: Boolean(caller) });
    } catch (err) {
      console.error("[Platform] call failed:", (err && err.stack) || err);
      await call.finalize("failed").catch(() => undefined);
    }
  },
});

module.exports = agent;
module.exports.callIdFrom = callIdFrom;
module.exports.isInbound = isInbound;
module.exports.sipNumbers = sipNumbers;
module.exports.setupWithRetry = setupWithRetry;
module.exports.giveUpOnSetup = giveUpOnSetup;

// Run as a worker only when started directly; tests load this file for its helpers.
if (require.main === module) {
  cli.runApp(new ServerOptions({ agent: __filename, agentName: env.agentName(), numIdleProcesses: parseInt(process.env.AGENT_IDLE_PROCESSES || "1", 10), jobMemoryWarnMB: 700 }));
}
