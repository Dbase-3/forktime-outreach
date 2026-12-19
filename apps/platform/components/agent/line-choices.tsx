"use client";

// Three suggested lines to pick from (owner 2026-12-05: "the opening lines, the hook, the ending statement… that's
// the thing that gets the attention"): each in a different style, one recommended with why; the picked one can be
// heard in a voice, edited, or changed with Shorter / Warmer / More direct. Used by the builder's Hook & welcome and
// Ending steps (owner 2026-12-12: the endings are a step of their own, not a screen after Review). Compact (owner
// 2026-12-19: "relatively larger than normal… make those compact, for uniformity"): the cards are as tight as the
// builder's other answer rows, the "why" shows only on the picked recommended line, and the tweaks are small.

import clsx from "clsx";
import { Check, Loader2, Pause, Pencil, Play, Sparkles, Wand2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LINE_TWEAKS, sampleLine, speakingSeconds, type LineKind, type LineOptionT, type LineTweak } from "@outreach/core/call-lines";
import { DEFAULT_AGENT } from "@outreach/core/templates";
import { voiceById, voiceFor } from "@outreach/core/voices";
import { sayLine, tweakLine } from "@/lib/actions";
import { useApp } from "@/lib/store";

/** One kind of line as written, and what the owner did with it. */
export interface LineList {
  options: LineOptionT[];
  recommended: number;
  texts: string[];
  pick: number;
}

export const lineListOf = (options: LineOptionT[], recommended: number): LineList => ({ options, recommended, texts: options.map((o) => o.text), pick: recommended });
/** The picked line, trimmed ("" = none). */
export const pickedLine = (l: LineList | null | undefined) => l?.texts[l.pick]?.trim() ?? "";

