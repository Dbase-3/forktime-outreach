// Who may spend the AI key from a Next route (review 2026-12-02: /api/agents/generate needed no sign-in, so
// anyone could run up the bill). The API decides: the browser's session cookie and its workspace (header
// `x-workspace`) go to POST /w/:ws/billing/ai-use, which needs a signed-in member and counts one AI build on the
// free plan (owner 2026-12-03), refusing (402) past its allowance, as the API's own AI routes do.

const API = (process.env.API_URL ?? "http://localhost:4300").replace(/\/$/, "");

export type Payer = { ok: true; workspace: string } | { ok: false; status: number; error: string };

export async function payingMember(request: Request, fetchImpl: typeof fetch = fetch): Promise<Payer> {
  const cookie = request.headers.get("cookie") ?? "";
  const workspace = request.headers.get("x-workspace") ?? "";
  if (!/(^|;\s*)ft_session=/.test(cookie)) return { ok: false, status: 401, error: "Sign in first." };
  if (!/^[a-f0-9]{24}$/.test(workspace)) return { ok: false, status: 400, error: "Open a workspace first." };
  let res: Response;
  try {
    // Counts one AI build on the free plan (owner 2026-12-03), refused (402) past its allowance or without access.
    res = await fetchImpl(`${API}/w/${workspace}/billing/ai-use`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}", cache: "no-store", signal: AbortSignal.timeout(8000) });
  } catch {
    return { ok: false, status: 502, error: "Couldn't check your account. Try again." };
  }
  if (res.status === 401) return { ok: false, status: 401, error: "Sign in again." };
  if (res.status === 402) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return { ok: false, status: 402, error: body?.error?.message ?? "You've used the free plan's AI builds. Upgrade to keep building with AI." };
  }
  if (!res.ok) return { ok: false, status: 403, error: "Not allowed." };
  return { ok: true, workspace };
}
