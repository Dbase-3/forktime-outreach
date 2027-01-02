// Every collection the platform keeps (docs/PLATFORM_ROADMAP.md §5). Every
// workspace document carries workspaceId; editable ones carry `version` (for
// "someone else changed this" conflicts) and `deletedAt` (soft delete). The
// indexes enforce the rules the UI shows: one contact per number, unique field keys, one membership per person.

import { Schema, type InferSchemaType, type Types } from "mongoose";

const { ObjectId, Mixed } = Schema.Types;

export const ROLES = ["owner", "admin", "member"] as const;
export type Role = (typeof ROLES)[number];

const opts = { timestamps: true, minimize: false, versionKey: false } as const;

// ---- People and access ----

export const UserSchema = new Schema({ email: { type: String, required: true, unique: true }, name: { type: String, default: "" }, lastSignInAt: Date }, opts);

export const SessionSchema = new Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    userId: { type: ObjectId, required: true, index: true },
    expiresAt: { type: Date, required: true },
    ip: String,
    userAgent: String,
  },
  opts,
);
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const LoginCodeSchema = new Schema(
  { email: { type: String, required: true, index: true }, codeHash: { type: String, required: true }, expiresAt: { type: Date, required: true }, attempts: { type: Number, default: 0 }, ip: String, remote: String },
  opts,
);
LoginCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 }); // kept an hour past expiry for rate limits

const SettingsShape = {
  businessName: { type: String, required: true },
  timezone: { type: String, default: "Australia/Sydney" },
  callingDays: { type: [Number], default: [1, 2, 3, 4, 5] },
  callingStart: { type: Number, default: 9 },
  callingEnd: { type: Number, default: 19 },
  doNotCall: { type: [String], default: [] },
};

export const WorkspaceSchema = new Schema(
  {
    name: { type: String, required: true },
    settings: SettingsShape,
    version: { type: Number, default: 1 },
    createdBy: ObjectId,
    webhookSecret: { type: String, select: false }, // signs every webhook we send (made on first use); shown to admins only
    /** Summary emails after calls, call-back emails and who gets them (core notifications.ts; unset = DEFAULT_NOTIFICATIONS). */
    notifications: { callEmails: String, callBacks: Boolean, recipients: { type: [String], default: undefined } },
    /** Summary emails sent today (CALL_EMAILS_PER_DAY at most), in the workspace's calendar. */
    callEmailsSent: { day: String, count: Number },
    /** Texts and emails sent to callers today (CALLER_TEXTS_PER_DAY / CALLER_EMAILS_PER_DAY), in the workspace's calendar. */
    callerMessagesSent: { day: String, texts: Number, emails: Number },
    /**
     * The Minti subscription, copied from Stripe by webhooks and after checkout (Stripe is the truth).
     * `exempt`: never pays (set by hand, or by BILLING_EXEMPT_BEFORE for workspaces made before billing).
     */
    billing: {
      exempt: { type: Boolean, default: false },
      customerId: String,
      subscriptionId: String,
      status: { type: String, default: "none" },
      currency: String,
      periodStart: Date,
      periodEnd: Date,
      cancelAtPeriodEnd: { type: Boolean, default: false },
      extraNumbers: { type: Number, default: 0 },
      /** When the subscription stopped working (canceled, expired, unpaid); cleared when one works again. Bought numbers are released NUMBERS_GRACE_DAYS later. */
      endedAt: Date,
      /** AI builds used on the free plan (Write with AI, Change with AI, translating), capped at FREE_PLAN.aiUses. */
      freeAi: { type: Number, default: 0 },
      /** When a member last asked the owners to upgrade (once a day). */
      askedOwnersAt: Date,
      /** The minutes email this period already got ("low" at 80%, "out" used up), so each goes once (MinutesAlerts). */
      minutesAlert: { periodStart: Date, level: String },
      // Minute packs (owner 2026-12-11; core MINUTE_PACKS). Bought minutes left, in seconds (used after the plan's).
      topupSeconds: { type: Number, default: 0 },
      /** The last Stripe payments credited (a payment is credited once, whichever of the webhook or the return comes first). */
      topupPayments: { type: [String], default: [] },
      /** Bought seconds this period's calls have already taken (calls past the plan's minutes), so each is taken once. */
      overflow: { periodStart: Date, seconds: Number },
      /** Auto top-up: the pack to buy when minutes run low, or unset. */
      autoRecharge: String,
      autoRechargeFailed: { at: Date, message: String },
      /** Auto top-ups today (AUTO_RECHARGES_PER_DAY at most). */
      recharges: { day: String, count: Number },
      /** Since when an auto top-up is being charged; unset once its minutes are in (one at a time per workspace). */
      recharging: Date,
    },
  },
  opts,
);

