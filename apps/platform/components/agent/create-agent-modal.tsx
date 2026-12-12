"use client";

// "Start from scratch" is a step-by-step builder (owner 2026-12-12, "a clean wizard with the steps at the top"):
//   1. Calls: answers / makes / both, and the kind of business (four with hand-written playbooks, or something else)
//   2. Job: what it should do: a sentence, a pasted call script or an attached document (one creation path, 2026-12-03)
//   3. People: who it may be talking to (modes: staff then the owner, a customer or a supplier…)
//   4. Approach (calls out only): openers and honest moves with whoever answers first; AI suggests some for other kinds
//   5. Tools: a calendar to book into, people to put calls through to, texts and emails
//   6. Review, then the opening and closings (the line picker, same window), then the server build (about a minute).
// The answers go with the text as `setup` (core agent-setup.ts). Skip = a blank agent. No name or number here.

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { BUILD_MIN_CHARS } from "@outreach/core/agent-build";
import { CALLS_OUT_ONLY, PLAYBOOKS, exampleBriefs, simplestPeople, startingPeople, type BuildSetup, type Industry } from "@outreach/core/agent-setup";
import { isBookingCalendar } from "@outreach/core/calendar";
import { integrationName } from "@outreach/core/connections";
import { modeIssues, peopleOf } from "@outreach/core/modes";
import { randomAgentName } from "@outreach/core/numbers";
import { flowFromTemplate } from "@outreach/core/templates";
import type { ChosenLinesT } from "@outreach/core/call-lines";
import type { Flow } from "@outreach/core/types";
import { buildAgent, createAgent, suggestApproach, type BuildInput } from "@/lib/actions";
import { fileProblem, textProblem } from "@/lib/agent-build";
import { useApp } from "@/lib/store";
import { Modal } from "../ui";
import { useLinePicker } from "./line-picker";
import { DIRECTIONS, StepApproach, StepBar, StepCalls, StepJob, StepPeople, StepReview, StepTools, type Pick } from "./wizard-steps";

/** What an agent can do, as people would ask for it (also used on Home). */
export const EXAMPLE_BRIEFS = [
  { label: "Book appointments", text: "Answer calls for my dental clinic, book check-ups in my Cal.com calendar and save new patients to GoHighLevel." },
  { label: "Qualify leads", text: "Call new leads from my list, ask their budget and when they want to buy, and book a demo with the ones who are ready." },
  { label: "Answer questions", text: "Answer questions about our opening hours, prices and services from our website, and take a message when we're closed." },
  { label: "Confirm bookings", text: "Call customers the day before their appointment to confirm it, and move it to a new time if they can't make it." },
  { label: "Save to my CRM", text: "Take enquiries for our real estate agency: get their name, phone, email and what they're looking for, and save them to Twenty." },
];

/** The builder's steps, in order (the step bar, and the preview on "Start from scratch"). */
export const ALL_STEPS = [
  { id: "calls", label: "Calls" },
  { id: "job", label: "What it does" },
  { id: "people", label: "Who it talks to" },
  { id: "approach", label: "Approach" },
  { id: "tools", label: "Tools" },
  { id: "review", label: "Review" },
];

const picks = (list: { id: string; label: string; text: string }[], on: (i: number) => boolean): Pick[] => list.map((x, i) => ({ ...x, on: on(i) }));

