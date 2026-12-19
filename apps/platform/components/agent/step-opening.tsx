"use client";

// The agent builder's Offer step (Welcome on calls in), three screens since 2026-12-19 (one question each): the result
// they want (staff first only), the offer, and the welcome (owner 2026-12-12, from the CEO notes: "hook and opening
// line are different… suggest hooks… no hook in the inbound call"). The offer (the hook in code) is what makes them
// listen (free gift cards, a free audit, the first month free): hand-written ideas for the kind of business and the
// goal, one tap each, more from AI built on everything set up so far, and the owner's own words win. It is never
// filled in for them: the agent says it close to their words, so it has to be theirs and true. The welcome is written
// from all of it (the line writer's openings) and picked on its own screen; the endings are the Ending step
// (step-ending.tsx). The state lives in the window (`useOpening`), so going back and forth keeps it.

import clsx from "clsx";
import { Check, Loader2, Plus, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import { hookIdeas, wantsHook, type Goal, type Industry, type Suggestion } from "@outreach/core/agent-setup";
import type { Flow } from "@outreach/core/types";
import { suggestHooks, suggestLines, type BuildInput } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { LineChoices, LinesWaiting, lineListOf, pickedLine, type LineList } from "./line-choices";
import { Question } from "./wizard-steps";

interface Welcomes {
  list: LineList;
  language: string;
  /** What they were written from: when it changes, "Write again" is offered. */
  forKey: string;
}

/** What the step needs from the window to write ideas and welcomes. */
export interface OpeningInputs {
  direction: Flow["direction"];
  industry: Industry | null;
  goal: Goal | null;
  /** Who's called, in words ("restaurants and cafés", or what they typed). */
  who: string;
  /** Who the call is for when staff may pick up first ("Owner or manager"); null otherwise. */
  target: string | null;
  brief: string;
  people: string[];
  /** What the welcome is written from: the build's own input (text or document, and the setup with the hook). */
  source: () => BuildInput;
  /** Changes whenever anything the welcome depends on changes. */
  key: string;
}

/** The step's state, kept by the window across steps. */
export function useOpening() {
  const [hook, setHook] = useState("");
  // The CEO's campaign sheet (owner 2026-12-15): the primary outcome, what to say about price, the proof to name.
  const [result, setResult] = useState("");
  const [price, setPrice] = useState("");
  const [proof, setProof] = useState("");
  const [extra, setExtra] = useState<Suggestion[]>([]);
  const [round, setRound] = useState(0);
  const [thinking, setThinking] = useState(false);
  const [ideasProblem, setIdeasProblem] = useState<string | null>(null);
  const [welcomes, setWelcomes] = useState<Welcomes | null>(null);
  const [writing, setWriting] = useState(false);
  const [writeProblem, setWriteProblem] = useState<string | null>(null);
  /** Their own welcome, when writing failed. */
  const [own, setOwn] = useState("");

  const reset = () => {
    setHook("");
    setResult("");
    setPrice("");
    setProof("");
    setExtra([]);
    setRound(0);
    setIdeasProblem(null);
    setWelcomes(null);
    setWriteProblem(null);
    setOwn("");
  };
  /** The kind of business or the goal changed: the AI ideas were for the old one. */
  const forget = () => {
    setExtra([]);
    setIdeasProblem(null);
  };

  const moreIdeas = async (o: OpeningInputs, have: string[]) => {
    if (thinking) return;
    setThinking(true);
    setIdeasProblem(null);
    try {
      const got = await suggestHooks({ who: o.who, direction: o.direction, goal: o.goal, brief: o.brief.slice(0, 2000), people: o.people, have, round });
      setExtra((l) => [...l, ...got]);
      setRound((n) => n + 1);
    } catch (err) {
      setIdeasProblem(err instanceof Error ? err.message : "Couldn't think of ideas just now. Write your own.");
    } finally {
      setThinking(false);
    }
  };

  const write = async (o: OpeningInputs) => {
    if (writing) return;
    setWriting(true);
    setWriteProblem(null);
    try {
      const d = await suggestLines(o.source(), "openings");
      setWelcomes({ list: lineListOf(d.openings, d.recommended.opening), language: d.language, forKey: o.key });
    } catch (err) {
      if (err instanceof ApiError && err.code === "upgrade") setWriteProblem("You've used the free plan's AI writing. Write your welcome below.");
      else setWriteProblem(err instanceof Error ? err.message : "Couldn't write welcomes just now. Write your own below.");
    } finally {
      setWriting(false);
    }
  };

  /** The welcome that goes to the build ("" = none yet). */
  const greeting = welcomes ? pickedLine(welcomes.list) : own.trim();
  return { hook, setHook, result, setResult, price, setPrice, proof, setProof, extra, thinking, ideasProblem, moreIdeas, welcomes, setWelcomes, writing, writeProblem, write, own, setOwn, greeting, reset, forget };
}
export type Opening = ReturnType<typeof useOpening>;

function Lead({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="mb-3">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {hint && <p className="mt-0.5 text-sm text-fg-3">{hint}</p>}
    </div>
  );
}

/** An opt-in field: a "+ Add …" row until it's opened or has words. */
function AddRow({ label, title, hint, value, onChange, max, placeholder }: { label: string; title: string; hint: string; value: string; onChange: (v: string) => void; max: number; placeholder: string }) {
  const [open, setOpen] = useState(false);
  if (!open && !value.trim()) {
    return (
      <button type="button" className="btn-ghost -ml-2 h-8 px-2" onClick={() => setOpen(true)}>
        <Plus size={14} aria-hidden /> {label}
      </button>
    );
  }
  return (
    <div>
      <Lead title={title} hint={hint} />
      <textarea className="field min-h-[3rem] text-[16px] leading-relaxed sm:text-sm" value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={title} autoFocus={open && !value} />
    </div>
  );
}

const lower = (name: string | null) => (name ? name.toLowerCase() : "");

/** Staff first only: the result they want, which the welcome asks whoever picks up about before asking for the owner. */
export function ResultScreen({ o, inputs, onEnter }: { o: Opening; inputs: OpeningInputs; onEnter: () => void }) {
  return (
    <div>
      <p className="eyebrow mb-1.5">Result they want</p>
      <Question
        title="What result do they want?"
        hint={`In their words, like “more repeat customers”. Whoever picks up is asked about it before it asks for the ${lower(inputs.target) || "person who decides"}, and your offer answers it.`}
      />
      <input
        className="field text-[16px] sm:text-sm"
        value={o.result}
        maxLength={200}
        onChange={(e) => o.setResult(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && onEnter()}
        placeholder="e.g. more repeat customers"
        aria-label="The result they want"
        autoFocus
      />
    </div>
  );
}

/** The offer (the hook): the box, the ideas as one-tap cards, More ideas, and pricing and proof as "+ Add" rows. */
export function OfferScreen({ o, inputs }: { o: Opening; inputs: OpeningInputs }) {
  const ideas = [...hookIdeas(inputs.industry, inputs.direction, inputs.goal), ...o.extra];
  return (
    <div>
      <p className="eyebrow mb-1.5">Primary offer</p>
      <Question
        title={inputs.target ? `What are you offering the ${lower(inputs.target)}?` : "What are you offering them?"}
        hint="The one thing that makes them want to listen: an offer, a free trial, what you do for them. The agent says it close to your words, so make it true."
      />
      <textarea
        className="field min-h-[4rem] text-[16px] leading-relaxed sm:text-sm"
        value={o.hook}
        maxLength={400}
        onChange={(e) => o.setHook(e.target.value)}
        placeholder={ideas[0] ? `e.g. ${ideas[0].text}` : "e.g. Your first month is free, no contract."}
        aria-label="Primary offer"
      />
      {ideas.length > 0 && (
        <ul className="stagger-in mt-3 grid gap-2 sm:grid-cols-2">
          {ideas.map((x) => {
            const on = o.hook.trim() === x.text;
            return (
              <li key={x.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => o.setHook(x.text)}
                  className={clsx("choice-card h-full w-full rounded-xl border p-3 text-left transition-[border-color,background-color]", on ? "choice-card-on glaze-pick border-accent" : "border-line hover:border-line-strong")}
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium text-accent">
                    {on && <Check size={12} strokeWidth={3} aria-hidden />} {x.label}
                  </span>
                  <span className="mt-1 block text-sm leading-snug text-fg-2">{x.text}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="button" className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-sm text-fg-2 transition-colors hover:border-line-strong hover:text-fg disabled:opacity-60" onClick={() => void o.moreIdeas(inputs, ideas.map((x) => x.text))} disabled={o.thinking}>
          {o.thinking ? <Loader2 size={14} className="animate-spin text-accent" aria-hidden /> : <Sparkles size={14} className="text-accent" aria-hidden />}
          {o.thinking ? "Thinking…" : ideas.length ? "More ideas" : "Suggest some"}
        </button>
        <span className="text-xs text-fg-3">From your goal and what you told us.</span>
      </div>
      {o.ideasProblem && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400" role="alert">{o.ideasProblem}</p>}
      <div className="mt-4 space-y-2">
        <AddRow
          label="Add pricing"
          title="Pricing"
          hint="What to say when they ask about price. The agent says it close to your words and never adds a number to it."
          value={o.price}
          onChange={o.setPrice}
          max={300}
          placeholder="e.g. No separate charge for gift cards, and no lock-in."
        />
        <AddRow
          label="Add proof to name"
          title="Proof to name"
          hint="A client you can name. Said once, to the person who decides, when they hesitate or ask who uses it."
          value={o.proof}
          onChange={o.setProof}
          max={300}
          placeholder="e.g. CHOW in Darwin uses it for their regulars."
        />
      </div>
    </div>
  );
}

/** The welcome: three written from everything so far, the recommended one picked, each to play, edit or tweak. */
export function WelcomeScreen({ o, inputs }: { o: Opening; inputs: OpeningInputs }) {
  const hooked = wantsHook(inputs.direction, inputs.goal);
  const w = o.welcomes;
  const stale = w !== null && w.forKey !== inputs.key;
  return (
    <div>
      <p className="eyebrow mb-1.5">Welcome</p>
      <Question
        title={inputs.direction === "inbound" ? "How should it answer?" : "What does it say first?"}
        hint={inputs.direction === "inbound" ? "The first thing callers hear. Pick one, play it, or change the words." : hooked && o.hook.trim() ? "Written from your offer, your goal and who picks up. Pick one, play it, or change the words." : "Written from your goal and who picks up. Pick one, play it, or change the words."}
      />
      {o.writing ? (
        <LinesWaiting label={`Writing three welcomes${hooked && o.hook.trim() ? " from your offer" : ""}…`} />
      ) : !w ? (
        <div className="space-y-3">
          {o.writeProblem && (
            <>
              <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{o.writeProblem}</p>
              <textarea className="field min-h-[4.5rem] text-[16px] leading-relaxed sm:text-sm" value={o.own} maxLength={400} onChange={(e) => o.setOwn(e.target.value)} placeholder="Hi, this is {agent} from {business}…" aria-label="Your welcome" />
            </>
          )}
          <button type="button" className="btn-secondary" onClick={() => void o.write(inputs)}>
            <Sparkles size={15} aria-hidden /> {o.writeProblem ? "Try again" : "Write the welcome"}
          </button>
        </div>
      ) : (
        <>
          {stale && (
            <div className="mb-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-subtle/60 px-3 py-2">
              <p className="min-w-0 flex-1 text-sm text-fg-2">You changed something since these were written.</p>
              <button type="button" className="btn-ghost h-8 px-2.5 text-sm" onClick={() => void o.write(inputs)}>
                <RefreshCw size={13} aria-hidden /> Write again
              </button>
            </div>
          )}
          <LineChoices kind="openings" list={w.list} onChange={(fn) => o.setWelcomes((cur) => (cur ? { ...cur, list: fn(cur.list) } : cur))} brief={inputs.brief} language={w.language} label="Welcomes" />
        </>
      )}
    </div>
  );
}
