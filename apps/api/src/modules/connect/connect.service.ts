// Connecting an AI assistant (Claude, ChatGPT) to a workspace: OAuth 2.1 for public clients, so PKCE is required,
// codes work once, refresh tokens change on every use and people are only ever sent back to an app we know
// (clients.ts). A connection is one person's assistant in ONE workspace they picked; it can do what they can, no
// more, and stops with their membership. Tokens are kept as hashes and open /mcp only, nothing else in the API.

import { createHash, randomBytes } from "node:crypto";
import { HttpException, Inject, Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Types } from "mongoose";
import { z } from "zod";
import { notFound, unprocessable } from "../../common/errors";
import { WorkspaceGuard } from "../../common/guards";
import type { RequestContext } from "../../common/request";
import { ENV, type Env } from "../../config/env";
import type { M } from "../../db/models";
import type { Role } from "../../db/schemas";
import { appAt, clientFromDocument, redirectMatches, type Client } from "./clients";

const CODE_MS = 5 * 60_000;
const ACCESS_S = 3600;
/** Rolling: used at least this often, it never asks to sign in again. */
const REFRESH_MS = 90 * 86_400_000;
/** A refresh token just used still works this long, so a reply lost on the way (or two at once) doesn't sign them out. */
const REUSE_MS = 60_000;
const UNUSED_CLIENT_MS = 30 * 86_400_000;
const CLIENTS_MAX = 20_000;
const USES_PER_PAGE = 10;
export const SCOPE = "workspace";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** OAuth's own error shape, which apps read ("invalid_grant" is what makes them ask for sign-in again). */
const oauthError = (status: number, error: string, description: string) => new HttpException({ error, error_description: description }, status);

/** What an app asks for when it sends someone to the Allow page, as it arrived in the address. */
export const AskSchema = z.object({
  client_id: z.string().max(500).default(""),
  redirect_uri: z.string().max(1000).default(""),
  response_type: z.string().max(40).default(""),
  code_challenge: z.string().max(200).default(""),
  code_challenge_method: z.string().max(20).default(""),
  state: z.string().max(4000).default(""),
  resource: z.string().max(500).default(""),
});
export type Ask = z.infer<typeof AskSchema>;

/**
 * What a connection may do beyond looking, each ticked by the person it belongs to: `build` makes and changes drafts and
 * rehearses them, `publish` changes what real callers hear, `contacts` sees and changes people and sets campaigns up,
 * `call` makes real calls go out (and stops them). Never given by us: a connection made before one existed
 * doesn't have it.
 */
export const PERMISSIONS = ["build", "publish", "contacts", "call"] as const;
export type Permission = (typeof PERMISSIONS)[number];
export const CanSchema = z.object({ can: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length).default([]) });

export interface Caller {
  connectionId: Types.ObjectId;
  workspaceId: Types.ObjectId;
  userId: Types.ObjectId;
  email: string;
  role: Role;
  app: string;
  can: Permission[];
}

