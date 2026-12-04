// A suggested line, said in a voice (owner 2026-12-05: on a phone call how a line sounds matters more than how it
// reads). Fish Audio keeps its delivery cues; ElevenLabs gets the words only, as on a call. Short lines only, a few a
// minute, and the last ones kept so playing a line again costs nothing.

import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { stripSpeechTags, readsSpeechTags } from "@outreach/core/speech-tags";
import { voiceById } from "@outreach/core/voices";
import { ApiError, tooMany } from "../../common/errors";
import { ENV, type Env } from "../../config/env";

const PER_HOUR = 120; // lines heard per workspace per hour
const KEEP = 60; // recent clips kept in memory
export const SAY_MAX_CHARS = 400;

@Injectable()
export class LineVoice {
  private readonly used = new Map<string, number[]>();
  private readonly clips = new Map<string, Buffer>();

  constructor(@Inject(ENV) private readonly env: Env) {}

  /** The line said in that voice, as MP3. `text` is already filled in (no placeholders). */
  async say(ws: string, voiceId: string, text: string, speed = 1): Promise<Buffer> {
    const voice = voiceById(voiceId);
    const fish = readsSpeechTags(voice.provider);
    const words = (fish ? text : stripSpeechTags(text)).trim().slice(0, SAY_MAX_CHARS);
    const rate = Math.min(Math.max(Number(speed) || 1, 0.9), 1.2);
    const key = createHash("sha256").update(`${voice.id}|${rate}|${words}`).digest("hex");
    const kept = this.clips.get(key);
    if (kept) return kept;
    this.limit(ws);
    const audio = fish ? await this.fish(voice.providerVoiceId, words, rate) : await this.elevenLabs(voice.providerVoiceId, words, rate);
    this.clips.set(key, audio);
    if (this.clips.size > KEEP) this.clips.delete(this.clips.keys().next().value as string);
    return audio;
  }

  private async fish(reference: string, text: string, speed: number): Promise<Buffer> {
    const key = this.env.FISH_API_KEY;
    if (!key) throw new ApiError(503, "voice_off", "Hearing lines isn't set up on this server yet.");
    // Same model and settings as a call (apps/platform-agent/src/config.js VOICE.fish).
    const res = await fetch("https://api.fish.audio/v1/tts", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "content-type": "application/json", model: "s3-pro" },
      body: JSON.stringify({ text, reference_id: reference, format: "mp3", latency: "normal", temperature: 0.6, top_p: 0.7, prosody: { speed } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new ApiError(502, "voice_failed", "That voice couldn't say the line just now. Try again.");
    return Buffer.from(await res.arrayBuffer());
  }

  private async elevenLabs(voice: string, text: string, speed: number): Promise<Buffer> {
    const key = this.env.ELEVENLABS_API_KEY;
    if (!key) throw new ApiError(503, "voice_off", "Hearing lines isn't set up on this server yet.");
    // A call's model at normal speed, its faster one above it (config.js ttsOptions).
    const body = speed > 1 ? { text, model_id: "eleven_flash_v2_5", voice_settings: { stability: 0.6, similarity_boost: 0.75, style: 0, use_speaker_boost: false, speed } } : { text, model_id: "eleven_v4_turbo", voice_settings: { stability: 0.6 } };
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_64`, {
      method: "POST",
      headers: { "xi-api-key": key, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new ApiError(502, "voice_failed", "That voice couldn't say the line just now. Try again.");
    return Buffer.from(await res.arrayBuffer());
  }

  private limit(ws: string) {
    const now = Date.now();
    const recent = (this.used.get(ws) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= PER_HOUR) throw tooMany("That's a lot of lines heard for one hour. Try again a bit later.");
    recent.push(now);
    this.used.set(ws, recent);
  }
}
