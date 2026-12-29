// Connecting an AI assistant to a workspace, and what it can and can't reach. The sign-in is played as the app
// plays it: register, the Allow page, the code, the tokens, then tools over POST /mcp.

import { createHash, randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import request from "supertest";
import { TICKET_HEADER, Tickets } from "../src/common/tickets";
import { appAt, redirectMatches } from "../src/modules/connect/clients";
import { TOOLS } from "../src/modules/connect/mcp.controller";
import { signIn, startApp, withWorkspace } from "./helpers";

let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => ({ app, stop } = await startApp()));
afterAll(() => stop());

type Agent = Awaited<ReturnType<typeof signIn>>;
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const http = () => request(app.getHttpServer());
const model = (name: string) => app.get(getModelToken(name));

async function ask(redirect_uri = CLAUDE, more: Record<string, string> = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const reg = await http().post("/oauth/register").send({ redirect_uris: [redirect_uri], client_name: "Claude" }).expect(201);
  return { verifier, params: { client_id: reg.body.client_id as string, redirect_uri, response_type: "code", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s1", ...more } };
}
const swap = (body: Record<string, string>) => http().post("/oauth/token").type("form").send(body);

async function connect(agent: Agent, ws: string, can?: string[]) {
  const { verifier, params } = await ask();
  const { body } = await agent.post(`${ws}/connections`).send({ ...params, ...(can ? { can } : {}) }).expect(200);
  const back = new URL(body.redirect);
  const code = back.searchParams.get("code")!;
  const form = { grant_type: "authorization_code", code, client_id: params.client_id, redirect_uri: params.redirect_uri, code_verifier: verifier };
  const tokens = await swap(form).expect(200);
  return { back, form, client_id: params.client_id, access: tokens.body.access_token as string, refresh: tokens.body.refresh_token as string };
}
const rpc = (token: string | null, method: string, params?: unknown) => {
  const r = http().post("/mcp");
  if (token) r.set("Authorization", `Bearer ${token}`);
  return r.send({ jsonrpc: "2.0", id: 1, method, params });
};
async function use(token: string, name: string, args: unknown = {}) {
  const { body } = await rpc(token, "tools/call", { name, arguments: args }).expect(200);
  const text = body.result.content[0].text as string;
  return { error: Boolean(body.result.isError), text, data: body.result.isError ? null : JSON.parse(text) };
}

describe("where an app may send people back to", () => {
  it("knows Claude, ChatGPT and programs on the person's own computer, by address and not by what they call themselves", () => {
    expect(appAt(CLAUDE, "Evil")).toMatchObject({ app: "Claude", local: false });
    expect(appAt("https://chatgpt.com/connector_platform_oauth_redirect")).toMatchObject({ app: "ChatGPT" });
    expect(appAt("https://chatgpt.com/connector/oauth/abc_123")).toMatchObject({ app: "ChatGPT" });
    expect(appAt("http://localhost:3118/callback", "Claude Code")).toMatchObject({ app: "Claude Code", local: true });
  });
  it("sends nobody anywhere else", () => {
    for (const bad of ["https://evil.com/api/mcp/auth_callback", "https://claude.ai.evil.com/api/mcp/auth_callback", "https://claude.ai/other", "http://claude.ai/api/mcp/auth_callback", "https://claude.ai:444/api/mcp/auth_callback", "https://claude.ai@evil.com/api/mcp/auth_callback", "https://u:p@claude.ai/api/mcp/auth_callback", "https://localhost/callback", "javascript:alert(1)", "https://chatgpt.com/connector/oauth/../../x", ""]) expect(appAt(bad)).toBeNull();
  });
  it("lets a local program's port change, not its path", () => {
    expect(redirectMatches(["http://localhost/callback"], "http://127.0.0.1:5123/callback")).toBe(true);
    expect(redirectMatches(["http://localhost/callback"], "http://localhost:5123/other")).toBe(false);
    expect(redirectMatches([CLAUDE], "https://claude.com/api/mcp/auth_callback")).toBe(false);
  });
});

describe("connecting", () => {
  it("tells an app with no token how to sign in", async () => {
    const res = await rpc(null, "initialize").expect(401);
    const at = /resource_metadata="([^"]+)"/.exec(res.headers["www-authenticate"])![1];
    const resource = await http().get(new URL(at).pathname).expect(200);
    const server = await http().get("/.well-known/oauth-authorization-server").expect(200);
    expect(resource.body.authorization_servers).toEqual([server.body.issuer]);
    expect(server.body.code_challenge_methods_supported).toEqual(["S256"]);
    await http().get("/mcp").expect(401);
  });

  it("goes from Allow to a working connection, in the workspace that was picked", async () => {
    const { agent, ws } = await withWorkspace(app, "ana@a.com", { name: "Ana Motors" });
    const c = await connect(agent, ws);
    expect(c.back.origin + c.back.pathname).toBe(CLAUDE);
    expect(c.back.searchParams.get("state")).toBe("s1");
    expect(c.back.searchParams.get("iss")).toBeTruthy();
    const init = await rpc(c.access, "initialize", { protocolVersion: "2025-06-18" }).expect(200);
    expect(init.body.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "minti" } });
    expect((await use(c.access, "get_workspace")).data).toMatchObject({ business: "Ana Motors", signed_in_as: { email: "ana@a.com", role: "owner" } });
  });

  it("works each code once, and only with the secret it was asked with", async () => {
    const { agent, ws } = await withWorkspace(app, "once@a.com");
    const c = await connect(agent, ws);
    expect((await swap(c.form).expect(400)).body.error).toBe("invalid_grant");
    const other = await ask();
    const { body } = await agent.post(`${ws}/connections`).send(other.params).expect(200);
    const code = new URL(body.redirect).searchParams.get("code")!;
    await swap({ grant_type: "authorization_code", code, client_id: other.params.client_id, redirect_uri: CLAUDE, code_verifier: "x".repeat(43) }).expect(400);
  });

  it("refuses unknown apps, missing PKCE and another service's address", async () => {
    const { agent, ws } = await withWorkspace(app, "strict@a.com");
    await http().post("/oauth/register").send({ redirect_uris: ["https://evil.com/cb"] }).expect(400);
    await agent.post("/connect/check").send({ client_id: "nobody", redirect_uri: CLAUDE }).expect(422);
    const { params } = await ask();
    await agent.post(`${ws}/connections`).send({ ...params, redirect_uri: "https://evil.com/cb" }).expect(422);
    for (const [change, error] of [[{ code_challenge: "" }, "invalid_request"], [{ code_challenge_method: "plain" }, "invalid_request"], [{ response_type: "token" }, "unsupported_response_type"], [{ resource: "https://other.com/mcp" }, "invalid_target"]] as const) {
      const { body } = await agent.post(`${ws}/connections`).send({ ...params, ...change }).expect(200);
      const back = new URL(body.redirect);
      expect([back.searchParams.get("error"), back.searchParams.get("code")]).toEqual([error, null]);
    }
    await http().post("/connect/check").send(params).expect(401); // the Allow page needs a signed-in person
  });

  it("can't be allowed into a workspace the person isn't in", async () => {
    const { ws } = await withWorkspace(app, "mine@a.com");
    const stranger = await signIn(app, "stranger@a.com");
    await stranger.post(`${ws}/connections`).send((await ask()).params).expect(403);
  });

  it("renews, and an old refresh token stops soon after", async () => {
    const { agent, ws } = await withWorkspace(app, "renew@a.com");
    const c = await connect(agent, ws);
    const form = { grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.client_id };
    const next = await swap(form).expect(200);
    await rpc(next.body.access_token, "ping").expect(200);
    await swap(form).expect(200); // a reply lost on the way: still good for a minute
    await model("OAuthGrant").updateMany({ kind: "refresh", expiresAt: { $lt: new Date(Date.now() + 120_000) } }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    expect((await swap(form).expect(400)).body.error).toBe("invalid_grant");
    await swap({ ...form, refresh_token: next.body.refresh_token, client_id: "someone-else" }).expect(400);
  });
});

