// Every route must be public on purpose, or belong to a workspace (/w/:ws/…),
// or be one of the few personal routes. A new controller that forgets this
// fails here (same idea as forktime-core's route-guards.spec).

import type { INestApplication } from "@nestjs/common";
import { DiscoveryService, MetadataScanner, Reflector } from "@nestjs/core";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { IS_PUBLIC } from "../src/common/decorators";
import { TeamGuard } from "../src/common/team";
import { startApp } from "./helpers";

let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => ({ app, stop } = await startApp()));
afterAll(() => stop());

const PERSONAL = new Set(["/me", "/workspaces", "/connect/check"]);
// The Minti team's routes (every workspace's number requests): signed in AND on MINTI_TEAM_EMAILS (TeamGuard, numbers.test.ts).
const TEAM = /^\/team\//;
const PUBLIC = new Set(["/auth/code", "/auth/verify", "/auth/logout", "/healthz", "/integrations/oauth/callback"]);
// A campaign's link for other apps (GHL): no session; the secret in the path is the key, tested in campaigns-engine.test.ts.
// The opt-out link in a marketing text: the random code is the key and it only adds that number to do-not-call (sms.test.ts).
const KEYED = new Set(["/hooks/campaigns/:token", "/opt-out/:code"]);
// The voice agent's door: public to the session guard, but each request must be signed (RuntimeGuard, tested in voice.test.ts).
// Stripe's events: checked against STRIPE_WEBHOOK_SECRET (billing.test.ts).
const STRIPE = new Set(["/billing/stripe/webhook"]);
// Connecting an AI assistant: OAuth's own public addresses, and /mcp, which checks its own token (connect.test.ts).
const ASSISTANTS = new Set(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/token", "/oauth/revoke", "/mcp"]);
const SIGNED = new Set(["/runtime/inbound", "/runtime/calls/:id", "/runtime/calls/:id/events", "/runtime/calls/:id/search", "/runtime/calls/:id/calendar/times", "/runtime/calls/:id/calendar/book", "/runtime/calls/:id/crm", "/runtime/calls/:id/calendar/mine", "/runtime/calls/:id/calendar/change", "/runtime/calls/:id/transfer", "/runtime/calls/:id/message", "/runtime/calls/:id/referral"]);

it("every route is guarded by sign-in and, where it holds data, by workspace membership", () => {
  const discovery = app.get(DiscoveryService);
  const scanner = app.get(MetadataScanner);
  const reflector = app.get(Reflector);
  const routes: { path: string; isPublic: boolean; team: boolean }[] = [];
  for (const wrapper of discovery.getControllers()) {
    const instance = wrapper.instance as Record<string, unknown>;
    if (!instance || !wrapper.metatype) continue;
    const base = String(Reflect.getMetadata(PATH_METADATA, wrapper.metatype) ?? "").replace(/^\/|\/$/g, "");
    for (const name of scanner.getAllMethodNames(Object.getPrototypeOf(instance))) {
      const handler = instance[name] as object;
      const sub = Reflect.getMetadata(PATH_METADATA, handler);
      if (sub === undefined) continue;
      const path = "/" + [base, String(sub).replace(/^\/|\/$/g, "")].filter(Boolean).join("/");
      const isPublic = Boolean(reflector.getAllAndOverride(IS_PUBLIC, [handler as never, wrapper.metatype as never]));
      const guards = [...(Reflect.getMetadata(GUARDS_METADATA, wrapper.metatype) ?? []), ...(Reflect.getMetadata(GUARDS_METADATA, handler) ?? [])];
      routes.push({ path, isPublic, team: guards.includes(TeamGuard) });
    }
  }
  expect(routes.length).toBeGreaterThan(10);
  const loose = routes.filter((r) => (r.isPublic ? !PUBLIC.has(r.path) && !SIGNED.has(r.path) && !KEYED.has(r.path) && !STRIPE.has(r.path) && !ASSISTANTS.has(r.path) : !(r.path.startsWith("/w/:ws") || PERSONAL.has(r.path) || (TEAM.test(r.path) && r.team))));
  expect(loose).toEqual([]);
});
