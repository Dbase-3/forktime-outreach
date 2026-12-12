"use client";

// Step 4 of the agent builder: the hook and the welcome (owner 2026-12-12, from the CEO notes: "hook and opening line
// are different… suggest hooks… no hook in the inbound call"). The hook is the offer that makes them listen (free
// gift cards, a free audit, the first month free): hand-written ideas for the kind of business and the goal, more
// from AI built on everything set up so far, and the owner's own words win. The welcome is written from all of it
// (the line writer's openings, with the hook and who picks up first) and picked here, so the picker after Review only
// asks for the endings. The state lives in the window (`useOpening`), so going back and forth keeps it.

import clsx from "clsx";
import { Check, Loader2, Pause, Pencil, Play, RefreshCw, Sparkles, Wand2 } from "lucide-react";
import { useState } from "react";
import { hookIdeas, wantsHook, type Goal, type Industry, type Suggestion } from "@outreach/core/agent-setup";
import { LINE_TWEAKS, sampleLine, speakingSeconds, type LineOptionT, type LineTweak } from "@outreach/core/call-lines";
import { DEFAULT_AGENT } from "@outreach/core/templates";
import { voiceById, voiceFor } from "@outreach/core/voices";
import type { Flow } from "@outreach/core/types";
import { sayLine, suggestHooks, suggestLines, tweakLine, type BuildInput } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { useApp } from "@/lib/store";
import { useLinePlayer } from "./line-picker";

interface Welcomes {
  list: LineOptionT[];
  recommended: number;
  texts: string[];
  pick: number;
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
      setWelcomes({ list: d.openings, recommended: d.recommended.opening, texts: d.openings.map((x) => x.text), pick: d.recommended.opening, language: d.language, forKey: o.key });
    } catch (err) {
      if (err instanceof ApiError && err.code === "upgrade") setWriteProblem("You've used the free plan's AI writing. Write your welcome below.");
      else setWriteProblem(err instanceof Error ? err.message : "Couldn't write welcomes just now. Write your own below.");
    } finally {
      setWriting(false);
    }
  };

  /** The welcome that goes to the build ("" = none yet). */
  const greeting = welcomes ? welcomes.texts[welcomes.pick]?.trim() ?? "" : own.trim();
  return { hook, setHook, extra, thinking, ideasProblem, moreIdeas, welcomes, setWelcomes, writing, writeProblem, write, own, setOwn, greeting, reset, forget };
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

