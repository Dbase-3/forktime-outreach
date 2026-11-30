"use client";

// A fixed-language agent (owner 2026-12-01): its welcome and workflow lines are
// spoken word for word, so they must be in its language, by a voice that speaks
// it. When they aren't, this says so under Voice and fixes it in one click:
// translate the lines (POST /agents/:id/translate, with Undo), or say they're
// already in that language, or switch to a voice that speaks it.

import { Languages, Loader2, Undo2 } from "lucide-react";
import { useState } from "react";
import { textsLanguage } from "@outreach/core/languages";
import type { AgentDraft } from "@outreach/core/schemas";
import type { Flow } from "@outreach/core/types";
import { PROVIDER_LABEL, speaks, voiceById, voiceFor } from "@outreach/core/voices";
import { ws } from "@/lib/api";
import { flush } from "@/lib/store";

type Lines = Pick<Flow, "greeting" | "steps" | "textsIn">;

export function LanguageNotice({ flow, onEdit }: { flow: Flow; onEdit: (fn: (f: Flow) => Flow) => void }) {
  const language = flow.agent.language;
  const written = textsLanguage(flow);
  const voice = voiceById(flow.agent.voiceId);
  const suggest = voiceFor(language, voice);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ lines: Lines; language: string } | null>(null);
  const showUndo = undo && undo.language === language && written === language;
  if (written === language && speaks(voice, language) && !showUndo) return null;

  const translate = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await flush(); // the server translates the saved lines
      const before: Lines = { greeting: flow.greeting, steps: flow.steps, textsIn: flow.textsIn };
      const { draft } = await ws<{ draft: AgentDraft }>(`/agents/${flow.id}/translate`, { body: { language } });
      onEdit((f) => ({ ...f, greeting: draft.greeting, steps: draft.steps as Flow["steps"], textsIn: draft.textsIn }));
      setUndo({ lines: before, language });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't translate. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-4 space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200" role="status">
      {written !== language && (
        <div>
          <p>
            What {flow.agent.name} says (the welcome and the workflow&apos;s lines) is written in {written}, but it speaks {language}. It can&apos;t go live until they match.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn-primary h-8 px-3 text-sm" disabled={busy} onClick={() => void translate()}>
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Languages size={14} />} {busy ? "Translating…" : `Translate into ${language}`}
            </button>
            <button type="button" className="btn-ghost h-8 px-3 text-sm" disabled={busy} onClick={() => onEdit((f) => ({ ...f, textsIn: language }))}>
              It&apos;s already in {language}
            </button>
          </div>
        </div>
      )}
      {!speaks(voice, language) && (
        <div>
          <p>{voice.name} doesn&apos;t speak {language}.</p>
          <button type="button" className="btn-secondary mt-2 h-8 px-3 text-sm" onClick={() => onEdit((f) => ({ ...f, agent: { ...f.agent, voiceId: suggest.id } }))}>
            Use {suggest.name} ({PROVIDER_LABEL[suggest.provider]}, {suggest.accent} {suggest.languages[0]})
          </button>
        </div>
      )}
      {showUndo && written === language && speaks(voice, language) && (
        <div className="flex flex-wrap items-center gap-2">
          <span>Translated into {language}. Check the welcome below and the workflow&apos;s lines.</span>
          <button type="button" className="btn-ghost h-8 px-2 text-sm" onClick={() => { onEdit((f) => ({ ...f, ...undo.lines })); setUndo(null); }}>
            <Undo2 size={14} /> Undo
          </button>
        </div>
      )}
      {problem && <p className="text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
    </div>
  );
}
