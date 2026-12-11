// Two doors. /w/:ws/…: the owner starts and ends a test call (signed in, a
// member). /runtime/…: the voice agent fetches a call's setup, searches its
// knowledge and reports the call. Those are @Public() for the session guard
// but every request must carry the agent's signature (RuntimeGuard).

import { Body, CanActivate, Controller, ExecutionContext, Get, HttpCode, Inject, Injectable, Param, Post, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { Ctx, Public } from "../../common/decorators";
import { unauthorized } from "../../common/errors";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { NonceBook, SIGNATURE_HEADER, verifyRuntime } from "../../common/runtime-signature";
import { parse } from "../../common/zod";
import { ENV, type Env } from "../../config/env";
import { SmsSender } from "../sms/sms-sender";
import { CallerMessages } from "./caller-messages.service";
import { Referrals } from "./referrals.service";
import { VoiceService } from "./voice.service";

@Injectable()
export class RuntimeGuard implements CanActivate {
  private readonly nonces = new NonceBook();
  constructor(@Inject(ENV) private readonly env: Env) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { rawBody?: Buffer }>();
    const key = this.env.AGENT_RUNTIME_KEY;
    const path = req.originalUrl.split("?")[0];
    if (!key || !verifyRuntime(key, req.header(SIGNATURE_HEADER), req.method, path, req.rawBody ?? "", this.nonces)) throw unauthorized();
    return true;
  }
}

@Controller("w/:ws")
export class TestCallsController {
  constructor(
    private readonly voice: VoiceService,
    private readonly sms: SmsSender,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** What this server can send callers (the editor's Texts and emails card says when it can't). */
  @Get("caller-messages")
  callerMessages() {
    const texts = this.sms.ready;
    return { texts: texts.everywhere, textsAustralia: texts.australia, emails: Boolean(this.env.RESEND_API_KEY) };
  }

  @Post("agents/:id/test-call")
  start(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const { contactId } = parse(z.object({ contactId: z.string().max(64).nullable().default(null) }), body ?? {});
    return this.voice.startTest(ctx.workspaceId!, oid(id, "That agent"), { id: ctx.userId, email: ctx.email }, contactId);
  }

  /** Ring a real phone from the Minti line with the agent's draft (owner 2026-11-28). */
  @Post("agents/:id/phone-call")
  phone(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    const o = parse(z.object({ to: z.string().trim().min(5).max(30), contactId: z.string().max(64).nullable().default(null) }), body ?? {});
    return this.voice.startPhone(ctx.workspaceId!, oid(id, "That agent"), { id: ctx.userId, email: ctx.email }, o);
  }

  @Post("calls/:id/hang-up")
  @HttpCode(200)
  hangUp(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.voice.hangUp(ctx.workspaceId!, oid(id, "That call"));
  }
}

/**
 * A call to a bought number has arrived (the agent asks, signed like every runtime request): which call
 * it is, or that nobody answers it. `to` is the number they called, `from` theirs ("" when hidden).
 */
@Public()
@UseGuards(RuntimeGuard)
@Controller("runtime/inbound")
export class InboundController {
  constructor(private readonly voice: VoiceService) {}

  @Post()
  @HttpCode(200)
  start(@Body() body: unknown) {
    const o = parse(z.object({ to: z.string().trim().min(5).max(40), from: z.string().trim().max(40).default(""), room: z.string().trim().min(1).max(120) }), body);
    return this.voice.startInbound(o);
  }
}

@Public()
@UseGuards(RuntimeGuard)
@Controller("runtime/calls/:id")
export class RuntimeController {
  constructor(
    private readonly voice: VoiceService,
    private readonly messages: CallerMessages,
    private readonly referrals: Referrals,
  ) {}

  @Get()
  setup(@Param("id") id: string) {
    return this.voice.runtimeConfig(callIdOf(id));
  }

  @Post("events")
  @HttpCode(200)
  events(@Param("id") id: string, @Body() body: unknown) {
    return this.voice.applyEvents(callIdOf(id), body);
  }

  @Post("calendar/times")
  @HttpCode(200)
  times(@Param("id") id: string, @Body() body: unknown) {
    return this.voice.freeTimes(callIdOf(id), body);
  }

  @Post("calendar/book")
  @HttpCode(200)
  async book(@Param("id") id: string, @Body() body: unknown) {
    const callId = callIdOf(id);
    const r = await this.voice.book(callId, body);
    if (!r.ok || !r.when) return r;
    // The agent's "after every booking" text / email goes now (owner 2026-12-12); the model hears whether it went.
    const email = typeof (body as { email?: unknown })?.email === "string" ? String((body as { email: string }).email).trim().toLowerCase() : "";
    const note = await this.messages.afterBooking(callId, r.when, email).catch(() => "");
    return note ? { ...r, text: `${r.text} ${note}` } : r;
  }

  @Post("calendar/mine")
  @HttpCode(200)
  mine(@Param("id") id: string, @Body() body: unknown) {
    return this.voice.myBookings(callIdOf(id), body);
  }

  @Post("calendar/change")
  @HttpCode(200)
  change(@Param("id") id: string, @Body() body: unknown) {
    return this.voice.changeBooking(callIdOf(id), body);
  }

  @Post("crm")
  @HttpCode(200)
  crm(@Param("id") id: string, @Body() body: unknown) {
    return this.voice.crmStep(callIdOf(id), body);
  }

  /** Put the caller through to one of the agent's people (live transfer): resolves once they answer, or why not. */
  @Post("transfer")
  @HttpCode(200)
  transfer(@Param("id") id: string, @Body() body: unknown) {
    return this.voice.transfer(callIdOf(id), body);
  }

  /** Send the caller one of the agent's texts or emails: always words for the model, and a transcript line. */
  @Post("message")
  @HttpCode(200)
  message(@Param("id") id: string, @Body() body: unknown) {
    return this.messages.send(callIdOf(id), body);
  }

  /** A number someone gave for the person we need: saved as a contact, queued in the campaign. Always words for the model. */
  @Post("referral")
  @HttpCode(200)
  referral(@Param("id") id: string, @Body() body: unknown) {
    return this.referrals.save(callIdOf(id), body);
  }

  @Post("search")
  @HttpCode(200)
  search(@Param("id") id: string, @Body() body: unknown) {
    const { query } = parse(z.object({ query: z.string().min(1).max(300) }), body);
    return this.voice.search(callIdOf(id), query);
  }
}

const callIdOf = (id: string): Types.ObjectId => oid(id, "That call");