/**
 * Who asked not to be called again, when, and on which call (roadmap §2.2: "an opt-out audit
 * trail"). The number also goes on the workspace's do-not-call list, which is what the dialler reads.
 */
export const OptOutSchema = new Schema(
  { workspaceId: { type: ObjectId, required: true }, e164: { type: String, required: true }, callId: ObjectId, source: { type: String, enum: ["call", "settings", "text"], default: "call" } },
  opts,
);
OptOutSchema.index({ workspaceId: 1, e164: 1, createdAt: -1 });

/**
 * The short link at the end of a marketing text ("Opt out: app.minti.ai/o/<code>"). One per number
 * per workspace, so every text to that person carries the same link. Opening it puts the number on
 * the workspace's do-not-call list (source "text").
 */
export const OptOutLinkSchema = new Schema(
  { workspaceId: { type: ObjectId, required: true }, e164: { type: String, required: true }, code: { type: String, required: true }, usedAt: Date },
  opts,
);
OptOutLinkSchema.index({ workspaceId: 1, e164: 1 }, { unique: true });
OptOutLinkSchema.index({ code: 1 }, { unique: true });

WorkspaceSchema.index({ "billing.customerId": 1 }, { sparse: true });

export const MembershipSchema = new Schema({ workspaceId: { type: ObjectId, required: true }, userId: { type: ObjectId, required: true, index: true }, role: { type: String, enum: ROLES, required: true } }, opts);
MembershipSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });

export const InviteSchema = new Schema({ workspaceId: { type: ObjectId, required: true }, email: { type: String, required: true, index: true }, role: { type: String, enum: ROLES, required: true }, invitedBy: ObjectId, acceptedAt: Date }, opts);
InviteSchema.index({ workspaceId: 1, email: 1 }, { unique: true });

// ---- Agents ----

export const AgentSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    draft: { type: Mixed, required: true }, // AgentDraft (packages/core/src/schemas.ts)
    status: { type: String, enum: ["draft", "live"], default: "draft" },
    numberId: { type: ObjectId, default: null },
    publishedVersionId: { type: ObjectId, default: null },
    publishedHash: { type: String, default: null }, // the draft's fingerprint when it was published (common/draft-hash.ts)
    publishedN: { type: Number, default: null }, // the published version's number (AgentVersion.n): copied onto each call it takes
    version: { type: Number, default: 1 },
    deletedAt: { type: Date, default: null },
  },
  opts,
);
AgentSchema.index({ workspaceId: 1, deletedAt: 1, updatedAt: -1 });
// Agents can share a number (owner 2027-01-02). It was one agent per number, enforced by the unique index numberId_1:
// AgentsService drops that one (the key here is different on purpose, so the two can't clash).
AgentSchema.index({ workspaceId: 1, numberId: 1 }, { partialFilterExpression: { numberId: { $type: "objectId" } } });

export const AgentVersionSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    agentId: { type: ObjectId, required: true },
    n: { type: Number, required: true },
    config: { type: Mixed, required: true },
    publishedBy: ObjectId,
    note: { type: String, default: "" }, // what the owner wrote when publishing (History, owner 2026-12-18)
    changes: { type: [String], default: undefined }, // core agentChanges from the version before; unset on versions from before 2026-12-18
  },
  opts,
);
AgentVersionSchema.index({ agentId: 1, n: 1 }, { unique: true });

// ---- Numbers ----

