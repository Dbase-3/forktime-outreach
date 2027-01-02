"use strict";

const { voice, llm, inference } = require("@livekit/agents");
const { ParticipantKind } = require("@livekit/rtc-node");
const { speechToText } = require("./listening");
const { BackgroundVoiceCancellation, TelephonyBackgroundVoiceCancellation } = require("@livekit/noise-cancellation-node");
const anthropic = require("@livekit/agents-plugin-anthropic");
const elevenlabs = require("@livekit/agents-plugin-elevenlabs");
const fishaudio = require("@livekit/agents-plugin-fishaudio");
const { z } = require("zod");
const { ASK_LIMIT, countAsked, givesUp, leftOut, notAnsweredYet, pastNote, toLeave } = require("@outreach/core/asked");
const { nextStep, lookahead, askedInReply, sayNow } = require("@outreach/core/workflow-run");
const { linesToCheck, saidInFull, heardQuestions, heardLines, heardConversation } = require("@outreach/core/heard-line");
const { TEXT_FILTERS } = require("./cue-text");
const { callInstructions, momentStep, NOTE_VALUE, NOTE_DAY, NOTE_BEEN, CALL_BACK_AT, TIMES_FROM, todayOf, theirToday, noteForTurn, noteValue, bookNow, thenAsk, BOOK_EMAIL, ANSWER_AFTER_BOOKING, OFFER_TIMES, REACT_FIRST, knownDetailsCheck, END_CALL_TOOL, goodbyeWords, toldAi, withoutAiNote, TOLD_AI_ALREADY, welcomeOverlap } = require("@outreach/core/call-instructions");
const { ACTION_LABELS } = require("@outreach/core/action-labels");
const { integrationName, needsConnection } = require("@outreach/core/connections");
const { isLiveBooking, hasLiveBookingStep } = require("@outreach/core/calendar");
const { noteDate } = require("@outreach/core/spoken-day");
const { waitForPickup } = require("./phone");
const { classifyLine, laterVoicemail, whoAfterScreening } = require("./line-check");
const { writeVoicemail } = require("./voicemail");
const { unspokenFilter } = require("@outreach/core/unspoken");