@Injectable()
export class ConnectService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("OAuthClient") private readonly clients: M<"OAuthClient">,
    @InjectModel("OAuthGrant") private readonly grants: M<"OAuthGrant">,
    @InjectModel("Connection") private readonly connections: M<"Connection">,
    @InjectModel("ConnectionUse") private readonly uses: M<"ConnectionUse">,
    @InjectModel("User") private readonly users: M<"User">,
    private readonly members: WorkspaceGuard,
  ) {}

  // ---- addresses ----

  /** This API's public address: the OAuth issuer. */
  get base(): string {
    return (this.env.API_PUBLIC_URL ?? (this.env.NODE_ENV === "production" ? "https://api.minti.ai" : `http://localhost:${this.env.PORT}`)).replace(/\/$/, "");
  }
  /** What people paste into Claude. */
  get url(): string {
    return `${this.base}/mcp`;
  }
  /** A page of the web app, for links in answers. */
  page(path: string): string {
    return `${this.env.APP_URL.replace(/\/$/, "")}${path}`;
  }

  resourceMetadata() {
    return { resource: this.url, authorization_servers: [this.base], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "Minti" };
  }

  serverMetadata() {
    return {
      issuer: this.base,
      authorization_endpoint: this.page("/connect"),
      token_endpoint: `${this.base}/oauth/token`,
      registration_endpoint: `${this.base}/oauth/register`,
      revocation_endpoint: `${this.base}/oauth/revoke`,
      scopes_supported: [SCOPE],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
  }

  // ---- the app introduces itself ----

  async register(body: unknown) {
    const got = z.object({ redirect_uris: z.array(z.string().max(1000)).min(1).max(10), client_name: z.string().max(200).optional() }).safeParse(body);
    if (!got.success || !got.data.redirect_uris.every((u) => appAt(u))) throw oauthError(400, "invalid_redirect_uri", "Minti connects to Claude, ChatGPT and programs on your own computer.");
    if ((await this.clients.countDocuments({ expiresAt: { $ne: null } })) >= CLIENTS_MAX) throw oauthError(503, "temporarily_unavailable", "Too many apps are connecting right now. Try again later.");
    const c = await this.clients.create({ clientId: `minti_${randomBytes(16).toString("hex")}`, name: (got.data.client_name ?? "").slice(0, 80), redirectUris: got.data.redirect_uris, expiresAt: new Date(Date.now() + UNUSED_CLIENT_MS) });
    return { client_id: c.clientId, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: c.name, redirect_uris: c.redirectUris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }

  private async client(id: string): Promise<Client | null> {
    if (id.startsWith("https://")) return clientFromDocument(id);
    const c = id ? await this.clients.findOne({ clientId: id }).lean() : null;
    return c ? { id: c.clientId, name: c.name ?? "", redirectUris: c.redirectUris } : null;
  }

  // ---- the Allow page ----

  private back(ask: Ask, values: Record<string, string>): string {
    const u = new URL(ask.redirect_uri);
    for (const [k, v] of Object.entries(values)) u.searchParams.set(k, v);
    if (ask.state) u.searchParams.set("state", ask.state);
    u.searchParams.set("iss", this.base);
    return u.toString();
  }

  /** Who is asking. Unknown app or address: refused here, on our own page. A malformed ask goes back to the app. */
  async check(ask: Ask): Promise<{ app: string; local: boolean; host: string; cancel: string; refused: string | null }> {
    const client = await this.client(ask.client_id);
    const at = client && redirectMatches(client.redirectUris, ask.redirect_uri) ? appAt(ask.redirect_uri, client.name) : null;
    if (!at) throw unprocessable("This link isn't from an app Minti connects to. Go back to it and connect again.");
    const error = this.problem(ask);
    return { ...at, cancel: this.back(ask, { error: "access_denied" }), refused: error ? this.back(ask, { error }) : null };
  }

  private problem(ask: Ask): string | null {
    if (ask.response_type !== "code") return "unsupported_response_type";
    // Not optional: nothing else protects a public client's code.
    if (ask.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(ask.code_challenge)) return "invalid_request";
    if (ask.resource && ask.resource.replace(/\/$/, "") !== this.url && ask.resource.replace(/\/$/, "") !== this.base) return "invalid_target";
    return null;
  }

  /** They pressed Allow, for this workspace: where to send them, with the one-time code. */
  async allow(ws: Types.ObjectId, userId: Types.ObjectId, ask: Ask, can: Permission[] = []): Promise<{ redirect: string }> {
    const { app, refused } = await this.check(ask);
    if (refused) return { redirect: refused };
    if (!ask.client_id.startsWith("https://")) await this.clients.updateOne({ clientId: ask.client_id }, { $set: { expiresAt: null } });
    const code = await this.mint("code", CODE_MS, { userId, workspaceId: ws, clientId: ask.client_id, app, can, redirectUri: ask.redirect_uri, codeChallenge: ask.code_challenge });
    return { redirect: this.back(ask, { code }) };
  }

  // ---- tokens ----

  private async mint(kind: "code" | "access" | "refresh", ms: number, rest: { userId: Types.ObjectId; workspaceId: Types.ObjectId; clientId: string; app?: string | null; can?: Permission[]; connectionId?: Types.ObjectId; redirectUri?: string; codeChallenge?: string }): Promise<string> {
    const raw = `minti_${kind}_${randomBytes(32).toString("base64url")}`;
    await this.grants.create({ hash: sha(raw), kind, expiresAt: new Date(Date.now() + ms), ...rest });
    return raw;
  }

  private async issue(who: { connectionId: Types.ObjectId; userId: Types.ObjectId; workspaceId: Types.ObjectId; clientId: string }) {
    const [access_token, refresh_token] = await Promise.all([this.mint("access", ACCESS_S * 1000, who), this.mint("refresh", REFRESH_MS, who)]);
    return { access_token, token_type: "Bearer", expires_in: ACCESS_S, refresh_token, scope: SCOPE };
  }

  async token(form: Record<string, unknown>) {
    const f = (k: string) => (typeof form[k] === "string" ? (form[k] as string) : "");
    if (f("grant_type") === "authorization_code") return this.exchange(f("code"), f("client_id"), f("redirect_uri"), f("code_verifier"));
    if (f("grant_type") === "refresh_token") return this.refresh(f("refresh_token"), f("client_id"));
    throw oauthError(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  }

  private async exchange(code: string, clientId: string, redirectUri: string, verifier: string) {
    const bad = () => oauthError(400, "invalid_grant", "That code has expired or was used. Connect again.");
    // Taken by the lookup, so the same code sent twice gets nothing.
    const g = await this.grants.findOneAndDelete({ hash: sha(code), kind: "code", expiresAt: { $gt: new Date() } }).lean();
    if (!g || g.clientId !== clientId || g.redirectUri !== redirectUri) throw bad();
    if (createHash("sha256").update(verifier).digest("base64url") !== g.codeChallenge) throw bad();
    if (!(await this.members.roleOf(String(g.userId), String(g.workspaceId)))) throw bad();
    const who = { userId: g.userId, workspaceId: g.workspaceId, clientId };
    const c = await this.connections.create({ ...who, app: g.app ?? "An app", can: g.can ?? [], expiresAt: new Date(Date.now() + REFRESH_MS) });
    return this.issue({ ...who, connectionId: c._id });
  }

  private async refresh(token: string, clientId: string) {
    const bad = () => oauthError(400, "invalid_grant", "This connection has ended. Connect again.");
    const g = await this.grants.findOne({ hash: sha(token), kind: "refresh", clientId, expiresAt: { $gt: new Date() } }).lean();
    if (!g?.connectionId) throw bad();
    const c = await this.connections.findOneAndUpdate({ _id: g.connectionId }, { $set: { expiresAt: new Date(Date.now() + REFRESH_MS) } }).lean();
    if (!c || !(await this.members.roleOf(String(g.userId), String(g.workspaceId)))) throw bad();
    await this.grants.updateOne({ _id: g._id }, { $min: { expiresAt: new Date(Date.now() + REUSE_MS) } });
    return this.issue({ connectionId: g.connectionId, userId: g.userId, workspaceId: g.workspaceId, clientId });
  }

  /** The app says it's done with a token: the whole connection ends (RFC 7009: always answers the same). */
  async revoke(token: unknown): Promise<void> {
    const g = typeof token === "string" ? await this.grants.findOne({ hash: sha(token), kind: { $in: ["access", "refresh"] } }).lean() : null;
    if (g?.connectionId) await this.end(g.connectionId);
  }

  /** Whose request this is, from its Authorization header; null = not signed in (or no longer a member). */
  async caller(authorization: string | undefined): Promise<Caller | null> {
    const token = /^Bearer (minti_access_[A-Za-z0-9_-]+)$/i.exec(authorization ?? "")?.[1];
    if (!token) return null;
    const g = await this.grants.findOne({ hash: sha(token), kind: "access", expiresAt: { $gt: new Date() } }).lean();
    if (!g?.connectionId) return null;
    const [c, user, role] = await Promise.all([this.connections.findById(g.connectionId).lean(), this.users.findById(g.userId).lean(), this.members.roleOf(String(g.userId), String(g.workspaceId))]);
    if (!c || !user || !role) return null;
    return { connectionId: c._id, workspaceId: g.workspaceId, userId: g.userId, email: user.email, role, app: c.app, can: (c.can ?? []) as Permission[] };
  }

  /** The caller as the API's routes know people. */
  contextOf(c: Caller): RequestContext {
    return { userId: c.userId, email: c.email, sessionId: c.connectionId, onlyWorkspace: c.workspaceId };
  }

  // ---- Settings → AI assistants ----

  /** Owners and admins see everyone's; a member sees their own. */
  private seen(ctx: RequestContext) {
    return { workspaceId: ctx.workspaceId!, ...(ctx.role === "member" ? { userId: ctx.userId } : {}) };
  }

  /** Everything connected, and what they did, newest first, a page at a time. */
  async list(ctx: RequestContext, page = 1) {
    const [rows, uses, usesTotal] = await Promise.all([this.connections.find({ ...this.seen(ctx), expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 }).limit(100).lean(), this.uses.find(this.seen(ctx)).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * USES_PER_PAGE).limit(USES_PER_PAGE).lean(), this.uses.countDocuments(this.seen(ctx))]);
    const people = await this.users.find({ _id: { $in: [...rows, ...uses].map((r) => r.userId) } }, { email: 1 }).lean();
    const email = (id: Types.ObjectId) => people.find((p) => String(p._id) === String(id))?.email ?? "";
    return {
      url: this.url,
      connections: rows.map((c) => ({ id: String(c._id), app: c.app, email: email(c.userId), mine: String(c.userId) === String(ctx.userId), can: c.can ?? [], connectedAt: c.createdAt.toISOString(), lastUsedAt: c.lastUsedAt?.toISOString() ?? null })),
      uses: uses.map((u) => ({ id: String(u._id), app: u.app ?? "", email: email(u.userId), mine: String(u.userId) === String(ctx.userId), tool: u.tool, ok: u.ok, at: u.createdAt.toISOString() })),
      usesTotal,
      usesPages: Math.max(1, Math.ceil(usesTotal / USES_PER_PAGE)),
    };
  }

  /** Only their own: nobody gives someone else's assistant more to do. */
  async setCan(ctx: RequestContext, id: Types.ObjectId, can: Permission[]) {
    const c = await this.connections.updateOne({ _id: id, workspaceId: ctx.workspaceId!, userId: ctx.userId }, { $set: { can: [...new Set(can)] } });
    if (!c.matchedCount) throw notFound("That connection");
    return this.list(ctx);
  }

  async disconnect(ctx: RequestContext, id: Types.ObjectId) {
    const c = await this.connections.findOne({ ...this.seen(ctx), _id: id }).lean();
    if (!c) throw notFound("That connection");
    await this.end(c._id);
    return this.list(ctx);
  }

  private async end(id: Types.ObjectId): Promise<void> {
    await Promise.all([this.connections.deleteOne({ _id: id }), this.grants.deleteMany({ connectionId: id })]);
  }

  /** Noted after each thing it did; never in the way of the answer. */
  async used(c: Caller, tool: string, ok: boolean): Promise<void> {
    await Promise.all([
      this.uses.create({ workspaceId: c.workspaceId, connectionId: c.connectionId, userId: c.userId, app: c.app, tool, ok }),
      this.connections.updateOne({ _id: c.connectionId }, { $set: { lastUsedAt: new Date() } }),
    ]);
  }
}
