"use client";

// The opt-out link at the end of a campaign's follow-up text ("Opt out: app.minti.ai/o/<code>", apps/api
// sms/opt-out.controller.ts). Read by the business's customer, not a Minti user: no sign-in, no app chrome, the
// business's name first. One tap puts their number on that business's do-not-call list (no more texts or calls).

import { CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

type Link = { business: string; number: string; done: boolean };

async function call(code: string, method: "GET" | "POST"): Promise<Link | null> {
  const res = await fetch(`/api/v1/opt-out/${encodeURIComponent(code)}`, { method, cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as Link;
}

export default function OptOutPage({ params }: { params: { code: string } }) {
  const [link, setLink] = useState<Link | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    call(params.code, "GET").then(setLink, () => setError(true));
  }, [params.code]);

  const stop = async () => {
    setBusy(true);
    setError(false);
    try {
      setLink(await call(params.code, "POST"));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-6 py-10">
      <div className="w-full max-w-[380px] rounded-2xl border border-line bg-surface p-6 text-center shadow-sm">
        {link === undefined && !error && <Loader2 className="mx-auto animate-spin text-fg-3" size={22} aria-label="Loading" />}
        {link === null && (
          <>
            <h1 className="text-lg font-semibold">This link doesn&apos;t work</h1>
            <p className="mt-2 text-sm text-fg-3">Check you opened the whole link from the text. You can also reply to the business and ask them to stop.</p>
          </>
        )}
        {link && !link.done && (
          <>
            <h1 className="text-lg font-semibold">Stop texts and calls from {link.business}?</h1>
            <p className="mt-2 text-sm text-fg-3">For the number ending {link.number.replace(/\D/g, "")}. They won&apos;t contact you on it again.</p>
            <button type="button" className="btn btn-primary mt-6 h-11 w-full" onClick={stop} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" size={16} /> : "Stop them"}
            </button>
          </>
        )}
        {link?.done && (
          <>
            <CheckCircle2 className="mx-auto text-emerald-700 dark:text-emerald-400" size={28} aria-hidden />
            <h1 className="mt-3 text-lg font-semibold">You&apos;re opted out</h1>
            <p className="mt-2 text-sm text-fg-3">{link.business} won&apos;t text or call the number ending {link.number.replace(/\D/g, "")} again.</p>
          </>
        )}
        {error && <p className="mt-4 text-sm text-rose-700 dark:text-rose-300">Something went wrong. Please try again in a moment.</p>}
      </div>
    </main>
  );
}
