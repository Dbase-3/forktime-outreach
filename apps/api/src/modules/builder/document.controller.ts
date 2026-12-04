// "Start from a document" and the readiness report (owner 2026-12-03). The build runs as a job; the screen polls it.

import { Body, Controller, Get, HttpCode, Param, Post, Query, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { DOCUMENT_MAX_CHARS } from "@outreach/core/agent-build";
import { ChosenLines, type ChosenLinesT } from "@outreach/core/call-lines";
import { z } from "zod";
import { Ctx } from "../../common/decorators";
import { unprocessable } from "../../common/errors";
import { oid } from "../../common/ids";
import type { RequestContext } from "../../common/request";
import { parse } from "../../common/zod";
import { FileProblem, UPLOADABLE, readFileText } from "../knowledge/read-file";
import { DocumentBuilder } from "./document-builder";

const MAX_UPLOAD = 15 * 1024 * 1024;

/** The opening and closings the owner picked (owner 2026-12-05): `lines`, an object in JSON or a JSON string in a
 *  multipart form. Missing or unreadable → none (the build writes its own). */
export function chosenLinesOf(body: unknown): ChosenLinesT | null {
  const raw = (body as { lines?: unknown } | null)?.lines;
  if (!raw) return null;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return ChosenLines.safeParse(value).data ?? null;
}

@Controller("w/:ws")
export class DocumentController {
  constructor(private readonly builder: DocumentBuilder) {}

  /** A call-script document (multipart `file`: .docx, .pdf, .txt, .md) or its text ({ text, fileName? }) → a build. */
  @Post("agents/from-document")
  @HttpCode(202)
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  async fromDocument(@Ctx() ctx: RequestContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown) {
    let text: string;
    let fileName: string | null = null;
    if (file) {
      fileName = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 200); // multer reads names as latin1
      if (!UPLOADABLE.test(fileName) && !/\.doc$/i.test(fileName)) throw unprocessable("That kind of file can't be read. Use Word (.docx), PDF or a text file.");
      try {
        text = (await readFileText(fileName, file.buffer)).text;
      } catch (err) {
        if (err instanceof FileProblem) throw unprocessable(err.message);
        throw err;
      }
    } else {
      const input = parse(z.object({ text: z.string().max(DOCUMENT_MAX_CHARS, `That's over ${DOCUMENT_MAX_CHARS.toLocaleString("en")} characters. Upload the file instead, or trim the parts that aren't about the calls.`), fileName: z.string().max(200).optional(), lines: z.unknown().optional() }), body ?? {});
      text = input.text;
      fileName = input.fileName ?? null;
    }
    if (text.length > DOCUMENT_MAX_CHARS) throw unprocessable(`That document is over ${DOCUMENT_MAX_CHARS.toLocaleString("en")} characters of text. Trim the parts that aren't about the calls, then try again.`);
    return this.builder.fromDocument(ctx.workspaceId!, ctx.userId, { text, fileName, lines: chosenLinesOf(body) });
  }

  /** Practice calls (and fixes) on an agent that exists. */
  @Post("agents/:id/practice")
  @HttpCode(202)
  practice(@Ctx() ctx: RequestContext, @Param("id") id: string, @Body() body: unknown) {
    // By default the last report's callers are played again (a true before-and-after); `fresh` writes new ones;
    // `only: "failed"` is "Check my fixes": just the calls that went wrong last time, no checks and no fixes.
    const { fresh, only } = parse(z.object({ fresh: z.boolean().optional(), only: z.literal("failed").optional() }), body ?? {});
    return this.builder.practiceAgain(ctx.workspaceId!, ctx.userId, oid(id, "That agent"), { fresh: Boolean(fresh), check: only === "failed" });
  }

  @Get("agent-builds/:id")
  get(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.builder.get(ctx.workspaceId!, oid(id, "That build"));
  }

  /** An agent's builds, latest first (the editor's Readiness). */
  @Get("agent-builds")
  forAgent(@Ctx() ctx: RequestContext, @Query("agentId") agentId: string | undefined) {
    if (!agentId) throw unprocessable("Say which agent.");
    return this.builder.forAgent(ctx.workspaceId!, oid(agentId, "That agent"));
  }
}
