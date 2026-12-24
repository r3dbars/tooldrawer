// Validate saved timelines against the input duration, never the receipt's own duration.
const interval = (row, duration) => Number.isFinite(row?.start) && Number.isFinite(row.end)
  && row.start >= 0 && row.start < row.end && row.end <= duration + 0.1;

export function momentsCheck(data, duration, { mode, count }) {
  const rows = data?.moments;
  const passed = ["query", "highlights"].includes(mode) && data?.mode === mode && (mode !== "query" || (typeof data.query === "string" && data.query.trim().length > 0))
    && Array.isArray(rows) && rows.length > 0 && (count == null || rows.length === count)
    && rows.every((m, i) => interval(m, duration) && m.rank === i + 1 && Number.isFinite(m.score)
      && (i === 0 || m.score <= rows[i - 1].score)
      && Number.isFinite(m.peakSec) && m.start <= m.peakSec && m.peakSec <= m.end)
    && new Set(rows.map(m => m.peakSec)).size === rows.length;
  return { passed, detail: { moments: Array.isArray(rows) ? rows.length : 0 } };
}

function seconds(stamp) {
  return stamp.replace(",", ".").split(":").reduce((sum, n) => sum * 60 + Number(n), 0);
}

function speakerRows(text, format) {
  if (format === "json") return JSON.parse(text)?.turns;
  if (!["srt", "txt"].includes(format)) return [];
  const srt = format === "srt";
  const pattern = srt
    ? /^\d+\n(\d{2}:[0-5]\d:[0-5]\d,\d{3}) --> (\d{2}:[0-5]\d:[0-5]\d,\d{3})\n([^:\n]+)(?:: .+)?$/
    : /^((?:\d+:)?[0-5]\d:[0-5]\d(?:\.\d+)?) - ((?:\d+:)?[0-5]\d:[0-5]\d(?:\.\d+)?) (.+?)(?: \[overlap\])?$/;
  return text.trim().replaceAll("\r\n", "\n").split(srt ? /\n{2,}/ : "\n").map(block => {
    const match = pattern.exec(block);
    return match && { start: seconds(match[1]), end: seconds(match[2]), speaker: match[3] };
  });
}

export function speakersCheck(text, duration, { format, labels = [] }) {
  const rows = speakerRows(text, format);
  const names = new Set();
  // The three speech clips occupy most of the podcast apart from two 3 s gaps.
  let covered = 0, end = 0;
  const passed = Array.isArray(rows) && rows.every((r, i) => {
    if (!interval(r, duration) || (i && r.start < rows[i - 1].start)) return false;
    if (typeof r.speaker !== "string" || !r.speaker.trim() || /^unknown$/i.test(r.speaker.trim())) return false;
    covered += Math.max(0, r.end - Math.max(end, r.start));
    end = Math.max(end, r.end);
    names.add(r.speaker.trim().toLowerCase());
    return true;
  }) && covered >= duration * 0.4 && names.size >= 2 && labels.every(label => names.has(label.toLowerCase()));
  return { passed, detail: { speakers: names.size } };
}

// Inputs are decoded to the same mono rate. A quiet residual is plausible on the
// speech-only fixture, but an empty track, duplicate or unrelated pair is not.
export function stemsCheck(input, voice, music, requireMusic) {
  const fits = samples => samples?.length > 0 && Math.abs(samples.length - input.length) <= input.length * 0.02;
  if (!fits(voice) || (requireMusic && !fits(music))) return { passed: false, detail: { reason: "stem_length" } };
  let source = 0, speech = 0, residual = 0, change = 0, error = 0;
  for (let i = 0; i < input.length; i++) {
    const v = voice[i] ?? 0, m = music?.[i] ?? 0;
    source += input[i] ** 2;
    speech += v ** 2;
    residual += m ** 2;
    change += (input[i] - v) ** 2;
    error += (input[i] - v - m) ** 2;
  }
  const passed = source > 0 && speech > source * 0.1 && change > 0 && error < source * 0.25
    && (!requireMusic || (residual > 0 && residual < speech && error < change));
  return { passed, detail: { paired: requireMusic } };
}

// Neither trial input has a reference music stem. A residual or a changed
// audio stream alone cannot prove attenuation, even when rescoring old runs.
export function qualifyExport(spec, check) {
  if (!check?.passed || !(spec?.type === "stems" || spec?.preservePicture)) return check;
  return { passed: false, detail: { ...check.detail, export_ok: true, reason: "no_music_reference" } };
}
