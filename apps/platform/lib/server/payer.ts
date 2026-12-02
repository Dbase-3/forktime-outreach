// Who may spend the AI key from a Next route (review 2026-12-02: /api/agents/generate needed no sign-in, so
// anyone could run up the bill). The API decides: the browser's session cookie and its workspace (header
// `x-workspace`) are checked with GET /w/:ws/billing, which needs a signed-in member; a workspace that must
// pay and doesn't is refused, as the API's own AI routes do (402).

const API = (process.env.API_URL ?? "http://localhost:4300").replace(/\/$/, "");

export type Payer = { ok: true; workspace: string } | { ok: false; status: number; error: string };

export async function payingMember(request: Request, fetchImpl: typeof fetch = fetch): Promise<Payer> {
  const cookie = request.headers.get("cookie") ?? "";
  const workspace = request.headers.get("x-workspace") ?? "";
  if (!/(^|;\s*)ft_session=/.test(cookie)) return { ok: false, status: 401, error: "Sign in first." };
  if (!/^[a-f0-9]{24}$/.test(workspace)) return { ok: false, status: 400, error: "Open a workspace first." };
  let res: Response;
  try {
    res = await fetchImpl(`${API}/w/${workspace}/billing`, { headers: { cookie }, cache: "no-store", signal: AbortSignal.timeout(8000) });
  } catch {
    return { ok: false, status: 502, error: "Couldn't check your account. Try again." };
  }
  if (res.status === 401) return { ok: false, status: 401, error: "Sign in again." };
  if (!res.ok) return { ok: false, status: 403, error: "Not allowed." };
  const billing = (await res.json().catch(() => null)) as { required?: boolean; active?: boolean } | null;
  if (!billing) return { ok: false, status: 502, error: "Couldn't check your account. Try again." };
  if (billing.required && !billing.active) return { ok: false, status: 402, error: "You need a Lisna subscription for this. Subscribe in Settings → Billing." };
  return { ok: true, workspace };
}
