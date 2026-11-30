"use client";

// Choosing a voice (owner 2026-12-01): ElevenLabs and Fish Audio voices, each
// labelled with who makes it, its accent, language and tone, with a sample to
// play. Opens on the agent's language; a voice that can't speak it is flagged.

import clsx from "clsx";
import { Check, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PICKABLE_VOICES, PROVIDER_LABEL, speaks, voiceById, type Voice, type VoiceProvider } from "@outreach/core/voices";
import { Badge, Segmented, Sheet } from "../ui";

export const providerTone = (p: VoiceProvider) => (p === "elevenlabs" ? "blue" : "brand");

/** The labels on one voice, for the picker and anywhere a voice is shown. */
export function VoiceTags({ voice, className }: { voice: Voice; className?: string }) {
  return (
    <span className={clsx("flex flex-wrap items-center gap-1.5", className)}>
      <Badge tone={providerTone(voice.provider)}>{PROVIDER_LABEL[voice.provider]}</Badge>
      <span className="text-xs text-fg-3">
        {voice.accent} · {voice.languages.join(", ")}
        {voice.multilingual ? " + other languages" : ""} · {voice.gender === "female" ? "Female" : "Male"}
      </span>
    </span>
  );
}

/** One shared player: pressing another sample stops the first. */
function useSample() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = (id: string) => {
    if (!audio.current) {
      audio.current = new Audio();
      audio.current.onended = () => setPlaying(null);
      audio.current.onerror = () => setPlaying(null);
    }
    if (playing === id) {
      audio.current.pause();
      setPlaying(null);
      return;
    }
    audio.current.src = `/voice-samples/${id}.mp3`;
    void audio.current.play().catch(() => setPlaying(null));
    setPlaying(id);
  };
  const stop = () => {
    audio.current?.pause();
    setPlaying(null);
  };
  return { playing, toggle, stop };
}

export function VoicePicker({ voiceId, language, onPick }: { voiceId: string; language: string; onPick: (id: string) => void }) {
  const current = voiceById(voiceId);
  const [open, setOpen] = useState(false);
  const fits = speaks(current, language);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={`Voice: ${current.name}, ${PROVIDER_LABEL[current.provider]}, ${current.accent}. Change`} className="field flex h-auto min-h-10 w-full items-center gap-3 py-2 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-fg">
            {current.name} <span className="font-normal text-fg-3">· {current.tone.toLowerCase()}</span>
          </span>
          <VoiceTags voice={current} className="mt-1" />
        </span>
        <span className="shrink-0 text-xs text-fg-3">Change</span>
      </button>
      {!fits && <p className="mt-1.5 text-xs text-amber-800 dark:text-amber-300">{current.name} speaks {current.languages.join(" and ")}, not {language}. Pick a voice that speaks {language}.</p>}
      {current.legacy && <p className="mt-1.5 text-xs text-fg-3">An earlier voice: it still works, but isn&apos;t offered for new choices.</p>}
      <VoiceSheet open={open} onClose={() => setOpen(false)} voiceId={voiceId} language={language} onPick={(id) => { onPick(id); setOpen(false); }} />
    </>
  );
}

function VoiceSheet({ open, onClose, voiceId, language, onPick }: { open: boolean; onClose: () => void; voiceId: string; language: string; onPick: (id: string) => void }) {
  const [lang, setLang] = useState(language);
  const [provider, setProvider] = useState<"all" | VoiceProvider>("all");
  const [gender, setGender] = useState<"all" | Voice["gender"]>("all");
  const sample = useSample();
  useEffect(() => {
    if (open) setLang(language);
    else sample.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, language]);
  const languages = [...new Set(PICKABLE_VOICES.flatMap((v) => v.languages))].sort((a, b) => (a === "English" ? -1 : b === "English" ? 1 : a.localeCompare(b)));
  // Native speakers of the language first, then voices that speak it through a multilingual model.
  const shown = PICKABLE_VOICES.filter((v) => (lang === "all" || speaks(v, lang)) && (provider === "all" || v.provider === provider) && (gender === "all" || v.gender === gender)).sort(
    (a, b) => Number(lang !== "all" && b.languages[0] === lang) - Number(lang !== "all" && a.languages[0] === lang) || a.accent.localeCompare(b.accent) || a.name.localeCompare(b.name),
  );
  return (
    <Sheet open={open} onClose={onClose} title="Choose a voice" size="lg">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <select className="field h-9 w-auto" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language">
            <option value="all">Every language</option>
            {languages.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
          <Segmented<"all" | VoiceProvider> value={provider} onChange={setProvider} options={[{ value: "all", label: "All" }, { value: "elevenlabs", label: "ElevenLabs" }, { value: "fish", label: "Fish Audio" }]} />
          <Segmented<"all" | Voice["gender"]> value={gender} onChange={setGender} options={[{ value: "all", label: "Any" }, { value: "female", label: "Female" }, { value: "male", label: "Male" }]} />
        </div>
        <p className="text-xs text-fg-3">{shown.length} {shown.length === 1 ? "voice" : "voices"}. ElevenLabs voices speak many languages; each Fish Audio voice speaks its own language best.</p>
        <ul className="divide-y divide-line rounded-lg border border-line">
          {shown.map((v) => {
            const picked = v.id === voiceId;
            return (
              <li key={v.id} className={clsx("flex items-center gap-3 px-3 py-2.5", picked && "bg-subtle")}>
                <button type="button" onClick={() => sample.toggle(v.id)} className="btn-icon h-9 w-9 shrink-0 rounded-full border border-line" aria-label={sample.playing === v.id ? `Stop ${v.name}'s sample` : `Play ${v.name}'s sample`}>
                  {sample.playing === v.id ? <Pause size={14} /> : <Play size={14} />}
                </button>
                <button type="button" onClick={() => onPick(v.id)} className="min-w-0 flex-1 text-left">
                  <span className="block text-sm font-medium">
                    {v.name} <span className="font-normal text-fg-3">· {v.tone.toLowerCase()}</span>
                  </span>
                  <VoiceTags voice={v} className="mt-0.5" />
                </button>
                {picked ? <Check size={16} className="shrink-0 text-accent" aria-label="Chosen" /> : <button type="button" onClick={() => onPick(v.id)} className="btn-ghost h-8 shrink-0 px-2.5 text-sm">Use</button>}
              </li>
            );
          })}
          {shown.length === 0 && <li className="px-3 py-6 text-center text-sm text-fg-3">No voice matches. Try another language or provider.</li>}
        </ul>
      </div>
    </Sheet>
  );
}
