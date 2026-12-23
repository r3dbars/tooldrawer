// True while the page is capturing or playing sound, so feedback tones stay
// silent. Reads existing state only: no observers, permissions or inputs.
const BUSY = [
  ".app.recording", // Transcribe mic take
  ".play.is-playing", // Text to Speech, incl. synth
  '.playback .round[aria-label="Pause"]',
  ".playing", // voice, Transcribe and story playback
].join(",");

export function needsQuiet(doc = globalThis.document) {
  if (!doc?.querySelector) return false;
  try {
    if (doc.querySelector(BUSY)) return true;
    for (const m of doc.querySelectorAll("audio,video")) if (!m.paused && !m.ended && !m.muted) return true;
  } catch {}
  return false;
}
