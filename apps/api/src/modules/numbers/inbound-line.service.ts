// Calls TO Minti's bought numbers (owner 2026-12-02): Minti has its own LiveKit inbound trunk ("lisna")
// and dispatch rule, like the childcare and outreach products, so its calls never reach Forktime's agent
// and Forktime's never reach Minti's. The trunk lists exactly the numbers Minti has bought
// (and the Minti line while MINTI_LINE_ANSWERED_BY names who answers it); the rule sends
// those calls to PLATFORM_AGENT_NAME with {kind: "platform", inbound: true}, and the agent asks the API
// which call it is (/runtime/inbound).
//
// ⚠️ A LiveKit inbound trunk with NO numbers takes calls to ANY number, and a rule with no trunks matches
// every trunk. So the trunk is made with its first number, never emptied (the last number gone = the rule
// and the trunk are deleted), and the rule always names the trunk.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { RoomAgentDispatch, RoomConfiguration, SipClient } from "livekit-server-sdk";
import { ENV, type Env } from "../../config/env";
import type { M } from "../../db/models";

// Names from when Minti was called Lisna: the live trunk, rule and rooms have them, so they stay.
const STATE_KEY = "lisna-inbound";
export const INBOUND_ROOM_PREFIX = "lisna-in-";
type State = { trunkId?: string; ruleId?: string; agentName?: string };

@Injectable()
export class InboundLine {
  private readonly log = new Logger(InboundLine.name);
  private chain: Promise<unknown> = Promise.resolve();
  /** Tests swap in a fake. */
  sipFactory: () => Pick<SipClient, "createSipInboundTrunk" | "createSipDispatchRule" | "updateSipInboundTrunkFields" | "listSipInboundTrunk" | "deleteSipTrunk" | "deleteSipDispatchRule"> = () => {
    const e = this.env;
    return new SipClient(e.LIVEKIT_URL!.replace(/^wss:/, "https:").replace(/^ws:/, "http:"), e.LIVEKIT_API_KEY!, e.LIVEKIT_API_SECRET!);
  };

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("PhoneNumber") private readonly numbers: M<"PhoneNumber">,
    @InjectModel("PlatformState") private readonly state: M<"PlatformState">,
  ) {}

  get ready(): boolean {
    return Boolean(this.env.LIVEKIT_URL && this.env.LIVEKIT_API_KEY && this.env.LIVEKIT_API_SECRET);
  }

  /** Make the trunk list exactly the numbers that take calls. One at a time: an update replaces the whole list. */
  sync(): Promise<void> {
    const turn = this.chain.then(() => this.doSync());
    this.chain = turn.catch(() => undefined);
    return turn;
  }

  private async doSync(): Promise<void> {
    if (!this.ready) return;
    const bought = (await this.numbers.find({ provider: "telnyx", status: "active", shared: { $ne: true } }, { e164: 1 }).lean()).map((n) => n.e164);
    const line = this.env.MINTI_LINE_ANSWERED_BY && this.env.MINTI_LINE;
    const want = [...new Set(line ? [...bought, line] : bought)].sort();
    const row = await this.state.findOne({ key: STATE_KEY }).lean();
    const st = (row?.value ?? {}) as State;
    const sip = this.sipFactory();
    if (!want.length) {
      if (st.ruleId) await sip.deleteSipDispatchRule(st.ruleId).catch((e) => this.log.warn(`rule ${st.ruleId}: ${e instanceof Error ? e.message : e}`));
      if (st.trunkId) await sip.deleteSipTrunk(st.trunkId).catch((e) => this.log.warn(`trunk ${st.trunkId}: ${e instanceof Error ? e.message : e}`));
      if (row) await this.state.deleteOne({ key: STATE_KEY });
      if (st.trunkId) this.log.log("no bought numbers: Minti's inbound trunk and rule removed");
      return;
    }
    if (!st.trunkId) {
      const trunk = await sip.createSipInboundTrunk("lisna", want, { krispEnabled: true, metadata: JSON.stringify({ kind: "platform" }) });
      try {
        const agentName = this.env.PLATFORM_AGENT_NAME;
        const rule = await sip.createSipDispatchRule(
          { type: "individual", roomPrefix: INBOUND_ROOM_PREFIX },
          {
            name: "lisna",
            trunkIds: [trunk.sipTrunkId],
            roomConfig: new RoomConfiguration({ agents: [new RoomAgentDispatch({ agentName, metadata: JSON.stringify({ kind: "platform", inbound: true }) })] }),
          },
        );
        await this.state.updateOne({ key: STATE_KEY }, { $set: { value: { trunkId: trunk.sipTrunkId, ruleId: rule.sipDispatchRuleId, agentName } } }, { upsert: true });
        this.log.log(`Minti's inbound trunk ${trunk.sipTrunkId} and rule ${rule.sipDispatchRuleId} made (${want.length} numbers → ${agentName})`);
      } catch (err) {
        await sip.deleteSipTrunk(trunk.sipTrunkId).catch(() => undefined); // never leave a trunk without its rule
        throw err;
      }
      return;
    }
    const [trunk] = await sip.listSipInboundTrunk({ trunkIds: [st.trunkId] });
    if (!trunk) {
      // Deleted outside Minti: drop the rule too (a rule naming a missing trunk) and make both again.
      if (st.ruleId) await sip.deleteSipDispatchRule(st.ruleId).catch(() => undefined);
      await this.state.deleteOne({ key: STATE_KEY });
      this.log.warn(`Minti's inbound trunk ${st.trunkId} was gone: making it again`);
      return this.doSync();
    }
    const have = [...(trunk?.numbers ?? [])].sort();
    if (have.join() === want.join()) return;
    await sip.updateSipInboundTrunkFields(st.trunkId, { numbers: { set: want, add: [], remove: [] } as never });
    this.log.log(`Minti's inbound trunk now has ${want.length} numbers`);
  }
}
