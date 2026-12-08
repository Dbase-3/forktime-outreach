// Creating an agent, and rehearsing it (owner 2026-12-03, built 2026-12-05). Creation is ONE path: what the owner typed,
// or the text of the document they uploaded, is read (understanding) and the agent, its call guide and (for calls it
// makes) a draft campaign are built from it: about a minute, then the editor. Rehearsal is separate and optional:
// realistic AI callers ring the agent as it is ("before"), Minti improves what went wrong and plays them again, a few
// rounds at most, until it's good to go ("after"). The owner sees before and after and what was improved, never a
// list of failed calls. This file is the contract between the API and the web app.

export type BuildStage = "reading" | "understanding" | "building" | "checking" | "practising" | "fixing" | "done" | "failed";

/** The stages in order, with what the screen says while each runs. A creation walks the first three, a rehearsal the
 * last two. ("checking" is kept for builds and rehearsals from before 2026-12-05.) */
export const BUILD_STAGES: { stage: Exclude<BuildStage, "done" | "failed">; label: string }[] = [
  { stage: "reading", label: "Reading what you gave it" },
  { stage: "understanding", label: "Working out the call: goal, flow, objections, rules" },
  { stage: "building", label: "Writing the agent, its knowledge and campaign" },
  { stage: "checking", label: "Checking the agent against what you asked for" },
  { stage: "practising", label: "Rehearsal calls with realistic callers" },
  { stage: "fixing", label: "Improving what the calls found" },
];
export const CREATION_STAGES: BuildStage[] = ["reading", "understanding", "building"];
export const REHEARSAL_STAGES: BuildStage[] = ["practising", "fixing"];

/** One line of a practice call. */
export interface PracticeLine {
  who: "agent" | "caller" | "action";
  text: string;
}

/** One practice call: a caller played from the document, the call, and how it was judged. */
export interface PracticeResult {
  id: string;
  /** "Busy owner asks for a call back", "Asks if it's a robot"… */
  title: string;
  /** Who the practice caller was told to be. */
  caller: string;
  passed: boolean;
  /** 1 = first run; 2 = run again after the fixes (every call is, when the fixes were kept). */
  round: 1 | 2;
  /** What went wrong, in plain words (empty when it passed): each one fails the call. */
  problems: string[];
  /** Smaller things worth a look that don't fail the call (an extra goodbye, a vague time). */
  notes?: string[];
  transcript: PracticeLine[];
  outcome: string | null;
  /** In a run that replayed the last report's callers: how this same caller's call went then. */
  previously?: "passed" | "failed";
  /** In a "check my fixes" run: this call wasn't played again (it passed last time); it is the last report's. */
  carried?: boolean;
}

/** Something the client fills in (a blank the document left, like the ABN or the call-back number). */
export interface FillIn {
  key: string;
  label: string;
  /** Why the agent needs it ("said when someone asks to complain"). */
  why: string;
  example?: string;
  /** "calls": in a line the agent says on calls (going live needs it). "asked": only in an answer it gives when asked. */
  when?: "calls" | "asked";
}

export interface BuildReport {
  agentId: string | null;
  /** A ready-made draft campaign with the calling hours, tries and voicemail the document asks for (outbound agents). */
  campaignId: string | null;
  /** The knowledge document made from the document's reference parts (offer terms, objection answers, rules). */
  knowledgeId: string | null;
  /** One or two lines: what was built. */
  summary: string;
  /** Changes made automatically after the checks and practice calls. */
  fixed: string[];
  fillIn: FillIn[];
  /** Columns the contact list needs (the person's details the agent uses, like their city): import them with the list. */
  contactColumns?: { key: string; label: string; example: string }[];
  /** Questions the document itself leaves open ("voucher type to confirm"). */
  toConfirm: string[];
  /** What the document asks for that Minti can't do yet (texts, a do-not-call register check…). Older builds only;
   * newer ones carry `instead` and `campaign`. */
  notSupported: string[];
  /** What the document asks for that a call can't do, and what the agent does in its place. */
  instead?: { asked: string; does: string }[];
  /** The draft campaign: what was set from the document, and the document's calling rules Minti can't apply by
   * itself (the owner keeps those: e.g. washing the list against a do-not-call register). */
  campaign?: { summary: string; rules: string[] };
  /** `before`: how many passed in the first run, when fixes were made and kept (every call was then run again).
   * `expected`: set while the first run is still going: the calls planned; `results` holds the ones finished so far.
   * `sameCallers`: this run replayed the callers of the report before it (so each call compares with `previously`). */
  practice: { passed: number; total: number; results: PracticeResult[]; before?: number; expected?: number; sameCallers?: boolean } | null;
  /** A rehearsal's outcome (owner 2026-12-05: "show them where it stands before and after so they see the impact"):
   * the share of calls handled well (0 to 100) on the agent as it was, and after Minti's improvements; `good` = good
   * to go; `rounds` of improvements kept; `undone` = the owner put the agent back as it was before the rehearsal. */
  rehearsal?: { before: number; after: number; good: boolean; rounds: number; undone?: boolean };
}

