"use client";

// Other languages the agent speaks (owner 2026-12-01, "mode 2"): when a caller speaks one of them, the agent
// carries on in it. The welcome and the workflow's lines are spoken word for word, so each language needs them
// prepared (translated once with POST /agents/:id/translate, kept in `translations[language]` with a fingerprint
// of the lines they came from). Adding a language prepares it at once; a line changed since shows "Prepare
// again", and the go-live checks (`switchingIssues` in core) hold the agent until it is.

import { Check, Languages, Loader2, Plus, RefreshCw, X } from "lucide-react";
import { useState } from "react";
import { LANGUAGES } from "@outreach/core/languages";
import type { AgentDraft } from "@outreach/core/schemas";
import { languagesOf, linesHash, linesOf } from "@outreach/core/translate";
import type { Flow } from "@outreach/core/types";
import { speaks, voiceById } from "@outreach/core/voices";
import { ws } from "@/lib/api";
import { flush } from "@/lib/store";

export function OtherLanguages({ flow, onEdit }: { flow: Flow; onEdit: (fn: (f: Flow) => Flow) => void }) {
  const others = languagesOf(flow).slice(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const voice = voiceById(flow.agent.voiceId);
  const now = linesHash(flow);
  const addable = LANGUAGES.filter((l) => !languagesOf(flow).includes(l));

  /** Translate the saved lines into `language` and keep them for calls (the agent's own lines don't change). */
  const prepare = async (language: string) => {
    setBusy(language);
    setProblem(null);
    try {
      await flush(); // the server translates the saved lines
      const from = linesHash(flow);
      const { draft } = await ws<{ draft: AgentDraft }>(`/agents/${flow.id}/translate`, { body: { language } });
      const lines = linesOf(draft as Pick<Flow, "greeting" | "steps">);
      onEdit((f) => ({ ...f, translations: { ...f.translations, [language]: { lines, from } } }));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : `Couldn't prepare the ${language} lines. Try again.`);
    } finally {
      setBusy(null);
    }
  };

  const add = (language: string) => {
    onEdit((f) => ({ ...f, agent: { ...f.agent, alsoSpeaks: [...(f.agent.alsoSpeaks ?? []).filter((l) => l !== language), language] } }));
    void prepare(language);
  };

  const remove = (language: string) =>
    onEdit((f) => {
      const { [language]: _gone, ...rest } = f.translations ?? {};
      return { ...f, agent: { ...f.agent, alsoSpeaks: (f.agent.alsoSpeaks ?? []).filter((l) => l !== language) }, translations: rest };
    });

  return (
    <div>
      <span className="label">Also speaks</span>
      <p className="mb-2 text-xs text-fg-3">
        If a caller speaks one of these, {flow.agent.name || "the agent"} carries on in it. It always starts in {flow.agent.language || "English"}.
      </p>
      {others.length > 0 && (
        <ul className="mb-2 divide-y divide-line overflow-hidden rounded-lg border border-line">
          {others.map((language) => {
            const t = flow.translations?.[language];
            const state = busy === language ? "busy" : !t ? "missing" : t.from !== now ? "stale" : "ready";
            const noVoice = !speaks(voice, language);
            return (
              <li key={language} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm">
                <span className="min-w-24 font-medium">{language}</span>
                <span className="min-w-0 flex-1 text-xs">
                  {noVoice ? (
                    <span className="text-amber-800 dark:text-amber-300">{voice.name} doesn&apos;t speak {language}: pick a voice that does (ElevenLabs voices speak them all).</span>
                  ) : state === "ready" ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><Check size={13} aria-hidden /> Lines ready</span>
                  ) : state === "busy" ? (
                    <span className="inline-flex items-center gap-1 text-fg-3"><Loader2 size={13} className="animate-spin" aria-hidden /> Translating the lines…</span>
                  ) : (
                    <span className="text-amber-800 dark:text-amber-300">{state === "stale" ? "Lines changed since they were translated." : "Lines not translated yet."}</span>
                  )}
                </span>
                {(state === "stale" || state === "missing") && (
                  <button type="button" className="btn-secondary h-7 px-2 text-xs" disabled={busy !== null} onClick={() => void prepare(language)}>
                    {state === "stale" ? <RefreshCw size={13} /> : <Languages size={13} />} {state === "stale" ? "Prepare again" : "Prepare lines"}
                  </button>
                )}
                <button type="button" className="btn-icon h-7 w-7" disabled={busy === language} onClick={() => remove(language)} aria-label={`Stop speaking ${language}`}>
                  <X size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <label className="relative inline-flex">
        <span className="sr-only">Add a language</span>
        <span className="btn-ghost pointer-events-none h-8 px-2.5 text-sm" aria-hidden><Plus size={14} /> Add a language</span>
        <select
          className="absolute inset-0 cursor-pointer opacity-0"
          value=""
          disabled={busy !== null}
          onChange={(e) => e.target.value && add(e.target.value)}
        >
          <option value="">Add a language</option>
          {addable.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </label>
      {problem && <p className="mt-2 text-xs text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
    </div>
  );
}
