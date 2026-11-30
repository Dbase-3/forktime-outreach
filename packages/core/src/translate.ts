// Putting an agent's spoken lines into another language (fixed-language
// agents, owner 2026-12-01). The welcome and the workflow's Say, Ask and End
// lines are spoken as written, so a Hindi agent needs them in Hindi. The
// translating is done by a model (the API); these pure helpers list the lines
// and apply what comes back, keeping every {variable} exactly as it was.

import type { Flow, Step } from "./types";

export interface Line {
  /** "greeting", or "<stepId>" for a Say / Ask / End step. */
  key: string;
  text: string;
}

/** Every line the agent says word for word (or, for questions, close to it), in workflow order. */
export function linesOf(flow: Pick<Flow, "greeting" | "steps">): Line[] {
  const out: Line[] = [];
  if (flow.greeting.trim()) out.push({ key: "greeting", text: flow.greeting });
  const walk = (steps: Step[]) => {
    for (const s of steps) {
      if (s.kind === "say" && s.text.trim()) out.push({ key: s.id, text: s.text });
      else if (s.kind === "ask" && s.question.trim()) out.push({ key: s.id, text: s.question });
      else if (s.kind === "end" && s.text.trim()) out.push({ key: s.id, text: s.text });
      else if (s.kind === "branch") {
        walk(s.yes);
        walk(s.no);
      }
    }
  };
  walk(flow.steps);
  return out;
}

/** The {variables} in a line, sorted: a translation must keep exactly these. */
export const variablesIn = (text: string) => (text.match(/\{[^{}]+\}/g) ?? []).map((v) => v.replace(/\s+/g, "")).sort();

/**
 * The flow with its lines replaced by their translations, now written in `language`. A translation
 * that's empty or changed the {variables} isn't used (that line keeps its text, and is listed in `kept`).
 */
export function applyTranslations<F extends Pick<Flow, "greeting" | "steps">>(flow: F, translated: Line[], language: string): { flow: F & { textsIn: string }; kept: string[] } {
  const original = new Map(linesOf(flow).map((l) => [l.key, l.text]));
  const use = new Map<string, string>();
  const kept: string[] = [];
  for (const [key, text] of original) {
    const t = translated.find((x) => x.key === key)?.text?.trim();
    if (t && variablesIn(t).join() === variablesIn(text).join()) use.set(key, t);
    else kept.push(key);
  }
  const map = (steps: Step[]): Step[] =>
    steps.map((s) => {
      const t = use.get(s.id);
      if (s.kind === "say") return t ? { ...s, text: t } : s;
      if (s.kind === "ask") return t ? { ...s, question: t } : s;
      if (s.kind === "end") return t ? { ...s, text: t } : s;
      if (s.kind === "branch") return { ...s, yes: map(s.yes), no: map(s.no) };
      return s;
    });
  return { flow: { ...flow, greeting: use.get("greeting") ?? flow.greeting, steps: map(flow.steps), textsIn: language }, kept };
}
