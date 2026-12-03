"use client";

import clsx from "clsx";
import { ArrowDownLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, FilePlus2, FileText, Plus, Search, Sparkles, Workflow } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { relativeTime } from "@outreach/core/format";
import { useHome } from "@/lib/home";
import { useApp } from "@/lib/store";
import { TEMPLATES, type FlowTemplate } from "@outreach/core/templates";
import { PROVIDER_LABEL, voiceById } from "@outreach/core/voices";
import type { Direction } from "@outreach/core/types";
import { Avatar, Badge, EmptyState, PageHeader, Sheet } from "@/components/ui";
import { CreateAgentModal } from "@/components/agent/create-agent-modal";
import { FromDocumentSheet } from "@/components/agent/from-document";
import { createAgent } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { openUpgrade } from "@/lib/upgrade";
import { useBilling, useLiveHeld } from "@/components/billing";
import { freeLimitBlock } from "@outreach/core/billing";
import { randomAgentName } from "@outreach/core/numbers";
import { AgentMenu } from "@/components/agent/agent-menu";
import { TemplateIcon } from "@/components/agent/template-icon";

const DIRECTION: Record<Direction, { label: string; icon: typeof ArrowUpRight }> = {
  outbound: { label: "Makes calls", icon: ArrowUpRight },
  inbound: { label: "Answers calls", icon: ArrowDownLeft },
  both: { label: "Both ways", icon: ArrowLeftRight },
};