export const NumberSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true, index: true },
    e164: { type: String, required: true },
    display: { type: String, required: true },
    country: { type: String, required: true },
    kind: { type: String, enum: ["local", "mobile", "tollfree"], required: true },
    area: String,
    provider: { type: String, default: "fake" }, // "telnyx" in Phase 3
    providerId: String,
    status: { type: String, enum: ["active", "releasing"], default: "active" },
    /** The agent that answers calls to it; null = nobody; unset = never picked: the one agent on it (core `answererOf`). */
    answeredBy: { type: ObjectId, default: undefined },
    /** The Minti line: one real number every workspace has a copy of (owner 2026-11-28). Outbound only for now. */
    shared: { type: Boolean, default: false },
    /** A bought number (provider "telnyx"): what Telnyx charges us a month (USD), and when it was bought. */
    monthlyUsd: Number,
    boughtAt: Date,
    /** The Telnyx messaging profile it texts through, once it's been put on one (texts to callers, 2026-12-11). */
    messagingProfile: String,
  },
  opts,
);
// A number belongs to one workspace, except the shared Minti line, which every workspace has.
NumberSchema.index({ e164: 1 }, { unique: true, partialFilterExpression: { shared: false }, name: "e164_unique_unless_shared" });
NumberSchema.index({ workspaceId: 1, e164: 1 }, { unique: true });

/**
 * A number someone asked for where the carrier needs documents first (owner 2026-12-02: Australia,
 * the UK, New Zealand, most of Europe). The Minti team sets it up with them by hand for now.
 */
export const NumberRequestSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true, index: true },
    country: { type: String, required: true },
    kind: { type: String, required: true },
    area: String,
    note: String,
    email: String,
    documents: [String],
    status: { type: String, enum: ["open", "done", "cancelled"], default: "open" },
    agentId: ObjectId, // the agent it was asked for: the number goes onto it when given
    /** Closed by the team (`/team/number-requests`): the number given (done) or why not (cancelled). */
    numberId: ObjectId,
    e164: String,
    closedAt: Date,
    closedBy: String,
    closedReason: String,
  },
  opts,
);

/** Small platform-wide records the API keeps for itself, by key (e.g. Minti's LiveKit inbound trunk and rule ids). */
export const PlatformStateSchema = new Schema({ key: { type: String, required: true, unique: true }, value: { type: Schema.Types.Mixed, default: {} } }, opts);

// ---- Contacts ----

export const FieldDefSchema = new Schema(
  { workspaceId: { type: ObjectId, required: true }, key: { type: String, required: true }, label: { type: String, required: true }, type: { type: String, required: true }, choices: [String], source: String },
  opts,
);
FieldDefSchema.index({ workspaceId: 1, key: 1 }, { unique: true });

export const ContactSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    name: { type: String, default: "" },
    phone: { type: String, default: "" }, // as written
    phoneE164: { type: String, default: null }, // null when it can't be dialled
    email: String,
    timezone: { type: String, default: null }, // IANA name, read by core readTimezone; null = not known (2026-12-04)
    groups: { type: [String], default: [] },
    fields: { type: Mixed, default: {} }, // typed values: number, boolean, "YYYY-MM-DD", string
    sourceId: String,
    lastCallAt: { type: Date, default: null },
    lastOutcome: { type: String, default: null },
    version: { type: Number, default: 1 },
    deletedAt: { type: Date, default: null },
  },
  opts,
);
ContactSchema.index({ workspaceId: 1, deletedAt: 1, createdAt: -1, _id: -1 });
// One contact per number. A deleted contact gives its number up (phoneE164 set to null), like agents do.
ContactSchema.index({ workspaceId: 1, phoneE164: 1 }, { unique: true, partialFilterExpression: { phoneE164: { $type: "string" } } });
ContactSchema.index({ workspaceId: 1, groups: 1 });
// Any custom field, for filters and sorting at 100k+ contacts (compound wildcard, MongoDB 7).
ContactSchema.index({ workspaceId: 1, "fields.$**": 1 });

export const SourceSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true, index: true },
    kind: { type: String, enum: ["csv", "sync"], required: true },
    integrationId: String,
    name: String,
    object: String,
    list: String,
    fieldKeys: [String],
    rows: { type: Number, default: 0 },
    syncEvery: String,
    lastSyncAt: Date,
    status: { type: String, default: "synced" },
    skipped: { type: Number, default: 0 }, // a live sync: people left out (no number an agent can dial)
    lastError: String, // a live sync that failed: why, in words
  },
  opts,
);