export function StepOpening({ o, inputs }: { o: Opening; inputs: OpeningInputs }) {
  const app = useApp();
  const business = app.settings.businessName || "your business";
  const player = useLinePlayer();
  const [editing, setEditing] = useState<number | null>(null);
  const [tweaking, setTweaking] = useState<{ i: number; how: LineTweak } | null>(null);
  const [tweakProblem, setTweakProblem] = useState<string | null>(null);

  const hooked = wantsHook(inputs.direction, inputs.goal);
  const ideas = [...hookIdeas(inputs.industry, inputs.direction, inputs.goal), ...o.extra];
  const w = o.welcomes;
  const stale = w !== null && w.forKey !== inputs.key;
  const voiceId = voiceFor(w?.language || "English", voiceById(DEFAULT_AGENT.voiceId)).id;
  const agentName = DEFAULT_AGENT.name;

  const tweak = async (i: number, how: LineTweak) => {
    if (!w || tweaking) return;
    setTweaking({ i, how });
    setTweakProblem(null);
    try {
      const next = await tweakLine(inputs.brief, "openings", w.texts[i], how);
      o.setWelcomes((cur) => (cur ? { ...cur, texts: cur.texts.map((x, j) => (j === i ? next : x)) } : cur));
    } catch (err) {
      setTweakProblem(err instanceof Error ? err.message : "Couldn't change that line. Try again.");
    } finally {
      setTweaking(null);
    }
  };

  return (
    <div className="space-y-7">
      {hooked && (
        <section>
          <Lead title="What's your hook?" hint="The one thing that makes them want to listen: an offer, a free trial, what you do for them. The agent says it as written, so make it true." />
          <textarea
            className="field min-h-[4rem] text-[16px] leading-relaxed sm:text-sm"
            value={o.hook}
            maxLength={400}
            onChange={(e) => o.setHook(e.target.value)}
            placeholder={ideas[0] ? `e.g. ${ideas[0].text}` : "e.g. Your first month is free, no contract."}
            aria-label="Your hook"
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
        </section>
      )}

      <section>
        <Lead
          title="The welcome"
          hint={inputs.direction === "inbound" ? "The first thing callers hear when it answers." : hooked ? "The first thing they hear. Written from your hook, your goal and who picks up." : "The first thing they hear. Written from your goal and who picks up."}
        />
        {o.writing ? (
          <div className="space-y-2.5" aria-live="polite" aria-busy>
            <p className="flex items-center gap-2 text-sm text-fg-2">
              <Loader2 size={15} className="animate-spin text-accent" aria-hidden /> Writing three welcomes{hooked && o.hook.trim() ? " from your hook" : ""}…
            </p>
            {[0, 1, 2].map((i) => (
              <div key={i} className="rounded-xl border border-line p-3.5 motion-safe:animate-pulse" style={{ animationDelay: `${i * 150}ms` }}>
                <div className="h-3.5 w-16 rounded bg-subtle" />
                <div className="mt-3 h-3.5 w-full rounded bg-subtle" />
                <div className="mt-1.5 h-3.5 w-4/5 rounded bg-subtle" />
              </div>
            ))}
          </div>
        ) : !w ? (
          <div className="space-y-3">
            {o.writeProblem ? (
              <>
                <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{o.writeProblem}</p>
                <textarea className="field min-h-[4.5rem] text-[16px] leading-relaxed sm:text-sm" value={o.own} maxLength={400} onChange={(e) => o.setOwn(e.target.value)} placeholder="Hi, this is {agent} from {business}…" aria-label="Your welcome" />
              </>
            ) : (
              hooked && !o.hook.trim() && <p className="text-sm text-fg-3">Pick or write your hook first, and Minti writes the welcome around it.</p>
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
            <div role="radiogroup" aria-label="Welcomes" className="space-y-2.5">
              {w.list.map((x, i) => {
                const text = w.texts[i] ?? x.text;
                const picked = w.pick === i;
                const heard = sampleLine(text, { agent: agentName, business });
                const key = `w:${i}:${text}`;
                const busy = tweaking?.i === i;
                return (
                  <div
                    key={i}
                    role="radio"
                    aria-checked={picked}
                    tabIndex={0}
                    onClick={() => o.setWelcomes((cur) => (cur ? { ...cur, pick: i } : cur))}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === " " || e.key === "Enter")) {
                        e.preventDefault();
                        o.setWelcomes((cur) => (cur ? { ...cur, pick: i } : cur));
                      }
                    }}
                    className={clsx(
                      "cursor-pointer rounded-xl border p-3.5 outline-none transition-[border-color,background-color] focus-visible:ring-[3px] focus-visible:ring-accent/25",
                      picked ? "choice-card choice-card-on border-accent" : "border-line hover:border-line-strong hover:bg-subtle/60",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <span className={clsx("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", picked ? "border-accent bg-accent text-white" : "border-line-strong")} aria-hidden>
                        {picked && <Check size={11} strokeWidth={3} />}
                      </span>
                      <span className="text-sm font-medium text-fg">{x.style}</span>
                      {i === w.recommended && (
                        <span className="chip bg-accent/10 text-accent">
                          <Sparkles size={11} aria-hidden /> Recommended
                        </span>
                      )}
                      <span className="ml-auto text-xs tabular-nums text-fg-3" title="About how long it takes to say">~{speakingSeconds(heard)} s</span>
                      <button
                        type="button"
                        className="btn-icon h-8 w-8 shrink-0 rounded-full border border-line"
                        aria-label={player.playing === key ? "Stop" : `Hear this welcome (${x.style})`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void player.toggle(key, () => sayLine({ voiceId, text, agent: agentName, business }));
                        }}
                      >
                        {player.loading === key ? <Loader2 size={14} className="animate-spin" /> : player.playing === key ? <Pause size={14} /> : <Play size={14} />}
                      </button>
                    </div>
                    {editing === i ? (
                      <div className="mt-2.5" onClick={(e) => e.stopPropagation()}>
                        <textarea
                          className="field min-h-[5rem] resize-y leading-relaxed sm:text-[15px]"
                          value={text}
                          maxLength={400}
                          autoFocus
                          aria-label={`Edit this welcome (${x.style})`}
                          onChange={(e) => o.setWelcomes((cur) => (cur ? { ...cur, texts: cur.texts.map((t, j) => (j === i ? e.target.value : t)) } : cur))}
                        />
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          <span className="text-xs text-fg-3">Words in {"{braces}"} are filled in on each call, like the person&apos;s first name.</span>
                          <button type="button" className="btn-secondary h-8 px-3 text-sm" onClick={() => setEditing(null)} disabled={!text.trim()}>
                            Done
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className={clsx("mt-2 text-[15px] leading-relaxed text-fg", busy && "animate-pulse")}>{heard}</p>
                    )}
                    {i === w.recommended && x.why && editing !== i && <p className="mt-1.5 text-sm leading-relaxed text-fg-2">{x.why}</p>}
                    {picked && editing !== i && (
                      <div className="mt-3 flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button type="button" className="btn-ghost h-8 px-2.5 text-sm" onClick={() => setEditing(i)} disabled={Boolean(tweaking)}>
                          <Pencil size={13} aria-hidden /> Edit
                        </button>
                        {(Object.keys(LINE_TWEAKS) as LineTweak[]).map((how) => (
                          <button key={how} type="button" className="btn-ghost h-8 px-2.5 text-sm" onClick={() => void tweak(i, how)} disabled={Boolean(tweaking)}>
                            {busy && tweaking?.how === how ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Wand2 size={13} aria-hidden />} {LINE_TWEAKS[how]}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {tweakProblem && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400" role="alert">{tweakProblem}</p>}
          </>
        )}
      </section>
    </div>
  );
}
