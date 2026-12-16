// The model that talks on calls, and how much it thinks (owner 2026-12-16: "in Forktime haiku-5-5 is our main agent with
// thinking set to low, it scores better"). Claude Haiku 5.5 thinks unless told not to, and its thinking counts toward
// max_tokens: with no setting it spent 282 of a 300-token reply thinking and said nothing. Forktime's switch
// (forktime-core shared/services/anthropicThinking.js): off = thinking disabled; low = adaptive thinking at low effort,
// max_tokens raised to 4096 so a long think can't cut the reply short. Measured on Minti's base bench (149 practice
// calls, 2026-12-16): Haiku 4.5 106, Haiku 5.5 off 102, Haiku 5.5 low 109; one-reply test: low answered and noted in
// one round 36 of 42 (Haiku 4.5: 9), with no added facts. Side tasks (line checks, frustration, wrap-up) run with it off.

export const CALL_MODEL = "claude-haiku-5-5";

export type ThinkingMode = "off" | "low" | "on";

/** A setting read from the environment; anything else is low. */
export function thinkingMode(v: string | undefined | null): ThinkingMode {
  const m = String(v ?? "").trim().toLowerCase();
  return m === "off" || m === "on" ? m : "low";
}

/** Models that think unless told not to. */
const THINKS_BY_DEFAULT = /^claude-haiku-5(?:$|[-.])/;
const MIN_TOKENS_THINKING = 4096;

/** The request with the thinking mode applied: only for a model that thinks by default, and only when it doesn't already say. */
export function withThinking<P extends { model: string; max_tokens?: number; thinking?: unknown }>(params: P, mode: ThinkingMode): P {
  if (!THINKS_BY_DEFAULT.test(String(params.model)) || params.thinking) return params;
  if (mode === "off") return { ...params, thinking: { type: "disabled" } };
  const out: P & { output_config?: { effort: string } } = { ...params, thinking: { type: "adaptive" } };
  if (mode === "low") out.output_config = { ...((params as { output_config?: object }).output_config ?? {}), effort: "low" };
  if (!(Number(params.max_tokens) >= MIN_TOKENS_THINKING)) out.max_tokens = MIN_TOKENS_THINKING;
  return out;
}
