// How a connected AI assistant (modules/connect) uses the API: its tools call the same routes the screens do, so
// sign-in, roles, plan limits, checks and version conflicts are the routes' own and can't be skipped. The MCP
// controller, having checked who the token belongs to, issues a ticket for ONE request (its method and full address) as
// that person in that workspace, and AuthGuard takes it. Tickets live in this process for a few seconds and are
// used once, so nothing outside can make or replay one. (One API process, as LiveEvents also assumes.)

import { randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { RequestContext } from "./request";

export const TICKET_HEADER = "x-minti-ticket";
const GOOD_FOR_MS = 10_000;

@Injectable()
export class Tickets {
  private readonly open = new Map<string, { ctx: RequestContext; method: string; path: string; until: number }>();

  /** `path` as it's sent, with its query. */
  issue(ctx: RequestContext, method: string, path: string): string {
    const now = Date.now();
    for (const [k, t] of this.open) if (t.until < now) this.open.delete(k);
    const ticket = randomBytes(32).toString("base64url");
    this.open.set(ticket, { ctx, method, path, until: now + GOOD_FOR_MS });
    return ticket;
  }

  /** The person behind a ticket, once, for the request it was made for. */
  take(ticket: unknown, method: string, path: string): RequestContext | null {
    if (typeof ticket !== "string") return null;
    const t = this.open.get(ticket);
    if (!t) return null;
    this.open.delete(ticket);
    return t.until >= Date.now() && t.method === method && t.path === path ? { ...t.ctx } : null;
  }
}
