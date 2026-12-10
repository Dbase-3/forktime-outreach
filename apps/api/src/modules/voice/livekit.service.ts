// The API's side of LiveKit: a room per call, the agent sent into it, and a
// pass for the browser on test calls. The audio itself never touches the API.

import { Inject, Injectable } from "@nestjs/common";
import { AccessToken, AgentDispatchClient, EgressClient, EncodedFileOutput, EncodedFileType, RoomServiceClient, S3Upload, SipClient } from "livekit-server-sdk";
import { ENV, type Env } from "../../config/env";
import { ApiError } from "../../common/errors";
import { TRANSFER_MAX_SEC } from "@outreach/core/transfer";

/** The phone's participant in a call's room; the agent talks to this one and nobody else. */
export const PHONE_IDENTITY = "phone";

/** The person a call is put through to (live transfer): the agent hangs the call up when they leave. */
export const TRANSFER_IDENTITY = "transfer";

/**
 * Why a put-through didn't connect, from LiveKit's error (it carries the SIP status: 486 busy, 480/408/487 no answer,
 * 603 declined). A request that timed out while ringing is no answer too.
 */
export function transferFailure(err: unknown): "busy" | "no_answer" | "failed" {
  const e = err as { metadata?: Record<string, string>; message?: string };
  const code = Number(e?.metadata?.sip_status_code ?? /\b([4-6]\d\d)\b/.exec(e?.message ?? "")?.[1] ?? 0);
  if (code === 486 || code === 600) return "busy";
  if ([408, 480, 487, 603].includes(code) || /timeout|timed out|no answer|deadline/i.test(e?.message ?? "")) return "no_answer";
  return "failed";
}

@Injectable()
export class LiveKitService {
  constructor(@Inject(ENV) private readonly env: Env) {}

  /** Throws "voice isn't set up" unless LiveKit and the agent's key are configured. */
  ready(): void {
    this.creds();
  }

  private creds() {
    const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = this.env;
    if (!url || !key || !secret || !this.env.AGENT_RUNTIME_KEY) throw new ApiError(503, "voice_off", "Voice calls aren't set up on this server yet.");
    return { url, host: url.replace(/^wss:/, "https:").replace(/^ws:/, "http:"), key, secret };
  }

  /** A room for the call, with the agent sent in. Its metadata only names the call: the agent fetches the rest, signed. */
  async startRoom(room: string, callId: string, o: { phone?: boolean } = {}): Promise<void> {
    const c = this.creds();
    // `phone`: the agent waits for the phone's participant (and its pickup), not the first one to join.
    const meta = JSON.stringify({ kind: "platform", callId, ...(o.phone ? { phone: PHONE_IDENTITY } : {}) });
    await new RoomServiceClient(c.host, c.key, c.secret).createRoom({ name: room, emptyTimeout: 60, departureTimeout: 10, metadata: meta });
    await new AgentDispatchClient(c.host, c.key, c.secret).createDispatch(room, this.env.PLATFORM_AGENT_NAME, { metadata: meta });
  }

  /**
   * Ring a phone into the call's room from `from` (a number on `trunk`). Returns once the
   * call is placed, not answered: the agent waits for the pickup and reports it.
   */
  async dial(room: string, o: { to: string; from: string; trunk: string; name?: string }): Promise<void> {
    const c = this.creds();
    await new SipClient(c.host, c.key, c.secret).createSipParticipant(o.trunk, o.to, room, {
      participantIdentity: PHONE_IDENTITY,
      participantName: o.name || "Phone",
      fromNumber: o.from,
      ringingTimeout: 35,
      waitUntilAnswered: false,
      krispEnabled: true,
    });
  }

  /**
   * Put a call through (live transfer, owner 2026-12-11): ring a person into the call's room. The caller hears ringing
   * meanwhile; once they pick up the extension, if any, is pressed. Resolves when they've answered; otherwise says why.
   */
  async ringIn(room: string, o: { to: string; from: string; trunk: string; name: string; dtmf: string; ringSec: number }): Promise<"answered" | "busy" | "no_answer" | "failed"> {
    const c = this.creds();
    try {
      await new SipClient(c.host, c.key, c.secret).createSipParticipant(o.trunk, o.to, room, {
        participantIdentity: TRANSFER_IDENTITY,
        participantName: o.name,
        fromNumber: o.from,
        ringingTimeout: o.ringSec,
        waitUntilAnswered: true,
        timeout: o.ringSec + 15,
        maxCallDuration: TRANSFER_MAX_SEC,
        playDialtone: true,
        krispEnabled: true,
        ...(o.dtmf ? { dtmf: o.dtmf } : {}),
      });
      return "answered";
    } catch (err) {
      return transferFailure(err);
    }
  }

