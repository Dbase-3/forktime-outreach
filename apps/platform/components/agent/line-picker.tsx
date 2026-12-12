"use client";

// Before an agent is built (owner 2026-12-05: "the opening lines, the hook, the ending statement… that's the thing that
// gets the attention"): two steps, shown in the same window the owner started in (owner 2026-12-05: a drawer after the
// "What should this agent do?" window "breaks the visual connection"). First how the call opens, then how it ends (when it goes well, and when
// they say no thanks). Each offers three lines in different styles, one recommended with why; any can be heard in a
// voice, edited, or changed with Shorter / Warmer / More direct. "Pick for me" takes the recommended ones. The build
// then keeps the picked lines word for word. When the builder's Hook & welcome step already picked the welcome
// (owner 2026-12-12), only the endings are written and shown here.

import clsx from "clsx";
import { ArrowLeft, Check, Loader2, Pause, Pencil, Play, Sparkles, Wand2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LINE_TWEAKS, sampleLine, speakingSeconds, type ChosenLinesT, type LineKind, type LineOptionT, type LineTweak } from "@outreach/core/call-lines";
import { DEFAULT_AGENT } from "@outreach/core/templates";
import { voiceById, voiceFor } from "@outreach/core/voices";
import { sayLine, suggestLines, tweakLine, type LineSuggestions, type LinesSource } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { useApp } from "@/lib/store";

type Picks = Record<LineKind, number>;
type Texts = Record<LineKind, string[]>;

/** What the wait says, step by step (the suggestions take about ten seconds). */
const WAIT_STEPS = [
  { at: 0, label: "Reading what your agent will do" },
  { at: 2500, label: "Writing three ways to open the call" },
  { at: 5000, label: "Writing how the call ends" },
  { at: 7500, label: "Checking every line against our call rules" },
];
/** The wait when the welcome is already picked: only the endings. */
const WAIT_ENDINGS = [
  { at: 0, label: "Reading what your agent will do" },
  { at: 2500, label: "Writing how the call ends" },
  { at: 5000, label: "Checking every line against our call rules" },
];

/** The picker's parts (title, description, body, footer) for the window it's shown in. */
export interface LinePickerView {
  title: string;
  description: string;
  body: ReactNode;
  footer: ReactNode;
}