export const ImportSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true, index: true },
    status: { type: String, enum: ["queued", "running", "done", "failed"], default: "queued" },
    fileName: String,
    csv: { type: String, required: true }, // up to ~15 MB; cleared when done
    columns: { type: Mixed, required: true },
    list: { type: String, default: "" },
    total: { type: Number, default: 0 },
    done: { type: Number, default: 0 },
    created: { type: Number, default: 0 },
    duplicates: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    // Rows left out or partly read (first 5,000), with the file line and the row as it was, for the report.
    problems: { type: Mixed, default: [] }, // [{ line, reason, column?, value?, cells }]
    problemCount: { type: Number, default: 0 },
    header: { type: [String], default: [] },
    sourceId: String,
    error: String,
    createdBy: ObjectId,
  },
  opts,
);

// ---- Uploads waiting to be read (deleted once read; a day at most) ----

export const UploadSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    docId: { type: ObjectId, required: true, index: true },
    name: String,
    data: { type: Buffer, required: true }, // ≤ 15 MB
    expiresAt: { type: Date, default: () => new Date(Date.now() + 86_400_000), expires: 0 },
  },
  opts,
);

// ---- Knowledge ----

export const KnowledgeSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    name: { type: String, required: true },
    kind: { type: String, enum: ["url", "sitemap", "site", "file", "text"], required: true },
    source: String,
    content: { type: String, default: "" },
    sizeBytes: { type: Number, default: 0 },
    pages: Number,
    status: { type: String, enum: ["ready", "reading", "waiting", "failed"], default: "reading" },
    error: String,
    availableToAll: { type: Boolean, default: false },
    autoRefresh: Boolean,
    version: { type: Number, default: 1 },
    deletedAt: { type: Date, default: null },
  },
  opts,
);
KnowledgeSchema.index({ workspaceId: 1, deletedAt: 1, updatedAt: -1 });

// Passages of each ready document, for search during calls (common/knowledge-index.ts).
// A text index for now; `embedding` is filled once the vector store is chosen (roadmap Phase 2).
export const KnowledgeChunkSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    docId: { type: ObjectId, required: true },
    index: { type: Number, required: true },
    docName: { type: String, default: "" },
    heading: { type: String, default: "" },
    text: { type: String, required: true },
    embedding: { type: [Number], default: undefined },
  },
  { ...opts, timestamps: false },
);
KnowledgeChunkSchema.index({ docId: 1, index: 1 });
KnowledgeChunkSchema.index({ workspaceId: 1, docName: "text", heading: "text", text: "text" }, { weights: { docName: 2, heading: 3, text: 1 }, default_language: "english", name: "chunk_text" });

// ---- Campaigns ----

export const CampaignSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    config: { type: Mixed, required: true }, // CampaignInput (packages/core/src/schemas.ts)
    status: { type: String, enum: ["draft", "running", "paused", "done"], default: "draft" },
    called: { type: Number, default: 0 },
    answered: { type: Number, default: 0 },
    // The campaign engine (Phase 4, campaigns/campaign-runner.ts):
    startedAt: { type: Date, default: null }, // first started: "call everyone once" fixes its people then
    enrolledAt: { type: Date, default: null }, // its people were enrolled
    scannedAt: { type: Date, default: null }, // "keep calling": the audience was last checked for new people
    fullScanAt: { type: Date, default: null }, // …and last checked in full (hourly), not only for recent changes
    round: { type: String, default: "" }, // "on a schedule": the last round enrolled
    changeCursor: { type: ObjectId, default: null }, // "when a field changes": the last change-log row read
    pausedReason: { type: String, default: null }, // why it paused itself, shown on its page
    ranWith: { type: Mixed, default: null }, // its config when last started or resumed: Resume says what changed since

    dialFailures: { type: Number, default: 0 }, // calls in a row that couldn't be placed: 5 pauses it (a broken line)
    lastDialAt: { type: Date, default: null }, // its last call placed: running campaigns take the shared line in turns
    triggerToken: { type: String, select: false }, // "From another app": the secret in its link (/hooks/campaigns/<token>)
    /** The agent whose call link this campaign is (the agent's Tools tab, "Call link"; owner 2026-12-11). */
    callLinkOf: { type: ObjectId, default: null },
    version: { type: Number, default: 1 },
    deletedAt: { type: Date, default: null },
  },
  opts,
);
CampaignSchema.index({ workspaceId: 1, deletedAt: 1, status: 1 });
CampaignSchema.index({ status: 1, deletedAt: 1 });
CampaignSchema.index({ triggerToken: 1 }, { unique: true, partialFilterExpression: { triggerToken: { $type: "string" } } });
CampaignSchema.index({ workspaceId: 1, callLinkOf: 1 }, { partialFilterExpression: { callLinkOf: { $type: "objectId" } } });

