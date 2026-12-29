// A real app on a throwaway in-memory MongoDB (7.0, cached binary). Each test
// file gets its own database. `signIn` uses the dev code, as a person would.

import { createHash, randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import request from "supertest";

export const DEV_CODE = "123456";

export async function startApp(): Promise<{ app: INestApplication; stop: () => Promise<void> }> {
  const mongo = await MongoMemoryServer.create({ binary: { version: "7.0.24" } });
  process.env.NODE_ENV = "test";
  process.env.MONGODB_URI = mongo.getUri("platform_test");
  process.env.DEV_LOGIN_CODE = DEV_CODE;
  process.env.RESEND_API_KEY = "";
  process.env.WORKER_IN_PROCESS = "false";
  process.env.JOBS_INLINE = "true"; // jobs run straight away, no Redis
  // Loaded after the environment is set, so the app reads these values.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createApp } = require("../src/app.factory") as typeof import("../src/app.factory");
  const app = await createApp();
  await app.init();
  return {
    app,
    stop: async () => {
      await app.close();
      await mongo.stop();
    },
  };
}

/** A supertest agent that keeps its session cookie, signed in as `email`. */
export async function signIn(app: INestApplication, email: string) {
  const agent = request.agent(app.getHttpServer());
  await agent.post("/auth/verify").send({ email, code: DEV_CODE }).expect(200);
  return agent;
}

/** Signs in and creates a workspace; returns the agent and the workspace path prefix. */
export async function withWorkspace(app: INestApplication, email: string, opts: { sample?: boolean; name?: string } = {}) {
  const agent = await signIn(app, email);
  const res = await agent.post("/workspaces").send({ name: opts.name ?? "Northside Motors", timezone: "Australia/Sydney", sample: opts.sample ?? false }).expect(201);
  return { agent, ws: `/w/${res.body.id}`, id: res.body.id as string };
}

/** An AI assistant connected to a workspace with these switches on, as Claude connects; the answer calls a tool. */
export async function assistant(app: INestApplication, agent: Awaited<ReturnType<typeof signIn>>, ws: string, can?: string[]) {
  const http = () => request(app.getHttpServer());
  const verifier = randomBytes(32).toString("base64url");
  const redirect_uri = "https://claude.ai/api/mcp/auth_callback";
  const { client_id } = (await http().post("/oauth/register").send({ redirect_uris: [redirect_uri], client_name: "Claude" }).expect(201)).body;
  const { body } = await agent.post(`${ws}/connections`).send({ client_id, redirect_uri, response_type: "code", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...(can ? { can } : {}) }).expect(200);
  const { body: t } = await http().post("/oauth/token").type("form").send({ grant_type: "authorization_code", code: new URL(body.redirect).searchParams.get("code")!, client_id, redirect_uri, code_verifier: verifier }).expect(200);
  return async (name: string, args: unknown = {}) => {
    const r = await http().post("/mcp").set("Authorization", `Bearer ${t.access_token}`).send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }).expect(200);
    const text = r.body.result.content[0].text as string;
    return { error: Boolean(r.body.result.isError), text, data: r.body.result.isError ? null : JSON.parse(text) };
  };
}
