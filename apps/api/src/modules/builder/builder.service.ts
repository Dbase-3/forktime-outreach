// "Change with AI": the owner says what to change in plain words; Claude makes
// it through small, checked edits (@outreach/core/agent-edits) on a copy of the
// agent. Nothing is saved here: the screen shows the changes and saves the new
// draft itself (with Undo), the same way as any other edit.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { BUILDER_SYSTEM, builderContext, type BuilderWorkspace } from "@outreach/core/agent-builder";
import { EditError, missingIntegrations, type Edit } from "@outreach/core/agent-edits";
import { AgentDraftSchema, BRIEF_MAX, type AgentDraft } from "@outreach/core/schemas";

import { Types } from "mongoose";
import { z } from "zod";
import { ApiError, notFound, tooMany, unprocessable } from "../../common/errors";
import { USABLE, WorkspaceData } from "../../common/workspace-data";
import { ENV, type Env } from "../../config/env";
import { signInReady } from "../integrations/oauth";
import { textsLanguage } from "@outreach/core/languages";
import { EDITS, type Editable } from "./edits";
import { Translator } from "./translator";
import type { M } from "../../db/models";

const PER_HOUR = 60; // changes per workspace per hour

export const BuilderBody = z.object({
  message: z.string().trim().min(2).max(BRIEF_MAX),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(BRIEF_MAX) })).max(12).default([]),
});

type Turn = { message: string; history: { role: "user" | "assistant"; text: string }[] };

@Injectable()
export class BuilderService {
  private readonly log = new Logger("Builder");
  private readonly used = new Map<string, number[]>();

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("Agent") private readonly agents: M<"Agent">,
    @InjectModel("Integration") private readonly integrations: M<"Integration">,
    @InjectModel("Knowledge") private readonly knowledge: M<"Knowledge">,
    private readonly data: WorkspaceData,
    private readonly translator: Translator,
  ) {}

  /** Put the agent's saved lines into `language` (the editor's "Translate"). Returns the new draft, not saved. */
  async translate(ws: Types.ObjectId, agentId: Types.ObjectId, language: string) {
    this.limit(String(ws));
    const row = await this.agents.findOne({ _id: agentId, workspaceId: ws, deletedAt: null }).lean();
    if (!row) throw notFound("That agent");
    return { draft: await this.translator.translate(row.draft as AgentDraft, language) };
  }

  /** Seam for tests: the model client. */
  client(): Anthropic {
    const apiKey = this.env.ANTHROPIC_API_KEY || this.env.ANTHROPIC_API_KEY_EVAL;
    if (!apiKey) throw new ApiError(503, "ai_off", "Changing agents with AI isn't set up on this server yet.");
    return new Anthropic({ apiKey });
  }

  async change(ws: Types.ObjectId, agentId: Types.ObjectId, turn: Turn) {
    this.limit(String(ws));
    const row = await this.agents.findOne({ _id: agentId, workspaceId: ws, deletedAt: null }).lean();
    if (!row) throw notFound("That agent");
    const draft = row.draft as AgentDraft;
    const workspace = await this.workspace(ws);
    let agent: Editable = { ...draft, afterCall: draft.afterCall ?? [] };
    const changes: string[] = [];

    /** Runs one edit; the model hears what happened, or why it couldn't. */
    const apply = (fn: (a: Editable) => Edit<Editable>): string => {
      try {
        const e = fn(agent);
        agent = e.agent;
        changes.push(e.said);
        const missing = missingIntegrations(agent, workspace.connected).map((m) => m.name);
        return `Done: ${e.said}.${missing.length ? ` Not connected yet (the screen offers Connect): ${[...new Set(missing)].join(", ")}.` : ""}`;
      } catch (err) {
        if (err instanceof EditError) return `Not done: ${err.message}`;
        throw err;
      }
    };

    const tools = EDITS.map((e) => betaZodTool({ name: e.name, description: e.description, inputSchema: e.input, run: async (input) => apply((a) => e.run(input as never, a, workspace)) }));

    const messages: Anthropic.Beta.BetaMessageParam[] = [
      ...turn.history.map((h) => ({ role: h.role, content: h.text })),
      { role: "user", content: `${builderContext(agent, workspace)}\n\n# What to change\n${turn.message}` },
    ];
    // History must start with the owner and alternate; drop what doesn't fit.
    while (messages.length && messages[0].role !== "user") messages.shift();

    let reply = "";
    try {
      const final = await this.client().beta.messages.toolRunner({
        model: this.env.BUILDER_MODEL,
        max_tokens: 8000,
        thinking: { type: "adaptive" },
        output_config: { effort: "medium" },
        system: [{ type: "text", text: BUILDER_SYSTEM, cache_control: { type: "ephemeral" } }],
        tools,
        messages,
        max_iterations: 16,
      });
      reply = final.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ").trim();
      if (final.stop_reason === "refusal") reply = "I can't make that change.";
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof Anthropic.RateLimitError) throw tooMany("The AI is busy just now. Try again in a minute.");
      if (err instanceof Anthropic.APIError) {
        this.log.warn(`model error ${err.status}: ${err.message}`);
        throw new ApiError(502, "ai_failed", "The AI had a problem. Try again.");
      }
      throw err;
    }

    const parsed = AgentDraftSchema.safeParse({ ...draft, ...agent });
    if (!parsed.success) {
      this.log.warn(`builder left an invalid draft: ${parsed.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`);
      throw unprocessable("That change didn't fit the agent. Try saying it another way.");
    }
    // The language changed: its spoken lines follow it, so the agent can go live (fixed-language agents).
    let result = parsed.data;
    const language = result.agent.language;
    if (language !== draft.agent.language && textsLanguage(result) !== language) {
      try {
        result = await this.translator.translate(result, language);
        changes.push(`translated what it says into ${language}`);
      } catch (err) {
        this.log.warn(`couldn't translate after a language change: ${err instanceof Error ? err.message : err}`);
        changes.push(`couldn't translate what it says into ${language} yet: use Translate in Config`);
      }
    }
    return { draft: result, changes, reply: reply || (changes.length ? "Done." : "Nothing changed."), needs: missingIntegrations(result, workspace.connected) };
  }

  /** The workspace as an AI that edits agents sees it. */
  async workspace(ws: Types.ObjectId): Promise<BuilderWorkspace> {
    const [settings, defs, connected, docs] = await Promise.all([
      this.data.settings(ws),
      this.data.defs(ws),
      this.integrations.find({ workspaceId: ws, ...USABLE }, { providerId: 1 }).lean(),
      this.knowledge.find({ workspaceId: ws, deletedAt: null }, { name: 1, availableToAll: 1 }).lean(),
    ]);
    return {
      business: settings.businessName,
      contactFields: defs.map((d) => ({ key: d.key, label: d.label, type: d.type })),
      connected: connected.map((c) => c.providerId),
      signIn: signInReady(this.env),
      knowledge: docs.map((d) => ({ id: String(d._id), name: d.name, availableToAll: Boolean(d.availableToAll) })),
    };
  }

  private limit(ws: string) {
    const now = Date.now();
    const recent = (this.used.get(ws) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= PER_HOUR) throw tooMany("That's a lot of AI changes for one hour. Try again a bit later.");
    recent.push(now);
    this.used.set(ws, recent);
  }
}

