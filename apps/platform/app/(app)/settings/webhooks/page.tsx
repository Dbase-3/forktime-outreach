"use client";

// Settings → Webhooks (owner 2026-12-11, AppSumo build step 4): addresses that get every finished call
// (Zapier, Make, n8n, your own server), for all agents or some, each signed with the workspace's secret.
// Addresses can hold secrets, so only owners and admins see this page's contents.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, Eye, Loader2, Plus, Send, Trash2, Webhook } from "lucide-react";
import { useState } from "react";
import { WEBHOOKS_MAX, type WebhookEndpoint } from "@outreach/core/notifications";
import { Confirm } from "@/components/confirm";
import { SettingsCard, SettingsTitle } from "@/components/settings/settings-ui";
import { Badge, Field, Sheet, Toggle } from "@/components/ui";
import { ApiError, ws } from "@/lib/api";
import { useApp, useCanManage } from "@/lib/store";

type List = { webhooks: WebhookEndpoint[]; sample: unknown };
type Draft = { id: string | null; url: string; agentIds: string[]; enabled: boolean };

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const VERIFY = `// Node: check a request came from Minti
const [t, v1] = req.headers["x-minti-signature"].split(",").map((p) => p.split("=")[1]);
const expected = crypto.createHmac("sha256", SECRET).update(\`\${t}.\${rawBody}\`).digest("hex");
const ok = crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected)) && Date.now() / 1000 - Number(t) < 300;`;

