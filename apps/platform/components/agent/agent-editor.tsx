"use client";

// One agent, on a split screen (owner 2026-11-26): its setup on the left (simple, or "All settings": lib/editor-view.ts)
// (Config first, then Knowledge, Data, Tools) and on the right three tabs,
// Workflow (canvas or list; a clicked step opens on the left), Preview (talk
// to it by voice, ElevenLabs-style, or by text) and Rehearsal (AI callers ring
// it and Minti improves what goes wrong: rehearsal.tsx). Under the setup sits
// "Change with AI": a blank agent is written whole from a description, then
// every change can be asked for in plain words.
// While the agent is being rehearsed (owner 2026-12-03) it is LOCKED: a strip under the header shows the progress
// (build-strip.tsx), every setup field is read-only (locked-fields.tsx), Change with AI, going live, publishing,
// deleting and adding steps are off, and no edit reaches the store (`edit` below, and the store itself drops them).
// Tabs, the canvas, opening a step and Preview all still work.

import { voiceById, voiceFor } from "@outreach/core/voices";
import clsx from "clsx";
import { AlertTriangle, ArrowLeft, CheckCircle2, Lightbulb, Loader2, Lock, MessageSquareText, PauseCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { docsForAgent } from "@outreach/core/knowledge";
import { dataSchema } from "@outreach/core/agent-data";
import { agentAdvice } from "@outreach/core/agent-advice";
import { BOOKING_TEXT_ID, bookingText, confirmsBookingsByText } from "@outreach/core/caller-messages";
import { BUILDING_MESSAGE } from "@outreach/core/agent-build";
import { BRIEF_MAX } from "@outreach/core/schemas";
import { TOP, allSteps, findStep, flowIssues, insertStep, makeStep, moveStep, removeStep, updateStep, type Container } from "@outreach/core/flow-tree";
import { useQuery } from "@tanstack/react-query";
import type { Contact } from "@outreach/core/types";
import { ApiError, ws } from "@/lib/api";
import { publishAgent, unpublishAgent } from "@/lib/actions";
import { creationOf } from "@/lib/agent-build";
import { getState, nowIso, update, useApp } from "@/lib/store";
import { useAgentBuilds } from "@/lib/use-agent-build";
import { humanize } from "@outreach/core/format";
import { businessOf, variableGroups } from "@outreach/core/variables";
import type { Flow, Step } from "@outreach/core/types";
import { FlowCanvas } from "../flow/flow-canvas";
import { metaOf } from "../flow/meta";
import { StepList, type StepListContext } from "../flow/step-list";
import { AddStepSheet, decisionFields, withFacts, type NewStepChoice } from "../flow/step-sheet";
import { Confirm } from "../confirm";
import { Popover } from "../popover";
import { EmptyState, Notice, NOTICE_BUTTON, Segmented, Toggle } from "../ui";
import { ALL_SETTINGS_KEY, needsAttention } from "@/lib/editor-view";
import { useMessagesReady } from "./caller-messages";
import { draftFields, useAgentWriter } from "./agent-writer";
import { ConfigTab } from "./config-tab";
import { DataTab } from "./data-tab";
import { KnowledgeTab } from "./knowledge-tab";
import { AgentMenu } from "./agent-menu";
import { PreviewPanel } from "./preview-panel";
import { ToolsTab } from "./tools-tab";
import { GoLiveButton } from "./go-live";
import { useLiveHeld } from "../billing";
import { openUpgrade } from "@/lib/upgrade";
import { BuildStrip } from "./build-strip";
import { ChangeWithAi } from "./change-with-ai";
import { StepPanel, TabBar } from "./editor-parts";
import { useSaidAs } from "./said-as";
import { saidAsFor, staleSaidAs } from "@outreach/core/said-as";
import { LockedFields } from "./locked-fields";
import { BuiltSheet } from "./readiness";
import { RehearsalPanel } from "./rehearsal";
import { SplitDivider, useSplit } from "./split-divider";

type SetupTab = "config" | "knowledge" | "data" | "tools" | "step";
type MainTab = "workflow" | "preview" | "rehearsal";
type View = "canvas" | "list";

function saveFlow(id: string, fn: (flow: Flow) => Flow): void {
  update((s) => ({ ...s, flows: s.flows.map((f) => (f.id === id ? { ...fn(f), updatedAt: nowIso() } : f)) }));
}

export function AgentEditor({ id }: { id: string }) {
  const app = useApp();
  const router = useRouter();
  const flow = app.flows.find((f) => f.id === id);
  const [setupTab, setSetupTab] = useState<SetupTab>("config");
  const [mainTab, setMainTab] = useState<MainTab>("preview");
  const [phoneSetup, setPhoneSetup] = useState(true); // phones show one pane: setup, or the main tab
  // Simple or all settings (owner 2026-12-16): simple shows what every agent needs; the choice is kept per browser.
  const [allSettings, setAllSettingsState] = useState(false);
  useEffect(() => setAllSettingsState(localStorage.getItem(ALL_SETTINGS_KEY) === "1"), []);
  const setAllSettings = (on: boolean) => {
    setAllSettingsState(on);
    localStorage.setItem(ALL_SETTINGS_KEY, on ? "1" : "0");
    if (!on) setSetupTab((t) => (t === "data" || t === "tools" ? "config" : t));
  };
  const [split, setSplit] = useSplit(); // the left pane's width in %, dragged with the divider
  const panes = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ container: Container; index: number } | null>(null);
  const [view, setView] = useState<View>("list");
  // Undo after Write with AI puts back only what the AI wrote, so edits made meanwhile stay (B28).
  const [undo, setUndo] = useState<Partial<Flow> | null>(null);
  const [drawn, setDrawn] = useState(0); // bumps when AI (or undo) replaces the workflow, so the canvas refits
  const [startWith, setStartWith] = useState<string | null>(null); // a description to write the agent from on open
  const [focusBrief, setFocusBrief] = useState(false); // "Start from scratch": the cursor waits in "Change with AI"
  const [builtOpen, setBuiltOpen] = useState(false); // "What was built" (readiness.tsx), for an agent Minti built
  // The build changed the draft on the server and it was loaded again: redraw the workflow, and close a step or an
  // undo that belonged to the old draft.
  const selectedNow = useRef(selectedId);
  selectedNow.current = selectedId;
  const build = useAgentBuilds(id, {
    onReloaded: () => {
      setDrawn((n) => n + 1);
      setUndo(null);
      const steps = getState()?.flows.find((f) => f.id === id)?.steps ?? [];
      if (selectedNow.current && !findStep(steps, selectedNow.current)) select(null);
    },
  });
  const locked = build.locked;
  const checkingSaidAs = useSaidAs(flow, locked);
  const writer = useAgentWriter();
  const held = useLiveHeld(); // the plan ended: live agents show as Paused
  // Contacts to try the preview as (a few from the server).
  const sampleContacts = useQuery({ queryKey: ["contacts-sample", app.workspace.id], queryFn: () => ws<Contact[]>("/contacts/sample?limit=30") });
  // Go live / back to draft run on the server (same checks) and say why if refused.
  const [going, setGoing] = useState(false);
  const [goProblem, setGoProblem] = useState<string | null>(null);
  const go = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setGoing(true);
    setGoProblem(null);
    try {
      await fn();
      return true;
    } catch (err) {
      // Needs the plan: the upgrade sheet has opened with the reason (lib/api.ts); nothing to repeat here.
      if (err instanceof ApiError && err.code === "upgrade") return false;
      const issues = err instanceof ApiError ? (err.details as { issues?: string[] } | undefined)?.issues : undefined;
      setGoProblem(issues?.length ? issues.join(" ") : err instanceof Error ? err.message : "That didn't work.");
      return false;
    } finally {
      setGoing(false);
    }
  };

  useEffect(() => {
    if (window.matchMedia("(min-width: 768px)").matches) setView("canvas");
    // A freshly written agent opens on its workflow, so the owner sees what was built.
    const params = new URLSearchParams(window.location.search);
    if (params.get("blank") === "1") setFocusBrief(true);
    // From "What should this agent do?": write it from that description now, and drop it from the address
    // (so a reload or a shared link doesn't write it again).
    const described = params.get("describe")?.trim();
    if (described) {
      setStartWith(described);
      params.delete("describe");
    }
    // Land on Preview or Rehearsal when asked (phones open on Setup otherwise).
    const preview = params.get("preview") === "1";
    const rehearsal = params.get("rehearsal") === "1";
    if (preview || rehearsal) {
      setMainTab(rehearsal ? "rehearsal" : "preview");
      setPhoneSetup(false);
      params.delete("preview");
      params.delete("rehearsal");
    }
    if (described || preview || rehearsal) window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the editor opens
  }, []);

  /** Config, scrolled to one of its parts (the number, the welcome, business facts). */
  const showConfig = (anchor: string) => {
    setSelectedId(null);
    setSetupTab("config");
    setPhoneSetup(true);
    setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  // The written confirmation text, added in one click from the suggestion (owner 2026-12-16), shown on Tools to edit.
  const addBookingText = () => {
    edit((f) => (confirmsBookingsByText(f) ? f : { ...f, messages: [...(f.messages ?? []).filter((m) => m.id !== BOOKING_TEXT_ID), bookingText()] }));
    setSelectedId(null);
    setSetupTab("tools");
    setPhoneSetup(true);
  };
  const showMain = (tab: MainTab) => {
    setMainTab(tab);
    setPhoneSetup(false);
  };
  // A clicked step opens on the left (the wide side) as its own tab; the workflow stays in view.
  const select = useCallback((stepId: string | null) => {
    setSelectedId(stepId);
    if (stepId) {
      setMainTab("workflow");
      setSetupTab("step");
      setPhoneSetup(true);
    } else setSetupTab((t) => (t === "step" ? "config" : t));
  }, []);

  const steps = useMemo(() => flow?.steps ?? [], [flow?.steps]);
  // Beyond "will it run": what makes a first call go badly (owner 2026-12-03). "block" joins the problems and keeps it
  // from going live; "suggest" is advice under its own heading, never counted or blocking.
  const messagesReady = useMessagesReady();
  const advice = useMemo(
    () => (flow ? agentAdvice(flow, { connected: app.integrations.filter((i) => i.connected).map((i) => i.id), contactFields: app.fieldDefs.map((d) => d.key), texts: messagesReady ? messagesReady.texts || messagesReady.textsAustralia : undefined }) : []),
    [flow, app.fieldDefs, app.integrations, messagesReady],
  );
  const suggestions = useMemo(() => advice.filter((a) => a.level === "suggest"), [advice]);
  const issues = useMemo(
    // A draft without a number isn't a problem: Go live gives it one (owner 2026-12-03). A live one without is.
    () => (flow ? [
      ...(flow.numberId || flow.status !== "live" ? [] : [{ message: "Pick a phone number for it to call from and answer on", stepId: undefined as string | undefined, number: true }]),
      ...flowIssues(flow, [...app.fieldDefs.map((d) => ({ key: d.key, type: d.type })), "name", "phone"], app.integrations.filter((i) => i.connected).map((i) => i.id)),
      ...advice.filter((a) => a.level === "block").map((a) => (a.stepId ? { message: a.message, stepId: a.stepId } : { message: a.message, stepId: undefined, facts: true })),
    ] : []),
    [flow, app.fieldDefs, app.integrations, advice],
  );
  const questions = useMemo(() => Object.fromEntries(allSteps(steps).flatMap((s) => (s.kind === "ask" && s.field ? [[s.field, s.question]] : []))), [steps]);
  // Everything the instructions can use: the contact's fields and every answer the workflow saves.
  const vars = useMemo(() => withFacts(variableGroups(app.fieldDefs, Object.keys(questions).map((key) => ({ key, label: humanize(key) }))), flow?.facts), [app.fieldDefs, questions, flow?.facts]);
  const ctx: StepListContext = useMemo(
    () => ({
      defs: app.fieldDefs,
      questions,
      transfers: flow?.transfers,
      messages: flow?.messages,
      selectedId,
      activeId,
      issueIds: new Set(issues.flatMap((i) => (i.stepId ? [i.stepId] : []))),
      readOnly: locked,
      onAdd: (container, index) => !locked && setAdding({ container, index }),
      onSelect: (sid) => select(sid),
    }),
    [app.fieldDefs, questions, flow?.transfers, flow?.messages, selectedId, activeId, issues, select, locked],
  );

  if (!flow) {
    return <EmptyState icon={<MessageSquareText size={20} />} title="This agent isn't here" body="It may have been deleted." action={<Link href="/agents" className="btn-primary">Back to agents</Link>} />;
  }

  // Locked: nothing is changed (the API would answer 409 "building", and the build's own changes would be lost).
  const edit = (fn: (f: Flow) => Flow) => {
    if (!locked) saveFlow(flow.id, fn);
  };
  const callingIn = app.campaigns.filter((c) => c.agentId === flow.id && c.status === "running");
  const setSteps = (fn: (s: Step[]) => Step[]) => edit((f) => ({ ...f, steps: fn(f.steps) }));
  const selected = selectedId ? findStep(flow.steps, selectedId) : null;
  const pick = (choice: NewStepChoice) => {
    if (!adding || locked) return;
    const step = makeStep(choice.kind, choice.action);
    setSteps((s) => insertStep(s, adding.container, adding.index, step));
    setAdding(null);
    select(step.id);
  };

  /** A blank agent, written whole from what the owner described. Returns a problem to show, or null. */
  const writeAgent = async (brief: string): Promise<string | null> => {
    if (locked) return BUILDING_MESSAGE;
    const draft = await writer.writeAgent({ brief, business: app.settings.businessName, fields: draftFields(app), connected: app.integrations.filter((i) => i.connected).map((i) => i.id), language: flow.agent.language });
    if (!draft) return writer.lastError() ?? "Couldn't write the agent. Try describing it differently.";
    setSelectedId(null);
    setDrawn((n) => n + 1);
    const { agentName, language, ...parts } = draft;
    // Its lines come back in its language (the one asked for, or the agent's): with a voice that speaks it.
    edit((f) => {
      const lang = language || f.agent.language;
      const agent = { ...f.agent, ...(agentName ? { name: agentName } : {}), language: lang, voiceId: voiceFor(lang, voiceById(f.agent.voiceId)).id };
      return { ...f, ...parts, agent, textsIn: lang, brief: brief.slice(0, BRIEF_MAX), name: /^(untitled|new) agent$/i.test(f.name.trim()) || !f.name.trim() ? draft.name : f.name, askRequired: {} };
    });
    showMain("workflow");
    return null;
  };
  /** A change from "Change with AI" (or its Undo): the workflow redraws, the step panel closes. */
  const applyParts = (parts: Partial<Flow>) => {
    setSelectedId(null);
    setDrawn((n) => n + 1);
    edit((f) => ({ ...f, ...parts }));
  };
  const rebuildWorkflow = async () => {
    if (locked) return;
    const newSteps = await writer.rebuildWorkflow({
      brief: flow.brief ?? "",
      business: businessOf(flow, app.settings.businessName),
      fields: draftFields(app),
      connected: app.integrations.filter((i) => i.connected).map((i) => i.id),
      agent: { name: flow.agent.name, prompt: flow.prompt, greeting: flow.greeting, direction: flow.direction },
      language: flow.agent.language,
    });
    if (!newSteps) return;
    const now = app.flows.find((f) => f.id === id) ?? flow;
    setUndo({ steps: now.steps, askRequired: now.askRequired });
    setSelectedId(null);
    setDrawn((n) => n + 1);
    edit((f) => ({ ...f, steps: newSteps, askRequired: {} }));
    showMain("workflow");
  };

  // In the simple view Data, Tools and Rehearsal are hidden, except a tab that's open (something sent you there) and
  // Tools when it has a problem: nothing that stops the agent going live is ever out of sight.
  const attention = needsAttention(flow, app.integrations.filter((i) => i.connected).map((i) => i.id));
  const setupTabs: { id: SetupTab; label: string; count?: number }[] = [
    { id: "config", label: "Setup" },
    { id: "knowledge", label: "Knowledge", count: docsForAgent(app, flow).length },
    ...(allSettings || setupTab === "data" ? [{ id: "data" as const, label: "Data", count: dataSchema(flow).length }] : []),
    ...(allSettings || attention.tools || setupTab === "tools" ? [{ id: "tools" as const, label: "Tools", count: flow.tools.length + (flow.transfers?.length ?? 0) + (flow.messages?.length ?? 0) || undefined }] : []),
    ...(selected ? [{ id: "step" as const, label: metaOf(selected).label }] : []),
  ];
  const showRehearsal = allSettings || mainTab === "rehearsal";

  return (
    <div className="flex h-[calc(100dvh-48px)] flex-col max-lg:h-[calc(100dvh-48px-60px)]">
      {/* Header */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3 sm:px-4">
        <Link href="/agents" className="btn-icon" aria-label="All agents"><ArrowLeft size={16} /></Link>
        <input
          className={clsx("min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-1 text-base font-semibold tracking-[-0.01em] outline-none transition-colors", locked ? "cursor-default" : "hover:bg-subtle focus:bg-surface focus:ring-[3px] focus:ring-fg/5")}
          value={flow.name}
          onChange={(e) => edit((f) => ({ ...f, name: e.target.value }))}
          readOnly={locked}
          title={locked ? BUILDING_MESSAGE : undefined}
          aria-label="Agent name"
        />
        {(issues.length > 0 || suggestions.length > 0) && (
          <Popover
            align="end"
            className="w-80"
            trigger={
              issues.length > 0 ? (
                <button type="button" className={clsx("h-8 px-2", flow.status === "live" ? "btn-secondary border-amber-500/50 text-amber-800 dark:text-amber-300" : "btn-ghost text-amber-700 dark:text-amber-400")}>
                  <AlertTriangle size={15} /> {flow.status === "live" ? `Live with ${issues.length} ${issues.length === 1 ? "problem" : "problems"}` : `${issues.length} to fix`}
                </button>
              ) : (
                <button type="button" className="btn-ghost h-8 px-2" aria-label={`${suggestions.length} ${suggestions.length === 1 ? "suggestion" : "suggestions"}`}>
                  <Lightbulb size={15} /> <span className="max-sm:hidden">Suggestions</span>
                </button>
              )
            }
          >
            {issues.length > 0 && (
              <>
                <div className="mb-1.5 text-sm font-medium">{flow.status === "live" ? "This live agent has problems. Calls may go wrong until they're fixed." : "Fix before going live"}</div>
                <ul className="space-y-1">
                  {issues.map((issue, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        disabled={!issue.stepId && !("number" in issue) && !("facts" in issue)}
                        onClick={() => {
                          if (issue.stepId) select(issue.stepId);
                          else if ("number" in issue) showConfig("agent-number");
                          else if ("facts" in issue) showConfig("agent-facts");
                        }} className="w-full rounded-md px-2 py-1.5 text-left text-sm text-fg-2 hover:bg-muted disabled:hover:bg-transparent">{issue.message}</button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {suggestions.length > 0 && (
              <div className={clsx(issues.length > 0 && "mt-3 border-t border-line pt-3")}>
                <div className="flex items-center gap-1.5 text-sm font-medium"><Lightbulb size={14} className="text-fg-3" aria-hidden /> Suggestions</div>
                <p className="mb-1.5 mt-0.5 text-xs text-fg-3">Worth a look. They don&apos;t stop it going live.</p>
                <ul className="space-y-1">
                  {suggestions.map((s, i) => (
                    <li key={i}>
                      <button type="button" onClick={() => (s.fix === "booking_text" ? addBookingText() : s.stepId ? select(s.stepId) : showConfig("agent-welcome"))} className="w-full rounded-md px-2 py-1.5 text-left text-sm text-fg-2 hover:bg-muted">{s.message}</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Popover>
        )}
        <AgentMenu flow={flow} locked={locked} afterDelete={() => router.push("/agents")} />
        {flow.status === "live" ? (
          <>
            {/* Calls and campaigns use the published version: edits since then reach them only once published (owner 2026-12-01: a new voice wasn't heard). */}
            {flow.unpublishedChanges && (
              <button type="button" className="btn-primary h-8" disabled={issues.length > 0 || going || locked} onClick={() => void go(() => publishAgent(flow.id))} title={locked ? BUILDING_MESSAGE : issues.length ? issues[0]?.message : "Calls and campaigns use the published version. Publish your edits so they use these."}>
                {going ? "Publishing…" : "Publish changes"}
              </button>
            )}
            {/* The plan ended: it isn't taking calls, so not "Live" but Paused, and the way back is renewing (owner 2026-12-03). */}
            {held ? (
              <button
                type="button"
                className="btn-secondary h-8 text-fg-2"
                title="Your plan has ended, so it isn't taking calls"
                onClick={() => openUpgrade({ title: "Renew Minti", reason: `Your plan has ended, so ${flow.name.trim() || "this agent"} isn't taking calls. Renew and it's live again straight away.`, what: `put ${flow.name.trim() || "this agent"} back live` })}
              >
                <PauseCircle size={15} /> Paused · plan ended
              </button>
            ) : (
            /* One tap used to take it offline: ask first (calls to its number stop being answered). The API refuses while a campaign is calling with it. */
            <Confirm
              trigger={<button type="button" className="btn-secondary h-8 border-emerald-500/40 text-emerald-700 dark:text-emerald-400" disabled={going || locked} title={locked ? BUILDING_MESSAGE : "Switch back to draft"}><CheckCircle2 size={15} /> Live</button>}
              title={`Take ${flow.name.trim() || "this agent"} offline?`}
              body="Calls to its number will hear that it isn't taking calls, and its campaigns can't run until it's live again."
              blocked={callingIn.length ? `It's calling in ${callingIn.map((c) => `“${c.name}”`).join(", ")}. Pause that first, then take it offline.` : undefined}
              action="Take offline"
              danger
              onConfirm={() => void go(() => unpublishAgent(flow.id))}
            />
            )}
          </>
        ) : (
          <GoLiveButton flow={flow} blocked={locked ? BUILDING_MESSAGE : issues[0]?.message ?? null} busy={going} publish={() => go(() => publishAgent(flow.id))} />
        )}
      </div>

      <BuildStrip builds={build.builds} agent={{ id: flow.id, name: flow.name, hasSteps: flow.steps.length > 0 }} onRehearsal={() => showMain("rehearsal")} onBuilt={() => setBuiltOpen(true)} />

      {/* Calls use the version that went live; edits since wait for Publish. It was explained only in the button's hover
          title, which phones never show (review 2026-12-16; owner 2026-12-01: a new voice wasn't heard on calls). */}
      {flow.status === "live" && flow.unpublishedChanges && !locked && (
        <Notice bar tone="info" className="px-3 sm:px-4" title={`You've changed ${flow.name.trim() || "this agent"} since it went live.`}>
          Calls still use the earlier version until you press Publish changes.
          {issues.length > 0 && ` Fix ${issues.length === 1 ? "the problem" : `the ${issues.length} problems`} first.`}
        </Notice>
      )}

      {goProblem && (
        <Notice bar role="alert" action={<button type="button" className={NOTICE_BUTTON} onClick={() => setGoProblem(null)}>Dismiss</button>}>
          {goProblem}
        </Notice>
      )}

      {/* Phones: one pane at a time */}
      <div className="flex shrink-0 border-b border-line px-3 py-2 md:hidden">
        <Segmented<"setup" | MainTab>
          value={phoneSetup ? "setup" : mainTab}
          onChange={(v) => (v === "setup" ? setPhoneSetup(true) : showMain(v))}
          options={[{ value: "setup", label: "Setup" }, { value: "workflow", label: "Workflow" }, { value: "preview", label: "Preview" }, ...(showRehearsal ? [{ value: "rehearsal" as const, label: "Rehearse" }] : [])]}
        />
      </div>

      <div ref={panes} className="flex min-h-0 flex-1" style={{ "--split": `${split}%` } as CSSProperties}>
        {/* Left: the agent's setup (its width set by the divider from tablet up) */}
        <aside className={clsx("flex w-full min-w-0 flex-col bg-surface md:w-auto md:flex-none md:basis-[var(--split)]", !phoneSetup && "max-md:hidden")}>
          <div className="flex shrink-0 items-center gap-2 border-b border-line pr-3">
            <div className="min-w-0 flex-1">
              <TabBar
                tabs={setupTabs}
                value={setupTab}
                onChange={(t) => {
                  if (t !== "step") setSelectedId(null);
                  setSetupTab(t);
                }}
                bare
              />
            </div>
            {/* Not a <label>: a click on the switch inside one fires twice. */}
            <span className="flex shrink-0 items-center gap-2 text-xs text-fg-3">
              <span>All settings</span>
              <Toggle checked={allSettings} onChange={setAllSettings} label="Show all settings" />
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <LockedFields locked={locked}>
            {setupTab === "config" && (
              <ConfigTab
                flow={flow}
                onEdit={edit}
                all={allSettings}
                attention={attention}
                onShowAll={() => setAllSettings(true)}
                vars={vars}
                busy={writer.busy}
                error={writer.busy === null && writer.mode === "workflow" ? writer.error : null}
                onRebuild={rebuildWorkflow}
                canUndo={undo !== null}
                onUndo={() => {
                  if (undo) edit((f) => ({ ...f, ...undo }));
                  setDrawn((n) => n + 1);
                  setUndo(null);
                  setSelectedId(null);
                }}
                onDismissUndo={() => setUndo(null)}
              />
            )}
            {setupTab === "knowledge" && <KnowledgeTab flow={flow} />}
            {setupTab === "data" && <DataTab flow={flow} onEdit={edit} />}
            {setupTab === "tools" && <ToolsTab flow={flow} app={app} onEdit={edit} />}
            </LockedFields>
            {setupTab === "step" && selected && (
              <StepPanel
                step={selected}
                fields={decisionFields(flow.steps, app.fieldDefs, flow)}
                facts={flow.facts}
                transfers={flow.transfers}
                messages={flow.messages}
                saidAs={selected.kind === "say" || selected.kind === "ask" ? { text: saidAsFor(flow, selected.id), checking: checkingSaidAs && staleSaidAs(flow).some((l) => l.key === selected.id) } : undefined}
                locked={locked}
                onChange={(patch) => setSteps((s) => updateStep(s, selected.id, patch))}
                onMove={(d) => setSteps((s) => moveStep(s, selected.id, d))}
                onDelete={() => {
                  setSteps((s) => removeStep(s, selected.id));
                  select(null);
                }}
                onClose={() => select(null)}
              />
            )}
          </div>
          {locked ? (
            <p className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2.5 text-sm text-fg-3">
              <Lock size={14} className="shrink-0" aria-hidden /> Change with AI is back when the rehearsal finishes.
            </p>
          ) : (
            <ChangeWithAi flow={flow} onApply={applyParts} onWriteWhole={writeAgent} writing={writer.busy === "agent"} focus={focusBrief} startWith={startWith} />
          )}
        </aside>

        <SplitDivider container={panes} pct={split} onChange={setSplit} />

        {/* Right: Workflow | Preview | Rehearsal */}
        <section className={clsx("flex min-w-0 flex-1 flex-col lg:min-w-[320px]", phoneSetup && "max-md:hidden")}>
          <div className="flex shrink-0 items-center gap-3 border-b border-line pr-3 max-md:hidden">
            <TabBar tabs={[{ id: "workflow", label: "Workflow", count: allSteps(flow.steps).length }, { id: "preview", label: "Preview" }, ...(showRehearsal ? [{ id: "rehearsal" as const, label: "Rehearsal" }] : [])]} value={mainTab} onChange={setMainTab} bare />
            {mainTab === "workflow" && (
              <div className="ml-auto">
                <Segmented<View> value={view} onChange={setView} options={[{ value: "canvas", label: "Canvas" }, { value: "list", label: "List" }]} />
              </div>
            )}
          </div>

          <div className="relative min-h-0 flex-1">
            {/* Workflow (stays mounted under Preview so the canvas keeps its place) */}
            <div className={clsx("absolute inset-0", mainTab !== "workflow" && "invisible")}>
              {view === "canvas" ? (
                <FlowCanvas
                  key={drawn}
                  steps={flow.steps}
                  greeting={flow.greeting}
                  ctx={ctx}
                  onAddAt={(at) => !locked && setAdding(at)}
                  onEditGreeting={() => {
                    setSetupTab("config");
                    setPhoneSetup(true);
                  }}
                />
              ) : (
                <div className="h-full overflow-y-auto px-4 pb-10 pt-4">
                  <div className="mx-auto max-w-2xl">
                    <StepList steps={flow.steps} container={TOP} depth={0} ctx={ctx} />
                  </div>
                </div>
              )}
              {writer.busy && (
                <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background/70 backdrop-blur-[2px]">
                  <Loader2 size={20} className="animate-spin text-fg-3" />
                  <span className="text-sm text-fg-2">{writer.busy === "agent" ? "Writing your agent…" : "Rebuilding the workflow…"}</span>
                </div>
              )}
            </div>

            {/* Preview (stays mounted so a call carries on while you look at the workflow) */}
            <div className={clsx("absolute inset-0 bg-background", mainTab !== "preview" && "invisible")}>
              <PreviewPanel flow={flow} business={businessOf(flow, app.settings.businessName)} contacts={sampleContacts.data ?? []} onActiveStep={setActiveId} />
            </div>

            {/* Rehearsal: AI callers ring it, Minti improves what goes wrong (owner 2026-12-03) */}
            {mainTab === "rehearsal" && (
              <div className="absolute inset-0 bg-background">
                <RehearsalPanel
                  flow={flow}
                  builds={build.builds}
                  onUndone={() => {
                    setDrawn((n) => n + 1);
                    setUndo(null);
                    select(null);
                  }}
                  onFacts={() => showConfig("agent-facts")}
                  onBuilt={() => setBuiltOpen(true)}
                />
              </div>
            )}
          </div>
        </section>
      </div>

      <AddStepSheet open={adding !== null && !locked} onClose={() => setAdding(null)} onPick={pick} />
      <BuiltSheet
        report={creationOf(build.builds)?.report ?? null}
        flow={flow}
        open={builtOpen}
        onClose={() => setBuiltOpen(false)}
        onGoLive={() => setBuiltOpen(false)}
        locked={locked}
        fileName={creationOf(build.builds)?.fileName ?? null}
        builtAt={creationOf(build.builds)?.updatedAt ?? ""}
      />
    </div>
  );
}