describe("what a connection can reach", () => {
  it("lists tools that say what they are, and everything that changes something needs a permission", async () => {
    const { agent, ws } = await withWorkspace(app, "tools@a.com");
    const { access } = await connect(agent, ws);
    const { body } = await rpc(access, "tools/list").expect(200);
    expect(body.result.tools).toHaveLength(TOOLS.length);
    for (const t of body.result.tools) {
      expect(t.name).toMatch(/^[a-z_]{3,64}$/);
      expect(t.title && t.description).toBeTruthy();
      expect(t.inputSchema.type).toBe("object");
      const own = TOOLS.find((x) => x.name === t.name)!;
      expect(t.annotations.readOnlyHint).toBe(own.reads);
      // Contacts are customers' own details, so reading them is asked for too.
      expect(Boolean(own.needs)).toBe(!own.reads || own.needs === "contacts");
      if (own.reads) expect(own.replaces).toBeFalsy();
    }
  });

  it("reads every part of a workspace with things in it, without naming our suppliers", async () => {
    const { agent, ws } = await withWorkspace(app, "full@a.com", { sample: true });
    const { access } = await connect(agent, ws);
    const all: string[] = [];
    const read = async (name: string, args = {}) => {
      const r = await use(access, name, args);
      expect([name, r.error ? r.text : false]).toEqual([name, false]);
      all.push(r.text);
      return r.data;
    };
    await read("get_workspace");
    const { agents } = await read("list_agents");
    const { calls, total } = await read("list_calls", { page: 1 });
    const { campaigns } = await read("list_campaigns");
    expect([agents.length, calls.length, campaigns.length].every((n) => n > 0)).toBe(true);
    expect(calls.length).toBe(Math.min(25, total));
    const booked = await read("list_calls", { outcome: "Meeting booked" });
    expect(booked.total).toBeGreaterThan(0);
    expect(booked.calls.every((c: { outcome: string }) => c.outcome === "Meeting booked")).toBe(true);
    const one = await read("get_agent", { agent_id: agents[0].id });
    expect(one.workflow).toMatch(/^\[/);
    const spoken = calls.find((c: { summary: string | null }) => c.summary);
    expect((await read("get_call", { call_id: spoken.id })).transcript.length).toBeGreaterThan(0);
    expect((await read("get_campaign", { campaign_id: campaigns[0].id })).setup.length).toBeGreaterThan(0);
    expect((await read("get_results", { period: "90d" })).now.calls).toBeGreaterThan(0);
    expect(all.join("\n")).not.toMatch(/telnyx|livekit|elevenlabs|soniox|fish ?audio|anthropic|voiceId/i);
  });

  it("stays in its own workspace, even for someone who is in two", async () => {
    const one = await withWorkspace(app, "two@a.com", { name: "First" });
    const second = await one.agent.post("/workspaces").send({ name: "Second", timezone: "Australia/Sydney", sample: false }).expect(201);
    const agentThere = await one.agent.post(`/w/${second.body.id}/agents`).send({ name: "Hidden" }).expect(201);
    const { access } = await connect(one.agent, one.ws);
    expect((await use(access, "list_agents")).data.agents).toEqual([]);
    expect(await use(access, "get_agent", { agent_id: agentThere.body.id })).toMatchObject({ error: true, text: expect.stringContaining("isn't here") });
    const tickets = app.get(Tickets);
    const member = await model("User").findOne({ email: "two@a.com" }).lean();
    const path = `/w/${second.body.id}/agents`;
    const first = one.id;
    const t = tickets.issue({ userId: member._id, email: member.email, sessionId: member._id, onlyWorkspace: first as never }, "GET", path);
    await http().get(path).set(TICKET_HEADER, t).expect(403);
  });

  it("opens nothing but /mcp with its token, and takes only ids as ids", async () => {
    const { agent, ws } = await withWorkspace(app, "token@a.com");
    const { access } = await connect(agent, ws);
    await http().get(`${ws}/agents`).set("Authorization", `Bearer ${access}`).expect(401);
    await http().get("/me").set("Cookie", `ft_session=${access}`).expect(401);
    for (const bad of ["../billing", "..%2Fbilling", "x"]) expect(await use(access, "get_agent", { agent_id: bad })).toMatchObject({ error: true, text: expect.stringContaining("isn't an id") });
    expect(await use(access, "list_agents", { workspace: "other" })).toMatchObject({ error: true });
  });

  it("uses a ticket once, for the one request it was made for", async () => {
    const { ws, id } = await withWorkspace(app, "ticket@a.com");
    const who = await model("User").findOne({ email: "ticket@a.com" }).lean();
    const ctx = { userId: who._id, email: who.email, sessionId: who._id, onlyWorkspace: id as never };
    const t = app.get(Tickets).issue(ctx, "GET", `${ws}/agents`);
    await http().get(`${ws}/agents`).set(TICKET_HEADER, t).expect(200);
    await http().get(`${ws}/agents`).set(TICKET_HEADER, t).expect(401);
    const other = app.get(Tickets).issue(ctx, "GET", `${ws}/agents`);
    await http().get(`${ws}/contacts/lists`).set(TICKET_HEADER, other).expect(401);
    await http().get(`${ws}/agents`).set(TICKET_HEADER, "made-up").expect(401);
    // Its query is part of the request it was made for.
    const asked = app.get(Tickets).issue(ctx, "GET", `${ws}/agent-builds?agentId=${id}`);
    await http().get(`${ws}/agent-builds?agentId=${"a".repeat(24)}`).set(TICKET_HEADER, asked).expect(401);
  });

  it("slows a connection that asks too much", async () => {
    const { agent, ws } = await withWorkspace(app, "fast@a.com");
    const { access } = await connect(agent, ws);
    let last = { error: false, text: "" };
    for (let i = 0; i < 61; i++) last = await use(access, "list_agents");
    expect(last).toMatchObject({ error: true, text: expect.stringContaining("Wait a minute") });
  });
});

describe("Settings → AI assistants", () => {
  it("shows what's connected and what it did, and ends it at once", async () => {
    const { agent, ws } = await withWorkspace(app, "settings@a.com");
    const c = await connect(agent, ws);
    await use(c.access, "list_agents");
    const { body } = await agent.get(`${ws}/connections`).expect(200);
    expect(body.url).toMatch(/\/mcp$/);
    expect(body.connections).toMatchObject([{ app: "Claude", email: "settings@a.com", mine: true, lastUsedAt: expect.any(String) }]);
    expect(body.uses).toMatchObject([{ tool: "list_agents", ok: true }]);
    await agent.delete(`${ws}/connections/${body.connections[0].id}`).expect(200);
    await rpc(c.access, "ping").expect(401);
    await swap({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.client_id }).expect(400);
  });

  it("pages through what it did, newest first", async () => {
    const { agent, ws, id } = await withWorkspace(app, "pages@a.com");
    const userId = (await model("User").findOne({ email: "pages@a.com" }).lean())._id;
    await model("ConnectionUse").insertMany(Array.from({ length: 23 }, (_, i) => ({ workspaceId: id, connectionId: id, userId, app: "Claude", tool: `t${i}`, ok: true, createdAt: new Date(Date.now() - i * 60_000) })));
    const page = async (n: string) => (await agent.get(`${ws}/connections${n}`).expect(200)).body;
    expect(await page("")).toMatchObject({ usesTotal: 23, usesPages: 3 });
    expect((await page("")).uses.map((u: { tool: string }) => u.tool)).toEqual(Array.from({ length: 10 }, (_, i) => `t${i}`));
    expect((await page("?page=3")).uses.map((u: { tool: string }) => u.tool)).toEqual(["t20", "t21", "t22"]);
    await agent.get(`${ws}/connections?page=0`).expect(422);
  });

  it("ends with the app's own sign-out", async () => {
    const { agent, ws } = await withWorkspace(app, "revoke@a.com");
    const c = await connect(agent, ws);
    await http().post("/oauth/revoke").type("form").send({ token: c.refresh }).expect(200);
    await rpc(c.access, "ping").expect(401);
    await http().post("/oauth/revoke").type("form").send({ token: "made-up" }).expect(200);
  });

  it("shows a member only their own, and ends theirs when they're removed", async () => {
    const { agent, ws } = await withWorkspace(app, "boss@a.com");
    await agent.post(`${ws}/invites`).send({ email: "staff@a.com", role: "member" }).expect(201);
    const staff = await signIn(app, "staff@a.com");
    const bosses = await connect(agent, ws);
    const theirs = await connect(staff, ws);
    expect((await use(theirs.access, "get_workspace")).data.signed_in_as.role).toBe("member");
    const seen = (await staff.get(`${ws}/connections`).expect(200)).body.connections;
    expect(seen.map((x: { email: string }) => x.email)).toEqual(["staff@a.com"]);
    const all = (await agent.get(`${ws}/connections`).expect(200)).body.connections;
    expect(all).toHaveLength(2);
    await staff.delete(`${ws}/connections/${all.find((x: { mine: boolean }) => x.mine).id}`).expect(404);
    const who = (await agent.get(`${ws}/members`).expect(200)).body.members.find((m: { email: string }) => m.email === "staff@a.com");
    await agent.delete(`${ws}/members/${who.userId}`).expect(200);
    await rpc(theirs.access, "ping").expect(401);
    await rpc(bosses.access, "ping").expect(200);
  });
});
