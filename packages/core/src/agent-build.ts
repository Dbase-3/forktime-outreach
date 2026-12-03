// Building an agent from a client's document (owner 2026-12-03: "give them the best agent on their first attempt,
// not all the time will I be available to help"). The API reads the document, builds the agent in stages, checks it,
// runs practice calls against it and fixes what failed; the web app shows the stages live and the readiness report.
// This file is the contract between them: the stages, the report, the practice results.

export type BuildStage = "reading" | "understanding" | "building" | "checking" | "practising" | "fixing" | "done" | "failed";

/** The stages in order, with what the screen says while each runs. */
export const BUILD_STAGES: { stage: Exclude<BuildStage, "done" | "failed">; label: string }[] = [
  { stage: "reading", label: "Reading your document" },
  { stage: "understanding", label: "Working out the call: goal, flow, objections, rules" },
  { stage: "building", label: "Building the agent, its knowledge and campaign" },
  { stage: "checking", label: "Checking every part of the document made it in" },
  { stage: "practising", label: "Practice calls with realistic callers" },
  { stage: "fixing", label: "Fixing what the practice calls found" },
];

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
  /** What the document asks for that Lisna can't do yet (texts, a do-not-call register check…). Older builds only;
   * newer ones carry `instead` and `campaign`. */
  notSupported: string[];
  /** What the document asks for that a call can't do, and what the agent does in its place. */
  instead?: { asked: string; does: string }[];
  /** The draft campaign: what was set from the document, and the document's calling rules Lisna can't apply by
   * itself (the owner keeps those: e.g. washing the list against a do-not-call register). */
  campaign?: { summary: string; rules: string[] };
  /** `before`: how many passed in the first run, when fixes were made and kept (every call was then run again).
   * `expected`: set while the first run is still going: the calls planned; `results` holds the ones finished so far.
   * `sameCallers`: this run replayed the callers of the report before it (so each call compares with `previously`). */
  practice: { passed: number; total: number; results: PracticeResult[]; before?: number; expected?: number; sameCallers?: boolean } | null;
}

/** "Check my fixes": only the calls that went wrong last time are played again (about a minute, 1 AI build). */
export const CHECK_AI_USES = 1;
/** Full practice runs (ten callers, fixes) on one agent in 24 hours: more of them keeps finding a new small thing
 * each time and never reaches ten out of ten (owner 2026-12-03: "this is a never ending loop"). */
export const FULL_RUNS_PER_AGENT_PER_DAY = 3;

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
  /** A build from a document, or practice calls (and fixes) on an agent that exists. */
  kind: "document" | "practice";
  /** A practice run that only replays the calls that went wrong last time ("Check my fixes"): no checks, no fixes. */
  check?: boolean;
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

/** The most a document can hold (characters of text), and how many AI builds one document build counts as on the free plan. */
export const DOCUMENT_MAX_CHARS = 120_000;
export const DOCUMENT_BUILD_AI_USES = 5;

// ---- While a build runs (owner 2026-12-03: "they will get bored here": once the agent exists, show it, with the
// build's progress on top; lock it so nothing gets messed up) ----

export const buildRunning = (status: BuildStage): boolean => status !== "done" && status !== "failed";

/** The agent exists and can be shown (read-only) while the rest of the build runs. */
export const agentShowable = (b: Pick<AgentBuildOut, "status" | "agentId">): boolean => Boolean(b.agentId) && (b.status === "checking" || b.status === "practising" || b.status === "fixing");

/** A build with no progress for this long has died (a restart mid-build): it's marked failed and its agent unlocked. */
export const BUILD_STALE_MS = 20 * 60_000;

/** The error code an edit gets while its agent is being built or practised (409). Filling in business facts is the
 * one edit allowed then: `PUT /w/:ws/agents/:id/facts`. */
export const BUILDING_CODE = "building";
export const BUILDING_MESSAGE = "This agent is still being built. You can change it when the practice calls finish.";

/** Where each stage starts on the 0–100 bar (measured builds: reading the document and building take about a
 * minute, the checks another, then the practice calls and the fix round). */
const STAGE_START: Record<Exclude<BuildStage, "failed">, number> = { reading: 0, understanding: 3, building: 12, checking: 25, practising: 40, fixing: 70, done: 100 };
const STAGE_ORDER: Exclude<BuildStage, "failed" | "done">[] = ["reading", "understanding", "building", "checking", "practising", "fixing"];

/**
 * How far along a build is, 0 to 100, from what has really finished: the stage, and inside the practice stages the
 * calls done ("Practice call 4 of 10" = three finished). Never a clock. A practice-only run starts at "checking".
 */
export function buildPercent(b: Pick<AgentBuildOut, "status" | "progress"> & { kind?: AgentBuildOut["kind"]; check?: boolean }): number {
  if (b.status === "done") return 100;
  if (b.status === "failed") return 0;
  if (b.check) {
    // "Check my fixes" is only its few calls.
    const c = /(\d+) of (\d+)/.exec(b.progress ?? "");
    return c && Number(c[2]) > 0 ? Math.round(Math.min(95, Math.max(5, ((Number(c[1]) - 1) / Number(c[2])) * 100))) : 5;
  }
  const from = STAGE_START[b.status];
  const next = STAGE_ORDER[STAGE_ORDER.indexOf(b.status) + 1];
  const to = next ? STAGE_START[next] : 98;
  const m = /(\d+) of (\d+)/.exec(b.progress ?? "");
  const inside = m && Number(m[2]) > 0 && (b.status === "practising" || b.status === "fixing") ? Math.min(1, Math.max(0, (Number(m[1]) - 1) / Number(m[2]))) : 0;
  // In "fixing", each round's fix is its first fifth and the calls run again fill the rest. The first round takes
  // the stage's first half; a second one (only for a build still under "good to go") takes the other.
  const second = b.status === "fixing" && /^second\b/i.test(b.progress ?? "");
  const share = b.status === "fixing" ? (second ? 0.5 : 0) + 0.5 * (m ? 0.2 + 0.8 * inside : 0) : inside;
  const raw = from + (to - from) * share;
  // A practice-only run has no document stages: stretch checking → fixing over the whole bar.
  const base = b.kind === "practice" ? STAGE_START.checking : 0;
  return Math.round(Math.min(99, Math.max(0, ((raw - base) / (100 - base)) * 100)));
}

