// The voices an agent can speak with (owner 2026-12-01: ElevenLabs and Fish
// Audio, each labelled with who makes it, shown to everyone).
//
// - ElevenLabs: the voices Forktime's phone agent uses (its `voices` catalogue,
//   read 2026-12-01), on our ElevenLabs account. They speak many languages
//   (eleven_v4_turbo); the accent is how they sound in English.
// - Fish Audio: only voices from Fish's own "Fish Official" account (designed
//   voices, not clones of real people: the public library is full of
//   celebrity copies), picked for phone work (described for voice assistants
//   or customer service, conversational, not dramatic or whispery), the most
//   used per language and accent. Each speaks its own language best.
//
// `id` is ours and is what an agent stores; `providerVoiceId` is what the call
// sends. Samples: apps/platform/public/voice-samples/<id>.mp3 (copied once, so
// a preview never depends on a link that expires).

export type VoiceProvider = "elevenlabs" | "fish";

export const PROVIDER_LABEL: Record<VoiceProvider, string> = { elevenlabs: "ElevenLabs", fish: "Fish Audio" };

export interface Voice {
  id: string;
  name: string;
  provider: VoiceProvider;
  providerVoiceId: string;
  gender: "female" | "male";
  /** How it sounds: "American", "British", "Gulf Arabic"… */
  accent: string;
  /** The language it speaks natively (first) and any others it was made for. */
  languages: string[];
  tone: string;
  /** Speaks other languages well too (ElevenLabs' multilingual model). */
  multilingual: boolean;
  /** Kept so agents that picked it before 2026-12-01 sound the same; not offered any more. */
  legacy?: boolean;
}

const el = (id: string, name: string, providerVoiceId: string, gender: Voice["gender"], accent: string, tone: string, languages = ["English"]): Voice => ({ id: `el_${id}`, name, provider: "elevenlabs", providerVoiceId, gender, accent, languages, tone, multilingual: true });
const fish = (id: string, name: string, providerVoiceId: string, gender: Voice["gender"], accent: string, language: string, tone: string): Voice => ({ id: `fish_${id}`, name, provider: "fish", providerVoiceId, gender, accent, languages: [language], tone, multilingual: false });

