// JSON / SRT / VTT / TXT export for Identify Speakers.
// Zero DOM, zero Node-only imports — shared verbatim between the browser bundle
// and the Node CLI / local MCP runtime.
// No default exports.
import { escapeVttPayload } from "../formats.js";
import { CAPTION_MAX_LINE, splitToCaptionCues } from "./format.js";

/**
 * Format seconds as MM:SS (or H:MM:SS when >= 1 hour).
 */
export function formatClock(seconds) {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatSubtitleTime(seconds, sep) {
  const ms = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const rem = ms % 1000;
  return (
    String(h).padStart(2, "0") +
    ":" +
    String(m).padStart(2, "0") +
    ":" +
    String(s).padStart(2, "0") +
    sep +
    String(rem).padStart(3, "0")
  );
}

export function formatSrtTime(seconds) {
  return formatSubtitleTime(seconds, ",");
}

export function formatVttTime(seconds) {
  return formatSubtitleTime(seconds, ".");
}

export function formatSpeakersJson(result) {
  const payload = {
    durationSec: result.durationSec ?? 0,
    speakerCount: result.speakerCount ?? (result.speakers?.length || 0),
    transcriptAligned: Boolean(result.transcriptAligned),
    speakers: (result.speakers || []).map(({ id, label, speakingSec, share, turnCount, sampleStartSec, sampleEndSec }) => ({
      id,
      label,
      speakingSec,
      share,
      turnCount,
      sampleStartSec,
      sampleEndSec,
    })),
    turns: (result.turns || []).map((t) => ({
      id: t.id,
      speakerId: t.speakerId,
      speaker: t.speaker,
      start: t.start,
      end: t.end,
      durationSec: t.durationSec,
      overlap: Boolean(t.overlap),
      ...(t.text != null ? { text: t.text } : {}),
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function formatClockTenths(seconds) {
  const totalTenths = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 10));
  const tenths = totalTenths % 10;
  const s = Math.floor(totalTenths / 10);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}.${tenths}` : `${mm}:${ss}.${tenths}`;
}

function sanitizeSubtitleSpeaker(name) {
  return String(name ?? "")
    .replace(/[\r\n<>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "Unknown";
}

function sanitizeSubtitleText(text) {
  return String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizePlainLine(value, fallback = "") {
  const clean = String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean || fallback;
}

export function wrapSubtitleLines(text, maxLine = CAPTION_MAX_LINE) {
  if (!Number.isInteger(maxLine) || maxLine < 1) throw new RangeError("Expected a positive line length.");
  const raw = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!raw || raw.length <= maxLine) return raw;
  const words = raw.split(" ");
  const lines = [];
  let cur = "";
  for (let i = 0; i < words.length; i++) {
    let w = words[i];
    while (w.length > maxLine) {
      if (cur) {
        lines.push(cur);
        cur = "";
      }
      // A line break between surrogate halves would write two U+FFFDs.
      let end = maxLine;
      if (w.codePointAt(end - 1) > 0xffff) end = end === 1 ? 2 : end - 1;
      lines.push(w.slice(0, end));
      w = w.slice(end);
    }
    if (!w) continue;
    const next = cur ? `${cur} ${w}` : w;
    if (cur && next.length > maxLine) {
      lines.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines.join("\n");
}

function ensureCueTimes(start, end) {
  let s = Number(start);
  let e = Number(end);
  if (!Number.isFinite(s)) s = 0;
  if (!Number.isFinite(e)) e = s;
  s = Math.max(0, s);
  e = Math.max(s, e);
  const startMs = Math.round(s * 1000);
  let endMs = Math.round(e * 1000);
  if (endMs <= startMs) endMs = startMs + 1;
  return { start: startMs / 1000, end: endMs / 1000 };
}

function collectSubtitleCues(result) {
  const cues = [];
  for (const t of result.turns || []) {
    const speaker = sanitizeSubtitleSpeaker(t.speaker);
    if (Array.isArray(t.cues) && t.cues.length) {
      for (const c of t.cues) {
        const times = ensureCueTimes(c.start, c.end);
        cues.push({
          start: times.start,
          end: times.end,
          speaker,
          text: sanitizeSubtitleText(c.text),
        });
      }
    } else if (t.text) {
      for (const c of splitToCaptionCues({ start: t.start, end: t.end, text: t.text })) {
        const times = ensureCueTimes(c.start, c.end);
        cues.push({
          start: times.start,
          end: times.end,
          speaker,
          text: sanitizeSubtitleText(c.text),
        });
      }
    } else if (!result.transcriptAligned) {
      // Beside words, a subtitle that is only a name says nothing.
      const times = ensureCueTimes(t.start, t.end);
      cues.push({
        start: times.start,
        end: times.end,
        speaker,
        text: "",
      });
    }
  }
  // A later speaker can start before the first speaker’s last split caption.
  return cues.sort((a, b) => a.start - b.start);
}

export function formatSpeakersSrt(result) {
  const cues = collectSubtitleCues(result);
  if (!cues.length) return "";
  return cues
    .map((c, i) => {
      // Keep comparisons like "2 < 5" while neutralizing actual tags.
      const text = c.text.replace(/<([/!]?[a-z][^<>]*)>/gi, "$1");
      const line = text ? `${c.speaker}: ${text}` : c.speaker;
      return `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${wrapSubtitleLines(line)}\n`;
    })
    .join("\n");
}

export function formatSpeakersVtt(result) {
  const cues = collectSubtitleCues(result);
  if (!cues.length) return "WEBVTT\n";
  const body = cues
    .map((c, i) => {
      const line = c.text
        ? `<v ${escapeVttPayload(c.speaker)}>${escapeVttPayload(wrapSubtitleLines(c.text))}`
        : escapeVttPayload(wrapSubtitleLines(c.speaker));
      return `${i + 1}\n${formatVttTime(c.start)} --> ${formatVttTime(c.end)}\n${line}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

export function formatSpeakersTxt(result) {
  const turns = result.turns || [];
  if (!turns.length) return "";
  return (
    turns
      .map((t) => {
        const speaker = sanitizePlainLine(t.speaker, "Unknown");
        const text = sanitizePlainLine(t.text);
        if (text) return `${formatClock(t.start)} ${speaker}: ${text}`;
        const tag = t.overlap ? " [overlap]" : "";
        let startStr = formatClock(t.start);
        let endStr = formatClock(t.end);
        if (startStr === endStr && t.end > t.start) {
          startStr = formatClockTenths(t.start);
          endStr = formatClockTenths(t.end);
          if (startStr === endStr) {
            startStr = formatClockTenths(Math.floor(t.start * 10) / 10);
            endStr = formatClockTenths(Math.ceil(t.end * 10) / 10);
          }
        }
        return `${startStr} - ${endStr} ${speaker}${tag}`;
      })
      .join("\n") + "\n"
  );
}

export function formatSpeakers(result, format = "json") {
  switch (String(format || "json").toLowerCase()) {
    case "json":
      return formatSpeakersJson(result);
    case "srt":
      return formatSpeakersSrt(result);
    case "vtt":
      return formatSpeakersVtt(result);
    case "txt":
    case "text":
      return formatSpeakersTxt(result);
    default:
      throw new Error(`Unsupported format: ${format}. Use json, srt, vtt, or txt.`);
  }
}
