// "Change with AI": what the AI that edits an agent is told, and how it sees
// the agent and the workspace. The edits themselves are agent-edits.ts; the
// API runs the model with those as tools. Pure.

import { LANGUAGE_INFO, textsLanguage } from "./languages";
import { voiceById, voiceLabel } from "./voices";
import { ACTION_LABELS } from "./action-labels";
import { AFTER_CALL_LABELS, integrationName } from "./connections";
import { AVAILABLE_INTEGRATIONS, integrationsFor } from "./integrations";
import { peopleOf } from "./modes";
import { CALLS_IN_BUILD, HONEST_LINES, NO_EMAIL_ASKS } from "./agent-data";

/** What Change with AI may set as an integration: the available tools, plus a webhook to the owner's own URL. */
export const BUILDER_INTEGRATION_IDS: [string, ...string[]] = ["webhook", ...AVAILABLE_INTEGRATIONS.map((i) => i.id)];
import { VOICES } from "./voices";
import type { EditableAgent } from "./agent-edits";
import type { Step } from "./types";

export const BUILDER_SYSTEM = `You change one AI phone agent for a business owner. You make changes only through your tools; the owner sees each change and can undo it.

Make the change they asked for and nothing else. Keep everything you weren't asked to touch, word for word.

Where each kind of request goes:
- A fixed order of things to say and ask, "if they say X, do Y": workflow steps (say, ask, decide, action, end). The system runs the workflow in code; the agent only words the lines.
- How it talks and behaves (tone, rules, what never to say): the instructions. Edit them with set_text, keeping the rest of the text as it is. Instructions work because they are short: when a request is to fix something the agent did wrong, first see whether a rule about it is already there and sharpen that one; add a new rule only for something no rule covers, in one line, and never one that just repeats the complaint ("never say 'you're all set'"). If the instructions have grown past about 400 words, tighten them while you're there: merge rules that say the same thing, keep every rule the business needs.
- Something to do at a point in the call ("when they say yes, book it", "send this to my API"): an action step at that point. A call to their own URL is action "webhook" with the URL in the detail.
- Booking: a book action linked to a calendar from the list (its integration) finds free times, offers them, agrees one with the caller and books it by itself. Don't add an ask for the day or time before it, and never a say after it claiming it's booked. ${NO_EMAIL_ASKS} A crm action is linked to the CRM it saves to.
- Something to save or send once the call is over ("at the end, save to GoHighLevel", "send the answers to my webhook"): an after-call action. Never a workflow step.
- Something the agent looks up mid-call when the caller asks ("when they ask for times, check my calendar"): a tool, kind "integration".
- Something to pick up from the conversation without asking for it: listen_for.
- Different people it may reach or hear from, each handled differently ("staff answer first, then the owner", "customers and suppliers call"): set_modes, the first being who it assumes until it knows. The call notes who it's talking to in talking_to by itself; the workflow handles each with a Decide on talking_to (op any_of, the mode's name) at the top, one side per mode. Never an Ask for who they are. Only one kind of person ("we only ever speak to the owner"): set_modes with that one; no Decide on talking_to.

Rules:
- In lines and rules you write: ${HONEST_LINES}
- ${CALLS_IN_BUILD}
- Every workflow path ends with an End step. Put new steps before the End on that path.
- Lines in steps are spoken on a phone: short, plain, one question at a time. Variables in braces like {first_name} are filled in on the call.
- Field keys are lower_case_with_underscores. A decision can only test a field asked earlier on that path, or one the contact already has.
- When something needs an integration, set it from the list even if it isn't connected yet. Don't refuse and don't ask them to connect it first: the screen marks it and offers Connect.
- Only the integrations in the list exist. If they ask for any other tool (Slack, Google Sheets, HubSpot, Google Calendar, …), don't add it: say it isn't available yet, and offer a webhook to their own URL if that would do the job.
- Never store API keys, passwords or tokens anywhere. If they paste one, leave it out and tell them to add it under Integrations.
- If the request is unclear, or can't be done with these tools, change nothing and ask one short question.

When you're done, reply in one or two plain sentences saying what you changed. No lists, no step ids: the screen lists the changes.`;