export const VOICES: Voice[] = [
  // ElevenLabs: Forktime's voices.
  el("eryn", "Eryn", "kdnRe2koJdOK4Ovxn2DI", "female", "American", "Casual, conversational"),
  el("hope", "Hope", "OYTbf65OHHFELVut7v2H", "female", "American", "Crisp, calm"),
  el("jessica", "Jessica", "g6xIsTj2HwM6VR4iXFCw", "female", "American", "Crisp, chatty"),
  el("ivanna", "Ivanna", "yM93hbw8Qtvdma2wCnJG", "female", "American", "Casual, upbeat"),
  el("will", "Will", "kIfcKu9kr8RZrbz7H3ox", "male", "American", "Confident, friendly"),
  el("adam", "Adam", "s3TPKV1kjDlVtZbl4Ksh", "male", "American", "Confident, bright"),
  el("mark", "Mark", "UgBBYS2sOqTuMpoF3BR0", "male", "American", "Casual, well-rounded"),
  el("arabella", "Arabella", "56bWURjYFHyYyVf490Dp", "female", "Australian", "Expressive"),
  el("hannah", "Hannah", "M7ya1YbaeFaPXljg9BpK", "female", "Australian", "Confident, upbeat"),
  el("kate", "Kate", "w9rPM8AIZle60Nbpw7nl", "female", "Australian", "Calm"),
  el("liam", "Liam", "v7AjIzCg6vdhCmXwBrb1", "male", "Australian", "Casual, articulate"),
  el("tom", "Tom", "DYkrAHD8iwork3YSUBbs", "male", "Australian", "Casual"),
  el("danielle", "Danielle", "TgnhEILA8UwUqIMi20rp", "female", "Canadian", "Pleasant, upbeat"),
  el("monika", "Monika", "2zRM7PkgwBPiau2jvVXc", "female", "Indian", "Pleasant, upbeat"),
  el("mathias", "Mathias", "ygiXC2Oa1BiHksD3WkJZ", "male", "Danish", "Pleasant, well-rounded", ["Danish", "English"]),
  el("yasmin", "Yasmin", "wPFKS8pxdseh1meGl2Ir", "female", "Persian", "Upbeat", ["Persian", "English"]),

  // Fish Audio: official voices. English, by accent.
  fish("sarah", "Sarah", "933563129e564b19a115bedd57b7406a", "female", "American", "English", "Soft, conversational"),
  fish("hannah", "Hannah", "9a9cf47702da476aa4629e2506d4a857", "female", "Neutral", "English", "Clear, friendly"),
  fish("ethan", "Ethan", "536d3a5e000945adb7038665781a4aca", "male", "Neutral", "English", "Calm, clear"),
  fish("sawyer", "Sawyer", "fa4c9eb3dccc4806b382b40d61c6b10a", "male", "American", "English", "Natural, conversational"),
  fish("caleb", "Caleb", "274434b3256f4e4cb35f8fc9fd54c1b8", "male", "American", "English", "Warm, friendly"),
  fish("freya", "Freya", "8abfa9ebd4c24a3399b68c3cdac8c7b5", "female", "British", "English", "Professional, brisk"),
  fish("maeve", "Maeve", "41db1fc3c3624332bec9997ff3d3d353", "female", "British", "English", "Warm, friendly"),
  fish("oliver", "Oliver", "8d8aec63a56c460cb7def795bdf754fa", "male", "British", "English", "Professional, brisk"),
  fish("james", "James", "08b4100b4c3747fe84ed8b57d26a95ba", "male", "British", "English", "Clear, friendly"),
  fish("mairi", "Mairi", "3897a3e651e84c53b4f6be15edcc89e2", "female", "Scottish", "English", "Warm, relaxed"),
  fish("chloe", "Chloe", "b121b91872f54f04ba9f6da08b8b6253", "female", "Australian", "English", "Professional, brisk"),
  fish("aimee", "Aimee", "a52fdd0e957b4c288d8ec590bdd10288", "female", "Australian", "English", "Clear, friendly"),
  fish("jack", "Jack", "a92fb82d739d428a80d4645c5cf91e38", "male", "Australian", "English", "Professional, brisk"),
  fish("dean", "Dean", "ab18994049a5448e9ccd006d79350d44", "male", "Australian", "English", "Professional, friendly"),
  fish("awhina", "Awhina", "0eca90f6cd1945019aebd51509584d04", "female", "New Zealand", "English", "Professional, clear"),
  fish("avery", "Avery", "ba875f2fb2ea4a4e9b175821014984b6", "female", "Canadian", "English", "Professional, brisk"),
  fish("liam", "Liam", "ce9db9be1ecb4c8a832802626864595d", "male", "Canadian", "English", "Professional, brisk"),
  fish("eimear", "Eimear", "b47bb94bf3ce42b2a7643c31af62c553", "female", "Irish", "English", "Clear, empathetic"),
  fish("cian", "Cian", "be9ce4282d8e414daad6fa1797f1cee8", "male", "Irish", "English", "Professional, brisk"),
  fish("priya", "Priya", "18b1276891524bd786fb8a59ecd3630a", "female", "Indian", "English", "Professional, brisk"),
  fish("rohan", "Rohan", "2e8a3bd7fb474d80b4e7966d678fb777", "male", "Indian", "English", "Professional, brisk"),
  fish("lerato", "Lerato", "050df12e0f30484fb882a9a5410e5d66", "female", "South African", "English", "Professional, brisk"),
  fish("ruan", "Ruan", "7bb342e710854139b1d6e12411229f1f", "male", "South African", "English", "Professional, brisk"),
  fish("amara", "Amara", "1258154bb41540c7b9dc0d10cd6704bf", "female", "Nigerian", "English", "Professional, brisk"),
  fish("chidi", "Chidi", "6d7a45828f6a432c9233cd93bb93e5be", "male", "Nigerian", "English", "Professional, brisk"),
  // Other languages.
  fish("ananya", "Ananya", "2f64e528a4f2406691925ab1e0ed5b7f", "female", "Indian", "Hindi", "Clear, confident"),
  fish("vihaan", "Vihaan", "b080019dc38545f39def724726386d30", "male", "Indian", "Hindi", "Clear, confident"),
  fish("ishaan", "Ishaan", "83fe5c653203482cb7f0d1e8ffa9bc85", "male", "Indian", "Hindi", "Relaxed, friendly"),
  fish("ayesha", "Ayesha", "1737c90ee182475ebefdd4684b6ab1f6", "female", "Pakistani", "Urdu", "Professional, brisk"),
  fish("hamza", "Hamza", "7a3572d4ca954981a2d605d7b362dcfc", "male", "Pakistani", "Urdu", "Professional, brisk"),
  fish("fatima", "Fatima", "0b14f34a13a94ed88fe6113193749bb0", "female", "Standard Arabic", "Arabic", "Clear, confident"),
  fish("layan", "Layan", "5814f46c02f5486d9c72b31bd82217ba", "female", "Lebanese", "Arabic", "Clear, confident"),
  fish("youssef", "Youssef", "b26519ebdcd14bec967c020c5aabc927", "male", "Egyptian", "Arabic", "Clear, confident"),
  fish("sultan", "Sultan", "a4cc454c1da84ccd8d809626ce87df77", "male", "Gulf", "Arabic", "Warm, smooth"),
  fish("carmen", "Carmen", "3f065d660212478a9c697fa965b4d098", "female", "Spain", "Spanish", "Clear, confident"),
  fish("javier", "Javier", "b8623413606443d5b15cdb4c35ad3c9a", "male", "Spain", "Spanish", "Warm, friendly"),
  fish("rodrigo", "Rodrigo", "ec0718028a2445fb9be8e8bfb56a0150", "male", "Mexican", "Spanish", "Clear, confident"),
  fish("beatriz", "Beatriz", "0e26d2df0d0848e3b34099bfb55fd6ea", "female", "Brazilian", "Portuguese", "Clear, confident"),
  fish("rafael", "Rafael", "0ffee1af32254090b3630823baade12b", "male", "Brazilian", "Portuguese", "Clear, confident"),
  fish("matilde", "Matilde", "5f2350f72d864ba0915668843dd1a584", "female", "Portugal", "Portuguese", "Clear, confident"),
  fish("manon", "Manon", "10a3a20742114a4ea6dd441e7591850f", "female", "France", "French", "Clear, lively"),
  fish("lucas", "Lucas", "f69bca092b674168a8d02d61ca20943c", "male", "France", "French", "Clear, confident"),
  fish("lena", "Lena", "3937b44b604249f18b94913daef94043", "female", "Germany", "German", "Clear, confident"),
  fish("lukas", "Lukas", "c1e7cc926aa5469aa966c353094d4b0b", "male", "Austrian", "German", "Clear, confident"),
  fish("chiara", "Chiara", "ef02f46e6a7540759f9d767d7e22c2e5", "female", "Italy", "Italian", "Clear, confident"),
  fish("lorenzo", "Lorenzo", "59ac2b0ad66641b5ab4666d3ed89e5d4", "male", "Italy", "Italian", "Clear, confident"),
  fish("yutong", "Yutong", "74c6aba5cbf94a15bbdc547ffce5cb38", "female", "Mainland", "Mandarin", "Clear, natural"),
  fish("zixuan", "Zixuan", "5d29a99739c14d4ca3e4fe42193105b2", "male", "Mainland", "Mandarin", "Clear, natural"),

  // Before 2026-12-01: kept so those agents keep their voice. Not offered.
  { id: "v_ava", name: "Ava", provider: "elevenlabs", providerVoiceId: "r1KmysJdVYZjJCm4mL3b", gender: "female", accent: "American", languages: ["English"], tone: "Warm and upbeat", multilingual: true, legacy: true },
  { id: "v_noah", name: "Noah", provider: "elevenlabs", providerVoiceId: "UgBBYS2sOqTuMpoF3BR0", gender: "male", accent: "American", languages: ["English"], tone: "Calm and clear", multilingual: true, legacy: true },
  { id: "v_mia", name: "Mia", provider: "elevenlabs", providerVoiceId: "nBoLwpO4PAjQaQwVKPI1", gender: "female", accent: "Australian", languages: ["English"], tone: "Friendly", multilingual: true, legacy: true },
  { id: "v_jack", name: "Jack", provider: "elevenlabs", providerVoiceId: "DYkrAHD8iwork3YSUBbs", gender: "male", accent: "Australian", languages: ["English"], tone: "Relaxed", multilingual: true, legacy: true },
  { id: "v_olivia", name: "Olivia", provider: "elevenlabs", providerVoiceId: "Xb7hH8MSUJpSbSDYk0k2", gender: "female", accent: "British", languages: ["English"], tone: "Polished", multilingual: true, legacy: true },
  { id: "v_george", name: "George", provider: "elevenlabs", providerVoiceId: "JBFqnCBsd6RMkjVDRZzb", gender: "male", accent: "British", languages: ["English"], tone: "Confident", multilingual: true, legacy: true },
  { id: "v_chloe", name: "Chloe", provider: "elevenlabs", providerVoiceId: "TgnhEILA8UwUqIMi20rp", gender: "female", accent: "Canadian", languages: ["English"], tone: "Bright", multilingual: true, legacy: true },
  { id: "v_liam", name: "Liam", provider: "elevenlabs", providerVoiceId: "eZm9vdjYgL9PZKtf7XMM", gender: "male", accent: "Canadian", languages: ["English"], tone: "Easy-going", multilingual: true, legacy: true },
  { id: "v_priya", name: "Priya", provider: "elevenlabs", providerVoiceId: "2zRM7PkgwBPiau2jvVXc", gender: "female", accent: "Indian", languages: ["English"], tone: "Professional", multilingual: true, legacy: true },
  { id: "v_arjun", name: "Arjun", provider: "elevenlabs", providerVoiceId: "s3TPKV1kjDlVtZbl4Ksh", gender: "male", accent: "American", languages: ["English"], tone: "Friendly", multilingual: true, legacy: true },
];