export function LineChoices({ kind, list, onChange, brief, language, label }: { kind: LineKind; list: LineList; onChange: (fn: (l: LineList) => LineList) => void; /** What the agent does, for the tweaks. */ brief: string; language: string; label: string }) {
  const app = useApp();
  const business = app.settings.businessName || "your business";
  const player = useLinePlayer();
  const [editing, setEditing] = useState<number | null>(null);
  const [tweaking, setTweaking] = useState<{ i: number; how: LineTweak } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const voiceId = voiceFor(language || "English", voiceById(DEFAULT_AGENT.voiceId)).id;
  const agentName = DEFAULT_AGENT.name;

  const pick = (i: number) => onChange((l) => ({ ...l, pick: i }));
  const tweak = async (i: number, how: LineTweak) => {
    if (tweaking) return;
    setTweaking({ i, how });
    setProblem(null);
    try {
      const next = await tweakLine(brief, kind, list.texts[i], how);
      onChange((l) => ({ ...l, texts: l.texts.map((x, j) => (j === i ? next : x)) }));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't change that line. Try again.");
    } finally {
      setTweaking(null);
    }
  };

  return (
    <div>
      <div role="radiogroup" aria-label={label} className="space-y-2">
        {list.options.map((x, i) => {
          const text = list.texts[i] ?? x.text;
          const picked = list.pick === i;
          const heard = sampleLine(text, { agent: agentName, business });
          const key = `${kind}:${i}:${text}`;
          const busy = tweaking?.i === i;
          return (
            <div
              key={i}
              role="radio"
              aria-checked={picked}
              tabIndex={0}
              onClick={() => pick(i)}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === " " || e.key === "Enter")) {
                  e.preventDefault();
                  pick(i);
                }
              }}
              className={clsx(
                "cursor-pointer rounded-xl border px-3.5 py-2.5 outline-none transition-[border-color,background-color] focus-visible:ring-[3px] focus-visible:ring-accent/25",
                picked ? "choice-card choice-card-on border-accent" : "border-line hover:border-line-strong hover:bg-subtle/60",
              )}
            >
              <div className="flex items-center gap-2">
                <span className={clsx("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", picked ? "border-accent bg-accent text-white" : "border-line-strong")} aria-hidden>
                  {picked && <Check size={11} strokeWidth={3} />}
                </span>
                <span className="text-sm font-medium text-fg">{x.style}</span>
                {i === list.recommended && (
                  <span className="chip bg-accent/10 text-accent">
                    <Sparkles size={11} aria-hidden /> Recommended
                  </span>
                )}
                <span className="ml-auto text-xs tabular-nums text-fg-3" title="About how long it takes to say">~{speakingSeconds(heard)} s</span>
                <button
                  type="button"
                  className="btn-icon h-7 w-7 shrink-0 rounded-full border border-line"
                  aria-label={player.playing === key ? "Stop" : `Hear this line (${x.style})`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void player.toggle(key, () => sayLine({ voiceId, text, agent: agentName, business, speed: DEFAULT_AGENT.speed }));
                  }}
                >
                  {player.loading === key ? <Loader2 size={13} className="animate-spin" /> : player.playing === key ? <Pause size={13} /> : <Play size={13} />}
                </button>
              </div>
              {editing === i ? (
                <div className="mt-2" onClick={(e) => e.stopPropagation()}>
                  <textarea
                    className="field min-h-[4rem] resize-y leading-relaxed sm:text-sm"
                    value={text}
                    maxLength={400}
                    autoFocus
                    aria-label={`Edit this line (${x.style})`}
                    onChange={(e) => onChange((l) => ({ ...l, texts: l.texts.map((t, j) => (j === i ? e.target.value : t)) }))}
                  />
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <span className="text-xs text-fg-3">Words in {"{braces}"} are filled in on each call, like the person&apos;s first name.</span>
                    <button type="button" className="btn-secondary h-8 px-3 text-sm" onClick={() => setEditing(null)} disabled={!text.trim()}>
                      Done
                    </button>
                  </div>
                </div>
              ) : (
                <p className={clsx("mt-1 text-sm leading-relaxed text-fg", busy && "animate-pulse")}>{heard}</p>
              )}
              {picked && i === list.recommended && x.why && editing !== i && <p className="mt-1 text-sm leading-snug text-fg-3">{x.why}</p>}
              {picked && editing !== i && (
                <div className="-mb-1 -ml-2 mt-1.5 flex flex-wrap items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="btn-ghost h-7 px-2 text-[13px]" onClick={() => setEditing(i)} disabled={Boolean(tweaking)}>
                    <Pencil size={12} aria-hidden /> Edit
                  </button>
                  {(Object.keys(LINE_TWEAKS) as LineTweak[]).map((how) => (
                    <button key={how} type="button" className="btn-ghost h-7 px-2 text-[13px]" onClick={() => void tweak(i, how)} disabled={Boolean(tweaking)}>
                      {busy && tweaking?.how === how ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Wand2 size={12} aria-hidden />} {LINE_TWEAKS[how]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {problem && <p className="mt-2 text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
    </div>
  );
}

/** Three cards taking shape while lines are written. */
export function LinesWaiting({ label }: { label: string }) {
  return (
    <div className="space-y-2" aria-live="polite" aria-busy>
      <p className="flex items-center gap-2 text-sm text-fg-2">
        <Loader2 size={15} className="animate-spin text-accent" aria-hidden /> {label}
      </p>
      {[0, 1, 2].map((i) => (
        <div key={i} className="rounded-xl border border-line px-3.5 py-2.5 motion-safe:animate-pulse" style={{ animationDelay: `${i * 150}ms` }}>
          <div className="h-3.5 w-16 rounded bg-subtle" />
          <div className="mt-2 h-3.5 w-full rounded bg-subtle" />
          <div className="mt-1.5 h-3.5 w-4/5 rounded bg-subtle" />
        </div>
      ))}
    </div>
  );
}

/** One player for all the lines: a line is fetched once (its audio kept), and pressing another stops the first. */
export function useLinePlayer() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const urls = useRef(new Map<string, string>());
  const [playing, setPlaying] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const want = useRef<string | null>(null);
  useEffect(
    () => () => {
      audio.current?.pause();
      for (const u of urls.current.values()) URL.revokeObjectURL(u);
    },
    [],
  );
  const stop = () => {
    want.current = null;
    audio.current?.pause();
    setPlaying(null);
    setLoading(null);
  };
  const toggle = async (key: string, fetchUrl: () => Promise<string>) => {
    if (playing === key || loading === key) return stop();
    stop();
    if (!audio.current) {
      audio.current = new Audio();
      audio.current.onended = () => setPlaying(null);
      audio.current.onerror = () => setPlaying(null);
    }
    want.current = key;
    let url = urls.current.get(key);
    if (!url) {
      setLoading(key);
      try {
        url = await fetchUrl();
        urls.current.set(key, url);
      } catch {
        if (want.current === key) setLoading(null);
        return;
      }
      if (want.current !== key) return; // another line was pressed meanwhile
      setLoading(null);
    }
    audio.current.src = url;
    setPlaying(key);
    void audio.current.play().catch(() => setPlaying(null));
  };
  return { playing, loading, toggle, stop };
}
