// Timed captions for Translate Subtitles: read an SRT or VTT file into cues, and write the
// translated cues back in either format. Pure, so the quality benchmark reads and writes cues
// with the panel's own code (tests/tool-quality-legacy.test.mjs).
// A failure with a fixed reason, as workflow-kit.js coded() makes it.
const coded = (message, code) => Object.assign(Error(message), { code });
export function parseCues(text) {
  const cues = [];
  for (const block of text
    .replace(/^\uFEFF/, "")
    .replace(/\r/g, "")
    .trim()
    .split(/\n[ \t]*\n/)) {
    const lines = block.split("\n");
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const id = lines[0].includes("-->") ? "" : lines.shift();
    const timing = lines.shift();
    if (
      !timing?.match(/^(?:\d+:)?\d\d:\d\d[.,]\d{3}\s+-->\s+(?:\d+:)?\d\d:\d\d[.,]\d{3}/) ||
      !lines.join("").trim()
    )
      throw coded("Check caption timing and blank lines between cues.", "bad_format");
    cues.push({ id, timing, text: lines.join(" ") });
  }
  if (!cues.length || cues.length > 150) throw coded("Select 1 to 150 timed Spanish captions.", cues.length ? "too_large" : "empty_input");
  return cues;
}
export function exportCues(cues, vtt) {
  return (
    (vtt ? "WEBVTT\n\n" : "") +
    cues
      .map(({ id, timing, text }, i) => {
        const stamp = timing.replace(/(\d+):(\d\d)[.,](\d{3})/g, "$1:$2" + (vtt ? "." : ",") + "$3");
        const times = vtt
          ? stamp
          : stamp
              .split(/\s+-->\s+/)
              .map((s) => s.split(" ")[0])
              .map((s) => (s.split(":").length === 2 ? "00:" + s : s))
              .join(" --> ");
        return [id || String(i + 1), times, text].join("\n");
      })
      .join("\n\n") +
    "\n"
  );
}
