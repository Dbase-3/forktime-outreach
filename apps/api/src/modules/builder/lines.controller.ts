// Before a build (owner 2026-12-05): suggestions for the opening and the two closings, and hearing a line in a voice.
//   POST /w/:ws/agent-lines        { brief, only? } | { text } | multipart `file` (a call-script document, `brief` = notes) → suggestions
//                                  (`only`: "openings" (the builder's welcome) or "closings" (after Review, not an AI use))
//   POST /w/:ws/agent-lines/known  { text, ask } or multipart → { known } (questions the script already answers)
//   POST /w/:ws/agent-lines/tweak  { brief, kind, text, how } → { text }
//   POST /w/:ws/agent-lines/hooks  { who, direction, goal?, brief, people, have, round } → { hooks } (honest only)
//   POST /w/:ws/agent-lines/say    { voiceId, text, agent?, business?, speed? } → audio/mpeg

import { Body, Controller, HttpCode, Post, Res, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import { z } from "zod";
import { LINE_KINDS, LINE_TWEAKS, sampleLine, type LineKind, type LineTweak } from "@outreach/core/call-lines";
import { BRIEF_MAX } from "@outreach/core/schemas";
import { GOAL_IDS } from "@outreach/core/agent-setup";
import { DOCUMENT_MAX_CHARS } from "@outreach/core/agent-build";
import { Ctx } from "../../common/decorators";
import { unprocessable } from "../../common/errors";
import type { RequestContext } from "../../common/request";
import { parse } from "../../common/zod";
import { FileProblem, UPLOADABLE, readFileText } from "../knowledge/read-file";
import { BillingService } from "../billing/billing.service";
import { KnownAnswers } from "./known-answers";
import { LineWriter } from "./line-writer";
import { LineVoice, SAY_MAX_CHARS } from "./line-voice";

const MAX_UPLOAD = 15 * 1024 * 1024;

/** An uploaded script's words; 422 when it can't be read. */
async function fileText(file: Express.Multer.File): Promise<string> {
  const name = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 200);
  if (!UPLOADABLE.test(name) && !/\.doc$/i.test(name)) throw unprocessable("That kind of file can't be read. Use Word (.docx), PDF or a text file.");
  try {
    return (await readFileText(name, file.buffer)).text;
  } catch (err) {
    if (err instanceof FileProblem) throw unprocessable(err.message);
    throw err;
  }
}

@Controller("w/:ws/agent-lines")
export class LinesController {
  constructor(private readonly writer: LineWriter, private readonly voice: LineVoice, private readonly billing: BillingService, private readonly known: KnownAnswers) {}

  @Post()
  @HttpCode(200)
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  async suggest(@Ctx() ctx: RequestContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown) {
    let text: string;
    const only = parse(z.object({ only: z.enum(["openings", "closings"]).optional() }).passthrough(), body ?? {}).only;
    if (file) {
      text = await fileText(file);
      const notes = (body as { brief?: unknown } | null)?.brief;
      if (typeof notes === "string" && notes.trim()) text = `${text}\n\nAlso from the owner:\n${notes.trim().slice(0, BRIEF_MAX)}`;
    } else {
      const input = parse(z.object({ brief: z.string().max(BRIEF_MAX).optional(), text: z.string().max(DOCUMENT_MAX_CHARS).optional() }), body ?? {});
      text = (input.brief ?? input.text ?? "").trim();
    }
    if (text.trim().length < 8) throw unprocessable("Say what the agent should do first."); // before it counts as a use
    // One AI use on the free plan, like any AI writing; the endings after the builder's welcome are the same use.
    if (only !== "closings") await this.billing.useAi(ctx.workspaceId!);
    return this.writer.suggest(ctx.workspaceId!, text, only);
  }

  /** Which of the builder's questions the script or a document every agent reads already answers: { text, ask } or multipart → { known }. Small: not an AI use. */
  @Post("known")
  @HttpCode(200)
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  async already(@Ctx() ctx: RequestContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown) {
    const input = parse(z.object({ text: z.string().max(DOCUMENT_MAX_CHARS).default(""), ask: z.string().max(600) }), body ?? {});
    const script = [file ? await fileText(file) : "", input.text].filter(Boolean).join("\n\n");
    return { known: await this.known.read(ctx.workspaceId!, script, input.ask.split(",")) };
  }

  /** More hook ideas for the builder's Hook & welcome step. Small: not counted as an AI use. */
  @Post("hooks")
  @HttpCode(200)
  hooks(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(
      z.object({
        who: z.string().trim().min(2).max(120),
        direction: z.enum(["outbound", "inbound", "both"]),
        goal: z.enum(GOAL_IDS).nullable().default(null),
        brief: z.string().trim().max(BRIEF_MAX).default(""),
        people: z.array(z.string().trim().max(60)).max(6).default([]),
        have: z.array(z.string().trim().max(400)).max(20).default([]),
        round: z.number().int().min(0).max(99).default(0),
      }),
      body ?? {},
    );
    return this.writer.hookIdeas(ctx.workspaceId!, input);
  }

  /** One picked line, changed: { brief, kind, text, how } → { text }. Cheap and small: not counted as an AI use. */
  @Post("tweak")
  @HttpCode(200)
  tweak(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(
      z.object({ brief: z.string().max(DOCUMENT_MAX_CHARS), kind: z.enum(LINE_KINDS as [LineKind, ...LineKind[]]), text: z.string().trim().min(2).max(SAY_MAX_CHARS), how: z.enum(Object.keys(LINE_TWEAKS) as [LineTweak, ...LineTweak[]]) }),
      body ?? {},
    );
    return this.writer.tweak(ctx.workspaceId!, input.brief, input.kind, input.text, input.how);
  }

  @Post("say")
  @HttpCode(200)
  async say(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res() res: Response) {
    const input = parse(
      z.object({ voiceId: z.string().max(80), text: z.string().trim().min(1).max(SAY_MAX_CHARS), agent: z.string().max(60).default("Ava"), business: z.string().max(120).default(""), speed: z.number().min(0.5).max(2).optional() }),
      body ?? {},
    );
    const words = sampleLine(input.text, { agent: input.agent, business: input.business || "our business" });
    const audio = await this.voice.say(String(ctx.workspaceId), input.voiceId, words, input.speed);
    res.setHeader("content-type", "audio/mpeg");
    res.setHeader("cache-control", "private, max-age=3600");
    res.send(audio);
  }
}
