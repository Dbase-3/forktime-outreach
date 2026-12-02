import { describe, expect, it } from "vitest";
import { payingMember } from "../lib/server/payer";

const WS = "6b0f1f632a707e6e638b837e";
const req = (headers: Record<string, string>) => new Request("http://localhost/api/agents/generate", { method: "POST", headers });
const api = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("who may spend the AI key (review 2026-12-02: the route was open to anyone)", () => {
  it("refuses without a session or a workspace, before asking the API", async () => {
    const never = (async () => { throw new Error("asked the API"); }) as unknown as typeof fetch;
    expect(await payingMember(req({ "x-workspace": WS }), never)).toMatchObject({ ok: false, status: 401 });
    expect(await payingMember(req({ cookie: "ft_session=abc" }), never)).toMatchObject({ ok: false, status: 400 });
  });
  it("follows the API's count (owner 2026-12-03: the free plan has 25 AI builds): signed out, not a member, used up are refused", async () => {
    const h = { cookie: "x=1; ft_session=abc", "x-workspace": WS };
    expect(await payingMember(req(h), api(401, {}))).toMatchObject({ ok: false, status: 401 });
    expect(await payingMember(req(h), api(403, {}))).toMatchObject({ ok: false, status: 403 });
    expect(await payingMember(req(h), api(402, { error: { code: "upgrade", message: "You've used the free plan's 25 AI builds." } }))).toEqual({ ok: false, status: 402, error: "You've used the free plan's 25 AI builds." });
    expect(await payingMember(req(h), api(200, { ok: true }))).toEqual({ ok: true, workspace: WS });
  });
});
