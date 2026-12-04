"use client";

// "Start from a document" (owner 2026-12-03: a client with a long call script builds the best agent on the first try,
// alone). Drop or pick a file (Word, PDF, text, Markdown), or paste the text (up to DOCUMENT_MAX_CHARS); Lisna reads
// it, builds the agent, its knowledge and campaign, runs practice calls and fixes what they find. The build runs on
// the server: this sheet starts it and goes to its page (/agents/build/<id>), which can be left and come back to.

import clsx from "clsx";
import { FileText, FileUp, Sparkles, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DOCUMENT_BUILD_AI_USES, DOCUMENT_MAX_CHARS } from "@outreach/core/agent-build";
import { FREE_PLAN, onFreePlan } from "@outreach/core/billing";
import { formatBytes } from "@outreach/core/knowledge";
import type { ChosenLinesT } from "@outreach/core/call-lines";
import { buildFromDocument, type DocumentInput } from "@/lib/actions";
import { DOCUMENT_MIN_CHARS, DOCUMENT_TYPES, fileProblem, textProblem } from "@/lib/agent-build";
import { useBilling } from "../billing";
import { Segmented, Sheet } from "../ui";
import { useLinePicker } from "./line-picker";

type Mode = "file" | "text";

/** What a build makes, said before it starts. */
const MAKES = [
  "The agent: welcome, instructions, workflow and the details it collects",
  "A knowledge document with the offer, answers to objections and the rules",
  "A draft campaign with the calling hours and tries the document asks for",
  "Practice calls with realistic callers, and fixes for what they find",
];

export function FromDocumentSheet({ open, onClose, startText }: { open: boolean; onClose: () => void; startText?: string }) {
  const router = useRouter();
  const { data: billing } = useBilling();
  const [mode, setMode] = useState<Mode>("file");
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPicking(null);
    setFile(null);
    setText(startText ?? "");
    setMode(startText ? "text" : "file");
    setProblem(null);
  }, [open, startText]);

  const pick = (list: FileList | null) => {
    const f = list?.[0];
    if (!f) return;
    setProblem(fileProblem(f));
    setFile(f);
  };
  const tooLong = textProblem(text);
  const fileBad = file ? fileProblem(file) : null;
  const ready = mode === "file" ? Boolean(file) && !fileBad : text.trim().length >= DOCUMENT_MIN_CHARS && !tooLong;

  // Build first picks the opening and closings (owner 2026-12-05); the build then keeps them word for word.
  const [picking, setPicking] = useState<DocumentInput | null>(null);
  const start = () => {
    if (!ready) return;
    setProblem(null);
    setPicking(mode === "file" && file ? { file } : { text: text.trim() });
  };
  const build = async (lines: ChosenLinesT) => {
    if (!picking) return;
    const buildId = await buildFromDocument(picking, lines); // a problem is shown in the line picker
    onClose();
    router.push(`/agents/build/${buildId}`);
  };

  const free = billing && onFreePlan(billing) && billing.free ? Math.max(0, FREE_PLAN.aiUses - billing.free.aiUsed) : null;

  // After Build, this same window shows the opening and closing picker (owner 2026-12-05: one window, not another).
  const picker = useLinePicker({
    active: open && picking !== null,
    source: picking,
    brief: picking && "text" in picking ? picking.text : (file?.name ?? ""),
    onClose,
    onBack: () => setPicking(null),
    onDone: build,
  });
  if (picking) {
    return (
      <Sheet open={open} onClose={onClose} title={picker.title} size="lg" footer={picker.footer}>
        <p className="mb-4 text-sm leading-relaxed text-fg-2">{picker.description}</p>
        {picker.body}
      </Sheet>
    );
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Start from a document"
      size="lg"
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 text-xs text-fg-3">
            {free === null ? "About 5 to 8 minutes." : free >= DOCUMENT_BUILD_AI_USES ? `Counts as ${DOCUMENT_BUILD_AI_USES} of the ${free} free AI builds you have left.` : `Counts as ${DOCUMENT_BUILD_AI_USES} AI builds; the free plan has ${free} left.`}
          </span>
          <button type="button" className="btn-primary shrink-0" disabled={!ready} onClick={start}>
            <Sparkles size={15} aria-hidden /> Build agent
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        <p className="text-sm leading-relaxed text-fg-2">
          Your call script, sales playbook or brief. Lisna reads it, builds the agent, then runs practice calls and fixes what they find: about 5 to 8 minutes. You can leave the page while it works.
        </p>

        <Segmented<Mode> value={mode} onChange={setMode} options={[{ value: "file", label: "Upload a file" }, { value: "text", label: "Paste text" }]} />

        {mode === "file" ? (
          <div className="space-y-3">
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                pick(e.dataTransfer.files);
              }}
              className={clsx("flex cursor-pointer flex-col items-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors", over ? "border-accent bg-accent/5" : "border-line-strong hover:bg-subtle")}
            >
              <FileUp size={22} className="text-fg-3" aria-hidden />
              <span className="mt-2 text-sm font-medium">Drop your document or browse</span>
              <span className="mt-1 text-xs text-fg-3">Word (.docx), PDF, text or Markdown · up to 15 MB</span>
              <input
                type="file"
                className="sr-only"
                accept={DOCUMENT_TYPES.join(",")}
                onChange={(e) => {
                  pick(e.target.files);
                  e.target.value = ""; // picking the same file again still counts
                }}
              />
            </label>
            {file && (
              <div className={clsx("flex items-center gap-3 rounded-lg border px-3 py-2.5", fileBad ? "border-rose-500/40" : "border-line")}>
                <FileText size={16} className="shrink-0 text-fg-3" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{file.name}</span>
                  <span className="block text-xs text-fg-3">{formatBytes(file.size)}</span>
                </span>
                <button type="button" className="btn-icon h-7 w-7" aria-label="Remove the file" onClick={() => { setFile(null); setProblem(null); }}>
                  <X size={14} />
                </button>
              </div>
            )}
          </div>
        ) : (
          <div>
            <textarea
              className={clsx("field min-h-[16rem] text-sm leading-relaxed", tooLong && "border-rose-500/60")}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Paste the whole document: the opening, the questions, the pitch, objections and answers, rules, voicemail…"
              aria-label="The document's text"
              autoFocus
            />
            <div className="mt-1.5 flex items-start justify-between gap-3 text-xs">
              <span className={clsx(tooLong ? "text-rose-700 dark:text-rose-400" : "text-fg-3")} role={tooLong ? "alert" : undefined}>
                {tooLong ?? (text.trim() && text.trim().length < DOCUMENT_MIN_CHARS ? "A few lines? “What should this agent do?” is quicker for that." : "Everything you paste is read, so leave in the details.")}
              </span>
              <span className={clsx("shrink-0 font-mono tabular-nums", tooLong ? "text-rose-700 dark:text-rose-400" : "text-fg-3")}>
                {text.length.toLocaleString("en")} / {DOCUMENT_MAX_CHARS.toLocaleString("en")}
              </span>
            </div>
          </div>
        )}

        {(problem ?? fileBad) && (
          <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{problem ?? fileBad}</p>
        )}

        <div className="rounded-xl border border-line bg-subtle/60 p-4">
          <div className="mb-2 text-sm font-medium">What you get</div>
          <ul className="space-y-1.5 text-sm text-fg-2">
            {MAKES.map((m) => (
              <li key={m} className="flex gap-2">
                <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-fg-4" aria-hidden />
                {m}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-fg-3">Then a readiness report: how the practice calls went, what was fixed, and the blanks to fill in before going live.</p>
        </div>
      </div>
    </Sheet>
  );
}
