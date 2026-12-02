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
}

/** Something the client fills in (a blank the document left, like the ABN or the call-back number). */
export interface FillIn {
  key: string;
  label: string;
  /** Why the agent needs it ("said when someone asks to complain"). */
  why: string;
  example?: string;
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
  /** What the document asks for that Lisna can't do yet (texts, a do-not-call register check…). */
  notSupported: string[];
  /** `before`: how many passed in the first run, when fixes were made and kept (every call was then run again). */
  practice: { passed: number; total: number; results: PracticeResult[]; before?: number } | null;
}

export interface AgentBuildOut {
  id: string;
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
