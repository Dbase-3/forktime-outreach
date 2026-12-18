"use client";

// The agent's setup, the tab after Overview, as five cards that fold away (owner 2026-12-16: "there's no separation
// of concern… in one glance it's confusing; group them, collapse them"): Voice, Welcome message (who's talking and
// what they say first, before the rules: owner 2026-11-27), Instructions (persona, tone, rules), Business facts
// ({key} values it says) and Who it talks to. The phone number and "About this agent" are on the Overview tab
// (owner 2026-12-18: "phone number is crucial and it gets hidden in the setup"). All start closed, so every title fits on one screen; a closed card says what's set in one line, and
// one with something to fix opens on its own (lib/editor-view.ts). The steps live in the workflow; "Change with AI"
// is the box under the setup.

import { AudioLines, Building2, Loader2, MessageSquareQuote, ScrollText, Undo2, Users, Workflow, X } from "lucide-react";
import { useEffect } from "react";
import type { Flow } from "@outreach/core/types";
import type { VarGroup } from "@outreach/core/variables";
import { useApp } from "@/lib/store";
import { VoicePanel } from "../flow/voice-panel";
import { LanguageNotice } from "./language-notice";
import { OtherLanguages } from "./other-languages";
import { VarText } from "../var-text";
import { BusinessFacts } from "./business-facts";
import { ModesSection } from "./modes";
import { Confirm } from "../confirm";
import { FoldCard, useFolds } from "../ui";
import { SETUP_GROUPS, setupGroups, startOpen, type SetupGroup } from "@/lib/editor-view";

/** Where a link elsewhere in the editor points (the go-live problems, a suggestion): that card opens and scrolls in. */
export const GROUP_ANCHOR: Record<SetupGroup, string> = {
  voice: "agent-voice",
  welcome: "agent-welcome",
  instructions: "agent-instructions",
  facts: "agent-facts",
  people: "agent-people",
};

export function ConfigTab({
  flow,
  onEdit,
  vars,
  busy,
  error,
  onRebuild,
  canUndo,
  onUndo,
  onDismissUndo,
  reveal,
}: {
  flow: Flow;
  onEdit: (fn: (f: Flow) => Flow) => void;
  vars: VarGroup[];
  busy: null | "agent" | "workflow";
  error: string | null;
  onRebuild: () => void;
  canUndo: boolean;
  onUndo: () => void;
  onDismissUndo: () => void;
  /** Open this card and scroll to it, or to `anchor` inside it (bumped by `at` so the same card can be asked for twice). */
  reveal?: { group: SetupGroup; anchor?: string; at: number } | null;
}) {
  const app = useApp();
  const hasWork = flow.steps.length > 0;
  const groups = setupGroups(flow, { numbers: app.numbers, workspaceZone: app.settings.timezone });
  const folds = useFolds<SetupGroup>(startOpen(SETUP_GROUPS, groups), `setup:${flow.id}`);
  const card = (group: SetupGroup) => ({
    id: GROUP_ANCHOR[group],
    summary: groups[group].summary,
    problem: groups[group].problem,
    open: folds.isOpen(group),
    onToggle: () => folds.toggle(group),
  });

  useEffect(() => {
    if (!reveal) return;
    folds.open(reveal.group);
    const t = setTimeout(() => document.getElementById(reveal.anchor ?? GROUP_ANCHOR[reveal.group])?.scrollIntoView({ behavior: "smooth", block: reveal.anchor ? "center" : "start" }), 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a new reveal is asked for
  }, [reveal?.at]);

  return (
    <div className="space-y-4 p-4">
      <FoldCard {...card("voice")} icon={<AudioLines size={16} />} title="Voice">
        <div className="space-y-5">
          <div>
            <LanguageNotice flow={flow} onEdit={onEdit} />
            <VoicePanel agent={flow.agent} onChange={(patch) => onEdit((f) => ({ ...f, agent: { ...f.agent, ...patch } }))} />
          </div>
          <OtherLanguages flow={flow} onEdit={onEdit} />
        </div>
      </FoldCard>

      <FoldCard {...card("welcome")} icon={<MessageSquareQuote size={16} />} title="Welcome message">
        <p className="mb-3 text-sm text-fg-3">The first thing the agent says when the call connects.</p>
        <div className="relative">
          <VarText className="field min-h-20 leading-relaxed" value={flow.greeting} onChange={(greeting) => onEdit((f) => ({ ...f, greeting }))} groups={vars.filter((g) => g.title !== "Answers on this call")} disabled={busy === "agent"} aria-label="Welcome message" />
          {busy === "agent" && <Shimmer />}
        </div>
      </FoldCard>

      <FoldCard {...card("instructions")} icon={<ScrollText size={16} />} title="Instructions">
        <div className="mb-2 flex items-center justify-between gap-3">
          <p className="text-sm text-fg-3">Who it is, how it sounds and its rules. The steps it follows are in the Workflow.</p>
          <Confirm
            skip={!hasWork}
            title="Rebuild the workflow?"
            body="The steps are redrawn from these instructions and the description. You can undo."
            action="Rebuild"
            onConfirm={onRebuild}
            trigger={
              <button type="button" className="btn-ghost h-7 shrink-0 px-2 text-xs" disabled={busy !== null || !flow.prompt.trim()}>
                {busy === "workflow" ? <Loader2 size={13} className="animate-spin" /> : <Workflow size={13} />}
                {busy === "workflow" ? "Rebuilding…" : "Rebuild workflow"}
              </button>
            }
          />
        </div>
        <div className="relative">
          <VarText
            className="field min-h-60 text-sm leading-relaxed"
            value={flow.prompt}
            onChange={(prompt) => onEdit((f) => ({ ...f, prompt }))}
            groups={vars}
            placeholder="Who the agent is, its tone, and the rules it follows."
            disabled={busy === "agent"}
            aria-label="Instructions"
          />
          {busy === "agent" && <Shimmer />}
        </div>
        {error && <p className="mt-2 text-xs text-rose-700 dark:text-rose-400">{error}</p>}
        {canUndo && !busy && (
          <div className="mt-2 flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-fg-2">
            <span className="flex-1">Workflow rebuilt by AI. Check it and try it in Preview.</span>
            <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={onUndo}><Undo2 size={13} /> Undo</button>
            <button type="button" className="btn-icon h-7 w-7" onClick={onDismissUndo} aria-label="Dismiss"><X size={13} /></button>
          </div>
        )}
      </FoldCard>

      <FoldCard {...card("facts")} icon={<Building2 size={16} />} title="Business facts">
        <BusinessFacts flow={flow} onEdit={onEdit} bare />
      </FoldCard>

      <FoldCard {...card("people")} icon={<Users size={16} />} title="Who it talks to">
        <ModesSection flow={flow} onEdit={onEdit} untitled />
      </FoldCard>

    </div>
  );
}

function Shimmer() {
  return <div className="skeleton pointer-events-none absolute inset-0 rounded-lg opacity-80" aria-hidden />;
}