export default function AgentsPage() {
  const { flows, numbers } = useApp();
  const home = useHome();
  const router = useRouter();
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState("");
  const now = new Date();

  // The free plan has one agent (owner 2026-12-03): past it, "New agent" (and templates) open the upgrade sheet.
  const { data: billing } = useBilling();
  const held = useLiveHeld();
  const agentLimit = billing ? freeLimitBlock(billing, "agent") : null;
  const startNew = () => (agentLimit ? openUpgrade({ title: "Make another agent", reason: agentLimit, what: "make another agent" }) : setPicking(true));

  // "Start from a document" (owner 2026-12-03): a long call script → an agent, practised and fixed (from-document.tsx).
  // `text` carries a long description pasted into "What should this agent do?" over to it.
  const [fromDocument, setFromDocument] = useState<{ text?: string } | null>(null);
  const [describing, setDescribing] = useState(false);
  const startDocument = (text?: string) => {
    setPicking(false);
    setDescribing(false);
    if (agentLimit) return openUpgrade({ title: "Make another agent", reason: agentLimit, what: "make another agent" });
    setFromDocument({ text });
  };

  // Home's "Create an agent" links here with ?new=1; a build's "Try again" with ?new=document.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("new");
    if (asked === "1") setPicking(true);
    if (asked === "document") {
      window.history.replaceState(null, "", window.location.pathname);
      startDocument();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);

  // Scratch: "What should this agent do?" (CreateAgentModal). A template opens straight away, named after
  // it; name and number are set later in Config (owner 2026-11-28: don't ask them up front).
  const [problem, setProblem] = useState<string | null>(null);
  const create = async (template: FlowTemplate | null) => {
    setPicking(false);
    setProblem(null);
    if (agentLimit) return openUpgrade({ title: "Make another agent", reason: agentLimit, what: "make another agent" });
    if (!template) return setDescribing(true);
    try {
      const taken = flows.map((f) => f.name);
      const flow = await createAgent({ templateId: template.id, name: taken.includes(template.name) ? randomAgentName(taken) : template.name });
      router.push(`/agents/${flow.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "upgrade") return; // the upgrade sheet says why
      setProblem(err instanceof Error ? err.message : "Couldn't create the agent.");
    }
  };
  const q = query.trim().toLowerCase();
  const shown = flows.filter((f) => !q || `${f.name} ${f.description} ${f.agent.name}`.toLowerCase().includes(q));
  const newButton = (
    <button type="button" className="btn-primary" onClick={startNew}>
      {agentLimit ? <Sparkles size={15} /> : <Plus size={15} />} New agent
    </button>
  );

  return (
    <div>
      <PageHeader title="Agents" subtitle="Each agent has a voice, a workflow, what it knows and what it collects." actions={newButton} />
      {problem && <p className="mb-4 text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}

      <div className="mb-5 rounded-xl border border-line bg-surface p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-medium">Start from a template</h2>
          <button type="button" className="flex items-center gap-1 text-xs text-fg-3 hover:text-fg" onClick={startNew}>All templates <ArrowRight size={12} /></button>
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {TEMPLATES.slice(0, 3).map((t) => (
            <button key={t.id} type="button" onClick={() => void create(t)} className="flex items-start gap-3 rounded-lg border border-line p-3 text-left transition-colors hover:border-line-strong hover:bg-subtle">
              <TemplateIcon template={t} />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{t.name}</span>
                <span className="mt-0.5 line-clamp-2 block text-xs text-fg-3">{t.blurb}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      {flows.length === 0 ? (
        <EmptyState icon={<Workflow size={20} />} title="No agents yet" body="Start from scratch or from a template. You can change everything later." action={newButton} />
      ) : (
        <>
          <div className="relative mb-3 sm:w-72">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-4" />
            <input className="field pl-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search agents" />
          </div>
          <div className="card overflow-hidden">
            <table className="w-full table-fixed text-sm">
              <thead className="bg-subtle/60 text-left">
                <tr>
                  <th className="metric-label px-4 py-2.5 font-normal">Name</th>
                  <th className="metric-label hidden w-44 px-4 py-2.5 font-normal md:table-cell">Voice</th>
                  <th className="metric-label hidden w-40 px-4 py-2.5 font-normal xl:table-cell">Number</th>
                  <th className="metric-label hidden w-36 px-4 py-2.5 font-normal lg:table-cell">Used for</th>
                  <th className="metric-label hidden w-24 px-4 py-2.5 text-right font-normal sm:table-cell">7d calls</th>
                  <th className="metric-label hidden w-28 px-4 py-2.5 font-normal lg:table-cell">Edited</th>
                  <th className="metric-label w-24 px-4 py-2.5 text-right font-normal">Status</th>
                  <th className="w-12 px-2 py-2.5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((flow) => {
                  const dir = DIRECTION[flow.direction];
                  const DirIcon = dir.icon;
                  const voice = voiceById(flow.agent.voiceId);
                  const number = numbers.find((n) => n.id === flow.numberId);
                  return (
                    <tr key={flow.id} onClick={() => router.push(`/agents/${flow.id}`)} className="cursor-pointer transition-colors hover:bg-subtle">
                      <td className="px-4 py-3">
                        <Link href={`/agents/${flow.id}`} className="block truncate font-medium" onClick={(e) => e.stopPropagation()}>{flow.name}</Link>
                        <span className="block truncate text-xs text-fg-3">{flow.description || "No description"}</span>
                      </td>
                      <td className="hidden px-4 py-3 md:table-cell">
                        <span className="flex items-center gap-2">
                          <Avatar name={flow.agent.name} className="h-6 w-6 text-2xs" />
                          <span className="truncate">{flow.agent.name} <span className="text-fg-3">· {voice.accent} · {PROVIDER_LABEL[voice.provider]}</span></span>
                        </span>
                      </td>
                      <td className="hidden px-4 py-3 xl:table-cell">{number ? <span className="font-mono text-xs">{number.display}</span> : <span className="text-xs text-amber-700 dark:text-amber-400">No number yet</span>}</td>
                      <td className="hidden px-4 py-3 text-fg-2 lg:table-cell"><span className="flex items-center gap-1.5"><DirIcon size={13} className="text-fg-4" /> {dir.label}</span></td>
                      <td className="hidden px-4 py-3 text-right font-mono text-xs sm:table-cell">{home.data?.agents[flow.id]?.stats.week ?? "…"}</td>
                      <td className="hidden px-4 py-3 text-fg-3 lg:table-cell">{relativeTime(flow.updatedAt)}</td>
                      <td className="px-4 py-3 text-right"><Badge tone={flow.status === "live" && !held ? "green" : "gray"} dot>{flow.status === "live" ? (held ? "Paused" : "Live") : "Draft"}</Badge></td>
                      <td className="px-2 py-3 text-right" onClick={(e) => e.stopPropagation()}><AgentMenu flow={flow} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <Sheet open={picking} onClose={() => setPicking(false)} title="New agent" size="lg">
        <div className="mb-5 grid gap-2 sm:grid-cols-2">
          <button type="button" onClick={() => void create(null)} className="flex w-full items-start gap-3 rounded-xl border border-dashed border-line-strong p-3.5 text-left transition-colors hover:bg-subtle">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-2"><FilePlus2 size={16} /></span>
            <span>
              <span className="block text-sm font-medium">Start from scratch</span>
              <span className="block text-xs text-fg-3">Describe it and AI writes the instructions and workflow, or build it yourself</span>
            </span>
          </button>
          <button type="button" onClick={() => startDocument()} className="flex w-full items-start gap-3 rounded-xl border border-dashed border-line-strong p-3.5 text-left transition-colors hover:bg-subtle">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-2"><FileText size={16} /></span>
            <span>
              <span className="block text-sm font-medium">Start from a document</span>
              <span className="block text-xs text-fg-3">Upload your call script or playbook: Lisna builds the agent, practises it and fixes what it finds</span>
            </span>
          </button>
        </div>
        <h3 className="eyebrow mb-2">Templates</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {TEMPLATES.map((t) => {
            const DirIcon = DIRECTION[t.direction].icon;
            return (
              <button key={t.id} type="button" onClick={() => void create(t)} className={clsx("flex flex-col items-start rounded-xl border border-line p-3.5 text-left transition-colors hover:border-line-strong hover:bg-subtle")}>
                <span className="flex w-full items-start justify-between gap-2">
                  <TemplateIcon template={t} />
                  <DirIcon size={13} className="text-fg-4" aria-label={DIRECTION[t.direction].label} />
                </span>
                <span className="mt-2.5 text-sm font-medium">{t.name}</span>
                <span className="mt-1 text-xs leading-relaxed text-fg-3">{t.blurb}</span>
                <span className="mt-2.5"><Badge>{t.category}</Badge></span>
              </button>
            );
          })}
        </div>
      </Sheet>
      <CreateAgentModal open={describing} onClose={() => setDescribing(false)} onDocument={startDocument} />
      <FromDocumentSheet open={fromDocument !== null} onClose={() => setFromDocument(null)} startText={fromDocument?.text} />
    </div>
  );
}
