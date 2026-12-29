// What only the person can finish (tools to connect, numbers, paying): an assistant sees what's missing and what it
// costs, and gives a link into the workspace it works in. Nothing here buys, pays or stores a key.

import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { Types } from "mongoose";
import { NumberBuying } from "../src/modules/numbers/number-buying.service";
import { TOOLS } from "../src/modules/connect/mcp.controller";
import { LINK_TOOLS } from "../src/modules/connect/link-tools";
import { assistant, signIn, startApp, withWorkspace } from "./helpers";

let app: INestApplication;
let stop: () => Promise<void>;
const bought: unknown[] = [];
beforeAll(async () => {
  Object.assign(process.env, { STRIPE_SECRET_KEY: "sk_test_fake", NUMBER_BUY: "on", TELNYX_API_KEY: "KEY_fake", TELNYX_CONNECTION_ID: "conn_1", NUMBER_MAX_MONTHLY_USD: "8", LIVEKIT_URL: "ws://127.0.0.1:9", LIVEKIT_API_KEY: "k", LIVEKIT_API_SECRET: "s".repeat(32), ANTHROPIC_API_KEY_EVAL: "not-a-key" });
  ({ app, stop } = await startApp());
  app.get(NumberBuying).telnyxFactory = () =>
    ({
      requirements: async (country: string) => (country === "AU" ? ["Proof of Address (Local)"] : []),
      search: async () => [{ e164: "+14155550101", monthlyUsd: 1, upfrontUsd: 1, locality: "SAN FRANCISCO", region: null }],
      order: async (o: unknown) => void bought.push(o),
    }) as never;
});
afterAll(async () => {
  await stop();
  for (const k of ["STRIPE_SECRET_KEY", "NUMBER_BUY", "TELNYX_API_KEY", "TELNYX_CONNECTION_ID", "NUMBER_MAX_MONTHLY_USD", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "ANTHROPIC_API_KEY_EVAL"]) delete process.env[k];
});

const model = (name: string) => app.get(getModelToken(name));
const pays = (ws: string, more = {}) => model("Workspace").updateOne({ _id: new Types.ObjectId(ws) }, { $set: { "billing.status": "active", "billing.subscriptionId": "sub_1", "billing.customerId": "cus_1", "billing.periodStart": new Date(Date.now() - 86_400_000), "billing.periodEnd": new Date(Date.now() + 20 * 86_400_000), ...more } });
const link = (url: string) => {
  const u = new URL(url);
  return { path: u.pathname, ...Object.fromEntries(u.searchParams) };
};
const BOOKER = {
  name: "Booker",
  summary: "Books inspections.",
  direction: "inbound",
  greeting: "Hi, this is {agent} at {business}. Would you like to book a time?",
  prompt: "You are {agent}. Friendly and short.",
  steps: [{ kind: "action", action: "book", detail: "An inspection", integration: "calcom" }, { kind: "end", outcome: "booked", text: "See you then." }],
  agentName: "Tess",
};

