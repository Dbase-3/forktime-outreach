// Creating an agent from what the owner typed or uploaded, and rehearsing one (owner 2026-12-03, one path and
// Rehearsal 2026-12-05). Each runs as a job; the screen polls it.

import { Body, Controller, Get, HttpCode, Param, Post, Query, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { DOCUMENT_MAX_CHARS } from "@outreach/core/agent-build";
import { ChosenLines, type ChosenLinesT } from "@outreach/core/call-lines";
import { z } from "zod";
import { setupOf } from "@outreach/core/agent-setup";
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

  /** What the agent should do → a new agent: typed text ({ text }), a document (multipart `file`: .docx, .pdf, .txt,
   *  .md), or both (the file, with what they typed as notes). One path: a document is only another way to give it. */
  @Post("agents/from-document")
  @HttpCode(202)
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  async fromDocument(@Ctx() ctx: RequestContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown) {
    let text: string;
    let fileName: string | null = null;
    const notes = typeof (body as { text?: unknown } | null)?.text === "string" ? String((body as { text: string }).text).trim().slice(0, DOCUMENT_MAX_CHARS) : "";
    if (file) {
      fileName = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 200); // multer reads names as latin1
      if (!UPLOADABLE.test(fileName) && !/\.doc$/i.test(fileName)) throw unprocessable("That kind of file can't be read. Use Word (.docx), PDF or a text file.");
      try {
        text = (await readFileText(fileName, file.buffer)).text;
      } catch (err) {
        if (err instanceof FileProblem) throw unprocessable(err.message);
        throw err;
      }
      if (notes) text = `${text}\n\nAlso from the owner:\n${notes}`;
    } else {
      const input = parse(z.object({ text: z.string().max(DOCUMENT_MAX_CHARS, `That's over ${DOCUMENT_MAX_CHARS.toLocaleString("en")} characters. Upload the file instead, or trim the parts that aren't about the calls.`), fileName: z.string().max(200).optional(), lines: z.unknown().optional(), setup: z.unknown().optional() }), body ?? {});
      text = input.text;
      fileName = input.fileName ?? null;
    }
    if (text.length > DOCUMENT_MAX_CHARS) throw unprocessable(`That document is over ${DOCUMENT_MAX_CHARS.toLocaleString("en")} characters of text. Trim the parts that aren't about the calls, then try again.`);
    const rawSetup = (body as { setup?: unknown } | null)?.setup;
    const setup = setupOf(rawSetup);
    if (rawSetup && !setup) throw unprocessable("The setup didn't come through right. Go back a step and try again.");
    return this.builder.fromDocument(ctx.workspaceId!, ctx.userId, { text, fileName, lines: chosenLinesOf(body), setup });
  }

  /** Rehearse an agent that exists: once per version (409 `rehearsed`), its tools connected (422 `needs_connect`). */
  @Post("agents/:id/practice")
  @HttpCode(202)
  practice(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.builder.practiceAgain(ctx.workspaceId!, ctx.userId, oid(id, "That agent"));
  }

  /** Put the agent back as it was before a rehearsal's improvements (only while nothing has changed since). */
  @Post("agent-builds/:id/undo")
  @HttpCode(200)
  undo(@Ctx() ctx: RequestContext, @Param("id") id: string) {
    return this.builder.undoRehearsal(ctx.workspaceId!, oid(id, "That rehearsal"));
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
