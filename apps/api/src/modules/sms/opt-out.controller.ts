// The opt-out link at the end of a marketing text (SmsSender adds "Opt out: app.minti.ai/o/<code>"). The web page
// app/o/[code] reads who it's for, and one tap puts the number on that business's do-not-call list: no more calls or
// texts from it. No sign-in: the random code is the key, and it only ever does that one thing, for that one number.

import { Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Types } from "mongoose";
import { Public } from "../../common/decorators";
import { notFound } from "../../common/errors";
import { addToDoNotCall } from "../../common/opt-out";
import { WorkspaceData } from "../../common/workspace-data";
import type { M } from "../../db/models";

const CODE = /^[A-Za-z0-9_-]{6,24}$/;
/** "•••• ••• 123": enough for them to know it's their number, not enough to learn anyone's. */
const masked = (e164: string) => `•••• ${e164.slice(-3)}`;

@Public()
@Controller("opt-out")
export class OptOutController {
  constructor(
    @InjectModel("OptOutLink") private readonly links: M<"OptOutLink">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
    @InjectModel("OptOut") private readonly optOuts: M<"OptOut">,
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    @InjectModel("Enrollment") private readonly enrollments: M<"Enrollment">,
    private readonly data: WorkspaceData,
  ) {}

  @Get(":code")
  async show(@Param("code") code: string) {
    const link = await this.find(code);
    const settings = await this.data.settings(link.workspaceId as Types.ObjectId);
    const done = (settings.doNotCall ?? []).includes(link.e164);
    return { business: settings.businessName?.trim() || "this business", number: masked(link.e164), done };
  }

  @Post(":code")
  @HttpCode(200)
  async optOut(@Param("code") code: string) {
    const link = await this.find(code);
    const ws = link.workspaceId as Types.ObjectId;
    const settings = await this.data.settings(ws);
    if (!(settings.doNotCall ?? []).includes(link.e164)) {
      await addToDoNotCall({ workspaces: this.workspaces, optOuts: this.optOuts, contacts: this.contacts, enrollments: this.enrollments }, { ws, e164: link.e164, source: "text" });
    }
    await this.links.updateOne({ _id: link._id, usedAt: null }, { $set: { usedAt: new Date() } });
    return { business: settings.businessName?.trim() || "this business", number: masked(link.e164), done: true };
  }

  private async find(code: string) {
    const link = CODE.test(code) ? await this.links.findOne({ code }).lean() : null;
    if (!link) throw notFound("That link");
    return link;
  }
}
