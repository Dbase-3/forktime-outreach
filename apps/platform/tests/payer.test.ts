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
  it("follows the API: signed out, not a member, not subscribed are refused; a paying member may write", async () => {
    const h = { cookie: "x=1; ft_session=abc", "x-workspace": WS };
    expect(await payingMember(req(h), api(401, {}))).toMatchObject({ ok: false, status: 401 });
    expect(await payingMember(req(h), api(403, {}))).toMatchObject({ ok: false, status: 403 });
    expect(await payingMember(req(h), api(200, { required: true, active: false }))).toMatchObject({ ok: false, status: 402 });
    expect(await payingMember(req(h), api(200, { required: true, active: true }))).toEqual({ ok: true, workspace: WS });
    expect(await payingMember(req(h), api(200, { required: false, active: true }))).toEqual({ ok: true, workspace: WS });
  });
});