const { VOICE, TIMING, env, voiceSetup } = require("./config");
/** check_times' answer holds real times (a value in brackets), not "isn't connected" or "can't be checked". */
const FREE_TIMES = /\[\d{4}-\d{2}-\d{2}T/;
const { listenFor } = require("@outreach/core/languages");
const { flowIn, languagesOf } = require("@outreach/core/translate");
const { MODE_FIELD, SWITCH_NOTE, startingValues } = require("@outreach/core/modes");
const { MOMENT_LINE, MOMENT_REFUSAL, bookingFound, countMoment, filedAs, mayEnd, ownName, momentFields, momentOf, momentQuestions, momentsOn, takesCallBack } = require("@outreach/core/moments");
const { whoByJev, whoQuestion, whoConversation, whoOf, whoHandover } = require("@outreach/core/who-on-line");
const { permissionAsk, permissionQuestions, permissionYes, permissionHandover } = require("@outreach/core/permission-yes");
const { FRONT_DESK_FIELDS, DECIDER_COMING, DECIDER_NAME, DECIDER_TIME, HOLD_RESULT, atFrontDesk, frontDeskNow } = require("@outreach/core/front-desk");
const jevClient = require("./jev");
const { readsSpeechTags, speechTagStripper, stripSpeechTags } = require("@outreach/core/speech-tags");
const { voiceById } = require("@outreach/core/voices");
const { switchDescription } = require("./switch-language");
const { stillMissing, wrapUp, callBackOf } = require("./wrapup");
const { asksForPhoneNumber, isIncompletePhoneReply } = require("./phone-input");
const { troubleLines } = require("./model-trouble");
const { Usage } = require("./usage");
const { cachingClient } = require("./llm-cache");
const { TRANSFER_IDENTITY, transferTool, notPutThroughLine } = require("./put-through");
const { FrustrationWatch } = require("./frustration");
const { frustrationSummary } = require("@outreach/core/frustration");
const { messageTool } = require("./send-message");
const { referralTool } = require("./save-referral");
const { MESSAGE_SENT, messageNow, messageOfStep } = require("@outreach/core/caller-messages");
const { TRANSFER_MAX_SEC, nextOpenWords, transferFailedWords, transferNow, transferOfStep, transferOpen } = require("@outreach/core/transfer");

/**
 * The conversation without tool calls that have no result yet, and without results whose call isn't there. The SDK
 * puts a tool call in the history when it starts and its result only once the reply it came with has finished
 * playing; a caller who speaks in between (an interruption, or one sentence heard as two turns) starts a new model
 * request on a history with a call and no result, which the model rejects ("tool_use ids were found without
 * tool_result blocks"). Twice in a row and the call ended with "I'm having a technical problem" (owner's test call,
 * 2026-12-03). The call's own state already has what the tool did (the answer is saved, the instructions say what
 * comes next), so leaving the unfinished pair out of ONE request loses nothing. Pure.
 */
function settledItems(items) {
  const list = Array.isArray(items) ? items : [];
  const results = new Set(list.filter((i) => i && i.type === "function_call_output").map((i) => i.callId));
  const calls = new Set(list.filter((i) => i && i.type === "function_call").map((i) => i.callId));
  return list.filter((i) => !i || (i.type === "function_call" ? results.has(i.callId) : i.type === "function_call_output" ? calls.has(i.callId) : true));
}

/** What speech recognition is told about the call. With what the agent does in it, "I want a quote for a solar battery" stopped being heard as "a code" (the owner's test call 2026-12-24, his own audio: "code" without it, "quote" in every run with it). Pure. */
function listeningContext(cfg) {
  const topic = String((cfg.flow && cfg.flow.description) || "").trim().slice(0, 500);
  return { general: [{ key: "domain", value: `A phone call with ${cfg.business}` }, ...(topic ? [{ key: "topic", value: topic }] : [])], terms: [cfg.business, cfg.voice.name, "AI assistant"].filter(Boolean) };
}

/**
 * The conversation as one request gets it: `note` results from before their last words no longer say "Then ask: X" (the
 * model kept obeying them), and `beside` (core `noteForTurn`) sits with those words, in the round after a note too. Copies what it changes. Pure.
 */
function historyFor(items, beside) {
  const last = items.map((i) => Boolean(i && i.type === "message" && i.role === "user")).lastIndexOf(true);
  const swap = (item, change) => Object.assign(Object.create(Object.getPrototypeOf(item)), item, change);
  return items.map((it, i) => {
    if (it && it.type === "function_call_output" && it.name === "note" && i < last) return swap(it, { output: pastNote(it.output || "") });
    if (beside && i === last) return swap(it, { content: [...it.content, beside] });
    return it;
  });
}

/** Whether what the agent has said in this reply already asks the caller something (any script's question mark). Pure. */
function alreadyAsked(reply) {
  return /[?？؟]/.test(reply || "");
}

/**
 * The SDK copies the conversation, instructions included, BEFORE onUserTurnCompleted and replies from that copy
 * (agent_activity: `const chatCtx = this.agent.chatCtx.copy()` → hook → `generateReply({ chatCtx })`), so instructions
 * changed in the hook (Jev's switch and handover, the frustration alert) reached the model one turn late: the owner's
 * call 2026-12-16 22:00Z, Jev read "Yeah, go ahead. Speak." as go ahead (0.91) and the reply still said "I'll hold".
 * This puts the current instructions into the copy the reply uses. Mutates `chatCtx`; a no-op when they're the same.
 */
const INSTRUCTIONS_ID = "lk.agent_task.instructions";
function syncInstructions(chatCtx, instructions) {
  if (!chatCtx || !Array.isArray(chatCtx.items) || typeof instructions !== "string" || !instructions) return false;
  const idx = chatCtx.items.findIndex((i) => i && i.id === INSTRUCTIONS_ID && i.type === "message");
  if (idx < 0) return false;
  const item = chatCtx.items[idx];
  const now = Array.isArray(item.content) ? item.content.join("") : "";
  if (now === instructions) return false;
  chatCtx.items[idx] = llm.ChatMessage.create({ id: INSTRUCTIONS_ID, role: "system", content: [instructions], createdAt: item.createdAt });
  return true;
}

/** Whether a reply already said these words (the goodbye end_call carries), ignoring cues, case and punctuation. Pure. */
function saidAlready(reply, words) {
  const plain = (t) => stripSpeechTags(String(t || "")).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const said = plain(reply);
  const goodbye = plain(words);
  return Boolean(said && goodbye && said.includes(goodbye));
}

/** Whether `identity` is still in the room (a room without a participant list, as in tests, counts as yes). Pure. */
function stillInRoom(room, identity) {
  const people = room && room.remoteParticipants;
  if (!people || typeof people.values !== "function") return true;
  return Boolean((typeof people.get === "function" && people.get(identity)) || [...people.values()].some((p) => p.identity === identity));
}

/**
 * A model reply without what must never be said (core `unspoken`: its thinking, a tool call written out as words). A
 * reply that was only that, with no real tool call, is asked for once more instead of leaving a silence. Text is passed
 * on as it comes; only a "<" that may be such a tag waits for the rest of it.
 */
function spokenReply(stream, { again, onAnswer = () => {}, onText = () => {}, onDropped = () => {} }) {
  let filter = unspokenFilter();
  let said = false;
  let tools = false;
  const pass = (chunk, out) => {
    const text = typeof chunk === "string" ? chunk : chunk && chunk.delta && chunk.delta.content;
    if (chunk && chunk.delta && chunk.delta.toolCalls && chunk.delta.toolCalls.length) tools = true;
    if (!text) return out.enqueue(chunk);
    onAnswer();
    const spoken = filter.push(text);
    if (spoken.trim()) said = true;
    if (spoken) onText(spoken);
    if (typeof chunk !== "string") out.enqueue(spoken === text ? chunk : { ...chunk, delta: { ...chunk.delta, content: spoken } });
    else if (spoken) out.enqueue(spoken);
  };
  const finish = (out) => {
    const rest = filter.end();
    if (rest.trim()) said = true;
    if (rest) {
      onText(rest);
      out.enqueue(rest);
    }
    if (filter.dropped) onDropped();
    return filter.dropped && !said && !tools;
  };
  return stream.pipeThrough(
    new TransformStream({
      transform: pass,
      async flush(out) {
        if (!finish(out)) return;
        const second = await again();
        if (!second) return;
        filter = unspokenFilter();
        for await (const chunk of second) pass(chunk, out);
        finish(out);
      },
    }),
  );
}

/** The model's side of the call: a caller turn that's only part of a phone number waits for the rest. */
class PlatformAgent extends voice.Agent {
  constructor(call, options) {
    super(options);
    this.call = call;
  }
  async onUserTurnCompleted(_chatCtx, newMessage) {
    // The goodbye is playing and the call is closing: what they say goes on the transcript, with no reply.
    if (this.call.hangingUp) {
      this.call.onItem({ role: "user", textContent: (newMessage && newMessage.textContent) || "" });
      throw new voice.StopResponse();
    }
    if (!(await this.call.screenFirstTurn(newMessage))) throw new voice.StopResponse();
    if (!(await this.call.whileScreening(newMessage))) throw new voice.StopResponse();
    if (!this.call.acceptCallerTurn(newMessage)) throw new voice.StopResponse();
    // Spoke over the start of the welcome: it's said again (it stopped) or it answered them (it carried on).
    if (this.call.checkWelcome(newMessage)) throw new voice.StopResponse();
    // What her last reply already covered of the next scripted line (started as she finished: usually done by now).
    if (this.call.heardRead) await this.call.heardRead;
    // Fed up with the agent (Forktime's detector): the instructions for this reply say what to do.
    await this.call.watch.onCallerTurn(newMessage && newMessage.textContent);
    // Who is on the line now (Jev, calls we place with staff first): the code switches, the reply is told who heard what.
    if (!(await this.call.readWho(newMessage && newMessage.textContent))) throw new voice.StopResponse();
    // "What do you do?" to "Have you got 30 seconds?" is a yes (Jev, owner 2026-12-18): the reply is the reason, once.
    if (!(await this.call.readPermission(newMessage && newMessage.textContent))) throw new voice.StopResponse();
    // Danger, a call back, a booking that isn't there: the system takes the reply over (owner 2026-12-25).
    if (this.call.readMoment) await this.call.readMoment(newMessage && newMessage.textContent);
    syncInstructions(_chatCtx, this.instructions);
  }
  /**
   * The voice gets delivery cues only if it reads them (Fish Audio S3 Pro); any other voice gets the words alone, so
   * an ElevenLabs voice never says "warm" out loud (owner 2026-12-04: "it should not mix with ElevenLabs").
   */
  async ttsNode(text, modelSettings) {
    const provider = this.call && this.call.cfg ? voiceById(this.call.cfg.flow.agent.voiceId).provider : null;
    return voice.Agent.default.ttsNode(this, readsSpeechTags(provider) ? text : withoutCues(text), modelSettings);
  }

  /** Captions show the words, never the cues. */
  async transcriptionNode(text, modelSettings) {
    return voice.Agent.default.transcriptionNode(this, withoutCues(text), modelSettings);
  }

  /** Keeps what the model says in each reply, so `note` knows whether the next line was already said in it. */
  async llmNode(chatCtx, toolCtx, modelSettings) {
    if (this.call.codeSpeaksNext && this.call.codeSpeaksNext()) return null;
    // A tool call whose result isn't in the history yet (the reply it belongs to is still being spoken when the
    // caller talks again) is left out of this request: the model refuses a history with one (see settledItems).
    let ctx = chatCtx;
    try {
      const items = historyFor(settledItems(chatCtx.items).filter((i) => !i || !this.call.tooSoon || !this.call.tooSoon.has(i.callId)), this.call.noteForTurn ? this.call.noteForTurn() : "");
      ctx = chatCtx.copy();
      ctx.items = items;
    } catch {
      ctx = chatCtx; // never let tidying the history stop a reply
    }
    const ask = () => voice.Agent.default.llmNode(this, ctx, toolCtx, modelSettings);
    const stream = await ask();
    const call = this.call;
    call.replyText = "";
    if (!stream) return stream;
    return spokenReply(stream, {
      again: ask,
      onAnswer: () => (call.modelFailures = 0), // the model answered: earlier failures are behind us
      onText: (text) => (call.replyText += text),
      onDropped: () => call.log.warn("[Call] left out of a reply: the model's thinking or a written-out tool call"),
    });
  }
}

// One call with an agent the owner built: say the welcome, then let the model
// talk while the workflow runs in code. The model notes answers; `nextStep`
// (packages/core) decides what comes next; actions and the ending run here.

const Events = voice.AgentSessionEventTypes;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** What a decider-side tool says when called at the front desk. */
const FRONT_DESK_REFUSAL = "Not with staff: that's for the person you asked for. Ask for them again, or their name and a good time to reach them.";
/** Quiet spells (userAwayTimeoutSec each) the agent holds for the decider before it gives up. */
const HOLD_SILENCES = 15;

const NUDGES = {
  stillThere: "Nobody has spoken for a while. Ask once, in a few words, whether they are still there.",
  timeLimit: "You are out of time. Say a one-sentence goodbye and call end_call.",
};

/** What the call does for an action step, and what the model is told. Test calls never reach the outside world. */
function runAction(step, detail, test, connected = []) {
  const what = detail ? `${ACTION_LABELS[step.action]}: ${detail}` : ACTION_LABELS[step.action];
  const tag = { book: "booked", transfer: "transferred", text: "texted", crm: "crm", webhook: "webhook" }[step.action];
  // It needs an integration the workspace hasn't connected: skip it, say so, carry on.
  if (needsConnection(step.integration) && !connected.includes(step.integration)) {
    const name = integrationName(step.integration);
    return { line: `${what} (skipped, ${name} isn't connected)`, tag: null, tell: `That step couldn't run (${name} isn't connected). Don't mention it; carry on.` };
  }
  if (test) return { line: `${what} (test call, nothing was really done)`, tag, tell: `Done: ${what}. Tell them it's done, in a few words.` };
  // Real integrations arrive in Phase 6; until then the team follows up.
  return { line: `${what} (for the team to do)`, tag, tell: `Noted for the team: ${what}. Tell them the team will confirm it shortly.` };
}

/**
 * A text stream with delivery cues taken out as it flows (a cue split across pieces is held until it's whole).
 * Pieces may be strings or timed strings ({ text, … }) on their way to captions. Pure apart from the stream.
 */
function withoutCues(source) {
  const strip = speechTagStripper();
  const iterable = source && typeof source[Symbol.asyncIterator] === "function" ? source : null;
  const out = new ReadableStream({
    async start(controller) {
      try {
        if (iterable) {
          for await (const piece of iterable) {
            if (typeof piece === "string") {
              const t = strip.push(piece);
              if (t) controller.enqueue(t);
            } else if (piece && typeof piece.text === "string") {
              controller.enqueue({ ...piece, text: strip.push(piece.text) });
            } else controller.enqueue(piece);
          }
        }
        const rest = strip.end();
        if (rest) controller.enqueue(rest);
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });
  return out;
}

class PlatformCall {
  constructor({ ctx, api, cfg, vad, log = console }) {
    this.ctx = ctx;
    this.api = api;
    this.cfg = cfg;
    this.vad = vad;
    this.log = log;
    // Who it's talking to starts as the first mode (staff on a call we place), until the model notes otherwise.
    this.values = startingValues(cfg.flow, { ...cfg.values });
    this.saved = {};
    this.done = new Set();
    /** The agent as it speaks right now: its own language, or one the caller switched it to (its lines prepared in that language). */
    this.flow = cfg.flow;
    this.language = cfg.flow.agent.language || "English";
    this.position = nextStep(this.flow.steps, this.values, this.done);
    this.fields = new Map(cfg.schema.map((f) => [f.key, { ...f, choices: cfg.choices[f.key] }]));
    this.pending = null;
    this.filed = null;
    this.ended = false;
    this.silences = 0;
    this.userState = "listening";
    this.agentState = "initializing";
    this.agentSpokeLast = false;
    this.startedAt = null;
    this.timers = new Set();
    this.quietTimer = null;
    this.lines = [];
    this.awaitingPhone = false;
    this.phoneFragments = [];
    this.ahead = null;
    this.replyText = "";
    this.lineChecked = false;
    /** How often each question has been asked (core `asked`). */
    this.asked = {};
    /** Notes made before they answered (tool call ids): never saved, and the model doesn't see them again. */
    this.tooSoon = new Set();
    this.doNotCall = false;
    /** What the call used of each paid service (tokens, voice characters, listening seconds): sent with `ended`. */
    this.usage = new Usage();
    this.hangingUp = false;
    this.modelFailures = 0;
    // Frustration (owner 2026-12-12): read on the side each caller turn; `alert` ends the instructions until said.
    this.watch = new FrustrationWatch(this);
    this.alert = "";
    // Jev decides who's on the line (owner 2026-12-16); without a key, or JEV_WHO=off, the model does as before.
    this.whoByJev = whoByJev(cfg.flow, cfg.direction) && jevClient.hasKey() && process.env.JEV_WHO !== "off";
    // Their "what do you do?" answering a yes/no "got a moment?" (owner 2026-12-18); JEV_PERMISSION=off turns it off.
    this.permissionByJev = cfg.direction === "outbound" && jevClient.hasKey() && process.env.JEV_PERMISSION !== "off";
    /** Replaced in tests. */
    // The three moments the system decides on calls in (core moments.ts); without a key, or JEV_MOMENTS=off, the model does as before.
    this.momentsByJev = momentsOn(cfg.direction, jevClient.hasKey() && process.env.JEV_MOMENTS !== "off");
    this.moment = null;
    this.changeLooked = false;
    this.jev = jevClient.jev;
    // A scripted line she has already told them, in an answer, isn't said again (owner 2026-12-30; core heard-line.ts).
    this.heardByJev = jevClient.hasKey() && process.env.JEV_HEARD !== "off";
    this.heardRead = null; // the read of her last reply, waited for before the next one
    this.heardFrom = 0; // where in `lines` the person on the line now came on
    /** Tool work still running (a booking, a CRM save): its lines are reported before the call's end. */
    this.inflight = new Set();
    /** Who answered (a phone call we placed): replaced in tests. */
    this.classify = (text, said = "", minWords) => classifyLine({ llmModel: this.sideModel(), firstHeard: text, said, minWords, ChatContext: llm.ChatContext, log: this.log });
    /** The voicemail message when the campaign has none: replaced in tests. */
    this.voicemailMessage = () => writeVoicemail({ llmModel: this.sideModel(), cfg: { flow: this.flow, business: this.cfg.business, values: this.values, greeting: this.cfg.greeting }, ChatContext: llm.ChatContext, log: this.log });
    /** After call screening: still its assistant, or the person? Replaced in tests. */
    this.whoNow = (screening, heard, said) => whoAfterScreening({ llmModel: this.sideModel(), screening, heard, said, ChatContext: llm.ChatContext, log: this.log });
  }

  /**
   * The model for one-off checks (who answered, the wrap-up): its own client, so their failures never
   * count as the conversation's model failing (the session hears every error of the client it uses).
   */
  sideModel() {
    return this.sideLlm || this.llm;
  }

  /** Keep track of tool work that reports when it finishes, so the call's end waits a moment for it. */
  track(work) {
    const p = Promise.resolve(work);
    this.inflight.add(p);
    const done = () => this.inflight.delete(p);
    p.then(done, done);
    return p;
  }

  /** Wait (at most `ms`) for tool work in flight: a booking finishing as they hang up is still reported. */
  async settleInflight(ms = TIMING.inflightWaitMs) {
    if (!this.inflight.size) return;
    let timer;
    await Promise.race([Promise.allSettled([...this.inflight]), new Promise((r) => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
  }

  /**
   * How a call that stopped by itself (the room went, the session closed) is filed. A call that never got
   * going failed (a campaign tries again). An answered one was ended by them, or by us on our own error:
   * never "failed", which drops the recording and has a campaign ring someone who already talked
   * (review 2026-12-02: an owner pressing End on a phone test call). Nothing said at all after an error = failed.
   */
  closedReason(cause) {
    if (!this.startedAt) return "failed";
    if (cause === "error") return this.lines.length ? "agent_ended" : "failed";
    return "caller_hung_up";
  }

  /**
   * A phone call we placed: before replying to the first thing heard, check who answered.
   * A phone's call screening gets an introduction and the call goes on (owner 2026-12-01: iPhone
   * screening was taken for a menu and hung up on); a voicemail gets a message (unless the
   * campaign says hang up); a phone menu ends the call. False = the turn isn't answered as usual.
   */
  async screenFirstTurn(message) {
    if (!this.cfg.voicemail || this.ended) return true;
    const text = (message && message.textContent ? message.textContent : "").trim();
    if (this.lineChecked) {
      this.checkNextWords(text);
      return true;
    }
    this.lineChecked = true;
    this.firstHeard = text;
    // The welcome already went out (a quiet pickup): the check hears their words as a reply to it.
    const kind = await this.classify(text, this.welcomePending ? "" : this.cfg.greeting);
    if (kind === "person") {
      if (!this.welcomePending) return true;
      // Their hello: the welcome answers it (the model doesn't reply to "Hello?" as well).
      this.onItem({ role: "user", textContent: text });
      this.sayWelcome("a person answered");
      return false;
    }
    this.welcomePending = false; // a screener gets the welcome its own way; a voicemail or menu, none
    this.log.log(`[Call] a ${kind} answered`);
    // The turn is dropped from the conversation, so it goes on the transcript here.
    if (kind === "screening") this.screening = { at: this.lines.length, heard: text, waiting: true };
    this.onItem({ role: "user", textContent: text });
    void (kind === "screening" ? this.atScreening() : this.atRecording(kind));
    return false;
  }

  /**
   * The words after the first ones, once a call: a voicemail greeting that didn't sound like one at first. Judged while
   * the reply is on its way, so a person never waits for it; a voicemail stops the reply and gets the message.
   */
  checkNextWords(text) {
    if (this.nextWordsChecked || this.screening) return;
    this.nextWordsChecked = true;
    void laterVoicemail({ before: this.firstHeard, heard: text, said: this.cfg.greeting, classify: this.classify })
      .then((voicemail) => {
        if (!voicemail || this.ended || this.pending || this.transferred || this.hangingUp) return;
        this.log.log("[Call] a voicemail after all");
        return this.atRecording("voicemail");
      })
      .catch((err) => this.log.warn(`[Call] next words: ${err.message}`));
  }

  /**
   * The phone's call screening: one short introduction (who, AI assistant, business, why), in the
   * agent's language, then silence until a person comes on (whileScreening). Asked for "no question"
   * in looser words, the model pitched and asked one (Aadeel's call, 2026-12-01).
   */
  async atScreening() {
    if (this.session && typeof this.session.interrupt === "function") this.session.interrupt();
    for (let waited = 0; this.userState === "speaking" && waited < 10_000; waited += 200) await sleep(200);
    if (this.ended) return;
    // The welcome itself, word for word, once the screening assistant has finished: the phone shows it to them as
    // text, so it's their introduction. A model-written introduction went wrong twice on the
    // owner's calls (2026-12-04: it copied the welcome, then made up "I'm here whenever you're ready. Have you got
    // 30 seconds?"), and the welcome said at pickup had gone over the screening assistant's own words.
    this.session.say(this.cfg.greeting, { allowInterruptions: false, addToChatCtx: true });
  }

  /**
   * While call screening holds the line: each line is checked. The screening assistant again ("Please
   * stay on the line") is not answered. The person picking up hears the welcome (AI assistant,
   * recorded) from the start, since what was said so far went to the assistant. True = an ordinary turn.
   */
  async whileScreening(message) {
    if (!this.screening || !this.screening.waiting || this.ended) return true;
    const text = (message && message.textContent ? message.textContent : "").trim();
    if (!text) return false;
    // What they could read on their screen: everything we said since the screening answered.
    const said = this.lines.filter((l) => l.who === "agent").map((l) => l.text).join(" ");
    const who = await this.whoNow(this.screening.heard, text, said);
    if (who === "assistant") {
      this.onItem({ role: "user", textContent: text });
      this.log.log("[Call] the screening assistant again: not answered");
      return false;
    }
    this.screening.waiting = false;
    this.silences = 0;
    if (who === "answer") {
      // They read the welcome on their screen and clearly answered its question ("Sure, go ahead"): carry on, no
      // welcome again (owner 2026-12-04: it was said three times, and he said "Yes, go ahead, I said").
      this.log.log("[Call] the person picked up after call screening, answering");
      return true;
    }
    // Picking up ("Hello?", "Okay.", "Who's this?"): they hear the welcome themselves (owner 2026-12-04, the next
    // day: "Okay." was taken as a yes and the offer started, so the person never heard the welcome).
    this.onItem({ role: "user", textContent: text });
    this.log.log("[Call] the person picked up after call screening");
    this.sayGreeting();
    return false;
  }

  /**
   * A recording answered: a phone menu is hung up on; a voicemail gets a message after its greeting
   * and beep (the campaign's own words, or a short one written for it, `voicemailMessage`),
   * unless the campaign says hang up (owner 2026-12-01: "we don't want to end the call on voicemail").
   * From here nothing they say is answered: the rest of a recording's own words used to get a reply of the model's,
   * a second message on the same voicemail.
   */
  async atRecording(kind) {
    if (this.session && typeof this.session.interrupt === "function") this.session.interrupt();
    this.hangingUp = true;
    let words = null;
    if (kind === "voicemail" && this.cfg.voicemail.action === "leave_message") {
      const writing = this.cfg.voicemail.text || this.voicemailMessage(); // written while the greeting plays out
      await this.recordingQuiet();
      words = await writing;
      if (words && this.userState === "speaking") await this.recordingQuiet();
      if (this.ended) return;
    }
    if (words) {
      const handle = this.session.say(words, { allowInterruptions: false, addToChatCtx: true });
      await handle.waitForPlayout().catch(() => undefined);
      this.messageLeft = true;
    }
    this.filed = {
      outcome: "voicemail",
      summary: kind === "menu" ? "A phone menu answered; there was nobody to talk to." : words ? "A voicemail answered. The message was left." : "A voicemail answered. Hung up without leaving a message.",
    };
    return this.finalize("voicemail");
  }

  /** The recording has been quiet for `beepWaitMs` in one go (its greeting pauses, then its beep), 30 s at most. */
  async recordingQuiet() {
    const step = 200;
    for (let quiet = 0, waited = 0; quiet < TIMING.beepWaitMs && waited < 30_000 && !this.ended; waited += step) {
      await sleep(step);
      quiet = this.userState === "speaking" ? 0 : quiet + step;
    }
  }

  after(ms, fn) {
    if (this.ended) return; // the call is over: nothing more to schedule
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (this.ended) return;
      try {
        // A timer that fires as the session is closing (the welcome after a crash elsewhere) mustn't throw:
        // "AgentSession is closing, cannot use say()" killed a test call's process (2026-12-04).
        const out = fn();
        if (out && typeof out.catch === "function") out.catch((err) => this.log.warn(`[Call] timer: ${err.message}`));
      } catch (err) {
        this.log.warn(`[Call] timer: ${err.message}`);
      }
    }, ms);
    this.timers.add(t);
  }

  /** Nothing said since pickup: the welcome. Words started: their turn says what picked up (screenFirstTurn). */
  welcomeIfQuiet() {
    if (!this.welcomePending || this.heardSomething) return;
    this.sayWelcome("nothing said");
  }

  /**
   * Words started but no turn came of them: the welcome, once they've been quiet a moment (never over a long
   * voicemail greeting or a screener still talking; their turn usually decides first).
   */
  welcomeFallback() {
    if (!this.welcomePending || this.ended) return;
    const quietFor = this.lastSpokeAt ? Date.now() - this.lastSpokeAt : Infinity;
    if (this.userState === "speaking" || quietFor < 2000) return void this.after(1000, () => this.welcomeFallback());
    this.sayWelcome("no turn came");
  }

  /** The welcome, once, on a call that listened first. */
  sayWelcome(why) {
    if (!this.welcomePending || this.ended || !this.session) return;
    this.welcomePending = false;
    this.log.log(`[Call] welcome (${why})`);
    this.sayGreeting();
  }

  /**
   * The welcome to the person (not to a call screener). Kept so their first words can be checked against it
   * (`checkWelcome`).
   */
  sayGreeting() {
    const handle = this.session.say(this.cfg.greeting, { allowInterruptions: true, addToChatCtx: true });
    this.welcome = { handle, startSec: null, callerStartSec: null, checked: false };
    return handle;
  }

  /**
   * Their first turn after the welcome began (owner 2026-12-22, decided in code with his OK, as the pickup hello and
   * call screening are): if it started over the welcome's start, the welcome either stopped there (they didn't hear who
   * or why: it's said again, word for word, once a call) or carried on to the end (it answered them: no reply on top
   * of its question). Their words go on the transcript either way. True = handled, no model reply. Once per welcome.
   */
  checkWelcome(message) {
    const w = this.welcome;
    if (!w || w.checked || w.startSec == null) return false;
    w.checked = true;
    if (w.callerStartSec == null) return false;
    const h = w.handle;
    const stillPlaying = Boolean(h) && !h.interrupted && !(typeof h.done === "function" && h.done());
    const words = String(this.cfg.greeting || "").split(/\s+/).filter(Boolean).length;
    const kind = welcomeOverlap({ welcomeStartSec: w.startSec, callerStartSec: w.callerStartSec, welcomeWords: words, stillPlaying });
    if (!kind || (kind === "cut_off" && this.welcomeAgain)) return false;
    this.log.log(`[Call] they spoke over the welcome (${(w.callerStartSec - w.startSec).toFixed(1)}s in): ${kind === "cut_off" ? "it stopped, said again" : "it carried on, no reply"}`);
    this.onItem({ role: "user", textContent: (message && message.textContent) || "" });
    if (kind === "cut_off") {
      this.welcomeAgain = true;
      this.sayGreeting();
    }
    return true;
  }


  /**
   * Calendar first (owner 2026-12-18): the free times, fetched once the call is answered, so the booking never waits on
   * the calendar and the question before it is replaced by two real times (core `bookNow`, `offerTwo`).
   * Only real times are kept (values in brackets); "isn't connected" / "can't be checked" go to check_times as before.
   */
  prefetchTimes() {
    if (!this.cfg.calendar || !hasLiveBookingStep(this.flow.steps, this.cfg.calendar.provider)) return null;
    if (this.timesFetch) return this.timesFetch;
    const fetch = this.api
      .freeTimes()
      .then(({ text }) => {
        if (this.timesFetch !== fetch) return null; // dropped meanwhile (a failed booking)
        this.freeTimes = FREE_TIMES.test(text || "") ? text : null;
        this.timesAt = Date.now();
        return this.freeTimes;
      })
      .catch((err) => {
        this.log.warn(`[Call] free times ahead failed: ${err.message}`);
        if (this.timesFetch === fetch) this.timesFetch = null;
        return null;
      });
    this.timesFetch = fetch;
    return fetch;
  }

  /** After a booking that didn't go through, or once they're old: the next look at the calendar is fresh. */
  dropTimes() {
    this.freeTimes = null;
    this.timesFetch = null;
  }

  instructions() {
    // The next line for each answer, so the model can say it with the note: one model round, not two.
    this.ahead = lookahead(this.flow.steps, this.values, this.done, this.position);
    if (this.freeTimes && Date.now() - this.timesAt > TIMING.freeTimesMs) {
      this.dropTimes();
      this.prefetchTimes();
    }
    const base = callInstructions(this.setupNow(), this.position, this.ahead);
    const text = this.toldAi ? `${base}\n\n${TOLD_AI_ALREADY}` : base;
    return this.alert ? `${text}\n\n${this.alert}` : text;
  }

  /** The call as core reads it, with where it is now. */
  setupNow() {
    const moment = this.moment ? { now: this.moment, saved: this.saved } : null;
    return { ...this.cfg, flow: this.flow, values: this.values, whoByJev: this.whoByJev, momentsByJev: this.momentsByJev, moment, freeTimes: this.freeTimes || null, asked: this.asked, leftOut: leftOut(this.flow.steps, this.done, this.values) };
  }

  /** An action line on the transcript. */
  reportLine(text) {
    this.api.report({ type: "line", line: { who: "action", text, at: Math.round(this.secondsIn()) } });
  }

  /** Something the next reply must do first, at the end of the instructions (after the cached part). "" clears it. */
  async setAlert(text) {
    this.alert = text;
    if (this.agent) await Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
  }

  /** Adds to what the next reply is told, keeping what's there (a frustration alert and a handover can share a turn). */
  async addAlert(text) {
    if (!text) return;
    return this.setAlert(this.alert ? `${this.alert}\n\n${text}` : text);
  }

  /**
   * Who is on the line now, read by Jev while the call is still with whoever picked up (owner 2026-12-16: "use Jev to
   * smooth the transition from the gatekeeper"). The model used to note it while talking, and every rewording traded one
   * case for another; Jev was right on 105 of 106 labelled moments. On "it's them" (the same person, or someone new who
   * came on) the code switches `talking_to` and walks the workflow to their side; the next reply is told whether they've
   * already heard who's calling (no second "Hi, it's Sara from …"). "Go ahead" alone: ask whether it's them. Anything
   * else, a slow or missing answer included, changes nothing. Returns false only when the switch reached the workflow's
   * end (the code says that line).
   */
  async readWho(words) {
    if (!this.whoByJev || this.ended || !String(words || "").trim()) return true;
    const question = whoQuestion(this.flow, this.values);
    if (!question) return true;
    const res = await this.jev({ conversation: whoConversation(this.lines, words) }, { who: { type: "choice", ...question } }, { timeoutMs: Number(process.env.JEV_WHO_TIMEOUT_MS) || 900 });
    const answer = res && res.ok && res.answers ? res.answers.who : null;
    const read = whoOf(this.flow, answer);
    this.log.log(`[Who] ${answer ? `${answer.choice} ${Number((answer.probabilities || {})[answer.choice]).toFixed(2)}` : `no answer (${res && res.error})`} → ${read ? (read.kind === "go_ahead" ? "ask if it's them" : `${read.mode} (${read.kind} person)`) : "no change"} in ${res ? res.ms : "?"} ms`);
    if (!read || this.ended) return true;
    if (read.kind !== "go_ahead") {
      this.saved[MODE_FIELD] = read.mode;
      this.values[MODE_FIELD] = read.mode;
      if (read.kind === "new") this.heardFrom = this.lines.length; // someone else heard what was said before
      await this.refreshTools();
      this.api.report({ type: "saved", field: MODE_FIELD, value: read.mode });
      if (this.advance(`Saved ${MODE_FIELD} = ${read.mode}.`) === undefined) {
        void this.runPending();
        return false;
      }
    }
    await this.addAlert(whoHandover(read, this.flow));
    return true;
  }

  /**
   * Danger, a call back, a booking of theirs that can't be found (core moments.ts; owner 2026-12-25): Jev reads which one
   * the call is in, if any, and the code swaps in that moment's own short instructions until it's over. A booking to
   * change is looked up here first: found, the workflow's tools change it as before; not found, a note is taken. With no
   * calendar the owner's own workflow handles it. A slow, missing or unsure read leaves the call where it is.
   */
  async readMoment(words) {
    if (!this.momentsByJev || this.ended || this.pending || !String(words || "").trim()) return;
    const was = this.moment;
    const res = await this.jev({ conversation: whoConversation(this.lines, words) }, momentQuestions(this.cfg.business, was), { timeoutMs: Number(process.env.JEV_WHO_TIMEOUT_MS) || 900 });
    if (this.ended) return;
    const answers = res && res.ok ? res.answers : null;
    let now = momentOf(answers, was);
    if (now && now.kind === "change" && (!was || was.kind !== "change")) {
      const look = this.cfg.calendar && !this.changeLooked ? await this.api.myBookings().catch(() => null) : null;
      if (look) this.changeLooked = true;
      if (!look || !look.none) now = was && was.kind !== "change" ? was : null;
      if (look && !look.none) await this.addAlert(bookingFound(look.text));
      if (this.ended) return;
    }
    if (now && now.kind === "call_back" && (!was || was.kind !== "call_back") && !takesCallBack(Boolean(this.cfg.calendar), this.saved)) now = was;
    if (now === was) return;
    if (now && now.kind !== "danger" && !this.values.phone) now = { ...now, needsNumber: true }; // a hidden number
    const pick = (a) => (a ? `${a.choice} ${Number((a.probabilities || {})[a.choice]).toFixed(2)}` : "-");
    this.log.log(`[Moment] ${answers ? `${pick(answers.danger)} / ${pick(answers.wants)}` : "no answer"} → ${now ? now.kind : "back to the workflow"} in ${res ? res.ms : "?"} ms`);
    if (now && (!was || now.kind !== was.kind)) this.reportLine(MOMENT_LINE[now.kind]);
    this.moment = now;
    if (!now) this.position = nextStep(this.flow.steps, this.values, this.done); // a name given meanwhile isn't asked for again
    await this.refreshTools();
    if (this.agent) await Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
  }

  /**
   * Their question answers ours (owner 2026-12-18, "pitch said twice"): the workflow waits on a yes/no question for the
   * person who decides ("Have you got 30 seconds?") and they ask what we do instead. Jev reads whether that question asks
   * for their time or leave to explain and whether they asked what this is about; both = the code saves Yes and walks on,
   * so the reply is the reason for the call, said once. A slow, missing or unsure read changes nothing. Returns false
   * only when the walk reached the workflow's end (the code says that line).
   */
  async readPermission(words) {
    if (!this.permissionByJev || this.ended || !String(words || "").trim()) return true;
    const ask = permissionAsk(this.flow, this.values, this.position && this.position.next, this.cfg.direction);
    if (!ask) return true;
    const res = await this.jev({ conversation: whoConversation(this.lines, words) }, permissionQuestions(ask.question), { timeoutMs: Number(process.env.JEV_WHO_TIMEOUT_MS) || 900 });
    const answers = res && res.ok ? res.answers : null;
    const yes = permissionYes(answers);
    const pick = (a) => (a ? `${a.choice} ${Number((a.probabilities || {})[a.choice]).toFixed(2)}` : "-");
    this.log.log(`[Permission] ${answers ? `${pick(answers.leave)} / ${pick(answers.reply)}` : `no answer (${res && res.error})`} → ${yes ? `yes to ${ask.field}` : "no change"} in ${res ? res.ms : "?"} ms`);
    if (!yes || this.ended) return true;
    this.saved[ask.field] = "Yes";
    this.values[ask.field] = "Yes";
    this.api.report({ type: "saved", field: ask.field, value: "Yes" });
    if (this.advance(`Saved ${ask.field} = Yes.`) === undefined) {
      void this.runPending();
      return false;
    }
    await this.addAlert(permissionHandover(ask.question));
    return true;
  }

  /**
   * The caller speaks another of the agent's languages: carry on in it (auto language switching,
   * owner 2026-12-01). The workflow keeps its place (same steps), its lines now the ones prepared in
   * that language; the model's instructions say to speak it. Returns what the model is told.
   */
  switchLanguage(language) {
    if (language === this.language) return `You're already speaking ${language}.`;
    if (!languagesOf(this.cfg.flow).includes(language)) return `You don't speak ${language} on this call. Keep to ${this.language}.`;
    this.language = language;
    this.flow = flowIn(this.cfg.flow, language);
    this.position = nextStep(this.flow.steps, this.values, this.done);
    this.log.log(`[Call] switched to ${language}`);
    this.api.report({ type: "line", line: { who: "action", text: `Switched to ${language}`, at: Math.round(this.secondsIn()) } });
    if (this.agent) Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
    return `Switched. From now on reply only in ${language}. Carry on where you were: answer what they just said, in ${language}.`;
  }

  /** The person is in the room: start listening and say the welcome. A phone first has to pick up. */
  async start(participant, opts = {}) {
    this.participant = participant;
    this.isPhone = Boolean(opts.phone);
    // A call TO us is already answered: the caller is waiting. Waiting for "active" here deadlocked (2026-12-02:
    // LiveKit only picks an inbound call up once the agent is in it), as forktime-core's agent notes too.
    if (opts.phone && !opts.answered) {
      const pickup = await waitForPickup(this.ctx.room, participant.identity, TIMING.ringMs);
      this.log.log(`[Call] phone ${pickup}`);
      if (pickup !== "answered") return this.finalize("no_answer");
    }
    const room = this.ctx.room;
    // Why the line went (owner's test calls 2026-12-15 dropped mid-call with the voice going sluggish first; the
    // carrier showed LiveKit's side hanging up): LiveKit's disconnect reason (13 SIP trunk failure, 14 connection
    // timeout, 15 media failure…), the SIP attributes, and every change in the line's quality, in the agent's logs.
    room.on("connectionQualityChanged", (quality, p) => {
      if (p && p.identity === participant.identity) this.log.log(`[Call] line quality ${quality} at ${this.secondsIn().toFixed(1)}s`);
    });
    room.on("participantDisconnected", (p) => {
      if (p.identity === participant.identity) {
        const sip = Object.fromEntries(Object.entries(p.attributes || {}).filter(([k]) => k.startsWith("sip.") && !/phoneNumber|number/i.test(k)));
        this.log.log(`[Call] they left at ${this.secondsIn().toFixed(1)}s: reason ${p.disconnectReason ?? "?"} ${JSON.stringify(sip)}`);
      }
      if (p.identity === participant.identity) this.finalize(this.transferred ? "transferred" : "caller_hung_up");
      // Put through, and the person they were put through to hung up: the call is over for the caller too.
      else if (p.identity === TRANSFER_IDENTITY && this.transferred) this.finalize("transferred");
    });
    // They may have gone already (review 2026-12-02: an inbound caller who hangs up in the first second or
    // two, while the call is looked up and set up, left the agent talking to an empty room).
    if (!stillInRoom(room, participant.identity)) {
      this.log.log("[Call] they left before the call started");
      return this.finalize("caller_hung_up");
    }
    // The call's clock starts at pickup, as the recording does: line times are seconds into it.
    this.startedAt = Date.now();
    this.api.report({ type: "answered", atMs: this.startedAt });
    this.api.report({ type: "step", path: this.position.path });
    this.prefetchTimes();
    await this.startSession(participant);
    if (this.ended) return; // they hung up while the session was starting
    if (this.cfg.voicemail) {
      // A phone call we placed: listen first, then answer what picked up (owner 2026-12-04: the welcome said at once
      // went over call screening, and to voicemail greetings). A person hears the welcome when they've said hello;
      // a screener, a voicemail or a menu gets its own reply (screenFirstTurn). Nobody speaks: the welcome anyway.
      this.welcomePending = true;
      this.after(TIMING.listenFirstMs, () => this.welcomeIfQuiet());
      this.after(TIMING.listenFirstMaxMs, () => this.welcomeFallback());
    } else {
      this.after(TIMING.greetingDelayMs, () => {
        this.sayGreeting();
      });
    }
    this.after(this.cfg.maxCallMinutes * 60_000, () => this.onTimeLimit());
  }

  async startSession(participant) {
    const { cfg } = this;
    // All its languages (it may switch), plus English (numbers, emails and names come in English).
    const hints = [...new Set(languagesOf(cfg.flow).flatMap((l) => listenFor(l)))];
    // The instructions' unchanging part is cached (llm-cache.js); the side checks are short and aren't.
    this.llm = new anthropic.LLM({ ...VOICE.llm, apiKey: env.anthropicKey(), client: cachingClient({ apiKey: env.anthropicKey(), thinking: VOICE.llmThinking }) });
    this.sideLlm = new anthropic.LLM({ ...VOICE.sideLlm, apiKey: env.anthropicKey() });
    // Turn detection as on Forktime: LiveKit's text model, on Soniox's words (0.15: an unsure ending waits the longer
    // delay). Its files are baked into the image (the build fails without them); if the plugin won't load, Soniox's own
    // end of turn instead.
    const detector = env.turnDetector();
    let turnDetection = "stt";
    if (detector === "multilingual") {
      try {
        turnDetection = new (require("@livekit/agents-plugin-livekit").turnDetector.MultilingualModel)(0.15);
      } catch (err) {
        this.log.warn(`[Call] text turn model unavailable, using Soniox's end of turn: ${err.message}`);
      }
    } else if (detector === "audio") {
      try {
        turnDetection = new inference.TurnDetector({ version: "v1" });
      } catch (err) {
        this.log.warn(`[Call] audio turn detector unavailable: ${err.message}`);
        turnDetection = new inference.TurnDetector({ version: "v1-mini" });
      }
    }
    this.session = new voice.AgentSession({
      vad: this.vad,
      stt: speechToText({ languages: hints, context: listeningContext(cfg), log: this.log, onBackup: (err) => this.api.report({ type: "backup_hearing", status: err?.statusCode, why: err?.message }) }),
      tts: (() => {
        const setup = voiceSetup(cfg.voice.voiceId, cfg.voice.speed);
        return setup.provider === "fish" ? new fishaudio.TTS(setup.options) : new elevenlabs.TTS(setup.options);
      })(),
      llm: this.llm,
      turnHandling: { turnDetection, endpointing: VOICE.endpointing, interruption: VOICE.interruption, preemptiveGeneration: VOICE.preemptiveGeneration },
      maxToolSteps: VOICE.session.maxToolSteps,
      transcriptionTimeout: VOICE.session.transcriptionTimeout,
      userAwayTimeout: VOICE.session.userAwayTimeoutSec,
      connOptions: { llmConnOptions: { maxRetry: 1, timeoutMs: VOICE.session.llmTimeoutMs }, maxUnrecoverableErrors: 50 },
      ttsTextTransforms: TEXT_FILTERS,
    });

    this.session.on(Events.ConversationItemAdded, (e) => this.onItem(e.item));
    this.session.on(Events.UserStateChanged, (e) => this.onUserState(e.newState));
    this.session.on(Events.UserInputTranscribed, (e) => e && String(e.transcript || "").trim() && this.onWords());
    this.session.on(Events.AgentStateChanged, (e) => this.onAgentState(e.newState));
    this.session.on(Events.FunctionToolsExecuted, () => this.runPending());
    // Every call counts what it used (its cost); PLATFORM_METRICS=1 also logs where each turn's time goes: end of
    // their words → transcript → model → voice.
    this.session.on(Events.MetricsCollected, ({ metrics: m }) => {
      this.usage.add(m);
      if (!process.env.PLATFORM_METRICS) return;
      if (m.type === "eou_metrics") this.log.log(`[Metrics] turn end ${Math.round(m.endOfUtteranceDelayMs)} ms, transcript ${Math.round(m.transcriptionDelayMs)} ms`);
      else if (m.type === "llm_metrics") this.log.log(`[Metrics] model first word ${Math.round(m.ttftMs)} ms, whole ${Math.round(m.durationMs)} ms, prompt ${m.promptTokens} (cached ${m.promptCachedTokens})`);
      else if (m.type === "tts_metrics") this.log.log(`[Metrics] voice first audio ${Math.round(m.ttfbMs)} ms`);
    });
    this.session.on(Events.Error, (e) => this.onSessionError(e));
    // We close the session only after finalize has started; any other close is the room or job going, or an error.
    this.session.on(Events.Close, (e) => this.finalize(this.closedReason(e.error ? "error" : "gone")));

    this.agent = new PlatformAgent(this, { instructions: this.instructions(), tools: this.tools() });
    // Background voices and noise removed from the caller's audio: the phone model for phone calls (as on outreach), the general one for browsers.
    const noiseCancellation = participant.kind === ParticipantKind.SIP ? TelephonyBackgroundVoiceCancellation() : BackgroundVoiceCancellation();
    await this.session.start({
      agent: this.agent,
      room: this.ctx.room,
      inputOptions: { audioSampleRate: 16000, audioNumChannels: 1, noiseCancellation, participantIdentity: participant.identity, closeOnDisconnect: false },
      // Captions go out as soon as the words are known: waiting to sync them with
      // ElevenLabs' timings left playout unfinished (the outreach agent does the same).
      outputOptions: { audioSampleRate: 16000, audioNumChannels: 1, syncTranscription: false },
    });
  }

  /**
   * Words heard (not a cough or the line's noise): the first since the welcome began are timed from the start of the
   * stretch of voice they came in, for checkWelcome. A stretch from before the welcome (the hello it answers) doesn't count.
   */
  onWords() {
    const w = this.welcome;
    if (!w || w.startSec == null || w.callerStartSec != null || this.segmentStartSec == null) return;
    if (this.segmentStartSec >= w.startSec - 0.5) w.callerStartSec = this.segmentStartSec;
  }

  onUserState(state) {
    if (this.userState === "speaking" && state !== "speaking") this.lastSpokeAt = Date.now();
    this.userState = state;
    if (state === "speaking") this.heardSomething = true;
    if (state === "speaking" && this.callerSpeechStart == null) this.callerSpeechStart = this.secondsIn();
    if (state === "speaking") this.segmentStartSec = this.secondsIn(); // this stretch of their voice (onWords)
    if (state === "speaking") this.silences = 0;
    if (state === "speaking" && (this.whoByJev || this.permissionByJev || this.momentsByJev)) jevClient.warm(); // the read after their words finds a warm socket
    if (state === "away") {
      this.onSilence();
      this.armQuietTimer();
    } else this.clearQuietTimer();
  }

  onAgentState(state) {
    this.agentState = state;
    // Our quiet timer only runs while the agent listens: a nudge being said isn't silence.
    if (state === "listening") this.armQuietTimer();
    else this.clearQuietTimer();
    if (state !== "speaking") return;
    if (this.agentSpeechStart == null) this.agentSpeechStart = this.secondsIn();
    if (this.welcome && this.welcome.startSec == null) this.welcome.startSec = this.secondsIn();
    // Anything heard before the agent spoke (a cough, an "mm") isn't the start of their next line.
    if (this.userState !== "speaking") this.callerSpeechStart = null;
  }

  /**
   * A session error. The model failing outright (an error it won't retry, or a timeout after its one
   * retry: `recoverable: false` on an llm_error) would leave the caller in silence: the first time they
   * hear "Sorry, one moment" and the model is asked again; if it fails again before answering, the call
   * ends politely. The SDK's own limit (maxUnrecoverableErrors) is set high so it never closes the session for this.
   */
  onSessionError(e) {
    const err = e && e.error;
    this.log.warn(`[Call] session error: ${(err && err.error && err.error.message) || (err && err.message)}`);
    if (err && err.type === "llm_error" && err.recoverable === false) void this.onModelFailed();
  }

  async onModelFailed() {
    if (this.ended || this.pending || this.transferred || !this.session || (this.screening && this.screening.waiting)) return;
    this.modelFailures += 1;
    const lines = troubleLines(this.language);
    this.log.warn(`[Call] the model didn't answer (${this.modelFailures} in a row)`);
    if (this.modelFailures >= 2) {
      this.api.report({ type: "line", line: { who: "action", text: "The AI model stopped answering: the call was ended", at: Math.round(this.secondsIn()) } });
      this.filed = this.filed && this.filed.summary ? this.filed : { outcome: (this.filed && this.filed.outcome) || "other", summary: "The AI model stopped answering part-way through, so the call was ended." };
      this.pending = { type: "end", goodbye: lines.goodbye, endReason: "agent_ended" };
      return this.runPending();
    }
    this.session.say(lines.moment, { allowInterruptions: true, addToChatCtx: false });
    this.session.generateReply({});
  }

  /**
   * The SDK says "away" only once: it arms its timer only when both sides are "listening", and the user
   * stays "away" after the first one, so after the "still there?" nudge nothing more came and a silent
   * call stayed open to the time limit (~15 min, billed). While they're away and the agent listens, this
   * checks again every userAwayTimeoutSec: the next quiet spell ends the call (three while screening).
   */
  armQuietTimer() {
    this.clearQuietTimer();
    if (this.ended || this.transferred || this.userState !== "away" || this.agentState !== "listening") return;
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null;
      if (this.ended || this.userState !== "away" || this.agentState !== "listening") return;
      void this.onSilence();
      this.armQuietTimer();
    }, VOICE.session.userAwayTimeoutSec * 1000);
  }

  clearQuietTimer() {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
  }

  secondsIn() {
    return this.startedAt ? Math.max(0, (Date.now() - this.startedAt) / 1000) : 0;
  }

  /** `{ usage }` for the `ended` event, or nothing when the call used nothing (it never got going). */
  usageEvent() {
    let voiceProvider = "";
    try {
      voiceProvider = voiceById(this.cfg.flow.agent.voiceId).provider || "";
    } catch {
      // an unknown voice: priced as the default
    }
    const usage = this.usage.toEvent({ model: VOICE.llm.model, voiceProvider });
    return usage ? { usage } : {};
  }

  onItem(item) {
    const who = item && item.role === "assistant" ? "agent" : item && item.role === "user" ? "caller" : null;
    // Delivery cues ([warm], <emphasis>) are for the voice only: the transcript has the words.
    const raw = item && typeof item.textContent === "string" ? item.textContent.trim() : "";
    const text = who === "agent" ? stripSpeechTags(raw) : raw;
    if (!who || !text) return;
    this.agentSpokeLast = who === "agent";
    if (who === "agent" && this.alert) void this.setAlert(""); // said: the instructions go back to normal
    if (who === "agent" && asksForPhoneNumber(text)) this.setAwaitingPhone(true);
    // They've heard it's an AI: later goodbyes leave the note out, the instructions say so (owner 2026-12-18).
    if (who === "agent" && !this.toldAi && toldAi(text)) {
      this.toldAi = true;
      if (this.agent) Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
    }
    if (who === "agent") this.countAsked(text);
    this.lines.push({ who, text });
    if (who === "agent") this.heardRead = this.readHeard().catch(() => undefined);
    // A line is added once it's finished; its time is when it started (the agent's voice, or their voice).
    const started = who === "agent" ? this.agentSpeechStart : this.callerSpeechStart;
    if (who === "agent") this.agentSpeechStart = null;
    else this.callerSpeechStart = null;
    const at = started != null && started <= this.secondsIn() ? started : this.secondsIn();
    this.api.report({ type: "line", line: { who, text: text.slice(0, 4000), at: Math.round(at * 10) / 10 } });
  }

  /**
   * The scripted lines that may come next, against what she has told this person (core heard-line.ts): one she has said
   * in full counts as said, so the workflow goes straight to its question. Word for word needs no read; otherwise Jev
   * decides, while they're still listening. Part of it, unsure, slow or no read: the line is still said.
   */
  async readHeard() {
    const heard = this.lines.slice(this.heardFrom);
    if (this.ended || this.pending || this.moment || !this.flow || !this.position || this.atFrontDesk() || !heard.some((l) => l.who === "caller")) return;
    const skip = (ids) => {
      if (!ids.length || this.ended || this.pending) return;
      for (const id of ids) this.done.add(id);
      this.position = nextStep(this.flow.steps, this.values, this.done);
      this.log.log(`[Heard] ${ids.length} scripted line${ids.length > 1 ? "s" : ""} already told them, not said again`);
      if (this.agent) return Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
    };
    const lines = linesToCheck(this.flow.steps, this.values, this.done, this.position);
    const same = saidInFull(lines, heard);
    await skip(same);
    const rest = lines.filter((l) => !same.includes(l.id));
    if (!rest.length || !this.heardByJev) return;
    const from = this.heardFrom;
    const res = await this.jev({ conversation: heardConversation(heard) }, heardQuestions(rest), { timeoutMs: Number(process.env.JEV_WHO_TIMEOUT_MS) || 900 });
    if (from === this.heardFrom) await skip(heardLines(rest, res && res.ok ? res.answers : null));
  }

  /** What the model is told beside their last words (core `noteForTurn`). */
  noteForTurn() {
    if (!this.position || !this.flow) return "";
    return noteForTurn(this.setupNow(), this.position);
  }

  /** What this reply asked them, counted: one asked its two times is left behind, and the next reply is told (core `asked`). */
  countAsked(reply) {
    if (this.moment) {
      this.moment = countMoment(this.moment, this.saved, [...this.fields.keys()]);
      if (this.agent) Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
      return;
    }
    const before = this.asked;
    const steps = this.flow.steps;
    this.asked = countAsked(before, this.position, steps, reply);
    if (this.asked === before) return;
    const after = (id) => nextStep(steps, this.values, new Set([...this.done, id]));
    const leave = toLeave(this.asked, steps, this.position, this.values, this.done, after, ({ next }) => next.kind === "ask" || (next.kind === "action" && this.isBookingStep(next.step)));
    const { next } = this.position;
    for (const id of leave) this.done.add(id);
    if (leave.length) this.log.log(`[Call] asked ${ASK_LIMIT} times, going on without: ${leftOut(steps, this.done, this.values).join(", ")}`);
    if (next.kind === "ask" && leave.includes(next.step.id)) this.advance("");
    if (this.agent) Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
  }

  setAwaitingPhone(enabled) {
    if (this.awaitingPhone === enabled || !this.session) return;
    this.awaitingPhone = enabled;
    this.session.updateOptions({ turnHandling: { endpointing: enabled ? VOICE.phoneEndpointing : VOICE.endpointing } });
  }

  /** Keep listening if a pause split a phone number into separate turns (from the outreach agent). */
  acceptCallerTurn(message) {
    if (!this.awaitingPhone) return true;
    const text = message.textContent.trim();
    const pause = text.match(/\b(?:wait (?:a |one )?(?:second|sec|moment)|give me (?:a |one )?(?:second|sec|moment)|hold on)\b/i);
    const answer = pause ? text.replace(pause[0], "").trim() : text;
    if (pause && !/\d|\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/i.test(answer)) {
      this.onItem({ role: "user", textContent: text });
      return false;
    }
    const combined = [...this.phoneFragments, answer].join(" ").trim();
    if (isIncompletePhoneReply(combined)) {
      if (answer) this.phoneFragments.push(answer);
      return false;
    }
    if (this.phoneFragments.length) message.content = [combined];
    this.phoneFragments = [];
    this.setAwaitingPhone(false);
    return true;
  }

  tools() {
    const { cfg } = this;
    // On a call where Jev decides who's on the line, the model can't note it (two deciders disagreed).
    // At the front desk, note offers only its own fields (Haiku 4.5 noted the owner side's "owner_available" with staff).
    const desk = this.atFrontDesk();
    this.toolsAtDesk = desk;
    this.toolsMoment = this.moment ? this.moment.kind : null;
    const keys = this.moment ? momentFields(this.moment, this.fields.keys()) : [...this.fields.keys()].filter((k) => !(this.whoByJev && k === MODE_FIELD) && (!desk || FRONT_DESK_FIELDS.includes(k) || k === MODE_FIELD));
    const tools = {
      end_call: llm.tool({
        description: END_CALL_TOOL,
        parameters: z.object({
          goodbye: z.string().describe(goodbyeWords(cfg.callBackBy)),
          outcome: z.enum(cfg.outcomes).describe("How the call ended."),
          summary: z.string().describe("Two short factual sentences: who you spoke to and what happened."),
          do_not_call: z.boolean().optional().describe("True only when they asked not to be called again."),
          call_back_in_minutes: z.number().optional().describe("They asked to be called back after a length of time: how many minutes from now (\"in an hour\" = 60)."),
          call_back_at: z.string().optional().describe(CALL_BACK_AT),
        }),
        execute: async ({ goodbye, outcome, summary, do_not_call, call_back_in_minutes, call_back_at }) => {
          // The workflow's own ending is already waiting (after a booking, its reply first): it stays. The owner's prod
          // call 2026-12-18: in that reply the model called end_call with "Thanks again, and I'll see you Monday!", which
          // was said instead of the workflow's closing line and filed over its outcome.
          if (this.pending && this.pending.workflow) {
            this.log.log("[Call] end_call ignored: the workflow's ending is next");
            return undefined;
          }
          if (!mayEnd(this.moment)) return undefined; // someone in danger isn't hung up on (core moments.ts)
          this.filed = { outcome, summary };
          if (do_not_call) this.doNotCall = true;
          const callBack = callBackOf({ in_minutes: call_back_in_minutes, at: call_back_at }, theirToday(this.cfg));
          if (callBack) this.callBack = callBack;
          // A voicemail the first line check missed (a short greeting): filed as one, so a campaign tries again
          // (and leaves its message) instead of counting the person as reached.
          this.pending = { type: "end", goodbye, endReason: outcome === "voicemail" ? "voicemail" : "agent_ended" };
          return undefined;
        },
      }),
    };
    if (keys.length) {
      const days = keys.some((k) => this.fields.get(k) && this.fields.get(k).type === "date");
      tools.note = llm.tool({
        description:
          "Save something they actually said: the answer to the current question, a later question answered early, a changed answer, or something to listen for. Never save a question you are asking. " +
          "The result says what to say next, unless you've already said it (see Right now).",
        parameters: z.object({
          field: z.enum(keys).describe("Which field."),
          value: z.string().describe(days ? NOTE_VALUE + NOTE_DAY : NOTE_VALUE),
          ...(days ? { been: z.boolean().describe(NOTE_BEEN) } : {}),
        }),
        execute: async ({ field, value, been }, opts) => this.note(field, value, opts && opts.toolCallId, been),
      });
    }
    const others = languagesOf(cfg.flow).slice(1);
    if (others.length) {
      const all = languagesOf(cfg.flow);
      tools.switch_language = llm.tool({
        description: switchDescription(all),
        parameters: z.object({ language: z.enum(all).describe("The language to speak from now on.") }),
        execute: async ({ language }) => this.switchLanguage(language),
      });
    }
    if (cfg.calendar) Object.assign(tools, this.calendarTools());
    const transfer = transferTool(this);
    if (transfer) tools.transfer_call = transfer;
    const message = messageTool(this);
    if (message) tools.send_message = message;
    const referral = referralTool(this);
    if (referral) tools.save_referral = referral;
    if (cfg.knowledge.searchable) {
      tools.search_knowledge = llm.tool({
        description: "Look up facts about the business (hours, prices, policies, services) before answering a question about them.",
        parameters: z.object({ question: z.string().describe("What they asked, as a short search.") }),
        execute: async ({ question }) => {
          try {
            const { passages } = await this.api.search(question);
            if (!passages.length) return "Nothing about that in the documents. Say plainly you don't have that detail.";
            return passages.map((p) => `[${p.docName}${p.heading ? ` · ${p.heading}` : ""}] ${p.text}`).join("\n\n");
          } catch (err) {
            this.log.warn(`[Call] search failed: ${err.message}`);
            return "The documents can't be searched right now. Say plainly you don't have that detail.";
          }
        },
      });
    }
    // At the front desk (staff, before the decider) only note and end_call do anything: the knowledge search, booking,
    // texts and putting through are for the decider's side, so staff get nothing from them (owner 2026-12-17).
    for (const [name, t] of Object.entries(tools)) {
      if (name === "end_call" || name === "note" || typeof t.execute !== "function") continue;
      const run = t.execute;
      t.execute = async (...args) => (this.moment && name !== "switch_language" ? MOMENT_REFUSAL : this.atFrontDesk() ? FRONT_DESK_REFUSAL : run(...args));
    }
    return tools;
  }

  /** Leaving the front desk: note gets every field back (same tool names, so nothing is added to the history). */
  refreshTools() {
    if (!this.agent || (this.toolsAtDesk === this.atFrontDesk() && this.toolsMoment === (this.moment ? this.moment.kind : null))) return Promise.resolve();
    return Promise.resolve(this.agent.updateTools?.(this.tools())).catch((err) => this.log.warn(`[Call] updateTools failed: ${err.message}`));
  }

  /** Still with whoever picked up before the decider, on a call we placed (front-desk.ts). */
  atFrontDesk() {
    return atFrontDesk(this.flow, this.values, this.cfg.direction);
  }

  /** Staff went to get the decider and nobody has said otherwise: the agent holds without "are you still there?". */
  holdingForDecider() {
    return this.atFrontDesk() && this.values[DECIDER_COMING] === "Yes" && !this.values[DECIDER_NAME] && !this.values[DECIDER_TIME];
  }

  /** A Book step on the calendar this call books into: it waits for the caller to pick a time. */
  isBookingStep(step) {
    return Boolean(this.cfg.calendar && isLiveBooking(step, this.cfg.calendar.provider));
  }

  /** A Transfer step to one of the agent's people: the workflow waits there, like a Book step, for transfer_call. */
  isTransferStep(step) {
    return Boolean(transferOfStep(step, this.cfg.flow.transfers));
  }

  /** A Text step that sends one of the agent's messages: the workflow waits there for send_message. */
  isMessageStep(step) {
    return Boolean(messageOfStep(step, this.cfg.flow.messages));
  }

  /**
   * send_message: the API sends it and answers in words (sent, or why not); the line goes on the transcript. At a
   * Text step for that message, a send (or "skip", or a refusal) finishes the step and the workflow carries on.
   */
  async requestMessage(id, email, number) {
    const m = (this.cfg.flow.messages || []).find((x) => x.id === id);
    const atStep = () => {
      const { next } = this.position;
      return next.kind === "action" && this.isMessageStep(next.step) && (id === "skip" || next.step.messageId === id);
    };
    if (id === "skip") return atStep() ? this.finishMessageStep("Not sent: they didn't want it.", false) : undefined;
    if (!m) return "There's no message with that id. Carry on.";
    let res;
    try {
      res = await this.api.message(id, (email || "").trim(), (number || "").trim());
    } catch (err) {
      this.log.warn(`[Call] send_message failed: ${err.message}`);
      res = { sent: false, line: `Not sent: the ${m.channel === "email" ? "email" : "text"} "${m.name}" (couldn't reach the server)`, text: "It couldn't be sent just now. Tell them plainly." };
    }
    if (res.line) this.api.report({ type: "line", line: { who: "action", text: res.line, at: Math.round(this.secondsIn()) } });
    if (res.sent) this.api.report({ type: "action", action: m.channel === "email" ? "emailed" : "texted" });
    // Waiting for an address or a number (none yet, or not a whole one): the step stays until they give it.
    const waiting = !res.sent && !res.line;
    if (atStep() && !waiting) return this.finishMessageStep(res.text, res.sent);
    return res.text;
  }

  /** save_referral: the API saves the number as a contact (and queues a call on a campaign call); the line goes on the transcript. */
  async requestReferral(r) {
    let res;
    try {
      res = await this.api.referral(r);
    } catch (err) {
      this.log.warn(`[Call] save_referral failed: ${err.message}`);
      res = { saved: false, line: `Not saved: ${r.phone} for ${r.name || "the person they named"} (couldn't reach the server)`, text: "It couldn't be saved just now. Thank them and say you've noted it; don't promise a call." };
    }
    if (res.line) this.api.report({ type: "line", line: { who: "action", text: res.line, at: Math.round(this.secondsIn()) } });
    return res.text;
  }

  /** The workflow is waiting at a Text step: it's done (sent or not), so carry on. */
  finishMessageStep(prefix, sent) {
    const { next } = this.position;
    if (next.kind !== "action" || !this.isMessageStep(next.step)) return prefix;
    for (const s of this.position.say) this.done.add(s.id);
    this.done.add(next.step.id);
    // Yes / No for a decision after it (core MESSAGE_SENT): the ending never says a text is coming when it isn't.
    this.values[MESSAGE_SENT] = this.saved[MESSAGE_SENT] = sent ? "Yes" : "No";
    this.api.report({ type: "saved", field: MESSAGE_SENT, value: this.values[MESSAGE_SENT] });
    return this.advance(prefix);
  }

  /**
   * transfer_call: someone on the list who's taking calls now is put through once this reply has been said (runPending
   * → runTransfer); otherwise the model is told why not. "skip" finishes a Transfer step they didn't want.
   */
  requestTransfer(to, say, reason) {
    if (to === "skip") return this.finishTransferStep("Not put through: they didn't want it.") ?? undefined;
    if (this.pending || this.transferred) return "You're already putting them through. Say nothing more.";
    const target = (this.cfg.flow.transfers || []).find((t) => t.id === to);
    if (!target) return "There's nobody by that id to put them through to. Carry on.";
    const zone = this.cfg.flow.timezone || this.cfg.zone || "UTC";
    if (!transferOpen(target, zone)) {
      const words = transferFailedWords(target.name, "closed", nextOpenWords(target, zone));
      this.api.report({ type: "line", line: { who: "action", text: notPutThroughLine(target.name, "closed"), at: Math.round(this.secondsIn()) } });
      return this.finishTransferStep(words) ?? words;
    }
    this.pending = { type: "transfer", target, say: (say || "").trim(), reason: (reason || "").trim() };
    return undefined;
  }

  /** The workflow is waiting at a Transfer step: it's done (put through or not), so carry on. Null when it isn't there. */
  finishTransferStep(prefix) {
    const { next } = this.position;
    if (next.kind !== "action" || !this.isTransferStep(next.step)) return null;
    for (const s of this.position.say) this.done.add(s.id);
    this.done.add(next.step.id);
    return this.advance(prefix);
  }

  /**
   * Put them through (runPending, once the agent has finished its sentence). The line is said and can't be talked
   * over; while it rings, what they say goes on the transcript unanswered. Picked up: the agent stays quiet from here
   * and the call ends when either side hangs up (an hour at most). Not picked up: the agent says so and carries on.
   */
  async runTransfer(action) {
    const { target } = action;
    this.hangingUp = true;
    if (action.say) {
      const handle = this.session.say(action.say, { allowInterruptions: false });
      await handle.waitForPlayout().catch(() => undefined);
    }
    if (this.ended) return;
    this.api.report({ type: "line", line: { who: "action", text: `Putting the call through to ${target.name}`, at: Math.round(this.secondsIn()) } });
    let res;
    try {
      res = await this.api.transfer(target.id, action.reason);
    } catch (err) {
      this.log.warn(`[Call] transfer failed: ${err.message}`);
      res = { ok: false, why: "failed" };
    }
    if (this.ended) return;
    if (res && res.ok) {
      this.log.log(`[Call] put through to ${target.name}`);
      this.transferred = target;
      this.filed = { outcome: "transferred", summary: (this.filed && this.filed.summary) || null };
      this.clearQuietTimer();
      this.api.report({ type: "line", line: { who: "action", text: `Put through to ${target.name}`, at: Math.round(this.secondsIn()) } });
      this.api.report({ type: "action", action: "transferred" });
      this.after(TRANSFER_MAX_SEC * 1000, () => this.finalize("transferred"));
      return;
    }
    const why = (res && res.why) || "failed";
    this.log.log(`[Call] not put through to ${target.name}: ${why}`);
    this.api.report({ type: "line", line: { who: "action", text: notPutThroughLine(target.name, why), at: Math.round(this.secondsIn()) } });
    this.hangingUp = false;
    const words = transferFailedWords(target.name, why, res && res.back);
    const next = this.finishTransferStep(words);
    if (this.pending && this.pending.type === "end") {
      // The workflow ends after the Transfer step: say why first, then its closing line.
      this.pending.afterReply = true;
      this.session.generateReply({ instructions: `${words} Don't say goodbye: the system says it next.` });
      return this.runPending();
    }
    this.session.generateReply({ instructions: next || words });
  }

  /** A CRM step on a connected CRM (GoHighLevel, Twenty): it really saves, test calls included. */
  isCrmStep(step) {
    return step.kind === "action" && step.action === "crm" && Boolean(step.integration) && (this.cfg.crms || []).includes(step.integration);
  }

  /** Save in the background (the call doesn't wait); the transcript gets what happened. */
  runCrmStep(step, detail) {
    const name = integrationName(step.integration);
    this.track(Promise.resolve()
      .then(() => this.api.saveToCrm(step.integration, { ...this.saved }))
      .then((r) => this.api.report({ type: "line", line: { who: "action", text: `${detail ? `${detail}: ` : ""}${(r && r.text) || `saved to ${name}`}`, at: Math.round(this.secondsIn()) } }))
      .catch((err) => {
        this.log.warn(`[Call] CRM save failed: ${err.message}`);
        this.api.report({ type: "line", line: { who: "action", text: `${name}: couldn't save (${err.message.slice(0, 120)})`, at: Math.round(this.secondsIn()) } });
      }));
    return { line: null, tag: "crm", tell: `Saved to ${name}. Don't mention it; carry on.` };
  }

  /** The workflow is waiting at a Book step: it's done (booked or declined), so carry on. */
  finishBookingStep(prefix, booked, when = "") {
    const { next } = this.position;
    if (next.kind !== "action" || !this.isBookingStep(next.step)) return null;
    for (const s of this.position.say) this.done.add(s.id);
    this.done.add(next.step.id);
    // "booked" (Yes / No) for a decision after the Book step (core BOOKED_FIELD): a skipped booking never reaches "you're all set".
    this.saved.booked = booked ? "Yes" : "No";
    this.values.booked = this.saved.booked;
    // And the time it booked, in words, for the confirmation line ({booked_time}, core BOOKED_TIME).
    this.values.booked_time = booked ? when : "";
    this.api.report({ type: "saved", field: "booked", value: this.saved.booked });
    return this.advance(prefix);
  }

  calendarTools() {
    const { cfg } = this;
    const name = cfg.calendar.name;
    const tools = {
      check_times: llm.tool({
        description: `Get free times from ${name}, from today or from a day they asked about. Say a few words first (like "Let me check what's free").`,
        parameters: z.object({ from: z.string().optional().describe(TIMES_FROM) }),
        execute: async ({ from }) => {
          try {
            const day = noteDate(from || "", todayOf(cfg)) || undefined;
            // The next free times were fetched when the call was answered: no wait on the calendar.
            if (!day && this.timesFetch && (await this.timesFetch) && this.freeTimes) return `${this.freeTimes}\n${OFFER_TIMES}`;
            const { text } = await this.api.freeTimes(day);
            return `${text}\n${OFFER_TIMES}`;
          } catch (err) {
            this.log.warn(`[Call] check_times failed: ${err.message}`);
            return "The calendar can't be checked right now. Say the team will confirm a time with them.";
          }
        },
      }),
      book_time: llm.tool({
        description: `Book the time they picked in ${name}. Only after they've agreed to a day and time from check_times.`,
        parameters: z.object({
          start: z.string().describe("The exact value in brackets after the time they picked, from check_times."),
          name: z.string().describe("The name to book under: the person's full name as they gave it."),
          email: z.string().optional().describe(BOOK_EMAIL),
        }),
        // Tracked: its line and "booked" are still reported when they hang up while it runs (closeCall waits for it).
        execute: ({ start, name: who, email }) =>
          this.track(
            (async () => {
              let res;
              try {
                res = await this.api.book({ start, name: who, ...(email ? { email } : {}) });
              } catch (err) {
                this.log.warn(`[Call] book_time failed: ${err.message}`);
                res = { ok: false, text: "The calendar didn't answer. Say the team will confirm the time with them." };
              }
              if (!res.ok && res.final) {
                // No time would get through (owner's test call 2026-12-18): the booking step ends as not booked, so
                // the workflow takes its not-booked path instead of the agent improvising ("You're all set").
                const then = this.finishBookingStep("Not booked.", false);
                if (then === undefined) return undefined; // the workflow's not-booked ending is said by the code
                return then ? `${res.text}\n\n${then}` : res.text;
              }
              if (!res.ok) {
                this.dropTimes(); // that time may have gone: the next check_times asks the calendar again
                return res.text;
              }
              this.api.report({ type: "line", line: { who: "action", text: `Booked in ${name}: ${res.line || res.when}${cfg.test ? " (test call, really booked)" : ""}`, at: Math.round(this.secondsIn()) } });
              this.api.report({ type: "action", action: "booked" });
              const then = this.finishBookingStep(`Booked: ${res.when}.`, true, res.when);
              if (then === undefined) {
                // The workflow ends. One reply first, for anything they asked while agreeing the time (owner
                // 2026-12-04: it was never answered), then runPending says the closing line.
                if (this.pending) this.pending.afterReply = true;
                return ANSWER_AFTER_BOOKING;
              }
              return then || `Booked: ${res.when}. Tell them it's booked, in a few words, then carry on.`;
            })(),
          ),
      }),
    };
    const changeLine = (text) => this.api.report({ type: "line", line: { who: "action", text: `${text}${cfg.test ? " (test call, really changed)" : ""}`, at: Math.round(this.secondsIn()) } });
    tools.find_booking = llm.tool({
      description: `Look up the caller's upcoming bookings in ${name}, when they want to check, move or cancel one. Say a few words first.`,
      parameters: z.object({}),
      execute: async () => {
        try {
          return (await this.api.myBookings()).text;
        } catch (err) {
          this.log.warn(`[Call] find_booking failed: ${err.message}`);
          return "The calendar can't be checked right now. Say the team will help with their booking.";
        }
      },
    });
    // move/cancel are tracked like book_time, so a change finishing as they hang up is still on the transcript.
    const changeAndReport = async (change) => {
      if (change.change === "move") {
        const { id, start } = change;
        const res = await this.api.changeBooking({ change: "move", id, start }).catch((err) => ({ ok: false, text: `The calendar didn't answer (${err.message.slice(0, 80)}). Say the team will sort it out.` }));
        if (res.ok) changeLine(`Moved in ${name} to ${res.line || res.when}`); // line: both clocks by name (the API, 2026-12-18)
        return res.ok ? `${res.text} Tell them, in a few words.` : res.text;
      }
      const { id, reason } = change;
      const res = await this.api.changeBooking({ change: "cancel", id, reason }).catch((err) => ({ ok: false, text: `The calendar didn't answer (${err.message.slice(0, 80)}). Say the team will sort it out.` }));
      if (res.ok) changeLine(`Cancelled a booking in ${name}${reason ? ` (${reason})` : ""}`);
      return res.ok ? `${res.text} Tell them it's cancelled, in a few words.` : res.text;
    };
    tools.move_booking = llm.tool({
      description: "Move one of their bookings (from find_booking) to a free time (from check_times), after they've agreed to the new day and time.",
      parameters: z.object({ id: z.string().describe("The booking's value in brackets, from find_booking."), start: z.string().describe("The new time's value in brackets, from check_times.") }),
      execute: ({ id, start }) => this.track(changeAndReport({ change: "move", id, start })),
    });
    tools.cancel_booking = llm.tool({
      description: "Cancel one of their bookings (from find_booking), only after they've clearly said to cancel it and you've repeated which one.",
      parameters: z.object({ id: z.string().describe("The booking's value in brackets, from find_booking."), reason: z.string().describe("Why, in a few words, if they said.") }),
      execute: ({ id, reason }) => this.track(changeAndReport({ change: "cancel", id, reason })),
    });
    if (hasLiveBookingStep(cfg.flow.steps, cfg.calendar.provider)) {
      tools.skip_booking = llm.tool({
        description: "They don't want to book a time now. The workflow then carries on.",
        parameters: z.object({ reason: z.string().describe("Why, in a few words.") }),
        execute: async ({ reason }) => {
          this.api.report({ type: "line", line: { who: "action", text: `No booking: ${reason}`, at: Math.round(this.secondsIn()) } });
          const then = this.finishBookingStep(`Not booked (${reason}).`, false);
          return then === null ? "Fine. Carry on where you were." : then;
        },
      });
    }
    return tools;
  }

  /** A noted answer: check it, save it, move the workflow on, and tell the model what's next. */
  note(field, value, toolCallId, been) {
    if (this.moment) {
      const text = String(value || "").trim().slice(0, 500);
      if (!text || !momentFields(this.moment, this.fields.keys()).includes(field)) return MOMENT_REFUSAL;
      const own = ownName(this.moment, field, text, this.values.agent, this.fields.keys());
      if (own) return own;
      this.saved[field] = text;
      this.values[field] = text;
      this.api.report({ type: "saved", field, value: text });
      if (this.agent) Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
      return alreadyAsked(this.replyText) ? undefined : `Saved. ${momentStep(this.setupNow())}`;
    }
    const def = this.fields.get(field);
    if (!def) return `There's no field "${field}".`;
    if (this.atFrontDesk() && !FRONT_DESK_FIELDS.includes(field) && field !== MODE_FIELD) return FRONT_DESK_REFUSAL;
    // Asked its two times with no clear answer: the workflow goes on without it (core `asked`).
    if (givesUp(this.asked, this.position, field, value)) {
      this.done.add(this.position.next.step.id);
      this.log.log(`[Call] ${field}: no clear answer after ${ASK_LIMIT} tries, moved on`);
      return this.advance("Fine, leave that one.");
    }
    const checked = noteValue(def, value, todayOf(this.cfg), been);
    // A refused note in a reply that has already asked them something (Haiku 4.5 asked "Have you got 30 seconds?" and
    // noted "waiting for answer", local test 2026-12-17): the reason would start a second round ("I'm waiting for your
    // answer…") over their chance to answer. Nothing comes back; their answer comes next turn.
    if (!checked.ok) return alreadyAsked(this.replyText) ? undefined : checked.reason;
    // Asked and answered by the model in one reply: not saved, and nothing comes back, so the call waits for them. The
    // note leaves the conversation too: left in, the model took it as saved and never noted their real yes (8 of 8).
    if (notAnsweredYet(this.asked, this.position, this.flow.steps, field, this.replyText)) {
      if (toolCallId) this.tooSoon.add(toolCallId);
      this.log.log(`[Call] ${field}: noted before they answered, left open`);
      return undefined;
    }
    this.saved[field] = checked.value;
    this.values[field] = checked.value;
    this.api.report({ type: "saved", field, value: checked.value });
    if (field === MODE_FIELD) {
      this.heardFrom = this.lines.length; // someone else heard what was said before
      this.refreshTools();
    }
    // Who they're talking to changes which side of the workflow runs, so it moves the workflow like an answer
    // (owner's test call 2026-12-15: "Carry on where you were" after the owner came on left the staff side's
    // lines in the instructions, and the owner heard the staff line again instead of the offer).
    // The front desk's own fields: its Right now moves on (a name, then a time, then the goodbye), nothing else does.
    if (FRONT_DESK_FIELDS.includes(field) && this.atFrontDesk()) {
      Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
      if (field === DECIDER_COMING) return this.replyText.trim() ? undefined : HOLD_RESULT;
      return alreadyAsked(this.replyText) ? undefined : `Saved. ${frontDeskNow(this.flow, this.values)}`;
    }
    const isWorkflowField = def.from === "step" || field === MODE_FIELD;
    // One question, then wait (owner's test call 2026-12-03: "the agent asks something and then continues speaking").
    // A tool result makes the model speak again. If this reply has already asked the caller something, a second
    // round would talk over their chance to answer ("…Have you got thirty seconds?" then at once "Let me ask that
    // properly: are you the owner?"), so nothing comes back and the call waits for them.
    const asked = alreadyAsked(this.replyText);
    if (!isWorkflowField) return asked ? undefined : `Saved ${field}. Carry on where you were.`;
    const ahead = this.ahead;
    const moved = this.advance(`Saved ${field} = ${checked.value}.`);
    // The owner who picked up and said "speaking" has heard the welcome: no second "Hi, it's Ava from …" (2026-12-15).
    const result = moved !== undefined && field === MODE_FIELD ? `${moved} ${SWITCH_NOTE}` : moved;
    // The model already asked the next question in this reply (it was shown ahead): nothing more to say,
    // so no second model round. If it only noted, the result tells it what to say, as before.
    const known = ahead && ahead.field === field && ahead.cases.find((c) => c.when === checked.value || c.when === "any answer");
    const oneRound = result !== undefined && known && known.then.kind === "ask" && askedInReply(this.replyText, known.then.question);
    if (process.env.PLATFORM_METRICS) this.log.log(`[Note] ${field}=${checked.value} ${oneRound ? "one round" : result === undefined ? "ending" : asked ? "waits (already asked something)" : "second round"} (said: ${JSON.stringify(this.replyText.slice(0, 80))})`);
    // The same when it asked something other than the next workflow question (a confirmation, its own wording the
    // check above didn't recognise): they answer that first; the next turn's instructions hold the workflow's line.
    return oneRound || asked ? undefined : result;
  }

  /** Walk the workflow on from here: run actions in code, stop at a question or the ending. */
  advance(prefix) {
    // What the model was last told to say has been said by now.
    for (const s of this.position.say) this.done.add(s.id);
    const parts = [prefix];
    const say = [];
    for (let guard = 0; guard < 50; guard++) {
      this.position = nextStep(this.flow.steps, this.values, this.done);
      const { next } = this.position;
      say.push(...this.position.say.map((s) => s.text));
      if (next.kind !== "action" || this.isBookingStep(next.step) || this.isTransferStep(next.step) || this.isMessageStep(next.step)) break;
      for (const s of this.position.say) this.done.add(s.id);
      this.done.add(next.step.id);
      const result = this.isCrmStep(next.step) ? this.runCrmStep(next.step, next.detail) : runAction(next.step, next.detail, this.cfg.test, this.cfg.connected || []);
      if (result.line) this.api.report({ type: "line", line: { who: "action", text: result.line, at: Math.round(this.secondsIn()) } });
      if (result.tag) this.api.report({ type: "action", action: result.tag });
      parts.push(result.tell);
    }
    this.api.report({ type: "step", path: this.position.path });
    const { next } = this.position;

    if (next.kind === "end") {
      for (const s of this.position.say) this.done.add(s.id);
      this.filed = { outcome: next.step.outcome || "done", summary: null };
      this.workflowEnded = true;
      this.pending = { type: "end", workflow: true, goodbye: [...say, next.text].filter(Boolean).join(" ") };
      return undefined; // the ending is spoken by the call, not the model
    }
    Promise.resolve(this.agent.updateInstructions(this.instructions())).catch(() => undefined);
    // React to what they said before the workflow's lines (REACT_FIRST: without it the model read them word for word).
    if (say.length || next.kind === "ask") parts.push(REACT_FIRST);
    if (say.length) parts.push(sayNow(say));
    const target = next.kind === "action" ? transferOfStep(next.step, this.cfg.flow.transfers) : null;
    const message = next.kind === "action" ? messageOfStep(next.step, this.cfg.flow.messages) : null;
    if (target) parts.push(`Then: ${transferNow(target)}`);
    else if (message) parts.push(`Then: ${messageNow(message)}`);
    else if (next.kind === "action") parts.push(`Then: ${bookNow(this.freeTimes)}`);
    else if (next.kind === "ask") parts.push(`${thenAsk({ ...this.cfg, flow: this.flow, freeTimes: this.freeTimes || null }, next.step, next.question)} ${knownDetailsCheck(this.values, this.cfg.direction === "inbound", this.cfg.flow.messages)}`.trim());
    else parts.push("The workflow has no more steps. Help with anything else they need, then call end_call.");
    return parts.join(" ");
  }

  /**
   * The closing line or a transfer is waiting to be spoken by the code: the model says nothing more. LiveKit asks it for
   * another reply when ANY tool of a round returned words, so an answer noted and a text sent in one round (the second
   * ending the workflow) had her say "Done, it's on its way" right before the closing line said it again (owner's call
   * 2026-12-30). A booking's one more reply (`afterReply`) is wanted.
   */
  codeSpeaksNext() {
    return Boolean(this.pending && !this.pending.afterReply);
  }

  /** What a tool asked for runs here, once the agent has finished its sentence. */
  async runPending() {
    const action = this.pending;
    if (!action || action.running || this.ended) return;
    action.running = true;
    if (action.afterReply) {
      // book_time's result gave the model one more reply (an answer to anything they asked): let it be thought of
      // and spoken before the closing line. What they say meanwhile goes on the transcript unanswered.
      this.hangingUp = true;
      await sleep(400);
      for (let waited = 0; this.agentState !== "listening" && waited < 15_000; waited += 100) await sleep(100);
    }
    await sleep(200);
    for (let waited = 0; this.agentState === "speaking" && waited < 10_000; waited += 100) await sleep(100);
    if (this.ended) return;
    if (action.type === "transfer") {
      this.pending = null;
      return this.runTransfer(action);
    }
    // The goodbye can't be talked over and the call always ends after it (review 2026-12-02: an interrupted
    // goodbye left the call open with its outcome, do-not-call and call-back already decided). Anything
    // they say meanwhile goes on the transcript unanswered (PlatformAgent.onUserTurnCompleted).
    this.hangingUp = true;
    // The model sometimes says its goodbye in the reply that calls end_call AND puts it in `goodbye` (Haiku 5.5, the
    // owner's call 2026-12-16: "…I'm Sara, an AI assistant for Fork Time." twice). Said already: not again.
    // They've already heard it's an AI (a goodbye talked over, the welcome): not again (owner's call 2026-12-18).
    const goodbye = action.goodbye && this.toldAi && !toldAi(this.replyText || "") ? withoutAiNote(action.goodbye) : action.goodbye;
    if (goodbye && !saidAlready(this.replyText, action.goodbye)) {
      const handle = this.session.say(goodbye, { allowInterruptions: false });
      await handle.waitForPlayout().catch(() => undefined);
    }
    await sleep(TIMING.hangupDelayMs);
    return this.finalize(action.endReason || "agent_ended");
  }

  async onSilence() {
    if (this.ended || this.pending || this.transferred || this.hangingUp || this.userState === "speaking") return;
    this.silences += 1;
    // Waiting for the person behind call screening: no "are you still there?" to the assistant.
    if (this.screening && this.screening.waiting) {
      if (this.silences >= 3) return this.finalize("agent_ended");
      return;
    }
    // Holding while staff get the decider (owner 2026-12-17: "Are you still there?" into a hold): quiet, up to
    // HOLD_SILENCES quiet spells (about three minutes), then the call ends.
    if (this.holdingForDecider()) {
      if (this.silences >= HOLD_SILENCES) return this.finalize("agent_ended");
      return;
    }
    if (this.silences >= 2) return this.finalize("agent_ended");
    if (this.awaitingPhone) {
      this.phoneFragments = [];
      return this.session.generateReply({ instructions: "Ask once for the full phone number. Then wait for the answer." });
    }
    this.session.generateReply({ instructions: NUDGES.stillThere });
  }

  onTimeLimit() {
    // Put through to a person: their conversation isn't ours to cut short (it ends an hour after the pickup).
    if (this.ended || this.transferred) return;
    if (this.userState !== "speaking") this.session.generateReply({ instructions: NUDGES.timeLimit });
    this.after(TIMING.timeLimitGraceMs, () => this.finalize("agent_ended"));
  }

  /**
   * Close the call once, whatever ended it: hang up, file it, then leave. A second
   * caller (the shutdown callback when the room goes) gets the same promise, so the
   * job waits for the call to be filed before it exits.
   */
  finalize(endReason) {
    if (!this.finalizing) this.finalizing = this.closeCall(endReason);
    return this.finalizing;
  }

  async closeCall(endReason) {
    this.ended = true;
    if (this.transferred) endReason = "transferred";
    for (const t of this.timers) clearTimeout(t);
    this.clearQuietTimer();
    // A phone call: hang the phone up now (owner 2026-11-28: the page said "call ended" but the phone
    // stayed connected to an empty room). Deleting the room ends it for everyone; filing goes on.
    // Put through on a browser test call: the person's phone is hung up with the room too.
    if ((this.isPhone || this.transferred) && typeof this.ctx.deleteRoom === "function") await this.ctx.deleteRoom().catch((err) => this.log.warn(`[Call] hang-up: ${err.message}`));
    // A booking or CRM save still running (they hung up during book_time): its line and action go before the end.
    await this.settleInflight();
    if (this.phoneFragments.length) this.onItem({ role: "user", textContent: this.phoneFragments.join(" ") });
    const lines = this.lines;
    const missing = stillMissing(this.cfg.schema, this.saved, this.cfg.flow.steps, Boolean(this.workflowEnded));
    let filed = this.filed;
    if ((!filed || !filed.summary || missing.length) && lines.some((l) => l.who === "caller")) {
      const t = Date.now();
      // An agent that books: whether a booking really went through (the transcript alone can't say).
      const booking = this.cfg.calendar ? { booked: this.saved.booked === "Yes", when: this.values.booked_time || "" } : null;
      const wrapped = await wrapUp({ llmModel: this.sideModel(), lines, cfg: this.cfg, fields: missing, ChatContext: llm.ChatContext, booking, log: this.log });
      this.log.log(`[Call] wrap-up ${wrapped ? "done" : "gave nothing"} in ${Date.now() - t} ms`);
      if (wrapped) {
        for (const [k, v] of Object.entries(wrapped.data)) {
          const def = this.fields.get(k);
          const checked = def && noteValue(def, v, todayOf(this.cfg), wrapped.been.includes(k));
          if (checked && checked.ok) this.api.report({ type: "saved", field: k, value: checked.value });
        }
        filed = { outcome: (filed && filed.outcome) || wrapped.outcome || "other", summary: (filed && filed.summary) || wrapped.summary || "" };
        if (!this.callBack && wrapped.callBack && filed.outcome === "call_back_later") this.callBack = wrapped.callBack;
        // They asked not to be called again and hung up before end_call: the same as end_call's do_not_call.
        if (wrapped.doNotCall) this.doNotCall = true;
      }
    }
    // Call screening answered and the person never came on: not reached (the campaign tries again).
    if (this.screening && this.screening.waiting) {
      endReason = "no_answer";
      filed = { outcome: "no_answer", summary: "Their phone's call screening answered; the agent said who was calling, but they didn't pick up." };
    }
    filed = filed || { outcome: lines.some((l) => l.who === "caller") ? "other" : "no_answer", summary: "" };
    filed = { ...filed, outcome: filedAs(this.moment, filed.outcome) }; // someone in danger: never lost among "other" (core moments.ts)
    const delivered = this.api.report({ type: "ended", outcome: filed.outcome, summary: filed.summary || "", endReason, durationSec: this.secondsIn(), ...(this.doNotCall ? { doNotCall: true } : {}), ...(this.messageLeft ? { messageLeft: true } : {}), ...(this.callBack && filed.outcome === "call_back_later" ? { callBack: this.callBack } : {}), ...(this.watch.state.reads.length ? { frustration: frustrationSummary(this.watch.state) } : {}), ...this.usageEvent() });
    // The caller is let go at once; the end keeps being sent (up to a minute while the API restarts). The job's
    // shutdown callback waits on this same promise (finalize), so the process stays until it's delivered.
    if (this.session) await this.session.close().catch(() => undefined);
    if (typeof this.ctx.shutdown === "function") this.ctx.shutdown("call ended");
    await Promise.resolve(delivered).catch(() => undefined);
    if (typeof this.api.flush === "function") await Promise.resolve(this.api.flush()).catch(() => undefined);
  }
}

module.exports = { PlatformCall, PlatformAgent, historyFor, listeningContext, runAction, settledItems, spokenReply, withoutCues, saidAlready, syncInstructions };
