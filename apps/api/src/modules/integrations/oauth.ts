// Signing in with Google or Microsoft to connect a calendar (owner 2026-12-11, AppSumo build step 5). The owner
// presses Connect, signs in at the provider, and comes back to /integrations/oauth/callback with a code; the code
// becomes a refresh token, stored sealed like an API key. Each request to the calendar uses a short-lived access
// token made from it (cached here until a minute before it runs out). Microsoft hands out a new refresh token as it
// goes, so the new one is saved (`onRotate`). The state sent through the sign-in is signed, names the workspace and
// who started it, and lasts 15 minutes.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Env } from "../../config/env";
import { ProviderError } from "./providers";

export type OAuthProvider = "google_calendar" | "outlook";
export const OAUTH_PROVIDERS: OAuthProvider[] = ["google_calendar", "outlook"];
export const isOAuthProvider = (id: string): id is OAuthProvider => OAUTH_PROVIDERS.includes(id as OAuthProvider);

export interface OAuthApp {
  clientId: string;
  clientSecret: string;
}

const NAME: Record<OAuthProvider, string> = { google_calendar: "Google Calendar", outlook: "Outlook Calendar" };

const ENDPOINTS: Record<OAuthProvider, { authorize: string; token: string; scope: string; extra: Record<string, string> }> = {
  // calendarlist.readonly: pick a calendar; freebusy: when they're busy; events: add, move and cancel bookings.
  google_calendar: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: ["openid", "email", "https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.freebusy", "https://www.googleapis.com/auth/calendar.events"].join(" "),
    extra: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
  },
  outlook: {
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope: "openid email offline_access User.Read Calendars.ReadWrite",
    extra: { response_mode: "query", prompt: "select_account" },
  },
};

/** The provider's app keys on this server, or null when it isn't set up (then it isn't offered). */
export function oauthApp(env: Env, provider: OAuthProvider): OAuthApp | null {
  const [id, secret] = provider === "google_calendar" ? [env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET] : [env.MICROSOFT_CLIENT_ID, env.MICROSOFT_CLIENT_SECRET];
  return id && secret ? { clientId: id, clientSecret: secret } : null;
}

/** The calendars this server can connect by signing in. */
export const signInReady = (env: Env) => OAUTH_PROVIDERS.filter((p) => oauthApp(env, p));

/** Where the provider sends the owner back: through the web app's /api/v1 proxy, so it's the app's own address. */
export function redirectUri(env: Env): string {
  return env.OAUTH_REDIRECT_URL || `${env.APP_URL.replace(/\/+$/, "")}/api/v1/integrations/oauth/callback`;
}

export function authorizeUrl(provider: OAuthProvider, app: OAuthApp, redirect: string, state: string): string {
  const e = ENDPOINTS[provider];
  const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirect, response_type: "code", scope: e.scope, state, ...e.extra });
  return `${e.authorize}?${q}`;
}

// --- The signed state -------------------------------------------------------------------------------------------

export interface OAuthState {
  ws: string;
  provider: OAuthProvider;
  /** Who started it (their user id). */
  user: string;
  exp: number;
  nonce: string;
}

const STATE_MS = 15 * 60_000;
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const mac = (key: Buffer, body: string) => createHmac("sha256", key).update(`oauth-state.${body}`).digest("base64url");

export function signState(key: Buffer, s: Omit<OAuthState, "exp" | "nonce">, now = Date.now()): string {
  const body = b64(JSON.stringify({ ...s, exp: now + STATE_MS, nonce: randomBytes(9).toString("base64url") }));
  return `${body}.${mac(key, body)}`;
}

/** The state if it's ours and not run out; null otherwise. */
export function readState(key: Buffer, raw: string, now = Date.now()): OAuthState | null {
  const [body, sig] = String(raw ?? "").split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(mac(key, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as OAuthState;
    return s.exp > now && isOAuthProvider(s.provider) && s.ws && s.user ? s : null;
  } catch {
    return null;
  }
}

// --- Tokens -------------------------------------------------------------------------------------------------------

interface TokenAnswer {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(provider: OAuthProvider, app: OAuthApp, form: Record<string, string>): Promise<TokenAnswer> {
  const e = ENDPOINTS[provider];
  let res: Response;
  try {
    res = await fetch(e.token, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...(provider === "outlook" ? { scope: e.scope } : {}), ...form }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ProviderError(`${NAME[provider]} didn't answer in time.`, 504);
  }
  const json = (await res.json().catch(() => ({}))) as TokenAnswer;
  if (!res.ok || !json.access_token) {
    // invalid_grant: the sign-in was withdrawn (password change, access removed in the account) or ran out.
    if (json.error === "invalid_grant") throw new ProviderError(`${NAME[provider]}'s sign-in has run out or was withdrawn. Connect it again on Integrations.`, 401);
    throw new ProviderError(`${NAME[provider]} refused the sign-in${json.error_description ? ` (${json.error_description.split("\n")[0].slice(0, 200)})` : ""}.`, res.status || 502);
  }
  return json;
}

/** The email in a provider's ID token (straight from the provider over TLS, so read, not re-verified). */
function emailOf(idToken: string | undefined): string | null {
  try {
    const claims = JSON.parse(Buffer.from((idToken ?? "").split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, string>;
    return claims.email || claims.preferred_username || claims.upn || null;
  } catch {
    return null;
  }
}

/** The code from the sign-in → the refresh token and whose account it is. */
export async function exchangeCode(provider: OAuthProvider, app: OAuthApp, redirect: string, code: string): Promise<{ refresh: string; access: string; expiresIn: number; account: string | null }> {
  const t = await tokenRequest(provider, app, { grant_type: "authorization_code", code, redirect_uri: redirect });
  if (!t.refresh_token) throw new ProviderError(`${NAME[provider]} didn't give lasting access. Remove Minti from the account's connected apps and connect again.`, 422);
  remember(t.refresh_token, t.access_token!, t.expires_in ?? 3600);
  return { refresh: t.refresh_token, access: t.access_token!, expiresIn: t.expires_in ?? 3600, account: emailOf(t.id_token) };
}

const cache = new Map<string, { access: string; until: number }>();
function remember(refresh: string, access: string, expiresIn: number) {
  if (cache.size > 500) cache.clear();
  cache.set(refresh, { access, until: Date.now() + (expiresIn - 60) * 1000 });
}

/** A short-lived access token made from a stored refresh token, refreshed as it runs out. */
export class OAuthToken {
  private inFlight: Promise<string> | null = null;

  constructor(
    readonly provider: OAuthProvider,
    private readonly app: OAuthApp,
    private refresh: string,
    private readonly onRotate?: (refresh: string) => Promise<void>,
  ) {}

  async get(): Promise<string> {
    const hit = cache.get(this.refresh);
    if (hit && hit.until > Date.now()) return hit.access;
    this.inFlight ??= this.renew().finally(() => (this.inFlight = null));
    return this.inFlight;
  }

  private async renew(): Promise<string> {
    const t = await tokenRequest(this.provider, this.app, { grant_type: "refresh_token", refresh_token: this.refresh });
    if (t.refresh_token && t.refresh_token !== this.refresh) {
      this.refresh = t.refresh_token;
      await this.onRotate?.(t.refresh_token).catch(() => undefined);
    }
    remember(this.refresh, t.access_token!, t.expires_in ?? 3600);
    return t.access_token!;
  }
}
