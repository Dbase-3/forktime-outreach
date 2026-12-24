// What a model writes but must never be said: its thinking ("<thinking> The user is asking…", a practice call
// 2026-12-25) or a tool call written out as words ("<call>end_call</call> <params>outcome: voicemail</params>", said
// aloud on a voicemail 2026-12-23). Both come as a tag of the model's own, so the rule is about tags, never about words:
// a tag that isn't a delivery cue goes, with everything up to its closing tag (or to the end, when it never closes).
// "<" before anything but a letter ("under <5 minutes") is left alone. Pure.

import { SCOPED_TAGS } from "./speech-tags";

const CUES = new Set<string>(SCOPED_TAGS);
const OPEN = /<([a-z][\w:-]*)(?:\s[^<>]*)?\/?>/i;
/** The end of what's arrived so far that may still turn out to be a tag. */
const UNSURE = /<(?:\/?[a-z][\w:-]*(?:\s[^<>]*)?\/?)?$/i;
/** A tag's name is never this far from its closing bracket: past it, it's just a "<". */
const TAG_MAX = 200;

export interface UnspokenFilter {
  /** What can be said of the text so far. */
  push: (piece: string) => string;
  end: () => string;
  /** Something was left out. */
  readonly dropped: boolean;
}

/** Leaves the unspoken parts out of a reply that arrives in pieces (a tag split across pieces is held until it's whole). */
export function unspokenFilter(): UnspokenFilter {
  let held = "";
  let inside: string | null = null; // the tag being left out
  let dropped = false;
  const read = (final: boolean): string => {
    let out = "";
    for (;;) {
      if (inside) {
        const close = held.toLowerCase().indexOf(`</${inside}>`);
        if (close < 0) {
          // Keep only what could be the start of the closing tag.
          held = final ? "" : held.slice(-(inside.length + 2));
          return out;
        }
        held = held.slice(close + inside.length + 3);
        inside = null;
        continue;
      }
      // The first whole tag that isn't a cue.
      let from = 0;
      let tag: RegExpExecArray | null = null;
      for (;;) {
        const m = OPEN.exec(held.slice(from));
        if (!m) break;
        if (!CUES.has(m[1].toLowerCase())) {
          tag = m;
          break;
        }
        from += m.index + m[0].length;
      }
      if (tag) {
        const at = from + tag.index;
        out += held.slice(0, at);
        held = held.slice(at + tag[0].length);
        dropped = true;
        inside = tag[0].endsWith("/>") ? null : tag[1].toLowerCase();
        continue;
      }
      const unsure = final ? null : UNSURE.exec(held);
      const wait = unsure && held.length - unsure.index <= TAG_MAX ? unsure.index : held.length;
      out += held.slice(0, wait);
      held = held.slice(wait);
      return out;
    }
  };
  return {
    push: (piece) => {
      held += piece;
      return read(false);
    },
    end: () => read(true),
    get dropped() {
      return dropped;
    },
  };
}

/** A whole reply without its unspoken parts. */
export function spokenPart(text: string): string {
  if (!text.includes("<")) return text;
  const f = unspokenFilter();
  const out = f.push(text) + f.end();
  return f.dropped ? out.replace(/[ \t]{2,}/g, " ").trim() : text;
}
