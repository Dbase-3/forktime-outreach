"use client";

// The agent builder's Ending step: how the call ends (owner 2026-12-12: "the ending on its own screen after Review is a
// little off", so it's a step of its own). After Tools on purpose: the endings are written from everything, so the
// success line can say the booked time when it books, or a text when one is set up. Three of each, written when the
// step opens (the line writer's closings: not another AI use after the welcome); "Write again" when anything they
// were written from changes. If they can't be written, the build writes its own.

import { RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import { suggestLines, type BuildInput } from "@/lib/actions";
import { LineChoices, LinesWaiting, lineListOf, pickedLine, type LineList } from "./line-choices";
import { Question } from "./wizard-steps";

interface Endings {
  success: LineList;
  notNow: LineList;
  language: string;
  forKey: string;
}

/** The step's state, kept by the window across steps. */
export function useEnding() {
  const [endings, setEndings] = useState<Endings | null>(null);
  const [writing, setWriting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const reset = () => {
    setEndings(null);
    setProblem(null);
  };
  const write = async (source: BuildInput, key: string) => {
    if (writing) return;
    setWriting(true);
    setProblem(null);
    try {
      const d = await suggestLines(source, "closings");
      setEndings({ success: lineListOf(d.success, d.recommended.success), notNow: lineListOf(d.notNow, d.recommended.notNow), language: d.language, forKey: key });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't write the endings just now.");
    } finally {
      setWriting(false);
    }
  };
  return { endings, setEndings, writing, problem, write, reset, success: pickedLine(endings?.success), notNow: pickedLine(endings?.notNow) };
}
export type Ending = ReturnType<typeof useEnding>;

export function StepEnding({ e, source, inputKey, brief }: { e: Ending; source: () => BuildInput; /** Changes whenever anything the endings depend on changes. */ inputKey: string; brief: string }) {
  const d = e.endings;
  const stale = d !== null && d.forKey !== inputKey;
  const edit = (k: "success" | "notNow") => (fn: (l: LineList) => LineList) => e.setEndings((cur) => (cur ? { ...cur, [k]: fn(cur[k]) } : cur));
  return (
    <div className="space-y-5">
      <div>
        <p className="eyebrow mb-1.5">Ending</p>
        <Question title="How does the call end?" hint="Written from everything you set up, so it only mentions what really happens." />
      </div>
      {e.writing ? (
        <LinesWaiting label="Writing how the call ends…" />
      ) : !d ? (
        <div className="space-y-3">
          {e.problem && <p className="text-sm text-rose-700 dark:text-rose-400" role="alert">{e.problem} You can go on: Minti writes them with the agent.</p>}
          <button type="button" className="btn-secondary" onClick={() => void e.write(source(), inputKey)}>
            <Sparkles size={15} aria-hidden /> {e.problem ? "Try again" : "Write the endings"}
          </button>
        </div>
      ) : (
        <>
          {stale && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-subtle/60 px-3 py-2">
              <p className="min-w-0 flex-1 text-sm text-fg-2">You changed something since these were written.</p>
              <button type="button" className="btn-ghost h-8 px-2.5 text-sm" onClick={() => void e.write(source(), inputKey)}>
                <RefreshCw size={13} aria-hidden /> Write again
              </button>
            </div>
          )}
          <section className="space-y-2.5">
            <div>
              <h4 className="text-sm font-semibold text-fg">When it goes well</h4>
              <p className="mt-0.5 text-sm text-fg-2">Said once the call has done its job.</p>
            </div>
            <LineChoices kind="success" list={d.success} onChange={edit("success")} brief={brief} language={d.language} label="When it goes well" />
          </section>
          <section className="space-y-2.5">
            <div>
              <h4 className="text-sm font-semibold text-fg">When they say no thanks</h4>
              <p className="mt-0.5 text-sm text-fg-2">A kind goodbye keeps the door open.</p>
            </div>
            <LineChoices kind="notNow" list={d.notNow} onChange={edit("notNow")} brief={brief} language={d.language} label="When they say no thanks" />
          </section>
        </>
      )}
    </div>
  );
}
