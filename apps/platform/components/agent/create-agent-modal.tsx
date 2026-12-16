"use client";

// "Start from scratch" is a step-by-step builder (owner 2026-12-12, "a clean wizard with the steps at the top"). It
// opens on two cards, businesses (B2B) or customers (B2C) (`AudiencePick`, not a numbered step), then:
//   1. Calls: answers / makes / both, who it calls (B2B) or their own business (B2C), and the goal of the calls
//   2. Job: what it should do: a sentence, a pasted call script or an attached document (one creation path, 2026-12-03)
//   3. People: who it may be talking to (modes: staff then the owner, a customer or a supplier…)
//   4. Hook & welcome: the offer that makes them listen (calls out) and the welcome written from it (step-opening.tsx)
//   5. Tools: a calendar to book into, people to put calls through to, texts and emails
//   6. Ending: how the call ends, when it goes well and when they say no thanks (step-ending.tsx), after Tools so it
//      knows what really happens
//   7. Review, then Build agent: the server build (about a minute).
// The answers go with the text as `setup` (core agent-setup.ts). Skip = a blank agent. No name or number here.

import { Loader2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { BUILD_MIN_CHARS } from "@outreach/core/agent-build";
import { GOALS, OWN_BUSINESSES, PLAYBOOKS, exampleBriefs, goalsFor, industriesFor, simplestPeople, startingPeople, wantsHook, type Audience, type BuildSetup, type Goal, type Industry, type OwnBusiness } from "@outreach/core/agent-setup";
import { isBookingCalendar } from "@outreach/core/calendar";
import { BOOKING_TEXT_ID, bookingText, confirmsBookingsByText } from "@outreach/core/caller-messages";
import { integrationName } from "@outreach/core/connections";
import { modeIssues, peopleOf } from "@outreach/core/modes";
import { randomAgentName } from "@outreach/core/numbers";
import { flowFromTemplate } from "@outreach/core/templates";
import type { Flow } from "@outreach/core/types";
import { buildAgent, createAgent, type BuildInput } from "@/lib/actions";
import { fileProblem, textProblem } from "@/lib/agent-build";
import { useApp } from "@/lib/store";
import { Modal } from "../ui";
import { ApiError } from "@/lib/api";
import { StepEnding, useEnding } from "./step-ending";
import { StepOpening, useOpening, type OpeningInputs } from "./step-opening";
import { AUDIENCES, AudiencePick, DIRECTIONS, StepBar, StepCalls, StepJob, StepPeople, StepReview, StepTools } from "./wizard-steps";

/** What an agent can do, as people would ask for it (also used on Home). */
export const EXAMPLE_BRIEFS = [
  { label: "Book appointments", text: "Answer calls for my dental clinic, book check-ups in my Cal.com calendar and save new patients to GoHighLevel." },
  { label: "Qualify leads", text: "Call new leads from my list, ask their budget and when they want to buy, and book a demo with the ones who are ready." },
  { label: "Answer questions", text: "Answer questions about our opening hours, prices and services from our website, and take a message when we're closed." },
  { label: "Confirm bookings", text: "Call customers the day before their appointment to confirm it, and move it to a new time if they can't make it." },
  { label: "Save to my CRM", text: "Take enquiries for our real estate agency: get their name, phone, email and what they're looking for, and save them to Twenty." },
];

/** The builder's steps, in order (the step bar). */
export const ALL_STEPS = [
  { id: "calls", label: "Calls" },
  { id: "job", label: "What it does" },
  { id: "people", label: "Who it talks to" },
  { id: "approach", label: "Offer" },
  { id: "tools", label: "Tools" },
  { id: "ending", label: "Ending" },
  { id: "review", label: "Review" },
];

export function CreateAgentModal({ open, onClose, attach }: { open: boolean; onClose: () => void; /** Open on "What it does" with the file picker (Home's "Start from a document"). */ attach?: boolean }) {
  const app = useApp();
  const router = useRouter();
  const blankFlow = () => ({ ...flowFromTemplate(null, new Date(), app.settings.timezone || "UTC"), steps: [] as Flow["steps"] });

  const [at, setAt] = useState(0);
  const [reached, setReached] = useState(0);
  const [direction, setDirection] = useState<Flow["direction"]>("outbound");
  const [audience, setAudience] = useState<Audience | null>(null);
  // B2B: the kind of business picked. B2C: their own business (`own`); calls out then run on the customers playbook.
  const [picked, setIndustry] = useState<Industry | null>(null);
  const [pickedText, setIndustryText] = useState("");
  const [own, setOwn] = useState<OwnBusiness | null>(null);
  const [ownText, setOwnText] = useState("");
  const [goal, setGoal] = useState<Goal | null>(null);
  const [brief, setBrief] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [scratch, setScratch] = useState<Flow>(blankFlow);
  const [peopleTouched, setPeopleTouched] = useState(false);
  const opening = useOpening();
  const ending = useEnding();
  const [calendar, setCalendar] = useState("");
  const [bookingTextOff, setBookingTextOff] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  /** Asked to close with answers in it: the footer asks first (review 2026-12-16: a click outside lost six steps of work). */
  const [leaving, setLeaving] = useState(false);
  /** Which way the last step change went, so the next step slides in from that side. */
  const way = useRef("wizard-fwd");

  const calendars = useMemo(() => app.integrations.filter((i) => i.connected && isBookingCalendar(i.id)).map((i) => i.id), [app.integrations]);

  useEffect(() => {
    if (!open) return;
    setAt(attach ? 1 : 0);
    setReached(attach ? 1 : 0);
    setDirection("outbound");
    setAudience(attach ? "b2b" : null);
    setIndustry(attach ? "other" : null);
    setIndustryText("");
    setOwn(null);
    setOwnText("");
    setGoal(null);
    opening.reset();
    ending.reset();
    setBrief("");
    setFile(null);
    setScratch(blankFlow());
    setBookingTextOff(false);
    setPeopleTouched(false);
    setNotes("");
    setError(null);
    setBusy(false);
    setBuilding(false);
    setLeaving(false);
    setCalendar(calendars[0] ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a fresh start each time it opens
  }, [open, attach]);

  // What the rest of the builder runs on. B2C: the customers playbook on calls out; on calls in, their own business's.
  const b2c = audience === "b2c";
  const ownInfo = b2c ? OWN_BUSINESSES.find((b) => b.id === own) ?? null : null;
  const ownWords = ownInfo ? (ownInfo.id === "other" ? ownText.trim() : ownInfo.words) : "";
  const industry: Industry | null = !b2c ? picked : direction !== "inbound" ? "customers" : ownInfo ? ownInfo.industry : null;
  const industryText = !b2c ? pickedText : industry === "other" ? ownWords : "";

  // Who it talks to follows the kind of business and direction until the owner changes it; a goal that no longer
  // fits is cleared, and AI hook ideas made for the old business are dropped.
  useEffect(() => {
    if (goal && !goalsFor(direction, industry).includes(goal)) setGoal(null);
    opening.forget();
    if (!industry) return;
    if (!peopleTouched) setScratch((f) => ({ ...f, direction, modes: simplestPeople(industry, direction) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the business or direction changes
  }, [industry, direction]);

  // A placeholder booking step, so "Send after every booking" is offered for texts and emails (never sent).
  // With a calendar, the written confirmation text comes switched on (owner 2026-12-16: calls never ask for an email,
  // and owners forget the text); turned off, it stays off for this agent.
  useEffect(() => {
    setScratch((f) => {
      const others = (f.messages ?? []).filter((m) => m.id !== BOOKING_TEXT_ID);
      const confirm = calendar && !bookingTextOff && !confirmsBookingsByText({ messages: others });
      return {
        ...f,
        steps: calendar ? [{ id: "wiz_book", kind: "action", action: "book", detail: "", integration: calendar }] : [],
        messages: confirm ? [...others, (f.messages ?? []).find((m) => m.id === BOOKING_TEXT_ID) ?? bookingText()] : others,
      };
    });
  }, [calendar, bookingTextOff]);

  // Calls in have no hook (CEO notes): the step is just the welcome there.
  const steps = ALL_STEPS.map((s) => (s.id === "approach" && direction === "inbound" ? { ...s, label: "Welcome" } : s));
  const step = steps[Math.min(at, steps.length - 1)].id;
  const examples = industry ? exampleBriefs(industry, direction, industryText, goal) : EXAMPLE_BRIEFS;
  const hooked = wantsHook(direction, goal);
  const fileBad = file ? fileProblem(file) : null;
  const tooLong = textProblem(brief);
  const peopleProblem = modeIssues(scratch)[0] ?? null;

  /** What keeps a step from being left forwards (null = done). */
  const problemOf = (id: string): string | null =>
    id === "calls"
      ? b2c && !ownInfo ? "Pick your business."
        : b2c && ownInfo?.id === "other" && ownText.trim().length < 2 ? "Say what your business is."
        : !industry ? "Pick the kind of business."
        : industry === "other" && industryText.trim().length < 2 ? "Say what kind of business."
        : !goal ? "Pick the primary outcome."
        : null
    : id === "job" ? (fileBad ?? tooLong ?? (file || brief.trim().length >= BUILD_MIN_CHARS ? null : "Say what it should do."))
    : id === "people" ? peopleProblem
    : id === "approach" ? (opening.greeting ? null : opening.writing ? "The welcome is still being written." : "Pick a welcome.")
    // Endings that couldn't be written don't hold anyone up: the build writes its own then.
    : id === "ending" ? (ending.writing ? "The endings are still being written." : ending.endings && !(ending.success && ending.notNow) ? "Pick both endings." : !ending.endings && !ending.problem ? "Write the endings first." : null)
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
    void build();
  };

  /** Review's Build agent: everything, with the picked lines word for word, to the server build. */
  const build = async () => {
    if (building) return;
    setBuilding(true);
    setError(null);
    try {
      const buildId = await buildAgent(sourceNow(), { greeting: opening.greeting, success: ending.success, notNow: ending.notNow });
      onClose();
      router.push(`/agents/build/${buildId}`);
    } catch (err) {
      setBuilding(false);
      if (err instanceof ApiError && err.code === "upgrade") return onClose(); // the upgrade sheet says why
      setError(err instanceof Error ? err.message : "Couldn't start the build. Try again.");
    }
  };

  const setupNow = (): BuildSetup => {
    return {
      direction,
      industry: industry ?? "other",
      ...(industry === "other" && industryText.trim() ? { industryText: industryText.trim() } : {}),
      ...(audience ? { audience } : {}),
      ...(b2c && ownWords ? { business: ownWords } : {}),
      ...(goal ? { goal } : {}),
      ...(hooked && opening.hook.trim() ? { hook: opening.hook.trim() } : {}),
      ...(hooked && opening.result.trim() ? { result: opening.result.trim() } : {}),
      ...(hooked && opening.price.trim() ? { price: opening.price.trim() } : {}),
      ...(hooked && opening.proof.trim() ? { proof: opening.proof.trim() } : {}),
      modes: peopleOf(scratch),
      hooks: [],
      gatekeeper: [],
      transfers: scratch.transfers ?? [],
      messages: scratch.messages ?? [],
      ...(calendar ? { calendar } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    };
  };

  const sourceNow = (): BuildInput => ({ text: brief.trim(), ...(file ? { file } : {}), setup: setupNow() });

  // What the Hook & welcome step writes from: everything set up so far.
  const people = peopleOf(scratch).map((m) => m.name);
  const openingInputs: OpeningInputs = {
    direction,
    industry,
    goal,
    who: b2c && direction !== "inbound" ? `customers of ${ownWords || "the business"}` : !industry || industry === "other" ? industryText.trim() || "businesses" : direction === "inbound" ? PLAYBOOKS[industry].answering : PLAYBOOKS[industry].calling,
    brief: brief.trim() || file?.name || "",
    people,
    source: sourceNow,
    key: JSON.stringify([audience, ownWords, direction, industry, industryText.trim(), goal, hooked ? [opening.hook.trim(), opening.result.trim()] : "", brief.trim(), file?.name ?? "", people]),
  };

  /** What the endings depend on: everything before them, Tools included. */
  const endingKey = JSON.stringify([openingInputs.key, opening.greeting, calendar, scratch.transfers ?? [], scratch.messages ?? [], notes.trim()]);

  // The welcome is written the first time its step opens, once there's a hook (or nothing to hook with).
  useEffect(() => {
    if (step === "approach" && !opening.welcomes && !opening.writing && !opening.writeProblem && (!hooked || opening.hook.trim())) void opening.write(openingInputs);
    // The endings: the first time their step opens.
    if (step === "ending" && !ending.endings && !ending.writing && !ending.problem) void ending.write(sourceNow(), endingKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on arriving at the step
  }, [step]);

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

  // The first screen: businesses or customers. Picking one slides into step 1; picking the other later starts step 1 over.
  const pickAudience = (a: Audience) => {
    if (a !== audience) {
      setIndustry(null);
      setIndustryText("");
      setOwn(null);
      setOwnText("");
      setGoal(null);
      setPeopleTouched(false);
    }
    way.current = "wizard-fwd";
    setAudience(a);
    setError(null);
  };
  if (!audience) {
    return (
      <Modal
        open={open}
        onClose={onClose}
        title="Create a new agent"
        wider
        footer={
          <div className="flex items-center justify-between gap-2">
            <button type="button" className="btn-ghost" onClick={() => void skip()} disabled={busy}>
              {busy ? "Creating…" : "Skip, start blank"}
            </button>
          </div>
        }
      >
        <AudiencePick onPick={pickAudience} />
        {error && <p className="mt-3 text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>}
      </Modal>
    );
  }

  const editScratch = (fn: (f: Flow) => Flow) => setScratch(fn);
  // ✕ and Esc ask before throwing answers away; a click outside does nothing (Modal `guard`).
  const started = Boolean(picked || own || goal || brief.trim() || file);
  const askToClose = () => (started && !building ? setLeaving(true) : onClose());
  const reviewRows = [
    {
      step: "calls",
      label: "Calls",
      value: [
        `${AUDIENCES.find((a) => a.id === audience)?.title ?? ""} · ${DIRECTIONS.find((d) => d.id === direction)?.label}`,
        b2c ? `Your business: ${ownInfo?.id === "other" ? ownWords : ownInfo?.label ?? ""}` : industry ? (industry === "other" ? industryText.trim() : PLAYBOOKS[industry].label) : "",
        goal ? `Primary outcome: ${GOALS[goal].label}` : "",
      ].filter(Boolean).join("\n"),
    },
    { step: "job", label: "What it does", value: [file?.name, brief.trim().slice(0, 220) + (brief.trim().length > 220 ? "…" : "")].filter(Boolean).join("\n") },
    { step: "people", label: "Talks to", value: peopleOf(scratch).map((m) => m.name).join(", ") || "Everyone the same way" },
    {
      step: "approach",
      label: hooked ? "Offer" : "Welcome",
      value: [
        hooked && opening.result.trim() ? `Result they want: ${opening.result.trim()}` : "",
        hooked ? `Primary offer: ${opening.hook.trim() || "none"}` : "",
        hooked && opening.price.trim() ? `Pricing: ${opening.price.trim()}` : "",
        hooked && opening.proof.trim() ? `Proof to name: ${opening.proof.trim()}` : "",
        opening.greeting ? `Welcome: “${opening.greeting}”` : ""].filter(Boolean).join("\n") || "Not picked yet",
    },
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
    {
      step: "ending",
      label: "Ending",
      value: [ending.success ? `Goes well: “${ending.success}”` : "", ending.notNow ? `No thanks: “${ending.notNow}”` : ""].filter(Boolean).join("\n") || "Minti writes them with the agent",
    },
  ];

  return (
    <Modal
      open={open}
      onClose={askToClose}
      title="Create a new agent"
      wider
      guard
      footer={
        leaving ? (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2" role="alertdialog" aria-label="Leave without building?">
            <p className="min-w-0 flex-1 text-sm text-fg-2">Leave without building? Your answers here aren&apos;t kept.</p>
            <div className="flex items-center gap-2">
              <button type="button" className="btn-ghost" onClick={onClose}>Leave</button>
              <button type="button" className="btn-primary" onClick={() => setLeaving(false)} autoFocus>Keep going</button>
            </div>
          </div>
        ) : (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              if (at > 0) return go(at - 1);
              way.current = "wizard-back";
              setAudience(null); // back to businesses or customers
            }}
          >
            Back
          </button>
          <button type="button" className="btn-primary" onClick={next} disabled={busy || building || (step === "calls" && blocked !== null)} title={step === "calls" && blocked ? blocked : undefined}>
            {step === "review" ? (
              <>
                {building ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Sparkles size={15} aria-hidden />} {building ? "Starting…" : "Build agent"}
              </>
            ) : (
              "Next"
            )}
          </button>
        </div>
        )
      }
    >
      <StepBar steps={steps} at={at} reached={furthest} onGo={go} />
      <div key={step} className={way.current}>
      {step === "calls" && (
        <StepCalls
          audience={audience}
          direction={direction}
          industry={picked}
          industryText={pickedText}
          own={own}
          ownText={ownText}
          goal={goal}
          goals={goalsFor(direction, industry)}
          ready={b2c ? Boolean(ownInfo) : Boolean(picked)}
          onGoal={setGoal}
          onDirection={(d) => {
            setDirection(d);
            if (!b2c && picked && !industriesFor(d).includes(picked)) setIndustry(null); // a kind not offered that way
          }}
          onIndustry={setIndustry}
          onIndustryText={setIndustryText}
          onOwn={setOwn}
          onOwnText={setOwnText}
          onAudience={() => {
            way.current = "wizard-back";
            setAudience(null);
          }}
        />
      )}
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
      {step === "approach" && <StepOpening o={opening} inputs={openingInputs} />}
      {step === "ending" && <StepEnding e={ending} source={sourceNow} inputKey={endingKey} brief={openingInputs.brief} />}
      {step === "tools" && <StepTools scratch={scratch} app={app} onEdit={editScratch} calendars={calendars} calendar={calendar} onCalendar={setCalendar} bookingText={!bookingTextOff} onBookingText={(on) => setBookingTextOff(!on)} notes={notes} onNotes={setNotes} />}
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