/** Where a workspace sends its finished calls (Settings → Webhooks; core WebhookEndpoint). */
export const WebhookSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true, index: true },
    url: { type: String, required: true },
    agentIds: { type: [String], default: [] }, // empty = every agent
    enabled: { type: Boolean, default: true },
    last: { at: Date, status: Number, ok: Boolean, error: String },
  },
  opts,
);

/** A watched contact field changed (common/contact-changes.ts). Kept 90 days. */
export const ContactChangeSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    contactId: { type: ObjectId, required: true },
    field: { type: String, required: true },
    from: { type: String, default: "" },
    to: { type: String, default: "" },
    source: { type: String, enum: ["edit", "import", "call", "sync", "link"], required: true },
  },
  opts,
);
ContactChangeSchema.index({ workspaceId: 1, field: 1, _id: 1 });
ContactChangeSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 });

/**
 * One person in one campaign (roadmap §2.2): where they are in it. `round` tells
 * entries apart when the same person is due again: "" (once), the due date
 * ("around a date"), the schedule period, or "after:<callId>:<followUpId>" for a
 * follow-up call. The unique index is what stops a person being enrolled twice;
 * the call's unique {enrollmentId, attempt} is what stops a try being dialled twice.
 */
/**
 * A campaign follow-up text waiting to go (campaigns/follow-up-texts.ts): booked when a call ends with the follow-up's
 * outcome (or the person was never reached), sent by the runner's tick once due and inside the campaign's hours.
 * One per call and follow-up (unique), so a call acted on twice books one text.
 */
export const ScheduledTextSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    campaignId: { type: ObjectId, required: true },
    callId: { type: ObjectId, required: true },
    followUpId: { type: String, required: true },
    contactId: { type: ObjectId, required: true },
    to: { type: String, required: true },
    // waiting (due at dueAt) → sending (claimed) → sent, or skipped (why in `result`); a claim that outlives
    // lockedUntil is a crash and is never sent again (it may have gone).
    state: { type: String, enum: ["waiting", "sending", "sent", "skipped"], default: "waiting" },
    dueAt: { type: Date, required: true },
    lockedUntil: { type: Date, default: null },
    result: { type: String, default: "" },
    provider: { type: String, default: null },
    ref: { type: String, default: null },
    sentAt: { type: Date, default: null },
  },
  opts,
);
ScheduledTextSchema.index({ callId: 1, followUpId: 1 }, { unique: true });
ScheduledTextSchema.index({ state: 1, dueAt: 1 });
ScheduledTextSchema.index({ campaignId: 1, state: 1 });

