// Soniox stopped and ElevenLabs is hearing calls (owner 2026-12-25: "add the email alert too"): the Minti team
// (MINTI_TEAM_EMAILS) is emailed. Callers are fine, so it's one email per reason every 6 hours, not one per call.

import { Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import type { M } from "../../db/models";
import { Mailer } from "../auth/mailer";

const AGAIN_AFTER_MS = 6 * 60 * 60_000;

@Injectable()
export class SonioxAlert {
  private readonly log = new Logger("SonioxAlert");

  constructor(
    @InjectModel("PlatformState") private readonly state: M<"PlatformState">,
    private readonly mailer: Mailer,
  ) {}

  /** Never throws: a call's report doesn't wait on an email. */
  async stopped({ status, why }: { status?: number; why: string }, now = Date.now()): Promise<void> {
    const credit = status === 402;
    try {
      if (!(await this.claim(credit ? "credit" : "other", now))) return;
      await this.mailer.sendTeamNote(
        credit ? "Minti: Soniox is out of credit, ElevenLabs is hearing calls" : "Minti: Soniox stopped, ElevenLabs is hearing calls",
        [
          "Soniox stopped on a Minti call, so ElevenLabs is turning callers' speech into words instead. Calls carry on.",
          credit ? "To do: top up Soniox and turn on autopay (https://console.soniox.com)." : "To do: nothing if this is the only email. If it keeps coming, check Soniox's status page and our key.",
          `Soniox said: ${why || "nothing"}`,
          "Every new call tries Soniox first, so it goes back by itself once Soniox works. You get at most one of these every 6 hours.",
        ].join("\n\n"),
      );
    } catch (err) {
      this.log.warn(`not sent: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** True for the first call in 6 hours: a recent row doesn't match, and the insert then hits the unique key. */
  private async claim(reason: string, now: number): Promise<boolean> {
    const key = `soniox-alert-${reason}`;
    try {
      await this.state.updateOne({ key, "value.at": { $lt: now - AGAIN_AFTER_MS } }, { $set: { "value.at": now } }, { upsert: true });
      return true;
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return false;
      throw err;
    }
  }
}
