"use client";

// An agent's versions (owner 2026-12-18: "agent changes as a draft with Undo and Publish… versioning like Dialora with
// restore"). Edits save to the draft as you type; calls use the version last published. In the editor's header:
// Discard changes (the draft goes back to that version), Publish changes (with an optional note, and a word first when a
// running campaign uses the agent) and History: a side sheet with each published version (when, who, the note, what
// changed, how its calls went) and Restore, which puts an earlier version into the draft. Nothing reaches calls until
// it's published; Undo brings back what a Discard or Restore replaced.

import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { History } from "lucide-react";
import { useState } from "react";
import type { Campaign, Flow } from "@outreach/core/types";
import { agentVersions, discardAgentChanges, restoreAgentVersion, type AgentVersionRow } from "@/lib/actions";
import { useApp } from "@/lib/store";
import { Confirm } from "../confirm";
import { Popover } from "../popover";
import { Badge, Sheet } from "../ui";

const when = (iso: string, now = new Date()) => {
  const at = new Date(iso);
  return at.toLocaleString(undefined, { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit" });
};

/** "version 3" (the one calls use now), or "the published version" for an agent published before numbers were kept. */
const liveOne = (flow: Flow) => (flow.publishedVersion ? `version ${flow.publishedVersion}` : "the published version");

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** "12 calls · 9 answered · 4 did the job": real calls only. */
export function callsLine(c: AgentVersionRow["calls"]): string {
  if (!c.total) return "No real calls yet";
  return [plural(c.total, "call"), `${c.answered.toLocaleString()} answered`, ...(c.wins ? [`${c.wins.toLocaleString()} did the job`] : [])].join(" · ");
}

/** Publish changes: a note for History, and a word first when a running campaign uses this agent. */
export function PublishChanges({ flow, callingIn, disabled, title, busy, onPublish }: { flow: Flow; callingIn: Campaign[]; disabled: boolean; title?: string; busy: boolean; onPublish: (note: string) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const next = (flow.publishedVersion ?? 0) + 1;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setNote("");
      }}
      align="end"
      className="w-80 max-w-[calc(100vw-2rem)]"
      trigger={
        <button type="button" className="btn-primary h-8" disabled={disabled} title={title}>
          {busy ? "Publishing…" : "Publish changes"}
        </button>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setOpen(false);
          onPublish(note);
          setNote("");
        }}
      >
        <div className="text-sm font-medium">Publish version {next}?</div>
        <p className="mt-1 text-sm leading-relaxed text-fg-2">
          {callingIn.length
            ? `It's calling in ${callingIn.map((c) => `“${c.name}”`).join(", ")} right now. Calls already going carry on as they are; every call after this uses version ${next}.`
            : `Calls from now on use version ${next}.`}
        </p>
        <label className="mt-3 block text-xs font-medium text-fg-2" htmlFor="publish-note">What changed? <span className="font-normal text-fg-3">(for History)</span></label>
        <input id="publish-note" className="field mt-1" value={note} maxLength={300} placeholder="Shorter welcome, new price" onChange={(e) => setNote(e.target.value)} autoFocus />
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" className="btn-ghost h-8 px-3 text-sm" onClick={() => setOpen(false)}>Cancel</button>
          <button type="submit" className="btn-primary h-8 px-3 text-sm">Publish</button>
        </div>
      </form>
    </Popover>
  );
}

/** Discard changes: the draft goes back to the version calls use. */
export function DiscardChanges({ flow, disabled, onDiscard }: { flow: Flow; disabled: boolean; onDiscard: () => void }) {
  return (
    <Confirm
      trigger={<button type="button" className="btn-ghost h-8 px-2 max-sm:hidden" disabled={disabled}>Discard</button>}
      title="Discard your changes?"
      body={`The draft goes back to ${liveOne(flow)}, the one calls use now. Undo brings your changes back.`}
      action="Discard changes"
      danger
      onConfirm={onDiscard}
    />
  );
}

