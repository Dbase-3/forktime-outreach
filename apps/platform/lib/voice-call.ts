"use client";

// A real voice call with an agent, from the browser: the API files a test call
// and sends the agent into a LiveKit room; we join it with the microphone. Or a
// phone call (owner 2026-11-28): the API rings a real phone from the Lisna line
// and the browser only follows along: status and captions, no microphone and no
// sound (the conversation is on the phone alone; playing it here too echoed).
// The orb follows the agent's own state, captions come from LiveKit's live
// transcription, and the call record (saved answers, the step it's on) is read
// from the API while the call runs.

import { useQuery } from "@tanstack/react-query";
import { ConnectionState, ParticipantKind, Room, RoomEvent, Track, type RemoteParticipant, type RemoteTrack } from "livekit-client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Call } from "@outreach/core/types";
import { ApiError, currentWorkspace, ws } from "./api";
import { flush } from "./store";

export type VoicePhase = "idle" | "connecting" | "ringing" | "waiting" | "listening" | "thinking" | "speaking" | "ended";
export type Caption = { who: "agent" | "you"; text: string; final: boolean };

type Started = { callId: string; url: string; token: string; to?: string };

const AGENT_STATE: Record<string, VoicePhase> = { initializing: "waiting", idle: "listening", listening: "listening", thinking: "thinking", speaking: "speaking" };

/** The agent joins a room in a few seconds; past this it isn't coming and the call is stopped (review W14). */
export const AGENT_JOIN_MS = 30_000;
/** After hanging up the agent files the call in seconds; past this the page stops waiting and shows the call as it is. */
export const WRAP_UP_MS = 30_000;