export const EnrollmentSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    campaignId: { type: ObjectId, required: true },
    contactId: { type: ObjectId, required: true },
    round: { type: String, default: "" },
    agentId: { type: ObjectId, default: null }, // a follow-up with another agent; null = the campaign's
    // waiting (due at nextAttemptAt) → dialling (claimed, the call being placed) → calling → waiting (a retry) or done; skipped = never called (why in `result`)
    state: { type: String, enum: ["waiting", "dialling", "calling", "done", "skipped"], default: "waiting" },
    attempt: { type: Number, default: 0 }, // tries made (the one being placed included)
    nextAttemptAt: { type: Date, required: true },
    lockedUntil: { type: Date, default: null }, // a claim that outlives this is a crashed one
    lastCallId: { type: ObjectId, default: null },
    result: { type: String, default: "" }, // done: the outcome, or no_answer / busy / failed; skipped: why
    source: { type: String, default: "campaign" }, // campaign (its audience), follow_up, link (another app sent them), call_back (they asked)
    purpose: { type: String, default: "" }, // why this call, as the sender said ("1-week check-in"): told to the agent
    referral: { type: String, default: "" }, // someone on another call gave this number (save_referral): told to the agent, said only if asked
    consent: { type: Mixed, default: null }, // what the sender said about consent: { given, source }
    // Why they're waiting (shown in campaign progress). An empty reason means due.
    waitReason: { type: String, default: "" },
    // "Call now" (owner 2026-12-01): ring at the next tick, skipping the campaign's hours and the weekly limit once.
    callNow: { type: Boolean, default: false },
    /** A call-back missed by more than an hour: held for the campaign's hours, and kept to them even when a restart or Resume re-checks waits (review 2026-12-02: it rang at night). */
    respectHours: { type: Boolean, default: false },
  },
  opts,
);
EnrollmentSchema.index({ campaignId: 1, contactId: 1, round: 1 }, { unique: true });
EnrollmentSchema.index({ campaignId: 1, state: 1, nextAttemptAt: 1 });
EnrollmentSchema.index({ state: 1, lockedUntil: 1 });
EnrollmentSchema.index({ campaignId: 1, contactId: 1, createdAt: -1 });

// ---- Calls ----

export const CallSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    contactId: { type: ObjectId, default: null }, // null: an unknown caller
    agentId: { type: ObjectId, required: true },
    agentVersionId: ObjectId,
    agentVersionN: Number, // that version's number, "Version N" in the call drawer (a test call runs the draft: none)
    campaignId: ObjectId,
    enrollmentId: ObjectId, // a campaign call: whose try it is…
    attempt: Number, // …and which one
    settled: { type: Boolean, default: false }, // a campaign call's end has been acted on (once)
    messageLeft: { type: Boolean, default: false }, // a voicemail answered and the agent left a message
    /** A browser test call: who started it. A booking with no number for them goes out on this email (calls never ask for one). */
    testerEmail: { type: String, select: false },
    direction: { type: String, enum: ["inbound", "outbound"], required: true },
    fromNumber: String,
    /** Calls to us: the caller's digits when they couldn't be read as a number (then there's no `fromNumber`). Only ever shown. */
    fromRaw: String,
    toNumber: String,
    /** The LiveKit room, when it isn't pf-<callId>: a call to a bought number is in the room LiveKit made for it (lisna-in-…). */
    maxMinutes: Number, // a free-plan test call stops at what's left of the free test minutes
    room: String,
    startedAt: { type: Date, required: true },
    durationSec: { type: Number, default: 0 },
    outcome: { type: String, default: "" },
    summary: { type: String, default: "" },
    saved: { type: Mixed, default: {} },
    transcript: { type: [Mixed], default: [] },
    recording: Mixed, // { url, egressId, durationSec, offsetSec }: the call's audio in the bucket (Egress)
    answeredAt: Date, // when the phone was picked up (the agent's clock): line times count from here
    callBackAt: Date, // they asked to be called back then; a campaign call books that call
    endReason: String,
    actions: [String],
    bookingRefs: { type: [String], select: false }, // bookings this call found for the caller or made: the only ones it may move or cancel
    mood: [Number],
    feedback: { type: Mixed, default: null },
    checkResults: Mixed,
    live: { type: Boolean, default: false },
    lead: String,
    engagement: String,
    transferTo: String,
    // Live transfer (owner 2026-12-11): who it was put through to (the agent's transfer id and name), the number rung, and when they picked up.
    transfer: { type: Mixed, default: null },
    // Texts and emails sent to the caller on this call (owner 2026-12-11): { id, channel, to, at, ref }. Each message once.
    messages: { type: [Mixed], default: undefined },
    referrals: { type: [Mixed], default: undefined }, // numbers save_referral kept on this call: {phone, name, role, contactId, at}
    // Voice runtime (Phase 2):
    test: { type: Boolean, default: false }, // the owner trying the agent from the editor
    config: Mixed, // a test call's agent draft, as it was when the call started
    path: [String], // the workflow steps the call walked
    missing: [String], // required answers it didn't get
    // What the call used and what it cost US (owner 2026-12-11; core call-cost): team-only, never sent to a workspace.
    usage: { type: Mixed, select: false }, // the agent's report: model tokens, voice characters, seconds listened
    frustration: { type: Mixed, select: false }, // the frustration watch: reads, peak, mean, turns, armed, vetoes, acted (team only)
    cost: { type: Mixed, select: false }, // { usd, perMinute, parts, estimated, asOf }
  },
  opts,
);
CallSchema.index({ workspaceId: 1, startedAt: -1 });
CallSchema.index({ "cost.asOf": 1, startedAt: -1 }, { sparse: true });
CallSchema.index({ workspaceId: 1, contactId: 1, startedAt: -1 });
CallSchema.index({ workspaceId: 1, toNumber: 1, startedAt: -1 }); // who rang this person last (a call back goes to that agent)
CallSchema.index({ workspaceId: 1, agentId: 1, startedAt: -1 });
CallSchema.index({ campaignId: 1, startedAt: -1 }, { sparse: true });
// One call per try: a campaign can't ring the same person twice for the same attempt, whatever crashes.
CallSchema.index({ enrollmentId: 1, attempt: 1 }, { unique: true, partialFilterExpression: { enrollmentId: { $type: "objectId" } } });
CallSchema.index({ live: 1, startedAt: 1 });

