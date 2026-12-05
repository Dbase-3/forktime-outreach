"use client";

// "Start from scratch": ONE way to create an agent (owner 2026-12-03: "don't consider document creation something
// else, it's just an uploading mode, everything remains the same"). One box, "What should this agent do?": type a
// sentence or two, paste a whole call script, or attach / drop a document (Word, PDF, text), with or without notes.
// Example requests type themselves into the empty box and a few one-click starts show what agents can do.
// Build = pick the opening and closings (owner 2026-12-05, in this same window), then the server reads it and builds
// the agent, its call guide and (for calls it makes) a draft campaign: about a minute on the build page, then the
// editor. Skip = a blank agent. No name or number here: both are set later in Config.

import clsx from "clsx";
import { FileText, Paperclip, Sparkles, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BUILD_MIN_CHARS, DOCUMENT_MAX_CHARS } from "@outreach/core/agent-build";
import { formatBytes } from "@outreach/core/knowledge";
import { randomAgentName } from "@outreach/core/numbers";
import type { ChosenLinesT } from "@outreach/core/call-lines";
import { buildAgent, createAgent, type BuildInput } from "@/lib/actions";
import { DOCUMENT_TYPES, fileProblem, textProblem } from "@/lib/agent-build";
import { useApp } from "@/lib/store";
import { Modal } from "../ui";
import { useLinePicker } from "./line-picker";

/** What an agent can do, as people would ask for it. Shown typing in the empty box and as one-click starts. */
export const EXAMPLE_BRIEFS = [
  { label: "Book appointments", text: "Answer calls for my dental clinic, book check-ups in my Cal.com calendar and save new patients to GoHighLevel." },
  { label: "Qualify leads", text: "Call new leads from my list, ask their budget and when they want to buy, and book a demo with the ones who are ready." },
  { label: "Answer questions", text: "Answer questions about our opening hours, prices and services from our website, and take a message when we're closed." },
  { label: "Confirm bookings", text: "Call customers the day before their appointment to confirm it, and move it to a new time if they can't make it." },
  { label: "Save to my CRM", text: "Take enquiries for our real estate agency: get their name, phone, email and what they're looking for, and save them to Twenty." },
];

const EXAMPLE_TEXTS = EXAMPLE_BRIEFS.map((e) => e.text); // stable, so the typing doesn't restart each render