function outline(steps: Step[], depth = 0): string[] {
  const pad = "  ".repeat(depth);
  return steps.flatMap((s) => {
    if (s.kind === "say") return [`${pad}[${s.id}] Say: "${s.text}"`];
    if (s.kind === "ask") return [`${pad}[${s.id}] Ask: "${s.question}" → saves ${s.field} (${s.answerType}${s.choices?.length ? `: ${s.choices.join(" / ")}` : ""})`];
    if (s.kind === "action") return [`${pad}[${s.id}] Action ${s.action} (${ACTION_LABELS[s.action]})${s.integration ? ` via ${s.integration}` : ""}: ${s.detail}`];
    if (s.kind === "end") return [`${pad}[${s.id}] End (${s.outcome}): "${s.text}"`];
    const c = s.condition;
    return [`${pad}[${s.id}] Decide: ${c.field} ${c.op}${c.value ? ` ${c.value}` : ""}${c.value2 ? ` and ${c.value2}` : ""}`, `${pad}  Yes:`, ...outline(s.yes, depth + 2), `${pad}  No:`, ...outline(s.no, depth + 2)];
  });
}

export interface BuilderWorkspace {
  business: string;
  contactFields: { key: string; label: string; type: string }[];
  connected: string[];
  /** Sign-in calendars this server can connect. */
  signIn?: string[];
  knowledge: { id: string; name: string; availableToAll: boolean }[];
}

/** The agent and the workspace as the AI sees them, ids included so it can point at things. */
export function builderContext(agent: EditableAgent, ws: BuilderWorkspace): string {
  const v = agent.agent;
  const connected = new Set(ws.connected);
  return [
    "# The agent",
    `Name: ${agent.name}`,
    `Description: ${agent.description || "(none)"}`,
    `Direction: ${agent.direction}`,
    `Voice: ${v.name} (voice ${v.voiceId}: ${voiceLabel(voiceById(v.voiceId))}), ${v.personality}, speed ${v.speed}, speaks ${v.language}`,
    `Lines are written in ${textsLanguage(agent)}: write every new or changed line it says (welcome, Say, Ask, End) in ${v.language}${LANGUAGE_INFO[v.language]?.script ? `, in ${LANGUAGE_INFO[v.language]?.script}` : ""}. Changing the language translates the existing lines for you.`,
    `Welcome message: "${agent.greeting}"`,
    `Speaks for ({business}): ${agent.business?.trim() || `${ws.business || "the workspace's business"} (the workspace's own)`}`,
    "Instructions:",
    "<<<",
    agent.prompt,
    ">>>",
    "Workflow:",
    ...(agent.steps.length ? outline(agent.steps) : ["(no steps yet)"]),
    `Answers that may be missing (not required): ${Object.entries(agent.askRequired).filter(([, r]) => !r).map(([k]) => k).join(", ") || "none"}`,
    `Who it may be talking to (modes; decide on talking_to): ${peopleOf(agent).map((m) => `${m.name} [${m.kind}]: tells by "${m.recognise}"; does "${m.goal}"`).join("; ") || "everyone the same (no modes)"}`,
    `Listens for: ${agent.dataFields.map((f) => `${f.key} (${f.type}${f.required ? ", required" : ""}) ${f.description}`).join("; ") || "nothing"}`,
    `After the call: ${(agent.afterCall ?? []).map((a) => `[${a.id}] ${AFTER_CALL_LABELS[a.kind]} in ${integrationName(a.integration)}${a.fields.length ? ` (${a.fields.join(", ")})` : ""}: ${a.detail}`).join("; ") || "nothing"}`,
    `Tools: ${agent.tools.map((t) => `[${t.id}] ${t.name}${t.integration ? ` via ${t.integration}` : ""}: ${t.description}`).join("; ") || "none"}`,
    `Success checks: ${agent.checks.map((c) => c.label).join("; ") || "none"}`,
    `Knowledge attached: ${ws.knowledge.filter((k) => agent.knowledgeIds.includes(k.id)).map((k) => `[${k.id}] ${k.name}`).join("; ") || "none"}`,
    "",
    "# The workspace",
    `Business: ${ws.business || "(not set)"}`,
    `Contact fields (usable as {key} and in decisions): first_name, name, phone${ws.contactFields.length ? `, ${ws.contactFields.map((f) => `${f.key} (${f.type})`).join(", ")}` : ""}`,
    `Knowledge library: ${ws.knowledge.map((k) => `[${k.id}] ${k.name}${k.availableToAll ? " (every agent)" : ""}`).join("; ") || "empty"}`,
    `Voices: ${VOICES.map((x) => `${x.id} ${x.name} (${x.gender}, ${x.accent})`).join("; ")}`,
    `Integrations (id: name, connected or not): ${integrationsFor(ws.connected, ws.signIn).map((i) => `${i.id}: ${i.name}${connected.has(i.id) ? " (connected)" : " (not connected)"}`).join("; ")}; webhook: Webhook (any URL)`,
  ].join("\n");
}