// ---- Integrations ----

export const IntegrationSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    providerId: { type: String, required: true },
    connected: { type: Boolean, default: true },
    account: String,
    secret: { type: String, select: false }, // the API key, sealed (common/secrets.ts); never sent anywhere
    accountId: String, // the provider's account the key is for (GHL: the sub-account / location id)
    hasKey: { type: Boolean, default: false }, // a key is stored: a keyed integration counts as connected only then
    eventType: { type: Mixed, default: null }, // a calendar: { id, name, minutes } calls book into
    booking: { type: Mixed, default: null }, // Google / Outlook: when calls may book (core BookingHours)
    lastError: String,
  },
  opts,
);
IntegrationSchema.index({ workspaceId: 1, providerId: 1 }, { unique: true });

/**
 * Every Telnyx number order Minti places (review 2026-12-02): the daily caps count orders, not numbers still held
 * (a buy-and-release loop no longer slips past them), and an order Telnyx didn't confirm in time is kept here
 * (`pending`) so the worker can check it and give the number to the workspace once it's really bought.
 */
export const NumberOrderSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    e164: { type: String, required: true },
    orderId: { type: String, default: null },
    status: { type: String, enum: ["placed", "pending", "done", "failed"], default: "placed" },
    offer: { type: Mixed, default: null }, // country, kind, area, monthlyUsd: to file the number if it comes through
  },
  opts,
);
NumberOrderSchema.index({ createdAt: -1 });
NumberOrderSchema.index({ workspaceId: 1, createdAt: -1 });
NumberOrderSchema.index({ status: 1 });

/**
 * An agent built from a client's document, or an existing agent checked with practice calls (owner 2026-12-03).
 * The job (DocumentBuilder) walks the stages and leaves the readiness report; the screen polls it.
 */
export const AgentBuildSchema = new Schema(
  {
    workspaceId: { type: ObjectId, required: true },
    createdBy: ObjectId,
    kind: { type: String, enum: ["document", "practice"], required: true },
    agentId: { type: ObjectId, default: null },
    fileName: { type: String, default: null },
    text: { type: String, select: false }, // the document's text (kept for the build only)
    spec: { type: Mixed, default: null }, // AgentSpec read from it
    lines: { type: Mixed, default: null }, // the opening and closings the owner picked before the build (call-lines.ts)
    setup: { type: Mixed, default: null }, // the step-by-step builder's answers (core agent-setup.ts BuildSetup)
    status: { type: String, default: "reading" },
    progress: { type: String, default: null },
    report: { type: Mixed, default: null },
    error: { type: String, default: null },
    mode: { type: String, default: null }, // "check": a practice run that only replays the calls that went wrong last time
    carried: { type: Mixed, default: null }, // a check run: the last report's calls that passed (not played again)
    scenarios: { type: Mixed, default: null }, // the practice callers of this run: a later run replays them
    previous: { type: Mixed, default: null }, // a replay: how each of those callers' calls went last time (id → passed)
    draftHash: { type: String, default: null }, // the agent's draft (without its facts) when the build finished: "changed since?"
    startDraft: { type: Mixed, default: null }, // a rehearsal: the agent's draft when it started (its one Undo puts it back)
    startedAt: { type: Date, default: null },
  },
  opts,
);
AgentBuildSchema.index({ workspaceId: 1, createdAt: -1 });
AgentBuildSchema.index({ agentId: 1, createdAt: -1 });