export function CreateAgentModal({ open, onClose, attach }: { open: boolean; onClose: () => void; /** Open on "What it does" with the file picker (Home's "Start from a document"). */ attach?: boolean }) {
  const app = useApp();
  const router = useRouter();
  const blankFlow = () => ({ ...flowFromTemplate(null, new Date(), app.settings.timezone || "UTC"), steps: [] as Flow["steps"] });

  const [at, setAt] = useState(0);
  const [reached, setReached] = useState(0);
  const [direction, setDirection] = useState<Flow["direction"]>("outbound");
  const [industry, setIndustry] = useState<Industry | null>(null);
  const [industryText, setIndustryText] = useState("");
  const [brief, setBrief] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [scratch, setScratch] = useState<Flow>(blankFlow);
  const [peopleTouched, setPeopleTouched] = useState(false);
  const [hooks, setHooks] = useState<Pick[]>([]);
  const [gatekeeper, setGatekeeper] = useState<Pick[]>([]);
  const [bestTimes, setBestTimes] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [suggestProblem, setSuggestProblem] = useState<string | null>(null);
  const [calendar, setCalendar] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState<BuildInput | null>(null);
  /** Which way the last step change went, so the next step slides in from that side. */
  const way = useRef("wizard-fwd");

  const calendars = useMemo(() => app.integrations.filter((i) => i.connected && isBookingCalendar(i.id)).map((i) => i.id), [app.integrations]);

  useEffect(() => {
    if (!open) return;
    setAt(attach ? 1 : 0);
    setReached(attach ? 1 : 0);
    setDirection("outbound");
    setIndustry(attach ? "other" : null);
    setIndustryText("");
    setBrief("");
    setFile(null);
    setScratch(blankFlow());
    setPeopleTouched(false);
    setNotes("");
    setError(null);
    setBusy(false);
    setPicking(null);
    setCalendar(calendars[0] ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a fresh start each time it opens
  }, [open, attach]);

  // Who it talks to and the suggestions follow the kind of business and direction until the owner changes them.
  useEffect(() => {
    if (!industry) return;
    if (!peopleTouched) setScratch((f) => ({ ...f, direction, modes: simplestPeople(industry, direction) }));
    const book = PLAYBOOKS[industry];
    setHooks(picks(book.hooks, (i) => i === 0));
    setGatekeeper(picks(book.gatekeeper, () => true));
    setBestTimes(book.bestTimes);
    setSuggestProblem(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the business or direction changes
  }, [industry, direction]);

  // A placeholder booking step, so "Send after every booking" is offered for texts and emails (never sent).
  useEffect(() => {
    setScratch((f) => ({ ...f, steps: calendar ? [{ id: "wiz_book", kind: "action", action: "book", detail: "", integration: calendar }] : [] }));
  }, [calendar]);

  const steps = ALL_STEPS.filter((s) => s.id !== "approach" || direction !== "inbound");
  const step = steps[Math.min(at, steps.length - 1)].id;
  const examples = industry ? exampleBriefs(industry, direction, industryText) : EXAMPLE_BRIEFS;
  const fileBad = file ? fileProblem(file) : null;
  const tooLong = textProblem(brief);
  const peopleProblem = modeIssues(scratch)[0] ?? null;

  /** What keeps a step from being left forwards (null = done). */
  const problemOf = (id: string): string | null =>
    id === "calls" ? (!industry ? "Pick the kind of business." : industry === "other" && industryText.trim().length < 2 ? "Say what kind of business." : null)
    : id === "job" ? (fileBad ?? tooLong ?? (file || brief.trim().length >= BUILD_MIN_CHARS ? null : "Say what it should do."))
    : id === "people" ? peopleProblem
    : null;
  const blocked = problemOf(step);
  /** The furthest step the bar can jump to: never past one that isn't done (owner 2026-12-12: clicking step 2 skipped step 1). */
  const firstUndone = steps.findIndex((s) => problemOf(s.id) !== null);
  const limit = firstUndone === -1 ? steps.length - 1 : firstUndone; // Next may land on it, never pass it
  const furthest = Math.min(reached, limit); // the bar: only steps already visited, up to that one

  const go = (i: number) => {
    if (i > limit) {
      // Going forwards past a step that isn't done: land on that step and say what it needs.
      if (limit !== at) setAt(limit);
      return setError(problemOf(steps[limit].id));
    }
    way.current = i >= at ? "wizard-fwd" : "wizard-back";
    setAt(i);
    setReached((r) => Math.max(r, i));
    setError(null);
  };
  const next = () => {
    if (blocked) return setError(blocked);
    if (at < steps.length - 1) return go(at + 1);
    setPicking({ text: brief.trim(), ...(file ? { file } : {}), setup: setupNow() });
  };

  /** Someone may pick up before the person it's for: step 3 has more than one person. */
  const answeredFirst = peopleOf(scratch).length > 1;

  const setupNow = (): BuildSetup => {
    const out = direction !== "inbound";
    const chosen = (l: Pick[]) => l.filter((x) => x.on && x.text.trim()).map(({ id, label, text }) => ({ id, label, text: text.trim() }));
    return {
      direction,
      industry: industry ?? "other",
      ...(industry === "other" && industryText.trim() ? { industryText: industryText.trim() } : {}),
      modes: peopleOf(scratch),
      hooks: out ? chosen(hooks) : [],
      gatekeeper: out && answeredFirst ? chosen(gatekeeper) : [],
      transfers: scratch.transfers ?? [],
      messages: scratch.messages ?? [],
      ...(calendar ? { calendar } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    };
  };

  const suggest = async () => {
    setSuggesting(true);
    setSuggestProblem(null);
    try {
      const got = await suggestApproach({ industry: industryText.trim() || "businesses", direction, goal: brief.trim().slice(0, 2000) });
      setHooks(picks(got.hooks, (i) => i === 0));
      setGatekeeper(picks(got.gatekeeper, () => true));
      setBestTimes(got.bestTimes);
    } catch (err) {
      setSuggestProblem(err instanceof Error ? err.message : "Couldn't suggest anything just now. Write your own instead.");
    } finally {
      setSuggesting(false);
    }
  };

  const skip = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const flow = await createAgent({ templateId: null, name: randomAgentName(app.flows.map((f) => f.name)) });
      onClose();
      router.push(`/agents/${flow.id}?blank=1`);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "Couldn't create the agent.");
    }
  };

  // After Review, the same window shows the opening and closing picker (owner 2026-12-05: one window, not a drawer).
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
      <Modal open={open} onClose={onClose} title={lines.title} description={lines.description} footer={lines.footer} wider>
        {lines.body}
      </Modal>
    );
  }

  const editScratch = (fn: (f: Flow) => Flow) => setScratch(fn);
  const on = (l: Pick[]) => l.filter((x) => x.on && x.text.trim());
  const reviewRows = [
    { step: "calls", label: "Calls", value: `${DIRECTIONS.find((d) => d.id === direction)?.label}${industry ? ` · ${industry === "other" ? industryText.trim() : PLAYBOOKS[industry].label}` : ""}` },
    { step: "job", label: "What it does", value: [file?.name, brief.trim().slice(0, 220) + (brief.trim().length > 220 ? "…" : "")].filter(Boolean).join("\n") },
    { step: "people", label: "Talks to", value: peopleOf(scratch).map((m) => m.name).join(", ") || "Everyone the same way" },
    ...(direction !== "inbound" ? [{ step: "approach", label: "Approach", value: [`${on(hooks).length} opener${on(hooks).length === 1 ? "" : "s"}`, ...(answeredFirst ? [`${on(gatekeeper).length} move${on(gatekeeper).length === 1 ? "" : "s"} with whoever answers`] : [])].join(" · ") }] : []),
    {
      step: "tools",
      label: "Tools",
      value:
        [
          calendar ? `Books into ${integrationName(calendar)}` : "",
          scratch.transfers?.length ? `Puts calls through to ${scratch.transfers.map((t) => t.name).join(", ")}` : "",
          scratch.messages?.length ? `Sends ${scratch.messages.map((m) => `“${m.name}”`).join(", ")}` : "",
        ]
          .filter(Boolean)
          .join("\n") || "Talks only",
    },
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create a new agent"
      wider
      footer={
        <div className="flex items-center justify-between gap-2">
          {at === 0 ? (
            <button type="button" className="btn-ghost" onClick={() => void skip()} disabled={busy}>
              {busy ? "Creating…" : "Skip, start blank"}
            </button>
          ) : (
            <button type="button" className="btn-ghost" onClick={() => go(at - 1)}>
              Back
            </button>
          )}
          <button type="button" className="btn-primary" onClick={next} disabled={busy || (step === "calls" && blocked !== null)} title={step === "calls" && blocked ? blocked : undefined}>
            {step === "review" ? "Pick the opening" : "Next"}
          </button>
        </div>
      }
    >
      <StepBar steps={steps} at={at} reached={furthest} onGo={go} />
      <div key={step} className={way.current}>
      {step === "calls" && <StepCalls direction={direction} industry={industry} industryText={industryText} onDirection={(d) => {
            setDirection(d);
            if (d === "inbound" && industry && CALLS_OUT_ONLY.includes(industry)) setIndustry(null); // customers are called, never a business that answers
          }} onIndustry={setIndustry} onIndustryText={setIndustryText} />}
      {step === "job" && <StepJob brief={brief} file={file} examples={examples} fileBad={fileBad} tooLong={tooLong} onBrief={setBrief} onFile={setFile} attachNow={attach && at === 1 && !file} />}
      {step === "people" && (
        <StepPeople
          scratch={scratch}
          seeds={industry ? startingPeople(industry, direction) : []}
          problem={error ? peopleProblem : null}
          onEdit={(fn) => {
            setPeopleTouched(true);
            editScratch(fn);
          }}
        />
      )}
      {step === "approach" && industry && (
        <StepApproach industry={industry} hooks={hooks} gatekeeper={gatekeeper} answeredFirst={answeredFirst} onHooks={setHooks} onGatekeeper={setGatekeeper} onSuggest={industry === "other" ? () => void suggest() : null} suggesting={suggesting} suggestProblem={suggestProblem} bestTimes={bestTimes} />
      )}
      {step === "tools" && <StepTools scratch={scratch} app={app} onEdit={editScratch} calendars={calendars} calendar={calendar} onCalendar={setCalendar} notes={notes} onNotes={setNotes} />}
      {step === "review" && <StepReview rows={reviewRows} onEdit={(id) => go(steps.findIndex((s) => s.id === id))} />}
      {error && step !== "people" && (
        <p className="mt-3 text-sm text-rose-700 dark:text-rose-400" role="alert">
          {error}
        </p>
      )}
      </div>
    </Modal>
  );
}
