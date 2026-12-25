// The emails a workspace sends about its calls in a day (summaries and messages share one count), so a busy line can't
// flood an inbox.

import { CALL_EMAILS_PER_DAY } from "@outreach/core/notifications";
import type { Types } from "mongoose";
import type { M } from "../../db/models";

/** The workspace's calendar day in its zone, "YYYY-MM-DD". */
const dayIn = (zone: string, at = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

/** One more email today, if under the day's limit (atomic). */
export async function claimCallEmail(workspaces: M<"Workspace">, ws: Types.ObjectId, zone: string): Promise<boolean> {
  const day = dayIn(zone);
  const fresh = await workspaces.updateOne({ _id: ws, "callEmailsSent.day": { $ne: day } }, { $set: { callEmailsSent: { day, count: 1 } } });
  if (fresh.modifiedCount) return true;
  const more = await workspaces.updateOne({ _id: ws, "callEmailsSent.day": day, "callEmailsSent.count": { $lt: CALL_EMAILS_PER_DAY } }, { $inc: { "callEmailsSent.count": 1 } });
  return more.modifiedCount > 0;
}
