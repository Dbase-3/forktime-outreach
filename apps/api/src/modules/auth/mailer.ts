// Sends sign-in codes. With RESEND_API_KEY it emails through Resend; without
// one (local development) it writes the code to the log instead.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { Resend } from "resend";
import { ENV, type Env } from "../../config/env";
import { ApiError } from "../../common/errors";
import { callBackEmail, callerMessageEmail, callSummaryEmail, codeEmail, inviteEmail, leftMessageEmail, minutesEmail, numberReadyEmail, upgradeAskEmail, type Email } from "./emails";

@Injectable()
export class Mailer {
  private readonly log = new Logger("Mailer");
  private readonly resend: Resend | null;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;
  }

  /** Where the emails' images are served from: the live app, also for local sends (a mail app can't reach localhost). */
  private get assets(): string {
    return this.env.EMAIL_ASSETS_URL || this.env.APP_URL;
  }

  async sendCode(email: string, code: string): Promise<void> {
    if (!this.resend) {
      this.log.warn(`No RESEND_API_KEY: sign-in code for ${email} is ${code}`);
      return;
    }
    await this.send(email, codeEmail({ code, to: email, appUrl: this.assets }));
  }

  async sendInvite(email: string, workspace: string, inviter: string): Promise<void> {
    if (!this.resend) {
      this.log.warn(`No RESEND_API_KEY: invite for ${email} to ${workspace}`);
      return;
    }
    const m = inviteEmail({ to: email, workspace, inviter, appUrl: this.assets });
    // The button goes to this app's own sign-in, wherever it runs.
    await this.send(email, { ...m, html: m.html.split(`${this.assets.replace(/\/$/, "")}/sign-in`).join(`${this.env.APP_URL.replace(/\/$/, "")}/sign-in`) });
  }

  /** Tell whoever asked for a number that it's in their workspace. Never throws: the number is given either way. */
  async sendNumberReady(o: { to: string; workspace: string; display: string; country: string }): Promise<boolean> {
    if (!this.resend) {
      this.log.warn(`No RESEND_API_KEY: number ready for ${o.to} (${o.display})`);
      return false;
    }
    const m = numberReadyEmail({ ...o, appUrl: this.assets });
    // The button goes to this app's own Numbers page, wherever it runs.
    const html = m.html.split(`${this.assets.replace(/\/$/, "")}/numbers`).join(`${this.env.APP_URL.replace(/\/$/, "")}/numbers`);
    return this.send(o.to, { ...m, html }).then(
      () => true,
      () => false,
    );
  }

  /** The minutes email to each owner and admin. Never throws; returns how many went out. */
  async sendMinutes(to: string[], o: Omit<Parameters<typeof minutesEmail>[0], "to" | "appUrl">): Promise<number> {
    if (!this.resend) {
      this.log.warn(`No RESEND_API_KEY: minutes ${o.level} for ${o.workspace} (${o.usedMin}/${o.includedMin}) to ${to.length} people`);
      return 0;
    }
    const app = this.env.APP_URL.replace(/\/$/, "");
    const sent = await Promise.all(
      to.map((email) => {
        const m = minutesEmail({ ...o, to: email, appUrl: this.assets });
        const html = m.html.split(`${this.assets.replace(/\/$/, "")}/settings/billing`).join(`${app}/settings/billing`);
        return this.send(email, { ...m, html }).then(
          () => 1,
          () => 0,
        );
      }),
    );
    return sent.reduce<number>((a, b) => a + b, 0);
  }

  /** "Please call them back" to each owner and admin. Never throws; returns how many went out. */
  async sendCallBack(to: string[], o: Omit<Parameters<typeof callBackEmail>[0], "to" | "appUrl">): Promise<number> {
    if (!this.resend) {
      this.log.warn(`No RESEND_API_KEY: call-back request in ${o.workspace} to ${to.length} people`);
      return 0;
    }
    const app = this.env.APP_URL.replace(/\/$/, "");
    const sent = await Promise.all(
      to.map((email) => {
        const m = callBackEmail({ ...o, to: email, appUrl: this.assets });
        const html = m.html.split(`${this.assets.replace(/\/$/, "")}/calls`).join(`${app}/calls`);
        return this.send(email, { ...m, html }).then(
          () => 1,
          () => 0,
        );
      }),
    );
    return sent.reduce<number>((a, b) => a + b, 0);
  }

  /** "Message from …" to each recipient. Never throws; returns how many went out. */
  async sendLeftMessage(to: string[], o: Omit<Parameters<typeof leftMessageEmail>[0], "to" | "appUrl" | "callUrl"> & { callId: string }): Promise<number> {
    if (!this.resend) {
      this.log.warn(`No RESEND_API_KEY: a caller's message in ${o.workspace} to ${to.length} people`);
      return 0;
    }
    const { callId, ...rest } = o;
    const callUrl = `${this.env.APP_URL.replace(/\/$/, "")}/calls?open=${encodeURIComponent(callId)}`;
    const sent = await Promise.all(
      to.map((email) =>
        this.send(email, leftMessageEmail({ ...rest, to: email, callUrl, appUrl: this.assets })).then(
          () => 1,
          () => 0,
        ),
      ),
    );
    return sent.reduce<number>((a, b) => a + b, 0);
  }

  /** The summary after a call, to each recipient. Never throws; returns how many went out. */
  async sendCallSummary(to: string[], o: Omit<Parameters<typeof callSummaryEmail>[0], "to" | "appUrl" | "callUrl"> & { callId: string }): Promise<number> {
    if (!this.resend) {
      this.log.warn(`No RESEND_API_KEY: call summary in ${o.workspace} to ${to.length} people`);
      return 0;
    }
    const { callId, ...rest } = o;
    const callUrl = `${this.env.APP_URL.replace(/\/$/, "")}/calls?open=${encodeURIComponent(callId)}`;
    const sent = await Promise.all(
      to.map((email) =>
        this.send(email, callSummaryEmail({ ...rest, to: email, appUrl: this.assets, callUrl })).then(
          () => 1,
          () => 0,
        ),
      ),
    );
    return sent.reduce<number>((a, b) => a + b, 0);
  }

  /** "X would like to go live" to each owner and admin. Never throws. */
  async sendUpgradeAsk(to: string[], o: { workspace: string; by: string; what: string }): Promise<number> {
    if (!this.resend) {
      this.log.warn(`No RESEND_API_KEY: upgrade ask in ${o.workspace} to ${to.length} people`);
      return 0;
    }
    const app = this.env.APP_URL.replace(/\/$/, "");
    const sent = await Promise.all(
      to.map((email) => {
        const m = upgradeAskEmail({ ...o, to: email, appUrl: this.assets });
        const html = m.html.split(`${this.assets.replace(/\/$/, "")}/settings/billing`).join(`${app}/settings/billing`);
        return this.send(email, { ...m, html }).then(
          () => 1,
          () => 0,
        );
      }),
    );
    return sent.reduce<number>((a, b) => a + b, 0);
  }

  /**
   * A business's email to someone it spoke with on a call: from the business's name at our sending address, replies
   * to the business. Never throws; null when it went, else why not in a few plain words.
   */
  async sendCallerMessage(o: { to: string; business: string; replyTo: string | null; subject: string; body: string }): Promise<string | null> {
    if (!this.resend) {
      this.log.warn(`No RESEND_API_KEY: an email from ${o.business} to a caller wasn't sent`);
      return "emails aren't set up on this server";
    }
    const address = /<([^>]+)>/.exec(this.env.EMAIL_FROM)?.[1] ?? this.env.EMAIL_FROM;
    const name = o.business.replace(/["<>\r\n]/g, "").slice(0, 80) || "Minti";
    const m = callerMessageEmail({ business: o.business, subject: o.subject, body: o.body, to: o.to });
    const { error } = await this.resend.emails.send({ from: `"${name}" <${address}>`, to: o.to, subject: m.subject, html: m.html, text: m.text, ...(o.replyTo ? { replyTo: o.replyTo } : {}) });
    if (!error) return null;
    this.log.warn(`Caller email refused: ${error.message}`);
    return "the email address was refused";
  }

  /** A plain note to the Minti team (MINTI_TEAM_EMAILS). Never throws: a request is saved either way. */
  async sendTeamNote(subject: string, text: string): Promise<void> {
    const to = (this.env.MINTI_TEAM_EMAILS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!this.resend || !to.length) {
      this.log.warn(`Team note (not emailed): ${subject}`);
      return;
    }
    const html = `<pre style="font:14px/1.5 -apple-system,Segoe UI,sans-serif;white-space:pre-wrap">${text.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!)}</pre>`;
    const { error } = await this.resend.emails.send({ from: this.env.EMAIL_FROM, to, subject, html, text });
    if (error) this.log.warn(`Team note refused: ${error.message}`);
  }

  /** The email provider refused it (often a mistyped or unreachable address): say so plainly, log why. */
  private async send(to: string, m: Email): Promise<void> {
    const { error } = await this.resend!.emails.send({ from: this.env.EMAIL_FROM, to, subject: m.subject, html: m.html, text: m.text });
    if (!error) return;
    this.log.warn(`Email to ${to} refused: ${error.message}`);
    throw new ApiError(502, "email_failed", "We couldn't send an email to that address. Check it and try again.");
  }
}