/** The voices people can pick now (old ones stay usable by agents that have them). */
export const PICKABLE_VOICES = VOICES.filter((v) => !v.legacy);

/** The languages an agent can speak (codes and scripts: ./languages). */
export { LANGUAGES } from "./languages";

/** Does this voice speak this language: natively, or well through a multilingual model? */
export function speaks(voice: Voice, language: string): boolean {
  return voice.languages.includes(language) || voice.multilingual;
}

/**
 * A voice for an agent moving to `language`: a native speaker first (same gender if there is one),
 * else a multilingual one of that gender. The current voice stays if it already speaks it.
 */
export function voiceFor(language: string, current: Voice): Voice {
  if (speaks(current, language)) return current;
  const native = PICKABLE_VOICES.filter((v) => v.languages[0] === language);
  return native.find((v) => v.gender === current.gender) ?? native[0] ?? PICKABLE_VOICES.find((v) => v.multilingual && v.gender === current.gender) ?? PICKABLE_VOICES[0];
}

/** "Fish Audio · British · English" style label, everything a person needs to pick. */
export function voiceLabel(v: Voice): string {
  return `${PROVIDER_LABEL[v.provider]} · ${v.accent} · ${v.languages[0]}${v.multilingual ? " + more" : ""}`;
}

export const PERSONALITIES = [
  { id: "friendly", label: "Friendly", hint: "Warm, casual, puts people at ease" },
  { id: "professional", label: "Professional", hint: "Polite, to the point" },
  { id: "upbeat", label: "Upbeat", hint: "Energetic, positive" },
  { id: "calm", label: "Calm", hint: "Slow, patient, reassuring" },
] as const;

export function voiceById(id: string): Voice {
  return VOICES.find((voice) => voice.id === id) ?? VOICES[0];
}
