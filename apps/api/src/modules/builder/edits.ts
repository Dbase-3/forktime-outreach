// Every change an AI can make to an agent, as small checked edits (@outreach/core/agent-edits): what each is called,
// when to use it and what it does. Change with AI gives EDITS to its model; the person's own assistant (Claude over MCP)
// sends ASSISTANT_EDITS in one go to POST /agents/:id/edits.

import { BUILDER_INTEGRATION_IDS, type BuilderWorkspace } from "@outreach/core/agent-builder";
import { EditError, addAfterCall, addStep, addTool, changeStep, deleteStep, moveStepTo, removeAfterCall, removeData, removeFact, removeMessage, removeTransfer, setCheck, setData, setFact, setMessage, setModes, setTransfer, type Edit, type EditableAgent, type StepInput, type Where } from "@outreach/core/agent-edits";
import { OPS } from "@outreach/core/schemas";
import type { Flow } from "@outreach/core/types";
import { LANGUAGES, PICKABLE_VOICES, PROVIDER_LABEL } from "@outreach/core/voices";
import { ConditionIn, FactIn, MessageIn, StepIn as AnyStepIn, TransferIn, VoiceIdIn } from "@outreach/core/written-agent";
import { z } from "zod";

/** The voices Change with AI can pick from, one line each (so "a Hindi male voice" or "a Fish Audio voice" works). */
const VOICE_LIST = PICKABLE_VOICES.map((v) => `${v.id}: ${v.name}, ${PROVIDER_LABEL[v.provider]}, ${v.gender}, ${v.accent}, speaks ${v.languages.join("/")}${v.multilingual ? " and many more" : ""}, ${v.tone.toLowerCase()}`).join("; ");

// Only the tools that really connect, plus a webhook (owner, 2026-11-28).
const INTEGRATION_IDS = BUILDER_INTEGRATION_IDS;
const ANSWER = z.enum(["text", "yesno", "number", "date", "choice"]);
const Condition = z.object({ field: z.string().describe("The field it checks"), op: z.enum(OPS), value: z.string().optional(), value2: z.string().optional().describe("Upper end, for between") });
const Leaf = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("say"), text: z.string() }),
  z.object({ kind: z.literal("ask"), question: z.string(), field: z.string().describe("Where the answer is saved, lower_case"), answerType: ANSWER, choices: z.array(z.string()).optional(), required: z.boolean().optional().describe("False if the call may end without it") }),
  z.object({ kind: z.literal("action"), action: z.enum(["book", "transfer", "text", "crm", "webhook"]), detail: z.string().describe("What it does, in plain words (for webhook: the URL)"), integration: z.enum(INTEGRATION_IDS).optional() }),
  z.object({ kind: z.literal("end"), outcome: z.string().describe("lower_case outcome name"), text: z.string().describe("The last thing the agent says") }),
]);
const StepIn = z.union([Leaf, z.object({ kind: z.literal("branch"), condition: Condition, yes: z.array(Leaf).optional(), no: z.array(Leaf).optional() })]);

export type Editable = EditableAgent & Partial<Pick<Flow, "facts" | "transfers" | "messages">>;
export interface AgentEdit {
  name: string;
  description: string;
  input: z.ZodObject;
  run: (input: never, agent: Editable, ws: BuilderWorkspace) => Edit<Editable>;
}
const edit = <S extends z.ZodObject>(e: { name: string; description: string; input: S; run: (input: z.infer<S>, agent: Editable, ws: BuilderWorkspace) => Edit<Editable> }): AgentEdit => e as unknown as AgentEdit;

const POSITION = z.enum(["after", "before", "inside_yes", "inside_no", "start", "end"]);
function whereOf(position: z.infer<typeof POSITION>, ref?: string): Where {
  if (position === "start" || position === "end") return { at: position };
  if (!ref) throw new EditError("say which step (ref).");
  return position === "after" ? { after: ref } : position === "before" ? { before: ref } : { inside: ref, side: position === "inside_yes" ? "yes" : "no" };
}