/** Improvement rounds in a rehearsal at most (owner 2026-12-03: "a few loops until 8 things are okay… at a certain
 * point we have to stop and let them know it's good to go"): each is kept only if the calls got better. */
export const REHEARSAL_ROUNDS = 3;
/** Rehearsals on one agent in 24 hours (each version is rehearsed once; this only bounds undo-and-rehearse loops). */
export const REHEARSALS_PER_AGENT_PER_DAY = 3;

/**
 * Good to go: 8 in 10 practice calls or better, at any total. The finish line: at or over it the practice step is
 * done, the calls that went wrong are things to know, and the build stops fixing. Ten new edge-case callers always
 * find one or two new things, and the same agent's score moves by one or two between identical runs.
 */
export function goodToGo(passed: number, total: number): boolean {
  return total > 0 && passed * 10 >= total * 8;
}

export interface AgentBuildOut {
  id: string;
  /** "document": creating an agent (from typed text or a document's text). "practice": a rehearsal of one that exists. */
  kind: "document" | "practice";
  /** An older practice run that only replayed the calls that went wrong ("Check my fixes", before 2026-12-05). */
  check?: boolean;
  /** A rehearsal: who the callers are ("Busy owner asks for a call back"), known from its start. */
  callers?: string[];
  /** A finished rehearsal whose improvements can be undone in one go: it changed the agent, and nothing has since. */
  undoable?: boolean;
  /** The agent, once it exists (a document build makes it in the "building" stage). */
  agentId: string | null;
  /** On a finished build: the agent's workflow, lines or instructions were changed after it (by hand or with
   * "Fix with AI"), so its practice calls show how the agent did BEFORE those changes. Filling in facts doesn't count. */
  agentChanged?: boolean;
  status: BuildStage;
  /** What it's doing right now, more precisely than the stage ("Practice call 3 of 10"). */
  progress: string | null;
  fileName: string | null;
  report: BuildReport | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The most a document (or a typed description) can hold, in characters of text. */
export const DOCUMENT_MAX_CHARS = 120_000;
/** The least that can be built from ("Say what the agent should do first"). */
export const BUILD_MIN_CHARS = 8;
/** On the free plan: creating an agent counts as one AI build, like Write with AI; a rehearsal (ten calls and a few
 * rounds of improvements) as five. */
export const BUILD_AI_USES = 1;
export const REHEARSAL_AI_USES = 5;

// ---- While a build runs (owner 2026-12-03: "they will get bored here": once the agent exists, show it, with the
// build's progress on top; lock it so nothing gets messed up) ----

export const buildRunning = (status: BuildStage): boolean => status !== "done" && status !== "failed";

/** The agent exists and can be shown (read-only) while the rest of the build runs: a creation's agent exists only at
 * its end; an older document build's while it was checked and practised. */
export const agentShowable = (b: Pick<AgentBuildOut, "status" | "agentId">): boolean => Boolean(b.agentId) && (b.status === "checking" || b.status === "practising" || b.status === "fixing");

/** A build with no progress for this long has died (a restart mid-build): it's marked failed and its agent unlocked. */
export const BUILD_STALE_MS = 20 * 60_000;

/** The error code an edit gets while its agent is being built or practised (409). Filling in business facts is the
 * one edit allowed then: `PUT /w/:ws/agents/:id/facts`. */
export const BUILDING_CODE = "building";
export const BUILDING_MESSAGE = "This agent is being rehearsed. You can change it when the rehearsal finishes.";

/**
 * How far along a build is, 0 to 100, from what has really finished. Never a clock.
 * A creation: reading, understanding (about half the time), building. A rehearsal: the first calls (each one done
 * moves the bar), then each improvement round (a fifth for the fix, the rest for the calls played again).
 */
export function buildPercent(b: Pick<AgentBuildOut, "status" | "progress"> & { kind?: AgentBuildOut["kind"]; check?: boolean }): number {
  if (b.status === "done") return 100;
  if (b.status === "failed") return 0;
  const calls = /call (\d+) of (\d+)/i.exec(b.progress ?? "");
  const share = calls && Number(calls[2]) > 0 ? Math.min(1, Math.max(0, (Number(calls[1]) - 1) / Number(calls[2]))) : 0;
  if (b.check) return Math.round(Math.min(95, Math.max(5, share * 100)));
  if (b.kind === "practice" || b.status === "practising" || b.status === "fixing" || b.status === "checking") {
    if (b.status === "checking") return 2;
    // The first run: 2 → 40. Each round (up to REHEARSAL_ROUNDS) a share of 40 → 98 ("Round 2: call 4 of 10").
    if (b.status === "practising") return Math.round(2 + 38 * share);
    const round = /round (\d+)/i.exec(b.progress ?? "");
    const r = Math.min(REHEARSAL_ROUNDS, Math.max(1, round ? Number(round[1]) : 1));
    const span = 58 / REHEARSAL_ROUNDS;
    const inRound = /call \d+ of/i.test(b.progress ?? "") ? 0.2 + 0.8 * share : 0;
    return Math.round(Math.min(98, 40 + span * (r - 1) + span * inRound));
  }
  return { reading: 2, understanding: 10, building: 55 }[b.status as "reading" | "understanding" | "building"] ?? 0;
}
