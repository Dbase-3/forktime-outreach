// Before a build (owner 2026-12-05): suggestions for the opening and the two closings, and hearing a line in a voice.
//   POST /w/:ws/agent-lines        { brief } | { text } | multipart `file` (a call-script document, `brief` = notes) → suggestions
//   POST /w/:ws/agent-lines/tweak  { brief, kind, text, how } → { text }
//   POST /w/:ws/agent-lines/approach { industry, direction, goal? } → { hooks, gatekeeper, bestTimes } (honest only)
//   POST /w/:ws/agent-lines/say    { voiceId, text, agent?, business?, speed? } → audio/mpeg

import { Body, Controller, HttpCode, Post, Res, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import { z } from "zod";
import { LINE_KINDS, LINE_TWEAKS, sampleLine, type LineKind, type LineTweak } from "@outreach/core/call-lines";
import { BRIEF_MAX } from "@outreach/core/schemas";
import { DOCUMENT_MAX_CHARS } from "@outreach/core/agent-build";
import { Ctx } from "../../common/decorators";
import { unprocessable } from "../../common/errors";
import type { RequestContext } from "../../common/request";
import { parse } from "../../common/zod";
import { FileProblem, UPLOADABLE, readFileText } from "../knowledge/read-file";
import { BillingService } from "../billing/billing.service";
import { LineWriter } from "./line-writer";
import { LineVoice, SAY_MAX_CHARS } from "./line-voice";

const MAX_UPLOAD = 15 * 1024 * 1024;

@Controller("w/:ws/agent-lines")
export class LinesController {
  constructor(private readonly writer: LineWriter, private readonly voice: LineVoice, private readonly billing: BillingService) {}

  @Post()
  @HttpCode(200)
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  async suggest(@Ctx() ctx: RequestContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown) {
    let text: string;
    if (file) {
      const name = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 200);
      if (!UPLOADABLE.test(name) && !/\.doc$/i.test(name)) throw unprocessable("That kind of file can't be read. Use Word (.docx), PDF or a text file.");
      try {
        text = (await readFileText(name, file.buffer)).text;
      } catch (err) {
        if (err instanceof FileProblem) throw unprocessable(err.message);
        throw err;
      }
      const notes = (body as { brief?: unknown } | null)?.brief;
      if (typeof notes === "string" && notes.trim()) text = `${text}\n\nAlso from the owner:\n${notes.trim().slice(0, BRIEF_MAX)}`;
    } else {
      const input = parse(z.object({ brief: z.string().max(BRIEF_MAX).optional(), text: z.string().max(DOCUMENT_MAX_CHARS).optional() }), body ?? {});
      text = (input.brief ?? input.text ?? "").trim();
    }
    if (text.trim().length < 8) throw unprocessable("Say what the agent should do first."); // before it counts as a use
    await this.billing.useAi(ctx.workspaceId!); // one AI use on the free plan, like any AI writing
    return this.writer.suggest(ctx.workspaceId!, text);
  }

  /** Hooks and gatekeeper moves for "Something else" in the step-by-step builder. Small: not counted as an AI use. */
  @Post("approach")
  @HttpCode(200)
  approach(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(z.object({ industry: z.string().trim().min(2).max(120), direction: z.enum(["outbound", "inbound", "both"]), goal: z.string().trim().max(BRIEF_MAX).default("") }), body ?? {});
    return this.writer.approach(ctx.workspaceId!, input);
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
