// Which apps may connect to a workspace, and where they may be sent back to. Anyone can start a sign-in with a
// made-up client, so the return address is the protection: only these apps' own callbacks, or a program on the
// person's own computer (Claude Code). The app's name on the Allow page comes from that address, never from what
// the client calls itself. Requirements: claude.com/docs/connectors/building/authentication and
// developers.openai.com/apps-sdk/build/auth (read 2026-12-29).

const HOSTED: { app: string; redirect: (u: URL) => boolean }[] = [
  { app: "Claude", redirect: (u) => (u.hostname === "claude.ai" || u.hostname === "claude.com") && u.pathname === "/api/mcp/auth_callback" },
  { app: "ChatGPT", redirect: (u) => u.hostname === "chatgpt.com" && (u.pathname === "/connector_platform_oauth_redirect" || /^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(u.pathname)) },
];
/** Who may give the address of a document describing them as their client id (never fetched from anywhere else). */
const DOCUMENT_HOSTS = new Set(["claude.ai", "claude.com", "anthropic.com", "chatgpt.com"]);
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface Client {
  id: string;
  name: string;
  redirectUris: string[];
}

function read(uri: string): URL | null {
  try {
    const u = new URL(uri);
    return u.username || u.password || u.hash ? null : u;
  } catch {
    return null;
  }
}

const isLocal = (u: URL) => u.protocol === "http:" && LOCAL.has(u.hostname);

/** What's on the other end of a return address, or null when it isn't one we send people to. */
export function appAt(uri: string, clientName = ""): { app: string; local: boolean; host: string } | null {
  const u = read(uri);
  if (!u) return null;
  if (isLocal(u)) return { app: clientName.replace(/[^\p{L}\p{N} ._()-]/gu, "").trim().slice(0, 40) || "A program", local: true, host: u.hostname };
  if (u.protocol !== "https:" || u.port) return null;
  const known = HOSTED.find((h) => h.redirect(u));
  return known ? { app: known.app, local: false, host: u.hostname } : null;
}

/** Is it one of the client's own addresses? A local program's port changes each time, so it's ignored (RFC 8252). */
export function redirectMatches(registered: string[], uri: string): boolean {
  if (!appAt(uri)) return false;
  if (registered.includes(uri)) return true;
  const u = read(uri)!;
  if (!isLocal(u)) return false;
  return registered.some((r) => {
    const l = read(r);
    return Boolean(l && isLocal(l) && l.pathname === u.pathname);
  });
}

const DOC_FOR_MS = 10 * 60_000;
const docs = new Map<string, { client: Client; until: number }>();

/** A client whose id is the address of a document about it (OAuth Client ID Metadata Document). */
export async function clientFromDocument(id: string): Promise<Client | null> {
  const u = read(id);
  if (!u || u.protocol !== "https:" || u.port || !DOCUMENT_HOSTS.has(u.hostname)) return null;
  const hit = docs.get(id);
  if (hit && hit.until > Date.now()) return hit.client;
  try {
    const res = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > 64_000) return null;
    const doc = JSON.parse(text) as { client_id?: unknown; client_name?: unknown; redirect_uris?: unknown };
    if (doc.client_id !== id || !Array.isArray(doc.redirect_uris)) return null;
    const client = { id, name: String(doc.client_name ?? "").slice(0, 80), redirectUris: doc.redirect_uris.map(String) };
    if (docs.size > 200) docs.clear();
    docs.set(id, { client, until: Date.now() + DOC_FOR_MS });
    return client;
  } catch {
    return null;
  }
}
