// The languages an agent can speak (fixed-language agents, owner 2026-12-01),
// what speech recognition calls them, and the script their lines are written
// in. A Hindi agent's welcome must be Hindi in Devanagari: its voice reads
// what it's given. Pure.

export interface LanguageInfo {
  /** Speech recognition's code (Soniox language hints). */
  code: string;
  /** How its text is written, said to the model; null for Latin script. */
  script: string | null;
}

export const LANGUAGE_INFO: Record<string, LanguageInfo> = {
  English: { code: "en", script: null },
  Spanish: { code: "es", script: null },
  French: { code: "fr", script: null },
  German: { code: "de", script: null },
  Italian: { code: "it", script: null },
  Portuguese: { code: "pt", script: null },
  Danish: { code: "da", script: null },
  Hindi: { code: "hi", script: "Devanagari" },
  Urdu: { code: "ur", script: "Urdu script (Nastaliq)" },
  Arabic: { code: "ar", script: "Arabic script" },
  Persian: { code: "fa", script: "Persian script" },
  Mandarin: { code: "zh", script: "simplified Chinese characters" },
};

export const LANGUAGES = Object.keys(LANGUAGE_INFO);

/**
 * What speech recognition listens for: the agent's language, plus English for
 * any other (callers say numbers, emails and names in English all the time,
 * Hindi and Urdu speakers especially).
 */
export function listenFor(language: string): string[] {
  const code = LANGUAGE_INFO[language]?.code ?? "en";
  return code === "en" ? ["en"] : [code, "en"];
}

/** The language an agent's lines are written in: set when they're written or translated; older agents are English. */
export const textsLanguage = (flow: { textsIn?: string | null }) => flow.textsIn || "English";