export default function WebhookSettings() {
  const app = useApp();
  const canManage = useCanManage();
  const queries = useQueryClient();
  const key = ["webhooks", app.workspace.id];
  const { data } = useQuery({ queryKey: key, queryFn: () => ws<List>("/webhooks"), enabled: canManage });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<Record<string, string>>({});
  const [secret, setSecret] = useState<string | null>(null);
  const [secretFailed, setSecretFailed] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const agents = app.flows;
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name ?? "A removed agent";

  if (!canManage) {
    return (
      <div className="space-y-5">
        <SettingsTitle />
        <p className="rounded-lg bg-subtle px-3.5 py-2.5 text-sm text-fg-2">Only owners and admins can see webhooks: their addresses can hold passwords.</p>
      </div>
    );
  }

  const refresh = () => queries.invalidateQueries({ queryKey: key });
  const run = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await fn();
      await refresh();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work. Try again.");
      return false;
    } finally {
      setBusy(null);
    }
  };
  const copy = async (what: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopied(what);
    setTimeout(() => setCopied((c) => (c === what ? null : c)), 1500);
  };
  const saveDraft = async () => {
    if (!draft) return;
    const body = { url: draft.url.trim(), agentIds: draft.agentIds, enabled: draft.enabled };
    const ok = await run("draft", () => (draft.id ? ws(`/webhooks/${draft.id}`, { method: "PATCH", body }) : ws("/webhooks", { body })));
    if (ok) setDraft(null);
  };
  const test = (h: WebhookEndpoint) =>
    run(h.id, async () => {
      const out = await ws<{ ok: boolean; status: number; error: string | null }>(`/webhooks/${h.id}/test`, { method: "POST" });
      setTested((t) => ({ ...t, [h.id]: out.ok ? `Test sent: it answered ${out.status}.` : `Test failed: ${out.error ?? "no answer"}` }));
    });

  const hooks = data?.webhooks ?? [];
  return (
    <div className="space-y-5">
      <SettingsTitle
        actions={
          hooks.length < WEBHOOKS_MAX && (
            <button type="button" className="btn-primary" onClick={() => setDraft({ id: null, url: "", agentIds: [], enabled: true })}>
              <Plus size={14} /> Add a webhook
            </button>
          )
        }
      />
      {error && !draft && <p className="rounded-lg bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800 dark:bg-rose-500/10 dark:text-rose-300">{error}</p>}

      <SettingsCard title="After every call" description="Each address gets every finished call as JSON: who, the outcome, the summary, the answers collected and the recording link. Test calls are sent too, marked test.">
        {!data ? (
          <div className="flex items-center gap-2 px-4 py-5 text-sm text-fg-3 sm:px-5"><Loader2 size={14} className="animate-spin" /> Loading…</div>
        ) : hooks.length === 0 ? (
          <div className="flex items-center gap-3 px-4 py-5 sm:px-5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-subtle text-fg-3"><Webhook size={15} aria-hidden /></span>
            <p className="text-sm text-fg-3">None yet. Add a Zapier, Make or n8n address, or your own server&rsquo;s, to get your calls there.</p>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {hooks.map((h) => (
              <li key={h.id} className="px-4 py-3.5 sm:px-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <button type="button" className="block max-w-full truncate text-left font-mono text-sm hover:underline" onClick={() => setDraft({ id: h.id, url: h.url, agentIds: h.agentIds, enabled: h.enabled })}>
                      {h.url}
                    </button>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-3">
                      <span>{h.agentIds.length ? h.agentIds.map(nameOf).join(", ") : "Every agent"}</span>
                      {!h.enabled && <Badge tone="gray">Off</Badge>}
                      {h.last && <Badge tone={h.last.ok ? "green" : "red"} dot>{h.last.ok ? `Last sent ${when(h.last.at)} · ${h.last.status}` : `Failed ${when(h.last.at)}${h.last.status ? ` · ${h.last.status}` : ""}`}</Badge>}
                    </div>
                    {tested[h.id] && <p className="mt-1 text-sm text-fg-2">{tested[h.id]}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" className="btn-secondary" disabled={busy === h.id} onClick={() => void test(h)}>
                      {busy === h.id ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Send a test
                    </button>
                    <Confirm
                      trigger={<button type="button" className="btn-ghost h-9 w-9 p-0" aria-label={`Remove ${h.url}`} disabled={busy === h.id}><Trash2 size={14} /></button>}
                      title="Remove this address?"
                      body="It stops receiving calls straight away."
                      action="Remove"
                      danger
                      onConfirm={() => void run(h.id, () => ws(`/webhooks/${h.id}`, { method: "DELETE" }))}
                    />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard title="Signing secret" description="Every webhook carries an X-Minti-Signature header made with this secret, so your server can check it came from Minti. Campaign webhooks use it too.">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3.5 sm:px-5">
          <code className="min-w-0 flex-1 truncate rounded-md bg-subtle px-2.5 py-1.5 font-mono text-sm">{secret ?? "whsec_••••••••••••••••••••••••"}</code>
          {secret ? (
            <button type="button" className="btn-secondary" onClick={() => void copy("secret", secret)}>
              {copied === "secret" ? <Check size={14} /> : <Copy size={14} />} {copied === "secret" ? "Copied" : "Copy"}
            </button>
          ) : (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setSecretFailed(false);
                void ws<{ secret: string }>("/webhooks/secret").then((r) => setSecret(r.secret)).catch(() => setSecretFailed(true));
              }}
            >
              <Eye size={14} /> Show
            </button>
          )}
          {secretFailed && !secret && <p className="w-full text-sm text-rose-700 dark:text-rose-400" role="alert">Couldn&apos;t load the secret. Try again.</p>}
        </div>
        <details className="group border-t border-line">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-4 py-3 text-sm font-medium sm:px-5">
            <ChevronDown size={14} className="transition group-open:rotate-180" aria-hidden /> What a call looks like, and how to check the signature
          </summary>
          <div className="space-y-3 px-4 pb-4 sm:px-5">
            <pre className="max-h-80 overflow-auto rounded-lg bg-subtle p-3 font-mono text-xs leading-5">{JSON.stringify(data?.sample ?? {}, null, 2)}</pre>
            <pre className="overflow-auto rounded-lg bg-subtle p-3 font-mono text-xs leading-5">{VERIFY}</pre>
          </div>
        </details>
      </SettingsCard>

      <Sheet
        open={Boolean(draft)}
        onClose={() => setDraft(null)}
        title={draft?.id ? "Edit webhook" : "Add a webhook"}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setDraft(null)}>Cancel</button>
            <button type="button" className="btn-primary" disabled={!draft?.url.trim() || busy === "draft"} onClick={() => void saveDraft()}>
              {busy === "draft" && <Loader2 size={14} className="animate-spin" />} {draft?.id ? "Save" : "Add"}
            </button>
          </div>
        }
      >
        {draft && (
          <div className="space-y-5">
            <Field label="Address" hint="Starts with https://. From Zapier's “Catch Hook”, Make's “Custom webhook”, n8n's “Webhook” node, or your own server.">
              <input className="field font-mono" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="https://hooks.zapier.com/hooks/catch/…" autoFocus />
            </Field>
            <div>
              <div className="mb-1.5 text-sm font-medium">Which agents&rsquo; calls</div>
              <label className="flex items-center gap-2 py-1 text-sm">
                <input type="radio" name="which" className="accent-[rgb(var(--fg))]" checked={draft.agentIds.length === 0} onChange={() => setDraft({ ...draft, agentIds: [] })} /> Every agent, including ones you add later
              </label>
              <label className="flex items-center gap-2 py-1 text-sm">
                <input type="radio" name="which" className="accent-[rgb(var(--fg))]" checked={draft.agentIds.length > 0} onChange={() => setDraft({ ...draft, agentIds: agents.slice(0, 1).map((a) => a.id) })} disabled={!agents.length} /> Only these
              </label>
              {draft.agentIds.length > 0 && (
                <ul className="mt-1 space-y-1 border-l border-line pl-4">
                  {agents.map((a) => (
                    <li key={a.id}>
                      <label className="flex items-center gap-2 py-0.5 text-sm">
                        <input type="checkbox" className="accent-[rgb(var(--fg))]" checked={draft.agentIds.includes(a.id)} onChange={(e) => setDraft({ ...draft, agentIds: e.target.checked ? [...draft.agentIds, a.id] : draft.agentIds.filter((x) => x !== a.id) })} /> {a.name}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium">On</div>
                <div className="text-sm text-fg-3">Turned off, it keeps its address and gets nothing.</div>
              </div>
              <Toggle checked={draft.enabled} onChange={(v) => setDraft({ ...draft, enabled: v })} label="Webhook on" />
            </div>
            {error && <p className="text-sm text-rose-700 dark:text-rose-400">{error}</p>}
          </div>
        )}
      </Sheet>
    </div>
  );
}