// ---- AI assistants (Claude, ChatGPT) connected to a workspace over MCP (modules/connect) ----

/** An app that registered itself to connect (OAuth dynamic registration). Never approved by anyone: gone after 30 days. */
export const OAuthClientSchema = new Schema({ clientId: { type: String, required: true, unique: true }, name: { type: String, default: "" }, redirectUris: { type: [String], default: [] }, expiresAt: { type: Date, default: null } }, opts);
OAuthClientSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** One person's assistant working in one workspace. Every request it makes is that person's, with their role there. */
export const ConnectionSchema = new Schema(
  { workspaceId: { type: ObjectId, required: true }, userId: { type: ObjectId, required: true }, clientId: { type: String, required: true }, app: { type: String, required: true }, can: { type: [String], default: [] }, lastUsedAt: { type: Date, default: null }, expiresAt: { type: Date, required: true } },
  opts,
);
ConnectionSchema.index({ workspaceId: 1, createdAt: -1 });
ConnectionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** A one-time code, an access token or a refresh token, kept as a hash. */
export const OAuthGrantSchema = new Schema(
  {
    hash: { type: String, required: true, unique: true },
    kind: { type: String, enum: ["code", "access", "refresh"], required: true },
    connectionId: { type: ObjectId, default: null, index: true }, // null on a code: the connection starts when it's exchanged
    clientId: { type: String, required: true },
    userId: { type: ObjectId, required: true },
    workspaceId: { type: ObjectId, required: true },
    app: String,
    can: { type: [String], default: undefined }, // on a code: what they ticked on the Allow page
    redirectUri: String,
    codeChallenge: String,
    expiresAt: { type: Date, required: true },
  },
  opts,
);
OAuthGrantSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
OAuthGrantSchema.index({ workspaceId: 1, userId: 1 });

/** What an assistant did, for the workspace to see (Settings → AI assistants). Kept 90 days. */
export const ConnectionUseSchema = new Schema({ workspaceId: { type: ObjectId, required: true }, connectionId: { type: ObjectId, required: true }, userId: { type: ObjectId, required: true }, app: String, tool: { type: String, required: true }, ok: { type: Boolean, required: true } }, opts);
ConnectionUseSchema.index({ workspaceId: 1, createdAt: -1 });
ConnectionUseSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 });

export const MODELS = {
  User: UserSchema,
  Session: SessionSchema,
  LoginCode: LoginCodeSchema,
  Workspace: WorkspaceSchema,
  Membership: MembershipSchema,
  Invite: InviteSchema,
  Agent: AgentSchema,
  AgentVersion: AgentVersionSchema,
  PhoneNumber: NumberSchema,
  PlatformState: PlatformStateSchema,
  NumberRequest: NumberRequestSchema,
  NumberOrder: NumberOrderSchema,
  AgentBuild: AgentBuildSchema,
  FieldDef: FieldDefSchema,
  Contact: ContactSchema,
  Source: SourceSchema,
  Import: ImportSchema,
  Knowledge: KnowledgeSchema,
  Upload: UploadSchema,
  KnowledgeChunk: KnowledgeChunkSchema,
  Campaign: CampaignSchema,
  Webhook: WebhookSchema,
  Enrollment: EnrollmentSchema,
  ScheduledText: ScheduledTextSchema,
  OptOut: OptOutSchema,
  OptOutLink: OptOutLinkSchema,
  ContactChange: ContactChangeSchema,
  Call: CallSchema,
  Integration: IntegrationSchema,
  OAuthClient: OAuthClientSchema,
  OAuthGrant: OAuthGrantSchema,
  Connection: ConnectionSchema,
  ConnectionUse: ConnectionUseSchema,
} as const;

export type ModelName = keyof typeof MODELS;
export type Doc<S extends Schema> = InferSchemaType<S> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
