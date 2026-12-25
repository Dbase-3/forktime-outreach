"use client";

// The builder's screen of quick questions about the business, for an agent that answers calls (owner 2026-12-25): what
// callers ask and nobody had told the agent. The questions and what each tap says are core owner-answers.ts. The ones
// the script or the website already answers aren't shown. Everything can be skipped.

import clsx from "clsx";
import { useRef, useState } from "react";
import { answerSays, ownerQuestion, type OwnerAnswer, type OwnerQuestion } from "@outreach/core/owner-answers";
import { knownAnswers, type BuildInput } from "@/lib/actions";
import { Eyebrow, Question, chip } from "./wizard-steps";

export function useAnswers() {
  const [given, setGiven] = useState<OwnerAnswer[]>([]);
  /** Questions the script or a document already answers. */
  const [known, setKnown] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  /** What was last read, so the same script isn't read twice; and which read is the newest. */
  const read = useRef("");
  const turn = useRef(0);

  const check = async (source: BuildInput, questions: OwnerQuestion[], key: string) => {
    if (read.current === key) return;
    read.current = key;
    const mine = ++turn.current;
    setChecking(true);
    // Not reachable = ask them all: nobody waits on this.
    const found = await knownAnswers(source, questions.map((q) => q.id)).catch(() => [] as string[]);
    if (mine !== turn.current) return;
    setKnown(found);
    setChecking(false);
  };
  const reset = () => {
    turn.current++;
    read.current = "";
    setGiven([]);
    setKnown([]);
    setChecking(false);
  };
  const set = (a: OwnerAnswer) => setGiven((list) => [...list.filter((x) => x.id !== a.id), a]);
  /** The answers that count: to questions this agent is asked, that say something. */
  const answersTo = (questions: OwnerQuestion[]) => questions.flatMap((q) => given.filter((a) => a.id === q.id && !known.includes(q.id) && answerSays(a)));

  return { given, known, checking, check, reset, set, answersTo };
}

export type Answers = ReturnType<typeof useAnswers>;

export function ScreenAnswers({ a, questions }: { a: Answers; questions: OwnerQuestion[] }) {
  const open = questions.filter((q) => !a.known.includes(q.id));
  const covered = questions.filter((q) => a.known.includes(q.id));
  return (
    <div>
      <Eyebrow>Your business</Eyebrow>
      <Question title="What should it say when callers ask?" hint="Skip any you like. It tells the caller it isn't sure and passes the question on to you." />
      {a.checking ? (
        <div className="space-y-5" role="status" aria-label="Reading what you gave it">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-2">
              <div className="h-4 w-52 animate-pulse rounded bg-subtle" />
              <div className="h-9 w-72 max-w-full animate-pulse rounded-full bg-subtle" />
            </div>
          ))}
        </div>
      ) : (
        <>
          {open.length > 0 && (
            <div className="stagger-in divide-y divide-line rounded-xl border border-line">
              {open.map((q) => (
                <Row key={q.id} q={q} given={a.given.find((x) => x.id === q.id)} onSet={a.set} />
              ))}
            </div>
          )}
          {covered.length > 0 && (
            <p className={clsx("text-sm text-fg-3", open.length > 0 && "mt-3")}>
              Already answered in what you gave it: {covered.map((q) => q.label.toLowerCase()).join(", ")}.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Row({ q, given, onSet }: { q: OwnerQuestion; given: OwnerAnswer | undefined; onSet: (a: OwnerAnswer) => void }) {
  const picked = q.choices?.find((c) => c.id === given?.pick);
  // Typed: always for a question with a box, unless a tap already answers it; for a tap, only when it asks for more.
  const box = picked ? picked.more : q.text;
  const label = `answer-${q.id}`;
  return (
    <div className="px-4 py-3">
      <p id={label} className="text-sm font-medium text-fg">{q.ask}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {q.choices && (
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby={label}>
            {q.choices.map((c) => {
              const on = picked?.id === c.id;
              return (
                <button key={c.id} type="button" aria-pressed={on} className={chip(on)} onClick={() => onSet({ id: q.id, pick: on ? undefined : c.id })}>
                  {c.label}
                </button>
              );
            })}
          </div>
        )}
        {box &&
          (q.long ? (
            <textarea className="field min-h-[4.5rem] w-full text-sm leading-relaxed" value={given?.text ?? ""} maxLength={600} aria-labelledby={label} placeholder={box} onChange={(e) => onSet({ ...given, id: q.id, text: e.target.value })} />
          ) : (
            <input className="field min-w-0 flex-[1_1_14rem]" value={given?.text ?? ""} maxLength={600} aria-labelledby={label} placeholder={box} onChange={(e) => onSet({ ...given, id: q.id, text: e.target.value })} />
          ))}
      </div>
    </div>
  );
}

/** Review's lines: each question's name and the answer. */
export const answerLines = (answers: OwnerAnswer[], shown: (a: OwnerAnswer) => string): string[] => answers.map((a) => `${ownerQuestion(a.id)?.label}: ${shown(a)}`);
