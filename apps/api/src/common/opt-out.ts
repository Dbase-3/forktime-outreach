// Someone asked not to be contacted again (said on a call, or tapped the opt-out link in a text): their number goes on
// the workspace's do-not-call list, the opt-out is recorded, and every campaign still waiting to call them drops them.
// The workspace version moves on too, so a Settings tab opened before can't save over the list (review 2026-12-02).

import { Types } from "mongoose";
import type { M } from "../db/models";

export interface OptOutModels {
  workspaces: M<"Workspace">;
  optOuts: M<"OptOut">;
  contacts: M<"Contact">;
  enrollments: M<"Enrollment">;
}

export async function addToDoNotCall(m: OptOutModels, o: { ws: Types.ObjectId; e164: string; source: "call" | "settings" | "text"; callId?: Types.ObjectId | null; contactId?: Types.ObjectId | null }): Promise<void> {
  await m.workspaces.updateOne({ _id: o.ws }, { $addToSet: { "settings.doNotCall": o.e164 }, $inc: { version: 1 } });
  await m.optOuts.create({ workspaceId: o.ws, e164: o.e164, callId: o.callId ?? undefined, source: o.source });
  const people = await m.contacts.find({ workspaceId: o.ws, phoneE164: o.e164 }, { _id: 1 }).lean();
  const ids = [...new Set([...people.map((p) => String(p._id)), ...(o.contactId ? [String(o.contactId)] : [])])].map((x) => new Types.ObjectId(x));
  if (ids.length) await m.enrollments.updateMany({ workspaceId: o.ws, contactId: { $in: ids }, state: "waiting" }, { $set: { state: "skipped", result: "do_not_call" } });
}
