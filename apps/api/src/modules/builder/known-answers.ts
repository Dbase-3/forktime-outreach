// Which of the builder's questions the owner's script, or a document every agent reads (their website), already answers,
// so they aren't asked again (owner 2026-12-25). Jev reads it once; no answer from it = ask them all.

import { Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import type { Types } from "mongoose";
import { alreadyKnown, knownQuestions, ownerQuestion, type OwnerQuestion } from "@outreach/core/owner-answers";
import { jev } from "../../common/jev";
import type { M } from "../../db/models";

/** How much is read: the script whole up to this, then documents while there's room. */
const READ_CHARS = 24_000;

@Injectable()
export class KnownAnswers {
  private readonly log = new Logger("KnownAnswers");

  constructor(@InjectModel("Knowledge") private readonly docs: M<"Knowledge">) {}

  async read(ws: Types.ObjectId, script: string, ids: string[]): Promise<string[]> {
    const questions = ids.map(ownerQuestion).filter((q): q is OwnerQuestion => Boolean(q));
    if (!questions.length) return [];
    const docs = await this.docs.find({ workspaceId: ws, availableToAll: true, status: "ready", deletedAt: null }, { content: 1 }).sort({ updatedAt: -1 }).limit(10).lean();
    const text = [script.trim(), ...docs.map((d) => d.content ?? "")].filter(Boolean).join("\n\n").slice(0, READ_CHARS);
    if (!text) return [];
    const res = await jev({ text }, knownQuestions(questions), 6000);
    if (!res.ok) this.log.warn(`asking everything: ${res.error}`);
    return alreadyKnown(res.answers);
  }
}
