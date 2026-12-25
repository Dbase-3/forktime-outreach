"use client";

// "Start from scratch" is a step-by-step builder (owner 2026-12-12, "a clean wizard with the steps at the top"; one
// question per screen since 2026-12-19, after the CEO's "Minti steps" mock-up: "it should go in a flow"). It opens on
// two cards, businesses (B2B) or customers (B2C) (`AudiencePick`), then the step bar's five steps, each a few screens
// (which ones show: lib/builder-screens.ts):
//   1. Calls: call type → who it calls (B2B) or their own business (B2C) → who picks up (staff first or the owner;
//      calls out to businesses) → the goal. A choice moves on by itself. "Paste a script" (a link, owner 2026-12-19:
//      "keep the box as a link") adds the old "What should it do?" box here: a sentence, a script or a document.
//      An agent that answers calls is then asked what callers usually ask (step-answers.tsx).
//   2. Offer (Welcome on calls in): the result they want (staff first) → the offer → the welcome (step-opening.tsx)
//   3. Tools: a calendar to book into, then "More call tools" (people to put through to, texts and emails, notes)
//   4. Ending: how the call ends, when it goes well and when they say no thanks (step-ending.tsx)
//   5. Review, then Build agent: the server build (about a minute).
// The answers go as `setup` (core agent-setup.ts) with the box's text, or a line saying the setup is everything when
// it's empty. Skip = a blank agent. No name or number here.

