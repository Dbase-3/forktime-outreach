// Writes an agent (prompt + workflow) or just its workflow from a plain
// description. Iteration 1 runs locally on the eval key; the backend will own
// the real key and per-workspace limits.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { NextResponse } from "next/server";
import { payingMember } from "@/lib/server/payer";
import { fromOtherSite, makeLimiter } from "@/lib/server/rate-limit";
import { AgentDraft, DRAFT_SYSTEM, WorkflowDraft, applyDraft, draftUserMessage, toSteps, type DraftRequest } from "@outreach/core/agent-draft";
import { BRIEF_MAX } from "@outreach/core/schemas";
import { ChosenLines, withChosenLines } from "@outreach/core/call-lines";

export const runtime = "nodejs";
export const maxDuration = 120;

// Sonnet 5.5: as good as Opus on agent writing and editing at half the price (owner asked for less cost, 2026-11-27).
const MODEL = process.env.AGENT_WRITER_MODEL || "claude-sonnet-5-5";

// Only a signed-in member of a workspace that pays (or doesn't have to) may write (lib/server/payer.ts,
// review 2026-12-02: it was open to anyone). Writes are also capped per workspace, per caller and in total
// (lib/server/rate-limit.ts); inputs are size-capped so a request can't be stuffed to raise the bill.
const limited = makeLimiter({ perCaller: 20, total: 300, windowMs: 60 * 60 * 1000 });
const MAX_TEXT = 8000;

function bad(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: Request) {
  const apiKey = process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY_EVAL; // production key first; local runs have only the eval key
  if (!apiKey) return bad(503, "Writing agents with AI isn't set up on this server yet.");
  if (fromOtherSite(request)) return bad(403, "Not allowed.");
  const payer = await payingMember(request);
  if (!payer.ok) return bad(payer.status, payer.error);
  if (limited(`ws:${payer.workspace}`)) return bad(429, "That's a lot of AI writing for one hour. Try again a bit later.");

  let body: DraftRequest;
  try {
    body = (await request.json()) as DraftRequest;
  } catch {
    return bad(400, "That request wasn't readable.");
  }
  const brief = String(body.brief ?? "").trim().slice(0, BRIEF_MAX);
  const mode = body.mode === "workflow" ? "workflow" : "agent";
  if (mode === "agent" && brief.length < 8) return bad(400, "Describe the agent in a sentence or two.");
  if (mode === "workflow" && !body.agent) return bad(400, "Nothing to rebuild.");

  const req: DraftRequest = {
    mode,
    brief,
    business: String(body.business ?? "").slice(0, 120),
    fields: Array.isArray(body.fields)
      ? body.fields.slice(0, 60).map((f) => ({ key: String(f?.key ?? "").slice(0, 60), label: String(f?.label ?? "").slice(0, 80), type: String(f?.type ?? "text").slice(0, 12) }))
      : [],
    signIn: Array.isArray(body.signIn) ? body.signIn.slice(0, 10).map((x) => String(x).slice(0, 40)) : [],
    connected: Array.isArray(body.connected) ? body.connected.slice(0, 40).map((x) => String(x).slice(0, 40)) : [],
    language: typeof body.language === "string" ? body.language.slice(0, 40) : undefined,
    agent: body.agent
      ? {
          name: String(body.agent.name ?? "").slice(0, 80),
          prompt: String(body.agent.prompt ?? "").slice(0, MAX_TEXT),
          greeting: String(body.agent.greeting ?? "").slice(0, 1000),
          direction: body.agent.direction === "inbound" || body.agent.direction === "both" ? body.agent.direction : "outbound",
        }
      : undefined,
    // The opening and closings the owner picked before the build (owner 2026-12-05): used word for word.
    lines: mode === "agent" && body.lines ? (ChosenLines.safeParse(body.lines).data ?? null) : null,
  };
  const client = new Anthropic({ apiKey });
  const common = {
    model: MODEL,
    max_tokens: 12000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default" as const,
    output_config: { effort: "medium" as const },
    system: [{ type: "text" as const, text: DRAFT_SYSTEM, cache_control: { type: "ephemeral" as const } }],
    messages: [{ role: "user" as const, content: draftUserMessage(req) }],
  };

  try {
    if (mode === "workflow") {
      const res = await client.beta.messages.parse({ ...common, output_config: { ...common.output_config, format: betaZodOutputFormat(WorkflowDraft) } });
      if (res.stop_reason === "refusal" || !res.parsed_output) return bad(422, "Couldn't write a workflow for that. Try describing it differently.");
      return NextResponse.json({ steps: toSteps(res.parsed_output.steps) });
    }
    const res = await client.beta.messages.parse({ ...common, output_config: { ...common.output_config, format: betaZodOutputFormat(AgentDraft) } });
    if (res.stop_reason === "refusal" || !res.parsed_output) return bad(422, "Couldn't write an agent for that. Try describing it differently.");
    const draft = applyDraft(res.parsed_output);
    return NextResponse.json({ draft: req.lines ? withChosenLines(draft, req.lines) : draft });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return bad(429, "Too many requests just now. Try again in a minute.");
    if (error instanceof Anthropic.AuthenticationError) return bad(503, "Writing agents with AI isn't set up on this server yet.");
    if (error instanceof Anthropic.APIError) {
      console.error("[agents/generate]", error.status, error.message);
      return bad(502, "The AI writer had a problem. Try again.");
    }
    console.error("[agents/generate]", error);
    return bad(500, "Something went wrong. Try again.");
  }
}