/** The History button and its sheet. `go` runs an action the way the header does (shows a problem if refused). */
export function VersionHistory({ flow, locked, go, onReplaced }: { flow: Flow; locked: boolean; go: (fn: () => Promise<unknown>) => Promise<boolean>; onReplaced: () => void }) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const list = useQuery({ queryKey: ["agent-versions", app.workspace.id, flow.id], queryFn: () => agentVersions(flow.id), enabled: open, staleTime: 0 });
  const restore = async (v: AgentVersionRow) => {
    if (await go(() => restoreAgentVersion(flow.id, v.id))) {
      onReplaced();
      void list.refetch();
    }
  };
  const discard = async () => {
    if (await go(() => discardAgentChanges(flow.id))) {
      onReplaced();
      void list.refetch();
    }
  };
  return (
    <>
      <button type="button" className="btn-ghost h-8 px-2" onClick={() => setOpen(true)} aria-label="History" title="Versions you've published">
        <History size={15} /> <span className="max-md:hidden">History</span>
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="History">
        <p className="text-sm text-fg-2">Your edits save to a draft as you type. Calls use the version you last published. Restore puts an earlier version into the draft; it reaches calls once you publish it.</p>
        {list.isError && <p className="mt-4 text-sm text-fg-2">{list.error instanceof Error ? list.error.message : "Couldn't load the versions."}</p>}
        {list.isPending && <div className="mt-4 space-y-3">{[0, 1, 2].map((i) => <span key={i} className="skeleton block h-20 rounded-lg" />)}</div>}
        {list.data && <VersionList flow={flow} locked={locked} pending={list.data.pending} versions={list.data.versions} onRestore={(v) => void restore(v)} onDiscard={() => void discard()} />}
      </Sheet>
    </>
  );
}

/** The draft (when it differs from what calls use) and each published version, newest first. */
export function VersionList({ flow, locked, pending, versions, onRestore, onDiscard }: { flow: Flow; locked: boolean; pending: string[] | null; versions: AgentVersionRow[]; onRestore: (v: AgentVersionRow) => void; onDiscard: () => void }) {
  return (
    <div className="mt-4 divide-y divide-line rounded-xl border border-line">
      {/* The draft, when it differs from what calls use (or was never published). */}
      {(pending === null || (pending && pending.length > 0)) && (
        <div className="p-3.5">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">Draft</span>
            <Badge>Not live</Badge>
            {pending && pending.length > 0 && !locked && (
              <span className="ml-auto">
                <Confirm
                  trigger={<button type="button" className="btn-ghost h-7 px-2 text-xs">Discard</button>}
                  title="Discard your changes?"
                  body={`The draft goes back to ${liveOne(flow)}, the one calls use now. Undo brings your changes back.`}
                  action="Discard changes"
                  danger
                  onConfirm={onDiscard}
                />
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-fg-2">{pending === null ? "Never published. Calls use it once it goes live." : `Changed since ${liveOne(flow)}: ${pending.join(" · ")}`}</p>
        </div>
      )}
      {versions.map((v) => (
        <div key={v.id} className="p-3.5">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">Version {v.n}</span>
            {v.live && <Badge tone="green" dot>Live</Badge>}
            {/* The live one: the draft row's Discard does that. */}
            {!locked && !v.live && (
              <span className="ml-auto">
                <Confirm
                  trigger={<button type="button" className="btn-secondary h-7 px-2.5 text-xs">Restore</button>}
                  title={`Restore version ${v.n}?`}
                  body={`Your draft becomes version ${v.n}.${flow.unpublishedChanges || pending?.length ? " Your unpublished changes are replaced; Undo brings them back." : ""}${flow.status === "live" && flow.publishedVersion && flow.publishedVersion !== v.n ? ` Calls keep using version ${flow.publishedVersion} until you publish.` : ""}`}
                  action="Restore"
                  onConfirm={() => onRestore(v)}
                />
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-fg-3">{[when(v.publishedAt), v.by].filter(Boolean).join(" · ")}</p>
          {v.note && <p className="mt-1.5 text-sm text-fg">“{v.note}”</p>}
          <p className={clsx("mt-1.5 text-sm text-fg-2", !v.changes && v.n > 1 && "hidden")}>
            {v.n === 1 ? "First version" : v.changes?.length ? `Changed: ${v.changes.join(" · ")}` : "Published again with no changes"}
          </p>
          <p className="mt-1 text-sm text-fg-2">{callsLine(v.calls)}</p>
        </div>
      ))}
      {!versions.length && <p className="p-3.5 text-sm text-fg-2">No versions yet. Each time you publish, the version calls use is kept here, so you can see what changed and go back to it.</p>}
    </div>
  );
}