import clsx from "clsx";
import { Loader2, Paperclip, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { BUILD_MIN_CHARS } from "@outreach/core/agent-build";
import { GOALS, OWN_BUSINESSES, PLAYBOOKS, exampleBriefs, goalsFor, industriesFor, wantsHook, type Audience, type BuildSetup, type Goal, type Industry, type OwnBusiness } from "@outreach/core/agent-setup";
import { isBookingCalendar } from "@outreach/core/calendar";
import { BOOKING_TEXT_ID, bookingText, confirmsBookingsByText } from "@outreach/core/caller-messages";
import { integrationName } from "@outreach/core/connections";
import { peopleOf } from "@outreach/core/modes";
import { answerShown, businessKind, ownerQuestions } from "@outreach/core/owner-answers";
import { randomAgentName } from "@outreach/core/numbers";
import { flowFromTemplate } from "@outreach/core/templates";
import type { Flow } from "@outreach/core/types";
import { buildAgent, createAgent, type BuildInput } from "@/lib/actions";
import { fileProblem, textProblem } from "@/lib/agent-build";
import { builderGroups, builderScreens, firstOf, peopleFor, pickUpChoice, type GroupId, type ScreenId } from "@/lib/builder-screens";
import { useApp } from "@/lib/store";
import { Modal } from "../ui";
import { ApiError } from "@/lib/api";
import { ScreenAnswers, answerLines, useAnswers } from "./step-answers";
import { StepEnding, useEnding } from "./step-ending";
import { OfferScreen, ResultScreen, WelcomeScreen, useOpening, type OpeningInputs } from "./step-opening";
import { AUDIENCES, AudiencePick, DIRECTIONS, ScreenBooking, ScreenBusiness, ScreenDirection, ScreenGoal, ScreenPickup, StepBar, StepJob, StepReview } from "./wizard-steps";

/** What an agent can do, as people would ask for it (also used on Home). */
export const EXAMPLE_BRIEFS = [
  { label: "Book appointments", text: "Answer calls for my dental clinic, book check-ups in my Cal.com calendar and save new patients to GoHighLevel." },
  { label: "Qualify leads", text: "Call new leads from my list, ask their budget and when they want to buy, and book a demo with the ones who are ready." },
  { label: "Answer questions", text: "Answer questions about our opening hours, prices and services from our website, and take a message when we're closed." },
  { label: "Confirm bookings", text: "Call customers the day before their appointment to confirm it, and move it to a new time if they can't make it." },
  { label: "Save to my CRM", text: "Take enquiries for our real estate agency: get their name, phone, email and what they're looking for, and save them to Twenty." },
];

/** The build's text when the script box was left empty: the setup sent with it says everything (the build needs a line). */
const SETUP_ONLY = "Built from the step-by-step setup below.";

/** Screens where picking an answer moves on by itself (a short pause so the tick is seen). */
const ADVANCES: ScreenId[] = ["direction", "business", "pickup", "goal"];
const ADVANCE_MS = 180;

export function CreateAgentModal({ open, onClose, attach }: { open: boolean; onClose: () => void; /** Open on the script box with the file picker (Home's "Start from a document"). */ attach?: boolean }) {
  const app = useApp();
  const router = useRouter();
  const blankFlow = () => ({ ...flowFromTemplate(null, new Date(), app.settings.timezone || "UTC"), steps: [] as Flow["steps"] });

  /** The screen shown (by id: the list changes as answers come in). */
  const [cur, setCur] = useState<ScreenId>("direction");
  const [visited, setVisited] = useState<Set<ScreenId>>(new Set(["direction"]));
  const [direction, setDirection] = useState<Flow["direction"]>("outbound");
  const [audience, setAudience] = useState<Audience | null>(null);
  // B2B: the kind of business picked. B2C: their own business (`own`); calls out then run on the customers playbook.
  const [picked, setIndustry] = useState<Industry | null>(null);
  const [pickedText, setIndustryText] = useState("");
  const [own, setOwn] = useState<OwnBusiness | null>(null);
  const [ownText, setOwnText] = useState("");
  const [staffFirst, setStaffFirst] = useState<boolean | null>(null);
  const [goal, setGoal] = useState<Goal | null>(null);
  const [script, setScript] = useState(false);
  /** Where "Paste a script" was pressed: Done on the script box goes back there, not through every screen again. */
  const [returnTo, setReturnTo] = useState<ScreenId | null>(null);
  const [brief, setBrief] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [scratch, setScratch] = useState<Flow>(blankFlow);
  const opening = useOpening();
  const ending = useEnding();
  const answers = useAnswers();
  const [calendar, setCalendar] = useState("");
  const [bookingTextOff, setBookingTextOff] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  /** Asked to close with answers in it: the footer asks first (review 2026-12-16: a click outside lost six steps of work). */
  const [leaving, setLeaving] = useState(false);
  /** Which way the last screen change went, so the next screen slides in from that side. */
  const way = useRef("wizard-fwd");
  /** A move asked for in a click whose answer changes the screens: made after the next render, with them. */
  const [pending, setPending] = useState<{ to: "next" | ScreenId; from: ScreenId; n: number } | null>(null);
  const advanceTimer = useRef<ReturnType<typeof setTimeout>>();

  const calendars = useMemo(() => app.integrations.filter((i) => i.connected && isBookingCalendar(i.id)).map((i) => i.id), [app.integrations]);

  useEffect(() => {
    if (!open) return;
    setCur(attach ? "script" : "direction");
    setVisited(new Set([attach ? "script" : "direction"]));
    setDirection("outbound");
    setAudience(attach ? "b2b" : null);
    setIndustry(null);
    setIndustryText("");
    setOwn(null);
    setOwnText("");
    setStaffFirst(null);
    setGoal(null);
    setScript(Boolean(attach));
    setReturnTo(null);
    opening.reset();
    ending.reset();
    answers.reset();
    setBrief("");
    setFile(null);
    setScratch(blankFlow());
    setBookingTextOff(false);
    setNotes("");
    setError(null);
    setBusy(false);
    setBuilding(false);
    setLeaving(false);
    setPending(null);
    setCalendar(calendars[0] ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a fresh start each time it opens
  }, [open, attach]);

  // What the rest of the builder runs on. B2C: the customers playbook on calls out; on calls in, their own business's.
  const b2c = audience === "b2c";
  const ownInfo = b2c ? OWN_BUSINESSES.find((b) => b.id === own) ?? null : null;
  const ownWords = ownInfo ? (ownInfo.id === "other" ? ownText.trim() : ownInfo.words) : "";
  const industry: Industry | null = !b2c ? picked : direction !== "inbound" ? "customers" : ownInfo ? ownInfo.industry : null;
  const industryText = !b2c ? pickedText : industry === "other" ? ownWords : "";
  const pickUp = pickUpChoice(industry, direction);
  const questions = ownerQuestions(direction, businessKind(industry, b2c ? own : null));
  const answered = answers.answersTo(questions);

  // Who it talks to follows the answers: staff first then the owner, or the one person (the full list is in the
  // editor's Setup). A goal that no longer fits is cleared, and AI hook ideas made for the old business are dropped.
  useEffect(() => {
    if (goal && !goalsFor(direction, industry).includes(goal)) setGoal(null);
    opening.forget();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the business or direction changes
  }, [industry, direction]);
  useEffect(() => {
    setScratch((f) => ({ ...f, direction, modes: peopleFor(industry, direction, staffFirst) }));
  }, [industry, direction, staffFirst]);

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

  const hooked = wantsHook(direction, goal);
  const screens = builderScreens({ direction, industry, staffFirst, hooked, script });
  const groups = builderGroups(direction);
  const at = Math.max(0, screens.findIndex((x) => x.id === cur));
  const screen = screens[at].id;
  const groupAt = groups.findIndex((g) => g.id === screens[at].group);
  const examples = industry ? exampleBriefs(industry, direction, industryText, goal) : EXAMPLE_BRIEFS;
  const fileBad = file ? fileProblem(file) : null;
  const tooLong = textProblem(brief);

  /** What keeps a screen from being left forwards (null = done). */
  const problemOf = (id: ScreenId): string | null =>
    id === "business"
      ? b2c && !ownInfo ? "Pick your business."
        : b2c && ownInfo?.id === "other" && ownText.trim().length < 2 ? "Say what your business is."
        : !industry ? "Pick the kind of business."
        : industry === "other" && industryText.trim().length < 2 ? "Say what kind of business."
        : null
    : id === "pickup" ? (staffFirst === null ? "Pick who picks up." : null)
    : id === "goal" ? (goal ? null : "Pick the primary outcome.")
    : id === "script" ? (fileBad ?? tooLong ?? null)
    : id === "welcome" ? (opening.greeting ? null : opening.writing ? "The welcome is still being written." : "Pick a welcome.")
    // Endings that couldn't be written don't hold anyone up: the build writes its own then.
    : id === "ending" ? (ending.writing ? "The endings are still being written." : ending.endings && !(ending.success && ending.notNow) ? "Pick both endings." : !ending.endings && !ending.problem ? "Write the endings first." : null)
    : null;
  const blocked = problemOf(screen);
  /** The furthest screen a move forwards can reach: never past one that isn't done (owner 2026-12-12). */
  const firstUndone = screens.findIndex((x) => problemOf(x.id) !== null);
  const limit = firstUndone === -1 ? screens.length - 1 : firstUndone;
  /** The bar: a step can be clicked once one of its screens was seen, up to the first screen not done. */
  const reachedGroup = groups.reduce((r, g, i) => (screens.some((x, j) => x.group === g.id && j <= limit && visited.has(x.id)) ? i : r), 0);

  const go = (i: number) => {
    const target = Math.min(i, limit);
    const to = screens[target].id;
    // Going forwards past a screen that isn't done: land on it, and say what it needs only if it was seen before.
    setError(i > limit && visited.has(to) ? problemOf(to) : null);
    way.current = target >= at ? "wizard-fwd" : "wizard-back";
    setCur(to);
    setVisited((v) => (v.has(to) ? v : new Set(v).add(to)));
  };
  const next = () => {
    if (blocked) return setError(blocked);
    if (screen === "script" && returnTo) {
      const back = screens.findIndex((x) => x.id === returnTo);
      setReturnTo(null);
      if (back !== -1) return go(back);
    }
    if (at < screens.length - 1) return go(at + 1);
    void build();
  };
  // A move asked for in a click (an answer picked, the script link): made once the screens include its answer.
  useEffect(() => {
    if (!pending) return;
    setPending(null);
    if (pending.from !== screen) return; // they moved on themselves in the meantime
    if (pending.to === "next") return next();
    const i = screens.findIndex((x) => x.id === pending.to);
    if (i !== -1) go(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on the render after the click
  }, [pending]);
  useEffect(() => () => clearTimeout(advanceTimer.current), []);
  /** After a pick on a choice screen: on to the next screen, once the tick has shown. */
  const pickThenNext = () => {
    clearTimeout(advanceTimer.current);
    const from = screen;
    advanceTimer.current = setTimeout(() => setPending({ to: "next", from, n: Date.now() }), ADVANCE_MS);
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
      ...(answered.length ? { answers: answered } : {}),
    };
  };

  const typed = brief.trim();
  const sourceNow = (): BuildInput => ({ text: typed.length >= BUILD_MIN_CHARS || file ? typed : SETUP_ONLY, ...(file ? { file } : {}), setup: setupNow() });

  // What the offer and welcome screens write from: everything set up so far.
  const people = peopleOf(scratch).map((m) => m.name);
  const openingInputs: OpeningInputs = {
    direction,
    industry,
    goal,
    who: b2c && direction !== "inbound" ? `customers of ${ownWords || "the business"}` : !industry || industry === "other" ? industryText.trim() || "businesses" : direction === "inbound" ? PLAYBOOKS[industry].answering : PLAYBOOKS[industry].calling,
    target: pickUp?.target.name ?? null,
    brief: typed || file?.name || "",
    people,
    source: sourceNow,
    key: JSON.stringify([audience, ownWords, direction, industry, industryText.trim(), goal, hooked ? [opening.hook.trim(), opening.result.trim()] : "", typed, file?.name ?? "", people]),
  };

  /** What the endings depend on: everything before them, Tools included. */
  const endingKey = JSON.stringify([openingInputs.key, opening.greeting, calendar, scratch.transfers ?? [], scratch.messages ?? [], notes.trim(), answered]);

  // The welcome is written the first time its screen opens; the endings the first time theirs does.
  useEffect(() => {
    if (screen === "welcome" && !opening.welcomes && !opening.writing && !opening.writeProblem) void opening.write(openingInputs);
    // Only when there's something to read: a script, or a document every agent answers from.
    if (screen === "answers" && (typed || file || app.knowledge.some((d) => d.availableToAll && d.status === "ready")))
      void answers.check({ text: typed, ...(file ? { file } : {}) }, questions, JSON.stringify([typed, file?.name ?? "", file?.size ?? 0, questions.map((q) => q.id)]));
    if (screen === "ending" && !ending.endings && !ending.writing && !ending.problem) void ending.write(sourceNow(), endingKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on arriving at the screen
  }, [screen]);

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

  // The first screen: businesses or customers. Picking one slides into the first question; picking the other later
  // starts the Calls step over.
  const pickAudience = (a: Audience) => {
    if (a !== audience) {
      setIndustry(null);
      setIndustryText("");
      setOwn(null);
      setOwnText("");
      setStaffFirst(null);
      setGoal(null);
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
  const started = Boolean(picked || own || goal || typed || file);
  const askToClose = () => (started && !building ? setLeaving(true) : onClose());
  /** Review's rows: one per step, Change opens the step's first screen; the script as its own row. */
  const reviewRows: { step: string; label: string; value: string }[] = [
    {
      step: "calls",
      label: "Calls",
      value: [
        `${AUDIENCES.find((a) => a.id === audience)?.title ?? ""} · ${DIRECTIONS.find((d) => d.id === direction)?.label}`,
        b2c ? `Your business: ${ownInfo?.id === "other" ? ownWords : ownInfo?.label ?? ""}` : industry ? (industry === "other" ? industryText.trim() : PLAYBOOKS[industry].label) : "",
        pickUp && staffFirst !== null ? (staffFirst ? `${pickUp.first.name} first, then the ${pickUp.target.name.toLowerCase()}` : `Reaches the ${pickUp.target.name.toLowerCase()} directly`) : "",
        goal ? `Primary outcome: ${GOALS[goal].label}` : "",
      ].filter(Boolean).join("\n"),
    },
    { step: "script", label: "Script", value: [file?.name, typed.slice(0, 220) + (typed.length > 220 ? "…" : "")].filter(Boolean).join("\n") || "None: built from your answers" },
    ...(questions.length ? [{ step: "answers", label: "Your answers", value: answerLines(answered, answerShown).join("\n") || "None: it passes those questions on to you" }] : []),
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
  const openScript = () => {
    setScript(true);
    setReturnTo(screen === "goal" ? null : screen); // from the goal, the script box is simply next
    setPending({ to: "script", from: screen, n: Date.now() });
  };
  const toGroup = (g: GroupId) => go(firstOf(screens, g));
  /** "Paste a script" in the footer: from the goal on, until the script box is open or filled. */
  const scriptLink = !script && screen !== "direction" && screen !== "business" && screen !== "pickup" && screen !== "review";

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
          <div className="flex min-w-0 items-center gap-1">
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
            {scriptLink && (
              <button type="button" className="btn-ghost min-w-0 text-fg-3" onClick={openScript}>
                <Paperclip size={14} aria-hidden /> <span className="truncate">Paste a script</span>
              </button>
            )}
          </div>
          <button type="button" className="btn-primary shrink-0" onClick={next} disabled={busy || building || (ADVANCES.includes(screen) && blocked !== null)} title={ADVANCES.includes(screen) && blocked ? blocked : undefined}>
            {screen === "review" ? (
              <>
                {building ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Sparkles size={15} aria-hidden />} {building ? "Starting…" : "Build agent"}
              </>
            ) : screen === "script" && returnTo ? (
              "Done"
            ) : (
              "Next"
            )}
          </button>
        </div>
        )
      }
    >
      <StepBar steps={groups} at={groupAt} reached={reachedGroup} progress={(at + 1) / screens.length} onGo={(i) => toGroup(groups[i].id)} />
      {/* A steady height, so the window doesn't jump up and down as short and long screens follow each other. */}
      <div key={screen} className={clsx(way.current, "min-h-[min(26rem,52vh)]")}>
      {screen === "direction" && (
        <ScreenDirection
          audience={audience}
          direction={direction}
          onDirection={(d) => {
            setDirection(d);
            if (!b2c && picked && !industriesFor(d).includes(picked)) setIndustry(null); // a kind not offered that way
            pickThenNext();
          }}
          onAudience={() => {
            way.current = "wizard-back";
            setAudience(null);
          }}
        />
      )}
      {screen === "business" && (
        <ScreenBusiness
          audience={audience}
          direction={direction}
          industry={picked}
          industryText={pickedText}
          own={own}
          ownText={ownText}
          onIndustry={(i) => {
            setIndustry(i);
            if (i !== "other") pickThenNext();
          }}
          onIndustryText={setIndustryText}
          onOwn={(b) => {
            setOwn(b);
            if (b !== "other") pickThenNext();
          }}
          onOwnText={setOwnText}
          onEnter={next}
        />
      )}
      {screen === "pickup" && pickUp && (
        <ScreenPickup
          first={pickUp.first}
          target={pickUp.target}
          staffFirst={staffFirst}
          onPick={(v) => {
            setStaffFirst(v);
            pickThenNext();
          }}
        />
      )}
      {screen === "goal" && (
        <ScreenGoal
          direction={direction}
          goals={goalsFor(direction, industry)}
          goal={goal}
          onGoal={(g) => {
            setGoal(g);
            pickThenNext();
          }}
        />
      )}
      {screen === "script" && <StepJob brief={brief} file={file} examples={examples} fileBad={fileBad} tooLong={tooLong} onBrief={setBrief} onFile={setFile} attachNow={attach && !file && !visited.has("goal")} />}
      {screen === "answers" && <ScreenAnswers a={answers} questions={questions} />}
      {screen === "result" && <ResultScreen o={opening} inputs={openingInputs} onEnter={next} />}
      {screen === "offer" && <OfferScreen o={opening} inputs={openingInputs} />}
      {screen === "welcome" && <WelcomeScreen o={opening} inputs={openingInputs} />}
      {screen === "booking" && <ScreenBooking scratch={scratch} app={app} onEdit={editScratch} calendars={calendars} calendar={calendar} onCalendar={setCalendar} bookingText={!bookingTextOff} onBookingText={(on) => setBookingTextOff(!on)} notes={notes} onNotes={setNotes} />}
      {screen === "ending" && <StepEnding e={ending} source={sourceNow} inputKey={endingKey} brief={openingInputs.brief} />}
      {screen === "review" && (
        <StepReview
          rows={reviewRows}
          onEdit={(id) => (id === "script" ? openScript() : id === "answers" ? go(screens.findIndex((x) => x.id === "answers")) : toGroup(id as GroupId))}
        />
      )}
      {error && (
        <p className="mt-3 text-sm text-rose-700 dark:text-rose-400" role="alert">
          {error}
        </p>
      )}
      </div>
    </Modal>
  );
}
