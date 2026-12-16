// "Said as": the spoken version of a workflow line (owner 2026-12-16). Lines are the business's notes and are often
// written to be read, not heard ("Free gift cards for your restaurant, plus automatic follow-ups…" was read out as
// typed: "what kind of sentence is that?"). The call model reads Say and Ask lines nearly word for word, and asking it
// to reword them live made replies worse (spoken-lines eval over 14 agents: lost 11 to 17 side by side, added facts
// in 8 of 42), so each line is checked once by a stronger model (the API's SaidAs service) and, only when a listener
// would stumble, given a spoken version: every fact, number, name and claim kept, nothing added. The owner's text stays
// as typed; the editor shows "Said as: …" under it, and calls say that version. A version is tied to the line it was
// made from (`from`), so an edited line is said as written until it's checked again. The welcome and End lines are
// never touched (the owner's picked words, said word for word).

import type { Flow, Step } from "./types";
import type { Line } from "./translate";
import { variablesIn } from "./translate";

export interface SaidAs {
  /** lineFingerprint of the owner's line it was made from. */
  from: string;
  /** What the call says: the same as the line when it was checked and works as it is. */
  text: string;
}

type WithLines = Pick<Flow, "greeting" | "steps"> & { saidAs?: Record<string, SaidAs> };

/**
 * The version of the rules spoken versions are made by (the API's SAID_AS_SYSTEM). It's part of every fingerprint, so
 * changing the rules makes every version out of date: calls say the lines as typed until the server has checked them
 * again (the API's SaidAsSweep), and every agent gets the new rules without anyone opening it.
 * 2: a spoken version never opens with a stock reaction of its own (the call reacts live since 2026-12-16).
 */
export const SAID_AS_RULES = 2;

/** A fingerprint of one line's text, under the current rules. */
export function lineFingerprint(text: string): string {
  let h = 5381;
  for (const ch of `${SAID_AS_RULES}|${text.trim()}`) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

/** The lines that get a spoken version: every Say and Ask line, in workflow order. */
export function saidAsLines(flow: Pick<Flow, "steps">): Line[] {
  const out: Line[] = [];
  const walk = (steps: Step[]) => {
    for (const s of steps) {
      if (s.kind === "say" && s.text.trim()) out.push({ key: s.id, text: s.text });
      else if (s.kind === "ask" && s.question.trim()) out.push({ key: s.id, text: s.question });
      else if (s.kind === "branch") {
        walk(s.yes);
        walk(s.no);
      }
    }
  };
  walk(flow.steps);
  return out;
}

const fresh = (flow: WithLines, line: Line) => {
  const v = flow.saidAs?.[line.key];
  return v && v.from === lineFingerprint(line.text) && v.text.trim() ? v : null;
};

/** The spoken version to show under a line: null when there is none, it's out of date, or the line was kept as it is. */
export function saidAsFor(flow: WithLines, stepId: string): string | null {
  const line = saidAsLines(flow).find((l) => l.key === stepId);
  const v = line && fresh(flow, line);
  return v && v.text.trim() !== line.text.trim() ? v.text : null;
}

/** Lines not checked since they last changed. */
export function staleSaidAs(flow: WithLines): Line[] {
  return saidAsLines(flow).filter((l) => !fresh(flow, l));
}

/** The flow as calls say it: each line with a current spoken version uses it; everything else as written. */
export function withSaidAs<F extends WithLines>(flow: F): F {
  if (!flow.saidAs || !Object.keys(flow.saidAs).length) return flow;
  const use = new Map(saidAsLines(flow).flatMap((l) => { const v = fresh(flow, l); return v ? [[l.key, v.text] as const] : []; }));
  if (!use.size) return flow;
  const map = (steps: Step[]): Step[] =>
    steps.map((s) => {
      const t = use.get(s.id);
      if (s.kind === "say") return t ? { ...s, text: t } : s;
      if (s.kind === "ask") return t ? { ...s, question: t } : s;
      if (s.kind === "branch") return { ...s, yes: map(s.yes), no: map(s.no) };
      return s;
    });
  return { ...flow, steps: map(flow.steps) };
}

const numbersIn = (text: string): string[] => [...(text.match(/\d+(?:[.,:]\d+)*/g) ?? [])].sort();
const cuesIn = (text: string) => (text.match(/\[[^\]]+\]|<\/?[a-z]+>/gi) ?? []).map((c) => c.toLowerCase()).sort();

/**
 * The spoken version if it's safe to say, else the line as written: the same {variables}, the same numbers (as digits,
 * none dropped or added), the same delivery cues, and not much longer. Checks a model can't argue with; what it means is the
 * model's job.
 */
export function acceptSaidAs(original: string, proposed: string): string {
  const p = proposed.trim();
  if (!p) return original;
  if (variablesIn(p).join() !== variablesIn(original).join()) return original;
  if (numbersIn(p).join() !== numbersIn(original).join()) return original; // none dropped, none added
  if (cuesIn(p).join() !== cuesIn(original).join()) return original;
  if (p.length > original.trim().length * 1.5 + 60) return original;
  return p;
}

/**
 * The flow's new `saidAs`: versions still current are kept, the checked lines are added (each through acceptSaidAs),
 * and versions for lines that are gone are dropped.
 */
export function mergeSaidAs(flow: WithLines, checked: Line[]): Record<string, SaidAs> {
  const out: Record<string, SaidAs> = {};
  for (const line of saidAsLines(flow)) {
    const got = checked.find((c) => c.key === line.key);
    if (got) out[line.key] = { from: lineFingerprint(line.text), text: acceptSaidAs(line.text, got.text) };
    else {
      const v = fresh(flow, line);
      if (v) out[line.key] = v;
    }
  }
  return out;
}