export function useVoiceCall(agentId: string) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [callId, setCallId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [captions, setCaptions] = useState<Caption[]>([]);
  const room = useRef<Room | null>(null);
  const audio = useRef<HTMLDivElement | null>(null);
  const segments = useRef(new Map<string, number>()); // transcription segment → caption index
  const joinTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [wrapUpLate, setWrapUpLate] = useState(false); // hung up, but the call wasn't filed in WRAP_UP_MS

  const wsId = currentWorkspace();
  const record = useQuery({
    // Its own key: the call drawer caches { call, contact } under ["call", …], this keeps the bare Call (sharing
    // one key crashed the drawer for a just-made test call, 2026-11-28).
    queryKey: ["test-call", wsId, callId],
    queryFn: () => ws<{ call: Call }>(`/calls/${callId}`).then((r) => r.call),
    enabled: Boolean(callId),
    // Fast while talking; after hanging up, until the agent has filed it.
    refetchInterval: (q) => (phase !== "ended" && phase !== "idle" ? 1500 : q.state.data?.live && !wrapUpLate ? 1000 : false),
  });

  // "Wrapping up…" doesn't wait forever: past WRAP_UP_MS the call is read once more and shown as it is.
  const filedYet = record.data ? !record.data.live : false;
  const { refetch } = record;
  useEffect(() => {
    if (phase !== "ended" || filedYet || !callId) return;
    const t = setTimeout(() => {
      setWrapUpLate(true);
      void refetch();
    }, WRAP_UP_MS);
    return () => clearTimeout(t);
  }, [phase, filedYet, callId, refetch]);

  const leave = useCallback(async (next: VoicePhase) => {
    if (joinTimer.current) clearTimeout(joinTimer.current);
    joinTimer.current = null;
    const r = room.current;
    room.current = null;
    if (r) await r.disconnect().catch(() => undefined);
    if (audio.current) audio.current.innerHTML = "";
    setPhase(next);
  }, []);

  const [phoneTo, setPhoneTo] = useState<string | null>(null); // set while it's a phone call
  // End pressed before the server said which call it started (owner 2026-12-04: "I click call and end call, the
  // call still goes on"): the call is hung up the moment its id arrives, and never joined.
  const endAsked = useRef(false);
  const start = useCallback(
    async (contactId: string | null, phone?: string) => {
      endAsked.current = false;
      setError(null);
      setCaptions([]);
      segments.current.clear();
      setMuted(false);
      setPhoneTo(null);
      setWrapUpLate(false);
      setPhase("connecting");
      try {
        await flush(); // the call runs the draft as saved: send any edits first
        const s = phone
          ? await ws<Started>(`/agents/${agentId}/phone-call`, { body: { to: phone, contactId } })
          : await ws<Started>(`/agents/${agentId}/test-call`, { body: { contactId } });
        if (endAsked.current) {
          await ws(`/calls/${s.callId}/hang-up`, { method: "POST" }).catch(() => undefined);
          setCallId(s.callId);
          setPhase("ended");
          return;
        }
        if (phone) {
          setPhoneTo(s.to ?? phone);
          setPhase("ringing");
        }
        setCallId(s.callId);
        const r = new Room({ adaptiveStream: true, dynacast: true, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        room.current = r;
        r.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
          if (track.kind !== Track.Kind.Audio || !audio.current) return;
          const el = track.attach();
          audio.current.appendChild(el);
        });
        r.on(RoomEvent.ParticipantAttributesChanged, (_changed, p) => {
          if (p.kind !== ParticipantKind.AGENT) return;
          const state = p.attributes["lk.agent.state"];
          if (state && AGENT_STATE[state]) setPhase(AGENT_STATE[state]);
        });
        r.on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
          if (p.kind === ParticipantKind.AGENT) void leave("ended");
        });
        r.on(RoomEvent.Disconnected, () => setPhase((cur) => (cur === "idle" ? cur : "ended")));
        r.registerTextStreamHandler("lk.transcription", async (reader, from) => {
          // In a phone call "you" is the person on the phone: the browser only listens.
          const who: Caption["who"] = from.identity === r.localParticipant.identity || (phone && from.identity === "phone") ? "you" : "agent";
          const id = reader.info.attributes?.["lk.segment_id"] ?? reader.info.id;
          let text = "";
          for await (const chunk of reader) {
            text += chunk;
            const final = reader.info.attributes?.["lk.transcription_final"] === "true";
            setCaptions((list) => {
              const at = segments.current.get(id);
              const next = [...list];
              if (at === undefined) {
                segments.current.set(id, next.length);
                next.push({ who, text, final });
              } else next[at] = { who, text, final };
              return next;
            });
          }
        });
        // A phone call: no audio tracks at all (captions arrive as text streams, not tracks).
        await r.connect(s.url, s.token, { autoSubscribe: !phone });
        if (!phone) await r.localParticipant.setMicrophoneEnabled(true);
        if (r.state === ConnectionState.Connected) setPhase((cur) => (cur === "connecting" ? "waiting" : cur));
        // The agent never came (no worker free, a failed dispatch): stop rather than show "Joining…" until End.
        const agentHere = () => [...r.remoteParticipants.values()].some((p) => p.kind === ParticipantKind.AGENT);
        if (!agentHere()) {
          joinTimer.current = setTimeout(() => {
            joinTimer.current = null;
            if (room.current !== r || agentHere()) return;
            void (async () => {
              await leave("idle");
              setCallId(null);
              setPhoneTo(null);
              await ws(`/calls/${s.callId}/hang-up`, { method: "POST" }).catch(() => undefined);
              setError("The agent didn't join within 30 seconds, so the call was stopped. Try again in a moment.");
            })();
          }, AGENT_JOIN_MS);
        }
      } catch (err) {
        await leave("idle");
        setError(
          err instanceof ApiError
            ? err.message
            : err instanceof Error && /permission|notallowed/i.test(err.name + err.message)
              ? "The microphone is blocked. Allow it in the address bar, then try again."
              : "Couldn't start the call. Check your connection and try again.",
        );
      }
    },
    [agentId, leave],
  );

  const end = useCallback(async () => {
    const id = callId;
    endAsked.current = true; // still starting: start() hangs it up when the server answers
    await leave("ended");
    if (id) await ws(`/calls/${id}/hang-up`, { method: "POST" }).catch(() => undefined);
  }, [callId, leave]);

  const toggleMute = useCallback(async () => {
    const r = room.current;
    if (!r) return;
    const next = !muted;
    await r.localParticipant.setMicrophoneEnabled(!next);
    setMuted(next);
  }, [muted]);

  const reset = useCallback(() => {
    void leave("idle");
    setCallId(null);
    setCaptions([]);
    setWrapUpLate(false);
  }, [leave]);

  useEffect(
    () => () => {
      if (joinTimer.current) clearTimeout(joinTimer.current);
      void room.current?.disconnect();
    },
    [],
  );

  return { phase, callId, call: record.data ?? null, error, muted, captions, start, end, toggleMute, reset, audioRef: audio, phoneTo, wrapUpLate };
}