export function useLinePicker({
  active,
  source,
  brief,
  onClose,
  onBack,
  onDone,
  greeting,
}: {
  /** Shown now: suggestions are written when it becomes active. */
  active: boolean;
  /** What the agent is written from. */
  source: LinesSource | null;
  /** What it does, in words, for Shorter / Warmer / More direct (a description, or a document's text). */
  brief: string;
  onClose: () => void;
  /** Back to the description or the document. */
  onBack: () => void;
  /** The picked lines: the parent starts the build. Throws to show a problem. */
  onDone: (lines: ChosenLinesT) => Promise<void>;
  /** The welcome picked on the builder's Hook & welcome step: then only the endings are asked for. */
  greeting?: string;
}) {
  const fixed = greeting?.trim() || "";
  const app = useApp();
  const business = app.settings.businessName || "your business";
  const [data, setData] = useState<LineSuggestions | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [step, setStep] = useState<"opening" | "closing">("opening");
  const [picks, setPicks] = useState<Picks>({ openings: 0, success: 0, notNow: 0 });
  const [texts, setTexts] = useState<Texts>({ openings: [], success: [], notNow: [] });
  const [editing, setEditing] = useState<{ kind: LineKind; i: number } | null>(null);
  const [tweaking, setTweaking] = useState<{ kind: LineKind; i: number; how: LineTweak } | null>(null);
  const [building, setBuilding] = useState(false);
  const [tries, setTries] = useState(0);
  const player = useLinePlayer();

  // The voice lines are heard in: the default voice for the language they're written in.
  const voiceId = data ? voiceFor(data.language || "English", voiceById(DEFAULT_AGENT.voiceId)).id : DEFAULT_AGENT.voiceId;
  const agentName = DEFAULT_AGENT.name;

  useEffect(() => {
    if (!active || !source) return;
    let live = true;
    setData(null);
    setProblem(null);
    setStep(fixed ? "closing" : "opening");
    setEditing(null);
    setBuilding(false);
    suggestLines(source, fixed ? "closings" : undefined)
      .then((d) => {
        if (!live) return;
        setData(d);
        setPicks({ openings: d.recommended.opening, success: d.recommended.success, notNow: d.recommended.notNow });
        setTexts({ openings: d.openings.map((o) => o.text), success: d.success.map((o) => o.text), notNow: d.notNow.map((o) => o.text) });
      })
      .catch((err) => {
        if (!live) return;
        if (err instanceof ApiError && err.code === "upgrade") return onClose(); // the upgrade sheet says why
        setProblem(err instanceof Error ? err.message : "Couldn't write suggestions. Try again.");
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening (or Try again)
  }, [active, source, tries]);

  useEffect(() => {
    if (!active) player.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stop playing when it's left
  }, [active]);

  const chosen = (over?: Partial<Picks>): ChosenLinesT => {
    const p = { ...picks, ...over };
    return { greeting: fixed || (texts.openings[p.openings]?.trim() ?? ""), success: texts.success[p.success]?.trim() ?? "", notNow: texts.notNow[p.notNow]?.trim() ?? "" };
  };
  const finish = async (lines: ChosenLinesT) => {
    if (building || !lines.greeting) return;
    player.stop();
    setBuilding(true);
    setProblem(null);
    try {
      await onDone(lines);
    } catch (err) {
      setBuilding(false);
      if (err instanceof ApiError && err.code === "upgrade") return;
      setProblem(err instanceof Error ? err.message : "Couldn't start the build. Try again.");
    }
  };
  const pickForMe = () => {
    if (!data) return;
    void finish(chosen({ openings: data.recommended.opening, success: data.recommended.success, notNow: data.recommended.notNow }));
  };
  const tweak = async (kind: LineKind, i: number, how: LineTweak) => {
    if (tweaking) return;
    setTweaking({ kind, i, how });
    setProblem(null);
    try {
      const next = await tweakLine(brief, kind, texts[kind][i], how);
      setTexts((t) => ({ ...t, [kind]: t[kind].map((x, j) => (j === i ? next : x)) }));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't change that line. Try again.");
    } finally {
      setTweaking(null);
    }
  };

  const list = (kind: LineKind, options: LineOptionT[], recommended: number, label: string) => (
    <div role="radiogroup" aria-label={label} className="space-y-2.5">
      {options.map((o, i) => {
        const text = texts[kind][i] ?? o.text;
        const picked = picks[kind] === i;
        const heard = sampleLine(text, { agent: agentName, business });
        const key = `${kind}:${i}:${text}`;
        const isEditing = editing?.kind === kind && editing.i === i;
        const busy = tweaking?.kind === kind && tweaking.i === i;
        return (
          <div
            key={i}
            role="radio"
            aria-checked={picked}
            tabIndex={picked ? 0 : -1}
            onClick={() => setPicks((p) => ({ ...p, [kind]: i }))}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                setPicks((p) => ({ ...p, [kind]: i }));
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const next = (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length;
                setPicks((p) => ({ ...p, [kind]: next }));
                (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
              }
            }}
            className={clsx(
              "cursor-pointer rounded-xl border p-3.5 outline-none transition-[border-color,box-shadow,background-color] focus-visible:ring-[3px] focus-visible:ring-accent/25",
              picked ? "border-accent bg-accent/[0.04] shadow-[0_0_0_1px_rgb(var(--accent))]" : "border-line hover:border-line-strong hover:bg-subtle/60",
            )}
          >
            <div className="flex items-center gap-2">
              <span className={clsx("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", picked ? "border-accent bg-accent text-white" : "border-line-strong")} aria-hidden>
                {picked && <Check size={11} strokeWidth={3} />}
              </span>
              <span className="text-sm font-medium text-fg">{o.style}</span>
              {i === recommended && (
                <span className="chip bg-accent/10 text-accent">
                  <Sparkles size={11} aria-hidden /> Recommended
                </span>
              )}
              <span className="ml-auto text-xs tabular-nums text-fg-3" title="About how long it takes to say">~{speakingSeconds(heard)} s</span>
              <button
                type="button"
                className="btn-icon h-8 w-8 shrink-0 rounded-full border border-line"
                aria-label={player.playing === key ? "Stop" : `Hear this line (${o.style})`}
                onClick={(e) => {
                  e.stopPropagation();
                  player.toggle(key, () => sayLine({ voiceId, text, agent: agentName, business }));
                }}
              >
                {player.loading === key ? <Loader2 size={14} className="animate-spin" /> : player.playing === key ? <Pause size={14} /> : <Play size={14} />}
              </button>
            </div>
            {isEditing ? (
              <div className="mt-2.5" onClick={(e) => e.stopPropagation()}>
                <textarea
                  className="field min-h-[5.5rem] resize-y leading-relaxed sm:text-[15px]"
                  value={text}
                  maxLength={400}
                  autoFocus
                  aria-label={`Edit this line (${o.style})`}
                  onChange={(e) => setTexts((t) => ({ ...t, [kind]: t[kind].map((x, j) => (j === i ? e.target.value : x)) }))}
                />
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="text-xs text-fg-3">Words in {"{braces}"} are filled in on each call, like the person&apos;s first name.</span>
                  <button type="button" className="btn-secondary h-8 px-3 text-sm" onClick={() => setEditing(null)} disabled={!text.trim()}>Done</button>
                </div>
              </div>
            ) : (
              <p className={clsx("mt-2 text-[15px] leading-relaxed text-fg", busy && "animate-pulse")}>{heard}</p>
            )}
            {i === recommended && o.why && !isEditing && <p className="mt-1.5 text-sm leading-relaxed text-fg-2">{o.why}</p>}
            {picked && !isEditing && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="btn-ghost h-8 px-2.5 text-sm" onClick={() => setEditing({ kind, i })} disabled={Boolean(tweaking)}>
                  <Pencil size={13} aria-hidden /> Edit
                </button>
                {(Object.keys(LINE_TWEAKS) as LineTweak[]).map((how) => (
                  <button key={how} type="button" className="btn-ghost h-8 px-2.5 text-sm" onClick={() => void tweak(kind, i, how)} disabled={Boolean(tweaking)}>
                    {busy && tweaking?.how === how ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Wand2 size={13} aria-hidden />} {LINE_TWEAKS[how]}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  const inbound = data?.direction === "inbound";
  const title = step === "opening" ? "How should the call open?" : "How should the call end?";
  const footer = !data ? (
    <div className="flex items-center justify-between gap-2">
      <button type="button" className="btn-ghost" onClick={onBack}>
        <ArrowLeft size={15} aria-hidden /> Back
      </button>
      {problem && (
        <button type="button" className="btn-primary" onClick={() => setTries((n) => n + 1)}>
          Try again
        </button>
      )}
    </div>
  ) : step === "opening" ? (
    <div className="flex items-center justify-between gap-2">
      <button type="button" className="btn-ghost" onClick={onBack} disabled={building}>
        <ArrowLeft size={15} aria-hidden /> Back
      </button>
      <div className="flex items-center gap-2">
        <button type="button" className="btn-secondary" onClick={pickForMe} disabled={building} title="Use the recommended opening and closings, and build">
          {building ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Sparkles size={15} aria-hidden />} Pick for me
        </button>
        <button type="button" className="btn-primary" onClick={() => { player.stop(); setEditing(null); setStep("closing"); }} disabled={building || !texts.openings[picks.openings]?.trim()}>
          Next: the ending
        </button>
      </div>
    </div>
  ) : (
    <div className="flex items-center justify-between gap-2">
      <button type="button" className="btn-ghost" onClick={() => { player.stop(); setEditing(null); if (fixed) onBack(); else setStep("opening"); }} disabled={building}>
        <ArrowLeft size={15} aria-hidden /> {fixed ? "Back" : "Opening"}
      </button>
      <button type="button" className="btn-primary" onClick={() => void finish(chosen())} disabled={building || !texts.success[picks.success]?.trim() || !texts.notNow[picks.notNow]?.trim()}>
        {building ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Sparkles size={15} aria-hidden />} {building ? "Starting…" : "Build agent"}
      </button>
    </div>
  );

  const description = !data
    ? fixed ? "A few seconds: how the call ends, when it goes well and when they say no thanks." : "A few seconds: three ways to open the call and two ways to end it."
    : fixed
      ? "Your welcome is picked. Now how the call ends: when it goes well, and when they say no thanks."
      : step === "opening"
      ? `Step 1 of 2. ${inbound ? "The first thing callers hear when the agent answers." : "The first few seconds decide whether they stay on the line."} Pick one, play it, or change it.`
      : "Step 2 of 2. How the call ends: when it goes well, and when they say no thanks.";
  const body = (
    <>
      {!data ? (
        problem ? (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-3 text-sm text-rose-700 dark:text-rose-300" role="alert">{problem}</p>
        ) : (
          <Waiting steps={fixed ? WAIT_ENDINGS : WAIT_STEPS} />
        )
      ) : step === "opening" ? (
        list("openings", data.openings, data.recommended.opening, "Openings")
      ) : (
        <div className="space-y-6">
          <section className="space-y-2.5">
            <div>
              <h3 className="text-sm font-semibold text-fg">When it goes well</h3>
              <p className="mt-0.5 text-sm text-fg-2">Said once the call has done its job.</p>
            </div>
            {list("success", data.success, data.recommended.success, "When it goes well")}
          </section>
          <section className="space-y-2.5">
            <div>
              <h3 className="text-sm font-semibold text-fg">When they say no thanks</h3>
              <p className="mt-0.5 text-sm text-fg-2">A kind goodbye keeps the door open.</p>
            </div>
            {list("notNow", data.notNow, data.recommended.notNow, "When they say no thanks")}
          </section>
        </div>
      )}
      {data && problem && <p className="mt-4 text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
    </>
  );
  return { title, description, body, footer } satisfies LinePickerView;
}

/** The wait: what's happening now, and three cards taking shape. */
function Waiting({ steps }: { steps: { at: number; label: string }[] }) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const t = setInterval(() => setNow(Date.now() - start), 250);
    return () => clearInterval(t);
  }, []);
  const at = steps.filter((s) => now >= s.at).length - 1;
  return (
    <div className="space-y-5" aria-live="polite" aria-busy>
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={s.label} className={clsx("flex items-center gap-2.5 text-sm transition-colors", i < at ? "text-fg-2" : i === at ? "font-medium text-fg" : "text-fg-3")}>
            <span className="flex h-5 w-5 shrink-0 items-center justify-center" aria-hidden>
              {i < at ? <Check size={15} className="text-emerald-600 dark:text-emerald-400" /> : i === at ? <Loader2 size={15} className="animate-spin text-accent" /> : <span className="h-1.5 w-1.5 rounded-full bg-line-strong" />}
            </span>
            {s.label}
          </li>
        ))}
      </ol>
      <div className="space-y-2.5">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-xl border border-line p-3.5 motion-safe:animate-pulse" style={{ animationDelay: `${i * 150}ms` }}>
            <div className="flex items-center gap-2">
              <span className="h-4 w-4 rounded-full bg-subtle" />
              <span className="h-3.5 w-16 rounded bg-subtle" />
              <span className="ml-auto h-8 w-8 rounded-full bg-subtle" />
            </div>
            <div className="mt-3 space-y-1.5">
              <div className="h-3.5 w-full rounded bg-subtle" />
              <div className="h-3.5 w-4/5 rounded bg-subtle" />
            </div>
          </div>
        ))}
      </div>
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