describe("links for what only the person can do", () => {
  it("every one of these tools only looks", () => {
    expect(LINK_TOOLS.every((t) => t.reads && !t.needs && TOOLS.includes(t))).toBe(true);
  });

  it("shows which agent waits for which tool, and where to connect it", async () => {
    const { agent, ws, id } = await withWorkspace(app, "tools@l.com");
    const use = await assistant(app, agent, ws, ["build"]);
    const made = await use("create_agent", BOOKER);
    expect(link(made.data.the_person_connects[0].split(": ").pop())).toEqual({ path: "/integrations", connect: "calcom", w: id });
    expect(link(made.data.has_no_phone_number.split(": ").pop())).toMatchObject({ path: "/numbers", get: "1", w: id });
    const cal = async () => (await use("list_integrations")).data.integrations.find((i: { id: string }) => i.id === "calcom");
    expect(await cal()).toMatchObject({ connected: false, agents_waiting_for_it: ["Booker"], what_they_need: expect.stringContaining("API keys") });
    expect(link((await cal()).connect_it)).toEqual({ path: "/integrations", connect: "calcom", w: id });
    // Google and Outlook need this server's own sign-in apps: not offered without them.
    expect((await use("list_integrations")).data.integrations.map((i: { id: string }) => i.id).sort()).toEqual(["calcom", "gohighlevel", "twenty"]);

    await model("Integration").create({ workspaceId: new Types.ObjectId(id), providerId: "calcom", connected: true, hasKey: true, account: "sam@l.com", secret: "sealed-key", eventType: { id: 1, name: "Inspection", minutes: 30 } });
    const now = await cal();
    expect(now).toMatchObject({ connected: true, account: "sam@l.com", calls_book_into: "Inspection" });
    expect(now.agents_waiting_for_it).toBeUndefined();
    expect(JSON.stringify(now)).not.toContain("sealed-key");
    expect((await use("check_agent", { agent_id: made.data.id })).data.the_person_connects).toBeUndefined();
  });

  it("finds numbers without buying one, and says what one costs on their plan", async () => {
    const { agent, ws, id } = await withWorkspace(app, "numbers@l.com");
    const use = await assistant(app, agent, ws);
    const us = { country: "US", area_code: "415" };
    const free = (await use("find_numbers", us)).data;
    expect(free.available).toEqual([{ number: expect.any(String), place: "San Francisco" }]);
    expect(free.price).toContain("come with the Minti plan ($200 AUD a month)");
    expect(link(free.get_it)).toEqual({ path: "/numbers", get: "1", country: "US", type: "local", area: "415", w: id });
    await pays(id);
    expect((await use("find_numbers", us)).data.price).toContain("no extra charge");
    await model("PhoneNumber").create({ workspaceId: new Types.ObjectId(id), e164: "+14155550199", display: "(415) 555-0199", country: "US", kind: "local", provider: "telnyx", providerId: "pn_1" });
    expect((await use("find_numbers", us)).data.price).toContain("$10 AUD a month");
    expect(bought).toEqual([]);
    for (const bad of [{ country: "XX" }, { country: "Australia" }, { area_code: "07a" }]) expect((await use("find_numbers", bad)).error).toBe(true);
  });

  it("says which documents a country wants, and what they already asked for", async () => {
    const { agent, ws, id } = await withWorkspace(app, "papers@l.com");
    await pays(id);
    const use = await assistant(app, agent, ws);
    await agent.post(`${ws}/numbers/requests`).send({ country: "AU", kind: "local", area: "7" }).expect(201);
    // Its own country when none is given (Sydney).
    const { data, text } = await use("find_numbers", { area_code: "7" });
    expect(data).toMatchObject({ looked_for: "Local numbers in Australia, area code 7", documents_needed: ["Proof of Address (Local)"], already_asked_for: [{ number: "Local, AU" }] });
    expect(data.available).toBeUndefined();
    expect(text).not.toMatch(/telnyx/i);
  });

  it("gives the page for what they'd pay for: the plan, a new card or minutes", async () => {
    const { agent, ws, id } = await withWorkspace(app, "plan@l.com");
    const use = await assistant(app, agent, ws);
    const free = (await use("get_plan")).data;
    expect(link(free.upgrade)).toEqual({ path: "/settings/billing", upgrade: "1", w: id });
    expect([free.the_minti_plan.price, free.extra_minutes]).toEqual(["$200 AUD a month", undefined]);
    await pays(id);
    const paying = (await use("get_plan")).data;
    expect(paying.payment_problem).toBeUndefined();
    expect(paying.extra_minutes.packs).toHaveLength(3);
    expect(link(paying.extra_minutes.packs[1].buy)).toEqual({ path: "/settings/billing", buy: "p50", w: id });
    await pays(id, { "billing.status": "past_due" });
    expect(link((await use("get_plan")).data.update_card)).toMatchObject({ upgrade: "1", w: id });
  });

  it("puts the right page on a refusal", async () => {
    const { agent, ws, id } = await withWorkspace(app, "refused@l.com");
    const use = await assistant(app, agent, ws, ["build", "publish"]);
    const { data } = await use("create_agent", BOOKER);
    const second = await use("create_agent", { ...BOOKER, name: "Second" });
    expect(second.text).toMatch(new RegExp(`/settings/billing\\?upgrade=1&w=${id}$`));
    const rehearse = await use("rehearse_agent", { agent_id: data.id });
    expect(rehearse.text).toContain(`/integrations?connect=calcom&w=${id}`);
    const looks = await assistant(app, agent, ws);
    expect((await looks("copy_agent", { agent_id: data.id })).text).toContain(`/settings/assistants?w=${id}`);
  });

  it("tells a member that an owner or admin has to do it", async () => {
    const { agent, ws } = await withWorkspace(app, "boss@l.com");
    await agent.post(`${ws}/invites`).send({ email: "staff@l.com", role: "member" }).expect(201);
    const use = await assistant(app, await signIn(app, "staff@l.com"), ws);
    for (const name of ["list_integrations", "find_numbers", "get_plan"]) expect((await use(name)).data.who_can).toContain("owner or admin");
  });
});