  /** A pass to listen in on a phone call from the browser: hears both sides, can't speak. */
  async listenerPass(room: string, identity: string, name: string): Promise<{ url: string; token: string }> {
    const c = this.creds();
    const at = new AccessToken(c.key, c.secret, { identity, name, ttl: 15 * 60 });
    at.addGrant({ room, roomJoin: true, canPublish: false, canSubscribe: true, canPublishData: false });
    return { url: c.url, token: await at.toJwt() };
  }

  /** A pass for one person to join one room for 15 minutes, with their microphone. */
  async browserPass(room: string, identity: string, name: string): Promise<{ url: string; token: string }> {
    const c = this.creds();
    const at = new AccessToken(c.key, c.secret, { identity, name, ttl: 15 * 60 });
    at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
    return { url: c.url, token: await at.toJwt() };
  }

  /** Which of these rooms still exist; null when LiveKit can't be asked (then nothing is taken as gone). */
  async roomsAlive(rooms: string[]): Promise<Set<string> | null> {
    if (!rooms.length) return new Set();
    const c = this.creds();
    try {
      return new Set((await new RoomServiceClient(c.host, c.key, c.secret).listRooms(rooms)).map((r) => r.name));
    } catch {
      return null;
    }
  }

  async closeRoom(room: string): Promise<void> {
    const c = this.creds();
    await new RoomServiceClient(c.host, c.key, c.secret).deleteRoom(room).catch(() => undefined);
  }

  /** Recording is set up: a bucket, its keys and its public address. */
  get recordingOn(): boolean {
    const e = this.env;
    return Boolean(e.EGRESS_S3_BUCKET && e.EGRESS_S3_ACCESS_KEY && e.EGRESS_S3_SECRET && e.EGRESS_S3_PUBLIC_URL);
  }

  /**
   * Record the room's audio (both sides, mixed) to `path` in the bucket, as MP3 so every browser plays it.
   * Returns the egress id and where the file will be served, or null (recording off, or it couldn't start:
   * the call goes on regardless).
   */
  async startRecording(room: string, path: string): Promise<{ egressId: string; url: string } | null> {
    if (!this.recordingOn) return null;
    const c = this.creds();
    const e = this.env;
    const file = new EncodedFileOutput({
      fileType: EncodedFileType.MP3,
      filepath: path,
      output: { case: "s3", value: new S3Upload({ accessKey: e.EGRESS_S3_ACCESS_KEY!, secret: e.EGRESS_S3_SECRET!, bucket: e.EGRESS_S3_BUCKET!, region: e.EGRESS_S3_REGION, endpoint: e.EGRESS_S3_ENDPOINT ?? "", forcePathStyle: true }) },
    });
    const info = await new EgressClient(c.host, c.key, c.secret).startRoomCompositeEgress(room, file, { audioOnly: true });
    return { egressId: info.egressId, url: `${e.EGRESS_S3_PUBLIC_URL!.replace(/\/$/, "")}/${path}` };
  }

  /**
   * When the recording's first sample was taken (ms since 1970) and how long the file runs, once the
   * file is finished (asked again for up to `waitMs`). The egress's own start is earlier than its first
   * sample (1.8 s on a test call, 2026-12-01), so only the file's start lines the transcript up.
   */
  async recordingTimes(egressId: string, waitMs = 20_000): Promise<{ startedMs: number; durationSec: number | null } | null> {
    const c = this.creds();
    const client = new EgressClient(c.host, c.key, c.secret);
    for (let waited = 0; ; waited += 1500) {
      const [info] = await client.listEgress({ egressId });
      const file = info?.fileResults?.[0] ?? (info?.result?.case === "file" ? info.result.value : undefined);
      const ns = file?.startedAt ? Number(file.startedAt) : 0;
      if (ns > 0) return { startedMs: Math.round(ns / 1e6), durationSec: file?.duration ? Math.round(Number(file.duration) / 1e9) : null };
      // Finished without a file (failed, aborted), or still writing after the wait: no times.
      if (!info || (info.status ?? 0) >= 3 || waited >= waitMs) return null;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  /** Stop a recording (the file is finished and uploaded). A room that's gone has stopped it already. */
  async stopRecording(egressId: string): Promise<void> {
    const c = this.creds();
    await new EgressClient(c.host, c.key, c.secret).stopEgress(egressId).catch(() => undefined);
  }
}
