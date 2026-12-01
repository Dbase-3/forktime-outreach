// The Lisna team (owner 2026-12-02): the signed-in people whose email is in LISNA_TEAM_EMAILS. They get
// the routes under /team (number requests: attach a number bought by hand). Not a workspace role: the team
// works across every workspace. test/route-guards.test.ts checks every /team route carries TeamGuard.

import { CanActivate, ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { ENV, type Env } from "../config/env";
import { forbidden, unauthorized } from "./errors";
import type { RequestContext } from "./request";

export function teamEmails(env: Pick<Env, "LISNA_TEAM_EMAILS">): Set<string> {
  return new Set((env.LISNA_TEAM_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export const isTeam = (env: Pick<Env, "LISNA_TEAM_EMAILS">, email: string | undefined) => Boolean(email) && teamEmails(env).has(email!.toLowerCase());

@Injectable()
export class TeamGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: Env) {}

  canActivate(context: ExecutionContext): boolean {
    const ctx = context.switchToHttp().getRequest<{ ctx?: RequestContext }>().ctx;
    if (!ctx) throw unauthorized();
    if (!isTeam(this.env, ctx.email)) throw forbidden("That's for the Lisna team.");
    return true;
  }
}
