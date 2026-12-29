// Settings from the environment, checked once at start-up. A bad or missing
// value stops the process with a clear message instead of failing later.

import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().default(4300),
  MONGODB_URI: z.string().min(1),
  REDIS_URL: z.string().default("redis://localhost:6379/3"),
  REDIS_PREFIX: z.string().default("platform"),
  APP_URL: z.string().url().default("http://localhost:3200"),
  RESEND_API_KEY: z.string().optional(),
  /** Base URL for email images (the logo); defaults to APP_URL. Local: the live app's address. */
  EMAIL_ASSETS_URL: z.string().optional(),
  EMAIL_FROM: z.string().default("Minti <hello@minti.ai>"), // must be a domain verified in Resend
  DEV_LOGIN_CODE: z.string().regex(/^\d{6}$/).optional().or(z.literal("")),
  WORKER_IN_PROCESS: z.string().optional(),
  ANTHROPIC_API_KEY_EVAL: z.string().optional(),
  /** Production key; local and test runs use ANTHROPIC_API_KEY_EVAL. */
  ANTHROPIC_API_KEY: z.string().optional(),
  /** The model behind "Change with AI". */
  /** Reading a client's document and building the agent from it (owner 2026-12-03: the first attempt has to be the best). */
  DOCUMENT_MODEL: z.string().default("claude-opus-5-5"),
  /** The agent's side of practice calls: the model real calls run on (apps/platform-agent config). */
  PRACTICE_AGENT_MODEL: z.string().default("claude-haiku-4-5"),
  /** How much it thinks (off | low | on), as calls do (core call-model: low since 2026-12-16). */
  PRACTICE_AGENT_THINKING: z.enum(["off", "low", "on"]).default("low"),
  /** Practice callers and the first judge (cost, 2026-12-04: a tenth of Haiku 4.5's price); BUILDER_MODEL re-checks the calls it fails. */
  PRACTICE_CALLER_MODEL: z.string().default("claude-haiku-5-5"),
  PRACTICE_JUDGE_MODEL: z.string().default("claude-haiku-5-5"),
  /** Document builds and practice runs a workspace may start in any 24 hours (each is about $2 of AI). */
  BUILDS_PER_DAY: z.coerce.number().int().min(1).default(10),
  BUILDER_MODEL: z.string().default("claude-sonnet-5-5"), // matched Opus on real edits at half the price (2026-11-27); Haiku missed workflow logic
  // Voice calls (LiveKit). Unset: test calls say voice isn't set up here.
  /** Voice keys for hearing a line before an agent exists (the build's line suggestions). Without them, no playback. */
  FISH_API_KEY: z.string().optional(),
  ELEVENLABS_API_KEY: z.string().optional(),
  LIVEKIT_URL: z.string().optional(),
  LIVEKIT_API_KEY: z.string().optional(),
  LIVEKIT_API_SECRET: z.string().optional(),
  /** The worker the API sends into a call's room (apps/platform-agent registers under it). */
  PLATFORM_AGENT_NAME: z.string().default("platform-agent-local"),
  /** Shared with apps/platform-agent: it signs every request to /runtime with it. */
  AGENT_RUNTIME_KEY: z.string().min(32).optional(),
  /** Encrypts integration keys at rest (32 bytes, hex or base64: `openssl rand -hex 32`). Unset: keyed integrations can't connect. */
  INTEGRATIONS_KEY: z.string().optional(),
  /** Cal.com's API (a test points it at a fake). */
  CALCOM_API_URL: z.string().url().default("https://api.cal.com/v2"),
  GHL_API_URL: z.string().url().default("https://services.leadconnectorhq.com"),
  /** Twenty Cloud; a self-hosted server is the address the owner gives (fetched through the SSRF guard). */
  TWENTY_API_URL: z.string().url().default("https://api.twenty.com"),
  /**
   * Connecting Google Calendar and Outlook by signing in (owner 2026-12-11, AppSumo build step 5): the OAuth app each
   * provider gave us. Unset: that calendar isn't offered. Its redirect address is OAUTH_REDIRECT_URL, else
   * APP_URL + /api/v1/integrations/oauth/callback (register exactly that with Google and Microsoft).
   */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_CLIENT_ID: z.string().optional(),
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  OAUTH_REDIRECT_URL: z.string().url().optional(),
  /**
   * Texts to callers (owner 2026-12-11) go from the agent's own bought number through this Telnyx messaging
   * profile (Minti's own, never Forktime's). Unset: agents can't text. US numbers also need 10DLC registration.
   */
  MINTI_MESSAGING_PROFILE_ID: z.string().optional(),
  /**
   * Texts to Australian mobiles (owner 2026-12-12) go through Mobile Message (mobilemessage.com.au, one-way): the
   * account Forktime uses, with MINTI'S OWN sender (an ACMA-registered Sender ID or one of the account's numbers),
   * never Forktime's "Fork Mate". Unset sender: Australian texts go through Telnyx like any other.
   */
  MOBILE_MESSAGE_API_USERNAME: z.string().optional(),
  MOBILE_MESSAGE_API_PASSWORD: z.string().optional(),
  MINTI_SMS_SENDER_AU: z.string().max(20).optional(),
  /** Countries (ISO codes, comma-separated) Minti doesn't text yet. US: needs 10DLC on the profile (owner 2026-12-12: hold it). */
  SMS_HOLD_COUNTRIES: z.string().default("US"),
  /** Texts and emails to callers per workspace per day, each. */
  CALLER_TEXTS_PER_DAY: z.coerce.number().int().min(1).max(10_000).default(200),
  CALLER_EMAILS_PER_DAY: z.coerce.number().int().min(1).max(10_000).default(300),
  /**
   * The one real phone number (owner 2026-11-28): shared by every workspace, outbound only, a demo line.
   * Unset: no phone calls. E.164.
   */
  MINTI_LINE: z.string().regex(/^\+[1-9]\d{7,14}$/).optional(),
  /**
   * The workspace whose live agent answers calls TO the Minti line (owner 2026-12-25: Cube Automation's trial).
   * Unset: nobody answers it. The number must also be on TELNYX_CONNECTION_ID at Telnyx.
   */
  MINTI_LINE_ANSWERED_BY: z.string().regex(/^[a-f0-9]{24}$/).optional(),
  /** The LiveKit outbound SIP trunk that carries MINTI_LINE (it must list the number). */
  MINTI_OUTBOUND_TRUNK: z.string().optional(),
  /** Phone calls ringing or talking at once across the whole platform. */
  PHONE_CALLS_MAX: z.coerce.number().int().min(1).max(50).default(3),
  /**
   * Buying real numbers (owner 2026-12-02: one comes with the subscription, extra ones 10 a month, any country
   * Telnyx sells in). On Forktime's Telnyx account; a bought number is put on TELNYX_CONNECTION_ID (the
   * connection that sends calls to LiveKit) and on Minti's own LiveKit inbound trunk (made on the first buy).
   * NUMBER_BUY=on to spend money; otherwise production refuses and elsewhere sample numbers are handed out.
   */
  TELNYX_API_KEY: z.string().optional(),
  /** Who hears about requests for numbers that need documents (comma-separated emails). Unset: only logged. */
  MINTI_TEAM_EMAILS: z.string().optional(),
  TELNYX_CONNECTION_ID: z.string().optional(),
  NUMBER_BUY: z.enum(["on", "off"]).default("off"),
  /** The most a number may cost us a month (USD), so an expensive country can't slip through. */
  NUMBER_MAX_MONTHLY_USD: z.coerce.number().min(0.5).max(100).default(8),
  /** Numbers bought across Minti in 24 hours, at most. */
  NUMBER_BUY_DAILY_CAP: z.coerce.number().int().min(1).max(500).default(20),
  /** "on" lets a server on Stripe's test mode buy real numbers anyway (normally refused: a test card would pay). */
  NUMBER_BUY_TEST_MODE: z.string().optional(),
  /**
   * Call recordings (owner 2026-12-01: every welcome says the call is recorded): LiveKit Egress writes
   * each call's audio to this S3-compatible bucket (the outreach agent's), under minti/. Unset = not recorded.
   */
  EGRESS_S3_BUCKET: z.string().optional(),
  EGRESS_S3_ACCESS_KEY: z.string().optional(),
  EGRESS_S3_SECRET: z.string().optional(),
  EGRESS_S3_ENDPOINT: z.string().optional(),
  EGRESS_S3_REGION: z.string().default("auto"),
  /** The bucket's public address: a recording plays from here. */
  EGRESS_S3_PUBLIC_URL: z.string().optional(),
  /**
   * Subscriptions (owner 2026-12-02: one plan, 200 a month in USD/AUD/CAD, 250 minutes, one number included).
   * Unset STRIPE_SECRET_KEY = this server doesn't charge and nothing is limited (local development).
   * Prices are found by lookup key (scripts/stripe-setup.mjs makes them).
   */
  STRIPE_SECRET_KEY: z.string().optional(),
  /** Signs Stripe's webhook calls to /billing/stripe/webhook. */
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  /** Workspaces created before this (ISO date) don't pay: the ones made before billing started (owner's and the CEO's). */
  BILLING_EXEMPT_BEFORE: z.string().datetime({ offset: true }).optional().or(z.literal("")),
  /**
   * The campaign engine (Phase 4). auto = it runs in the process that runs jobs (the worker, or the
   * API with WORKER_IN_PROCESS); on / off force it. Tests call its tick themselves.
   */
  CAMPAIGNS: z.enum(["auto", "on", "off"]).default("auto"),
  /**
   * on = this is a local API on the LIVE database (owner 2026-12-11). It then leaves live phone set-up
   * alone (no inbound trunk sync at start) and hands out no sample numbers, like production.
   * Run it with CAMPAIGNS=off and no STRIPE_SECRET_KEY, so it never dials or charges anyone.
   */
  LIVE_DATA: z.enum(["on", "off"]).default("off"),
  CAMPAIGN_TICK_MS: z.coerce.number().int().min(1000).max(600_000).default(5000),
  /**
   * Where other apps reach this API for campaign links. Unset: APP_URL + /api/v1 (through the web app's proxy).
   * Also the address AI assistants connect to, <API_PUBLIC_URL>/mcp (unset: https://api.minti.ai in production, this machine elsewhere).
   */
  API_PUBLIC_URL: z.string().url().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Bad environment: ${problems}`);
  }
  const env = parsed.data;
  // A shared sign-in code is for local development only.
  if (env.NODE_ENV === "production" && env.DEV_LOGIN_CODE) throw new Error("DEV_LOGIN_CODE must not be set in production.");
  return env;
}

export const ENV = Symbol("ENV");
