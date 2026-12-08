// Minti's mark (rebrand 2026-12-08, from www.minti.ai): a black block M on a yellow disc, the same in
// light and dark. The wordmark is drawn in the M's own shapes (no font to load) and takes the text colour.
// The favicon is app/icon.svg and the emails' logo public/email/minti-logo.png (same paths).

const YELLOW = "#ffe500";
const INK = "#101010";

/** The M on its 64 × 64 disc. */
const MARK_PATH = "M14.5 45V19h8.6L32 31.2 40.9 19h8.6v26h-7.8V31.6L32 44.2 22.3 31.6V45z";
/** MINTI, 115.4 × 26. */
const WORDMARK_PATH =
  "M0 26V0h8.6L17.5 12.2 26.4 0H35v26h-7.8V12.6L17.5 25.2 7.8 12.6V26z M38.4 0h7.8v26h-7.8z M49.8 26V0h7.4L69.2 14.6V0h7.6v26h-7.2L57.4 11.2V26z M79.6 0h25v6.8H96V26h-7.8V6.8h-8.6z M107.6 0h7.8v26h-7.8z";

export function MintiMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} aria-hidden>
      <circle cx="32" cy="32" r="32" fill={YELLOW} />
      <path d={MARK_PATH} fill={INK} />
    </svg>
  );
}

/** The mark with the wordmark. `size` is the disc's width in px. */
export function MintiLogo({ size = 24, wordmark = true, className }: { size?: number; wordmark?: boolean; className?: string }) {
  const height = Math.round(size * 0.48);
  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ""}`} role="img" aria-label="Minti">
      <MintiMark size={size} className="shrink-0" />
      {wordmark && (
        <svg width={(height * 115.4) / 26} height={height} viewBox="0 0 115.4 26" fill="currentColor" className="shrink-0" aria-hidden>
          <path d={WORDMARK_PATH} />
        </svg>
      )}
    </span>
  );
}
