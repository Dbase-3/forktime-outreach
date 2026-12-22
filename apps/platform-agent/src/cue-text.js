// Delivery cues ("[upbeat] We've launched…", Fish voices) on their way through LiveKit's text filters.
//
// `filter_markdown` reads any "[" as the start of a link and holds everything back until the link is finished. A cue is
// never one, so a reply that opened with a cue reached the voice only once the model had written all of it: about 0.6 s
// of extra silence on every scripted pitch (the CEO's test call, 2026-12-22). The cues travel through the filter as two
// characters it doesn't know, and get their brackets back after it.
const OPEN = "\uE000";
const CLOSE = "\uE001";
/** A direction in square brackets (as core speech-tags reads it), but not a link's "[words](address)". */
const CUE = /\[([^[\]\n]{1,60})\](?!\()/g;
/** The end of what's arrived so far that may still turn out to be a cue, or a link: no closing bracket, or nothing after it. */
const UNSURE = /\[[^[\]\n]{0,60}\]?$/;

function hideCues(text) {
  let held = "";
  return text.pipeThrough(
    new TransformStream({
      transform(piece, out) {
        held += piece;
        const unsure = held.match(UNSURE);
        const ready = unsure ? held.slice(0, unsure.index) : held;
        held = unsure ? unsure[0] : "";
        if (ready) out.enqueue(ready.replace(CUE, `${OPEN}$1${CLOSE}`));
      },
      flush(out) {
        if (held) out.enqueue(held.replace(CUE, `${OPEN}$1${CLOSE}`));
      },
    }),
  );
}

function showCues(text) {
  return text.pipeThrough(
    new TransformStream({
      transform(piece, out) {
        out.enqueue(piece.replaceAll(OPEN, "[").replaceAll(CLOSE, "]"));
      },
    }),
  );
}

/** What a reply goes through before the voice: markdown and emoji out, cues kept, nothing waiting on a cue. */
const TEXT_FILTERS = [hideCues, "filter_markdown", showCues, "filter_emoji"];

module.exports = { TEXT_FILTERS, hideCues, showCues };