export function CreateAgentModal({ open, onClose, attach }: { open: boolean; onClose: () => void; /** Open with the file picker (Home's "Start from a document"). */ attach?: boolean }) {
  const app = useApp();
  const router = useRouter();
  const [brief, setBrief] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<null | "skip">(null);
  const [error, setError] = useState<string | null>(null);
  // Build first picks the opening and closings (owner 2026-12-05), then builds the agent with them.
  const [picking, setPicking] = useState<BuildInput | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const hint = useTypingHint(open && !brief && !file && !picking, EXAMPLE_TEXTS);

  useEffect(() => {
    if (!open) return;
    setBrief("");
    setFile(null);
    setError(null);
    setBusy(null);
    setPicking(null);
    if (attach) setTimeout(() => picker.current?.click(), 50);
  }, [open, attach]);

  const fileBad = file ? fileProblem(file) : null;
  const tooLong = textProblem(brief);
  const ready = !fileBad && !tooLong && (Boolean(file) || brief.trim().length >= BUILD_MIN_CHARS);

  const take = (list: FileList | null) => {
    const f = list?.[0];
    if (!f) return;
    setFile(f);
    setError(null);
    box.current?.focus();
  };
  const build = () => {
    if (!ready) return;
    setError(null);
    setPicking({ text: brief.trim(), ...(file ? { file } : {}) });
  };
  const skip = async () => {
    if (busy) return;
    setBusy("skip");
    setError(null);
    try {
      const flow = await createAgent({ templateId: null, name: randomAgentName(app.flows.map((f) => f.name)) });
      onClose();
      router.push(`/agents/${flow.id}?blank=1`);
    } catch (err) {
      setBusy(null);
      setError(err instanceof Error ? err.message : "Couldn't create the agent.");
    }
  };

  // After Build, the same window shows the opening and closing picker (owner 2026-12-05: one window, not a drawer).
  const lines = useLinePicker({
    active: open && picking !== null,
    source: picking,
    brief: picking ? picking.text || picking.file?.name || "" : "",
    onClose,
    onBack: () => setPicking(null),
    onDone: async (chosen: ChosenLinesT) => {
      if (!picking) return;
      const buildId = await buildAgent(picking, chosen); // a problem is shown in the picker
      onClose();
      router.push(`/agents/build/${buildId}`);
    },
  });

  if (picking) {
    return (
      <Modal open={open} onClose={onClose} title={lines.title} description={lines.description} footer={lines.footer} wide>
        {lines.body}
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="What should this agent do?"
      description="Describe it, paste your call script, or attach a document. AI builds it in about a minute."
      footer={
        <div className="flex items-center justify-between gap-2">
          <button type="button" className="btn-ghost" onClick={() => void skip()} disabled={busy !== null}>
            {busy === "skip" ? "Creating…" : "Skip, start blank"}
          </button>
          <button type="button" className="btn-primary" onClick={build} disabled={!ready || busy !== null}>
            <Sparkles size={15} aria-hidden /> Build agent
          </button>
        </div>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          build();
        }}
      >
        {/* The same coloured ring and wash as "Describe your agent" in the editor. A document can be dropped on it. */}
        <div
          className="ai-ring"
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            setOver(false);
            take(e.dataTransfer.files);
          }}
        >
          <div className={clsx("ai-card rounded-2xl p-3 transition-shadow focus-within:shadow-[0_0_0_3px_rgb(var(--accent)/0.12)]", over && "shadow-[0_0_0_3px_rgb(var(--accent)/0.25)]")}>
            <div className="flex gap-2.5">
              <Sparkles size={16} className="ai-twinkle mt-1 shrink-0 text-accent" aria-hidden />
              <textarea
                ref={box}
                className="max-h-[40vh] min-h-[7rem] flex-1 resize-none bg-transparent text-[16px] leading-relaxed text-fg outline-none placeholder:text-fg-4 sm:text-sm"
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                onKeyDown={(e) => {
                  // Enter builds (Shift+Enter for a new line), like a chat box.
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    build();
                  }
                }}
                maxLength={DOCUMENT_MAX_CHARS + 1}
                autoFocus
                aria-label="What this agent should do"
                placeholder={file ? "Anything to add? (Optional: the document is enough.)" : hint}
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 pl-[26px]">
              {file ? (
                <span className={clsx("inline-flex max-w-full items-center gap-2 rounded-lg border bg-surface py-1 pl-2.5 pr-1 text-sm", fileBad ? "border-rose-500/50" : "border-line")}>
                  <FileText size={14} className="shrink-0 text-fg-3" aria-hidden />
                  <span className="min-w-0 truncate font-medium">{file.name}</span>
                  <span className="shrink-0 text-xs text-fg-3">{formatBytes(file.size)}</span>
                  <button type="button" className="btn-icon h-6 w-6 shrink-0" aria-label="Remove the document" onClick={() => setFile(null)}>
                    <X size={13} />
                  </button>
                </span>
              ) : (
                <button type="button" className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-sm text-fg-2 transition-colors hover:bg-subtle hover:text-fg" onClick={() => picker.current?.click()}>
                  <Paperclip size={14} aria-hidden /> Attach a call script or document
                </button>
              )}
              <input
                ref={picker}
                type="file"
                className="sr-only"
                tabIndex={-1}
                accept={DOCUMENT_TYPES.join(",")}
                onChange={(e) => {
                  take(e.target.files);
                  e.target.value = ""; // picking the same file again still counts
                }}
              />
            </div>
          </div>
        </div>
        {(fileBad ?? tooLong) && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{fileBad ?? tooLong}</p>}
        {!file && (
          <div>
            <div className="mb-2 text-xs text-fg-3">Or start from one of these:</div>
            <div className="flex flex-wrap gap-1.5">
              {EXAMPLE_BRIEFS.map((e) => (
                <button
                  key={e.label}
                  type="button"
                  className="rounded-full border border-line bg-surface px-3 py-1.5 text-sm text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
                  onClick={() => {
                    setBrief(e.text);
                    box.current?.focus();
                  }}
                >
                  {e.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {error && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}

/**
 * Example requests typed into the empty box one letter at a time, held, then
 * the next. With reduced motion they just change every few seconds. Only runs
 * while `on` (open and empty).
 */
function useTypingHint(on: boolean, examples: string[]): string {
  const [shown, setShown] = useState(`e.g. ${examples[0]}`);
  useEffect(() => {
    if (!on) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let i = 0;
    let n = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const full = `e.g. ${examples[i]}`;
      if (still) {
        setShown(full);
        i = (i + 1) % examples.length;
        timer = setTimeout(tick, 4000);
        return;
      }
      n += 1;
      setShown(full.slice(0, n));
      if (n < full.length) timer = setTimeout(tick, 28);
      else {
        i = (i + 1) % examples.length;
        n = 0;
        timer = setTimeout(tick, 2600); // hold the whole line, then type the next
      }
    };
    tick();
    return () => clearTimeout(timer);
  }, [on, examples]);
  return shown;
}
