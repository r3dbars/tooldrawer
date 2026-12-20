// YouTube's transcript text, shared by the panel and the benchmark: one line per caption,
// with its start as [mm:ss] when it has one.
export function fmtPad(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// Gives each timed cue its display time, as the caption list shows it, and returns the text.
export function captionTranscript(cues) {
  for (const cue of cues) if (cue.ms != null) cue.time = fmtPad(cue.ms / 1000);
  return cues.map((c) => (c.time ? `[${c.time}] ${c.text}` : c.text)).join("\n");
}