export const EDITS: AgentEdit[] = [
  edit({
    name: "add_step",
    description: "Add a workflow step. position: after/before an existing step (ref = its id), inside_yes/inside_no a decision (ref = the decision's id), or start/end of the top level. A decision may hold simple steps; add deeper ones with more add_step calls inside it.",
    input: z.object({ position: POSITION, ref: z.string().optional(), step: StepIn }),
    run: ({ position, ref, step }, a) => {
      return addStep(a, whereOf(position, ref), step as StepInput);
    },
  }),
  edit({
    name: "change_step",
    description: "Change an existing step's settings. Give only what changes.",
    input: z.object({ id: z.string(), text: z.string().optional(), question: z.string().optional(), field: z.string().optional(), answerType: ANSWER.optional(), choices: z.array(z.string()).optional(), condition: Condition.optional(), action: z.enum(["book", "transfer", "text", "crm", "webhook"]).optional(), detail: z.string().optional(), integration: z.enum(INTEGRATION_IDS).optional(), outcome: z.string().optional() }),
    run: ({ id, ...patch }, a) => changeStep(a, id, patch),
  }),
  edit({
    name: "remove_step",
    description: "Remove a step (a decision goes with everything inside it).",
    input: z.object({ id: z.string() }),
    run: ({ id }, a) => deleteStep(a, id),
  }),
  edit({
    name: "set_text",
    description: "Replace the agent's name, description, welcome message, instructions, direction (inbound / outbound / both), or company (who it says it's from; {business} says it; empty = the workspace's business). For instructions, give the whole new text with only the asked-for part changed.",
    input: z.object({ what: z.enum(["name", "description", "welcome", "instructions", "direction", "company"]), value: z.string() }),
    run: ({ what, value }, a) => {
      const v = value.trim();
      if (what === "direction" && !["inbound", "outbound", "both"].includes(v)) throw new EditError("Direction is inbound, outbound or both.");
      const key = { name: "name", description: "description", welcome: "greeting", instructions: "prompt", direction: "direction", company: "business" }[what] as keyof EditableAgent;
      return { agent: { ...a, [key]: v }, said: what === "instructions" ? "Updated the instructions" : what === "welcome" ? `Welcome message: “${v}”` : `${what[0].toUpperCase()}${what.slice(1)}: ${v}` };
    },
  }),
  edit({
    name: "set_voice",
    description: `Change the voice, the name it uses on calls, its personality, speed (0.9 to 1.2) or language. When the language changes, pick a voice that speaks it. Voices: ${VOICE_LIST}.`,
    input: z.object({ voiceId: z.enum(PICKABLE_VOICES.map((v) => v.id) as [string, ...string[]]).optional(), name: z.string().optional(), personality: z.enum(["friendly", "professional", "upbeat", "calm"]).optional(), speed: z.number().min(0.9).max(1.2).optional(), language: z.enum(LANGUAGES as [string, ...string[]]).optional() }),
    run: (patch, a) => ({ agent: { ...a, agent: { ...a.agent, ...Object.fromEntries(Object.entries(patch).filter(([, x]) => x !== undefined)) } }, said: `Voice: ${Object.entries(patch).filter(([, x]) => x !== undefined).map(([k, x]) => `${k} ${x}`).join(", ")}` }),
  }),
  edit({
    name: "set_answer_required",
    description: "Whether an Ask step's answer must be collected for the call to count as complete.",
    input: z.object({ field: z.string(), required: z.boolean() }),
    run: ({ field, required }, a) => ({ agent: { ...a, askRequired: { ...a.askRequired, [field]: required } }, said: `“${field}” is ${required ? "required" : "optional"}` }),
  }),
  edit({
    name: "listen_for",
    description: "Pick something up from the conversation without a question for it (adds or updates a data field).",
    input: z.object({ key: z.string().optional(), label: z.string(), type: z.enum(["text", "number", "date", "yesno", "choice", "phone", "email"]), description: z.string().describe("What to listen for, in plain words"), required: z.boolean(), fallback: z.string().optional(), choices: z.array(z.string()).optional() }),
    run: (f, a) => setData(a, f),
  }),
  edit({ name: "stop_listening", description: "Remove a data field.", input: z.object({ key: z.string() }), run: ({ key }, a) => removeData(a, key) }),
  edit({
    name: "add_after_call",
    description: "Do something once the call has ended, with what it collected: save_contact (to a CRM), send_webhook (to their URL; put the URL in detail).",
    input: z.object({ kind: z.enum(["save_contact", "send_webhook"]), integration: z.enum(INTEGRATION_IDS), fields: z.array(z.string()).describe("Field keys to send; empty for everything"), detail: z.string() }),
    run: (x, a) => addAfterCall(a, x),
  }),
  edit({ name: "remove_after_call", description: "Remove an after-call action.", input: z.object({ id: z.string() }), run: ({ id }, a) => removeAfterCall(a, id) }),
  edit({
    name: "add_tool",
    description: "Give the agent something to look up or do mid-call when the caller asks (e.g. check calendar availability). kind integration needs integration; kind api needs a URL.",
    input: z.object({ kind: z.enum(["integration", "api"]), integration: z.enum(INTEGRATION_IDS).optional(), url: z.string().optional(), name: z.string(), description: z.string().describe("When the agent should use it") }),
    run: ({ kind, integration, url, name, description }, a) => {
      if (kind === "integration" && !integration) throw new EditError("Pick the integration.");
      if (kind === "api" && !/^https?:\/\//.test(url ?? "")) throw new EditError("An API tool needs its URL.");
      return addTool(a, { kind, integration, url: kind === "api" ? (url as string) : "", name, description });
    },
  }),
  edit({ name: "remove_tool", description: "Remove a tool.", input: z.object({ id: z.string() }), run: ({ id }, a) => { const t = a.tools.find((x) => x.id === id); if (!t) throw new EditError(`There's no tool ${id}.`); return { agent: { ...a, tools: a.tools.filter((x) => x.id !== id) }, said: `Removed the tool ${t.name}` }; } }),
  edit({ name: "set_check", description: "Add or change a success check: how to tell the call did its job.", input: z.object({ label: z.string(), description: z.string() }), run: (c, a) => setCheck(a, c) }),
  edit({
    name: "set_modes",
    description: "Set who the agent may be talking to, each handled its own way (e.g. staff who pick up, then the owner). The first is who it assumes until it knows. Give the whole list; an empty list removes modes; one person = every call is with them (no branch). Blank wording takes the suggestion for that kind. With two or more, branch the workflow on talking_to (op any_of, value = the mode's name).",
    input: z.object({ modes: z.array(z.object({ kind: z.enum(["gatekeeper", "decision_maker", "customer", "custom"]), name: z.string().optional().describe("What the owner calls them, e.g. Staff, Owner, Supplier"), recognise: z.string().optional().describe("How the agent tells it's them"), goal: z.string().optional().describe("What the agent does with them") })).max(6) }),
    run: ({ modes }, a) => setModes(a, modes),
  }),
  edit({
    name: "attach_knowledge",
    description: "Attach or detach a knowledge document (id from the library).",
    input: z.object({ id: z.string(), attach: z.boolean() }),
    run: ({ id, attach }, a, workspace) => {
      const doc = workspace.knowledge.find((k) => k.id === id);
      if (!doc) throw new EditError(`There's no document ${id}.`);
      const ids = attach ? [...new Set([...a.knowledgeIds, id])] : a.knowledgeIds.filter((x) => x !== id);
      return { agent: { ...a, knowledgeIds: ids }, said: `${attach ? "Attached" : "Detached"} “${doc.name}”` };
    },
  }),
];

/** Said differently to an assistant: voices are in its guide, and its steps may nest as deep as they need. */
const FOR_ASSISTANTS: Record<string, { description?: string; input?: Record<string, z.ZodType> }> = {
  add_step: { description: "Add a workflow step. position: after or before a step (ref = its id), inside_yes or inside_no of a decision (ref = the decision's id), or the start or end of the workflow.", input: { step: AnyStepIn } },
  change_step: { input: { condition: ConditionIn.optional() } },
  set_voice: { description: "Change the voice (voiceId from the writing guide), the name it uses on calls, its manner, speed or language. A new language: pick a voice that speaks it, rewrite every line it says, then lines_are_in.", input: { voiceId: VoiceIdIn.optional() } },
};

export const ASSISTANT_EDITS: AgentEdit[] = [
  ...EDITS.map((e) => ({ ...e, description: FOR_ASSISTANTS[e.name]?.description ?? e.description, input: FOR_ASSISTANTS[e.name]?.input ? e.input.extend(FOR_ASSISTANTS[e.name].input!) : e.input })),
  edit({ name: "move_step", description: "Move a step to another place, placed as in add_step. A decision goes with everything inside it.", input: z.object({ id: z.string(), position: POSITION, ref: z.string().optional() }), run: ({ id, position, ref }, a) => moveStepTo(a, id, whereOf(position, ref)) }),
  edit({ name: "remove_check", description: "Remove a success check.", input: z.object({ label: z.string() }), run: ({ label }, a) => { const c = a.checks.find((x) => x.label.toLowerCase() === label.trim().toLowerCase()); if (!c) throw new EditError(`There's no check “${label}”.`); return { agent: { ...a, checks: a.checks.filter((x) => x !== c) }, said: `Removed the success check ${c.label}` }; } }),
  edit({ name: "set_fact", description: "Add or change something the business tells callers (a price, hours, an address). Lines say it as {key}. Leave the value empty when nobody has told you it.", input: FactIn, run: (f, a) => setFact(a, f) }),
  edit({ name: "remove_fact", description: "Remove a business fact.", input: z.object({ key: z.string() }), run: ({ key }, a) => removeFact(a, key) }),
  edit({ name: "set_put_through", description: "Add or change someone calls are put through to (the same name changes them). A transfer action whose detail is their name does it.", input: TransferIn, run: (t, a) => setTransfer(a, t) }),
  edit({ name: "remove_put_through", description: "Stop putting calls through to someone.", input: z.object({ name: z.string() }), run: ({ name }, a) => removeTransfer(a, name) }),
  edit({ name: "set_message", description: "Add or change a text or email it sends the caller (the same name changes it). A text action whose detail is its name sends it; with afterBooking it goes by itself.", input: MessageIn, run: (m, a) => setMessage(a, m) }),
  edit({ name: "remove_message", description: "Remove a text or email.", input: z.object({ name: z.string() }), run: ({ name }, a) => removeMessage(a, name) }),
  edit({ name: "lines_are_in", description: "Say which language the welcome and every line are now written in, once you have rewritten them all after changing the language.", input: z.object({ language: z.enum(LANGUAGES as [string, ...string[]]) }), run: ({ language }, a) => ({ agent: { ...a, textsIn: language }, said: `Its lines are written in ${language}` }) }),
];

/** One edit as an assistant sends it: `do` says which. */
export const AssistantEdit = z.discriminatedUnion("do", ASSISTANT_EDITS.map((e) => z.strictObject({ do: z.literal(e.name), ...e.input.shape }).describe(e.description)) as unknown as [z.ZodObject<{ do: z.ZodLiteral<string> }>, ...z.ZodObject<{ do: z.ZodLiteral<string> }>[]]);
