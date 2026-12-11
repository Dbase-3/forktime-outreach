// One more of something today for a workspace, if it has any left (claimed atomically on the workspace document's
// `callerMessagesSent {day, texts, emails}`). The day is the workspace's own calendar day.

import type { Types } from "mongoose";
import type { M } from "../db/models";

export const dayIn = (zone: string, at = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export async function claimDaily(workspaces: M<"Workspace">, ws: Types.ObjectId, zone: string, kind: "texts" | "emails", cap: number): Promise<boolean> {
  const day = dayIn(zone);
  const fresh = await workspaces.updateOne({ _id: ws, "callerMessagesSent.day": { $ne: day } }, { $set: { callerMessagesSent: { day, texts: kind === "texts" ? 1 : 0, emails: kind === "emails" ? 1 : 0 } } });
  if (fresh.modifiedCount) return true;
  const more = await workspaces.updateOne({ _id: ws, "callerMessagesSent.day": day, [`callerMessagesSent.${kind}`]: { $lt: cap } }, { $inc: { [`callerMessagesSent.${kind}`]: 1 } });
  return more.modifiedCount > 0;
}
