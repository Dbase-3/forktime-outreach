// What a call costs us (owner 2026-12-11: "know what a call minute costs us" before pricing top-ups and plans).
// Team-only: never shown to a workspace. The agent reports what it used (apps/platform-agent/src/usage.js); this
// prices it with list prices read 2026-12-11 (USD):
//   LiveKit Cloud Ship plan, past the included minutes: agent session $0.01/min, SIP $0.004/min, audio egress
//     (the recording) $0.005/min (livekit.com/pricing). Browser test calls have no SIP leg.
//   Telnyx pay-as-you-go: outbound by country and line type, inbound by country (telnyx.com/pricing/elastic-sip).
//   Soniox stt-rt-v6 $0.12/hour. ElevenLabs Flash / v4 Turbo $0.04 per 1k characters (v4 / v2 $0.08).
//   Fish Audio s3-pro $15 per million UTF-8 bytes. Anthropic per million tokens (platform.claude.com pricing).
// A call with no usage report (an older agent, a crash) is estimated from its length and transcript: `estimated`.
// Pure: the API stores the result on the call; nothing here reads a clock or the network.

export const COST_RATES_AS_OF = "2026-12-11";

/** USD per million tokens. */
interface ModelRate {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}
export const MODEL_RATES: Record<string, ModelRate> = {
  "claude-haiku-4-5": { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 },
  "claude-haiku-5-5": { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
};
/** A model not in the table is priced as Haiku 4.5 and the cost marked estimated. */
const DEFAULT_MODEL = "claude-haiku-4-5";

/** USD per character (Fish: per UTF-8 byte, counted from the characters by script). */
export const VOICE_RATES = { elevenlabs: 0.04 / 1000, fishaudio: 15 / 1_000_000 } as const;

export const PLATFORM_RATES = {
  /** LiveKit agent session, per minute. */
  agentMinute: 0.01,
  /** LiveKit SIP leg (a phone on the call), per minute. */
  sipMinute: 0.004,
  /** LiveKit Egress, audio only, per recorded minute. */
  recordingMinute: 0.005,
  /** Soniox real-time, per second listened. */
  listeningSecond: 0.12 / 3600,
} as const;

/** Telnyx per minute: outbound by destination (mobile / landline), inbound to our number in that country. */
export const PHONE_RATES: Record<string, { mobile: number; fixed: number; inbound: number }> = {
  US: { mobile: 0.005, fixed: 0.005, inbound: 0.0032 },
  CA: { mobile: 0.005, fixed: 0.005, inbound: 0.004 },
  AU: { mobile: 0.03, fixed: 0.0119, inbound: 0.005 },
  GB: { mobile: 0.02, fixed: 0.0042, inbound: 0.005 },
  PK: { mobile: 0.082, fixed: 0.0575, inbound: 0.005 },
};
/** A country not in the table: priced like an Australian mobile, marked estimated. */
const DEFAULT_PHONE = { mobile: 0.03, fixed: 0.03, inbound: 0.005 };

/** What the agent reports with `ended` (usage.js `toEvent`). */
export interface CallUsage {
  llm?: { model: string; input: number; cachedInput: number; cacheWrite?: number; output: number; requests: number };
  tts?: { provider: string; chars: number };
  sttSeconds?: number;
}

export interface CallCostInput {
  /** Talk time, from pickup to the end. */
  durationSec: number;
  usage?: CallUsage | null;
  /** The phone leg, or null for a browser test call. `country` = the other side's (outbound) or our number's (inbound). */
  phone: { direction: "inbound" | "outbound"; country: string | null; mobile?: boolean } | null;
  /** The call has a recording (billed for the whole call, ring included). */
  recordedSec?: number;
  /** For estimates when there's no usage: the agent's spoken lines and how many times it replied. */
  agentChars?: number;
  agentTurns?: number;
  /** The voice's provider and the model, when the usage doesn't say (estimates). */
  voiceProvider?: string;
  model?: string;
}

export type CostPart = "model" | "voice" | "listening" | "agent" | "phone" | "recording";
export interface CallCost {
  /** Total in USD, to 4 decimals. */
  usd: number;
  /** Per minute of talk time (0 for an unanswered call). */
  perMinute: number;
  parts: Record<CostPart, number>;
  /** Some part was guessed: no usage report, or a model / country / voice not in the tables. */
  estimated: boolean;
  /** The voice company it was priced as (reported, else the agent's voice). */
  voice: string;
  asOf: string;
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const pos = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);

/** Bytes per character in UTF-8 for this text's script, for Fish (English 1; Arabic, Urdu, Hindi about 2–3). */
export function bytesPerChar(sample: string): number {
  if (!sample) return 1;
  return new TextEncoder().encode(sample).length / [...sample].length;
}

// Estimates for a call with no usage report, from the agent's own measurements: each reply sends the instructions
// and the conversation so far (about 6,000 tokens on a typical agent) and writes about 60 tokens.
const EST_INPUT_PER_TURN = 6000;
const EST_OUTPUT_PER_TURN = 60;
/** With no transcript: agent speech is about 13 characters a second, about 40% of the call. */
const EST_CHARS_PER_SEC = 13 * 0.4;

export function callCost(c: CallCostInput, opts: { bytesPerChar?: number } = {}): CallCost {
  const minutes = pos(c.durationSec) / 60;
  let estimated = !c.usage;
  const parts: Record<CostPart, number> = { model: 0, voice: 0, listening: 0, agent: 0, phone: 0, recording: 0 };

  // The call model.
  const llm = c.usage?.llm;
  const modelName = llm?.model || c.model || DEFAULT_MODEL;
  const rate = MODEL_RATES[modelName];
  if (!rate) estimated = true;
  const r = rate ?? MODEL_RATES[DEFAULT_MODEL];
  if (llm) {
    const read = Math.min(pos(llm.cachedInput), pos(llm.input));
    const write = Math.min(pos(llm.cacheWrite), pos(llm.input) - read);
    const plain = pos(llm.input) - read - write;
    parts.model = (plain * r.input + write * r.cacheWrite + read * r.cacheRead + pos(llm.output) * r.output) / 1_000_000;
  } else {
    const turns = pos(c.agentTurns) || Math.max(1, Math.round(minutes * 6));
    parts.model = (turns * EST_INPUT_PER_TURN * r.input + turns * EST_OUTPUT_PER_TURN * r.output) / 1_000_000;
  }

  // The voice.
  const provider = c.usage?.tts?.provider || c.voiceProvider || "elevenlabs";
  const chars = c.usage?.tts ? pos(c.usage.tts.chars) : pos(c.agentChars) || pos(c.durationSec) * EST_CHARS_PER_SEC;
  if (provider === "fishaudio") parts.voice = chars * (opts.bytesPerChar ?? 1) * VOICE_RATES.fishaudio;
  else {
    if (provider !== "elevenlabs") estimated = true;
    parts.voice = chars * VOICE_RATES.elevenlabs;
  }

  // Listening: what speech recognition heard, else the whole call.
  const heard = c.usage?.sttSeconds != null ? pos(c.usage.sttSeconds) : pos(c.durationSec);
  parts.listening = heard * PLATFORM_RATES.listeningSecond;

  // LiveKit's agent session, and the phone (LiveKit's SIP leg + Telnyx).
  parts.agent = minutes * PLATFORM_RATES.agentMinute;
  if (c.phone) {
    const t = (c.phone.country && PHONE_RATES[c.phone.country]) || null;
    if (!t) estimated = true;
    const tel = t ?? DEFAULT_PHONE;
    const carrier = c.phone.direction === "inbound" ? tel.inbound : c.phone.mobile === false ? tel.fixed : tel.mobile;
    parts.phone = minutes * (PLATFORM_RATES.sipMinute + carrier);
  }
  parts.recording = (pos(c.recordedSec) / 60) * PLATFORM_RATES.recordingMinute;

  for (const k of Object.keys(parts) as CostPart[]) parts[k] = round4(parts[k]);
  const usd = round4(Object.values(parts).reduce((a, b) => a + b, 0));
  return { usd, perMinute: minutes > 0 ? round4(usd / minutes) : 0, parts, estimated, voice: provider, asOf: COST_RATES_AS_OF };
}

/** Averages over many calls (the team's cost view): total, minutes, per minute, and the share of each part. */
export function costSummary(costs: { usd: number; durationSec: number; parts?: Partial<Record<CostPart, number>> }[]) {
  const usd = costs.reduce((a, c) => a + pos(c.usd), 0);
  const minutes = costs.reduce((a, c) => a + pos(c.durationSec), 0) / 60;
  const parts: Record<CostPart, number> = { model: 0, voice: 0, listening: 0, agent: 0, phone: 0, recording: 0 };
  for (const c of costs) for (const k of Object.keys(parts) as CostPart[]) parts[k] += pos(c.parts?.[k]);
  for (const k of Object.keys(parts) as CostPart[]) parts[k] = round4(parts[k]);
  return { calls: costs.length, usd: round4(usd), minutes: Math.round(minutes * 10) / 10, perMinute: minutes > 0 ? round4(usd / minutes) : 0, parts };
}
