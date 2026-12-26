// Pure-JS transcript parsing, alignment, speaker-edit application, speaker
// stats, and JSON/SRT/VTT/TXT formatters for Identify Speakers.
// Zero DOM, zero Node-only imports — shared verbatim between the browser bundle
// and the Node CLI / local MCP runtime.
// No default exports.
import {
  assignSegmentsToSpeakers,
  buildInterveneIndex,
  hasInterveningTurn,
  isDisjointCleanIntervals,
  prepareTurnIndex,
  subtractDisjointIntervals,
} from "./align.js";

export const OVERLAP_MIN_SEC = 0.25;
export const SAMPLE_TARGET_SEC = 3.0;
export const CAPTION_MAX_SEC = 6.0;
export const CAPTION_MAX_CHARS = 84;
const DEFAULT_FRAME_HOP_SEC = 0.01;

// Okabe-Ito high-separation colorblind-safe 8-speaker palette.
export const SPEAKER_PALETTE = Object.freeze([
  "#0072B2", // blue
  "#E69F00", // orange
  "#009E73", // bluish green
  "#CC79A7", // reddish purple
  "#D55E00", // vermilion
  "#56B4E9", // sky blue
  "#B58900", // ochre
  "#64748B", // slate
]);

export function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

export function markOverlaps(turns) {
  for (let i = 0; i < turns.length; i++) turns[i].overlap = false;
  for (let i = 0; i < turns.length; i++) {
    const a = turns[i];
    for (let j = i + 1; j < turns.length; j++) {
      const b = turns[j];
      if (b.start >= a.end) break;
      if (a.speakerId === b.speakerId || !a.speakerId || !b.speakerId) continue;
      const ov = Math.min(a.end, b.end) - Math.max(a.start, b.start);
      if (ov >= OVERLAP_MIN_SEC) {
        a.overlap = true;
        b.overlap = true;
      }
    }
  }
}

function subtractIntervals(a, b, others, disjointClean = false) {
  if (disjointClean && others.length && Number.isFinite(a) && Number.isFinite(b)) {
    return subtractDisjointIntervals(a, b, others);
  }

  let parts = [[a, b]];
  for (const [os, oe] of others) {
    if (oe <= a) continue;
    if (os >= b) break;
    const next = [];
    for (const [ps, pe] of parts) {
      if (oe <= ps || os >= pe) {
        next.push([ps, pe]);
      } else {
        if (os > ps) next.push([ps, os]);
        if (oe < pe) next.push([oe, pe]);
      }
    }
    parts = next;
    if (!parts.length) break;
  }
  return parts;
}

function mergeIntervals(intervals) {
  if (!intervals.length) return [];
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [sorted[0].slice()];
  for (let i = 1; i < sorted.length; i++) {
    const last = out[out.length - 1];
    if (sorted[i][0] <= last[1]) last[1] = Math.max(last[1], sorted[i][1]);
    else out.push(sorted[i].slice());
  }
  return out;
}

function scoreWindow(flat, numFrames, numSlots, rawSlot, startSec, endSec, frameHopSec) {
  if (rawSlot == null || !numFrames) return endSec - startSec;
  const f0 = Math.max(0, Math.floor(startSec / frameHopSec));
  const f1 = Math.min(numFrames, Math.ceil(endSec / frameHopSec));
  if (f1 <= f0) return 0;
  let sum = 0;
  for (let f = f0; f < f1; f++) {
    const off = f * numSlots;
    const selfP = flat[off + rawSlot] ?? 0;
    let maxOther = 0;
    for (let s = 0; s < numSlots; s++) {
      if (s !== rawSlot && flat[off + s] > maxOther) maxOther = flat[off + s];
    }
    sum += selfP - 0.5 * maxOther;
  }
  return sum / (f1 - f0);
}

function pickVoiceSample(speakerId, turns, rawSlot, probInfo, frameHopSec, prefilteredMine = null) {
  const mine = prefilteredMine || turns.filter((t) => t.speakerId === speakerId);
  if (!mine.length) return { sampleStartSec: 0, sampleEndSec: 0 };

  const otherIntervals = [];
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (t.speakerId && t.speakerId !== speakerId) otherIntervals.push([t.start, t.end]);
  }
  const others = mergeIntervals(otherIntervals);
  const othersClean = isDisjointCleanIntervals(others);

  const soloSpans = [];
  for (let i = 0; i < mine.length; i++) {
    const t = mine[i];
    const parts = subtractIntervals(t.start, t.end, others, othersClean);
    for (let j = 0; j < parts.length; j++) {
      const p = parts[j];
      if (p[1] - p[0] >= 0.1) soloSpans.push(p);
    }
  }

  const pickBestWindow = (spans) => {
    let best = null;
    let bestScore = -Infinity;
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i][0];
      const e = spans[i][1];
      const len = e - s;
      if (len <= SAMPLE_TARGET_SEC + 0.05) {
        const winLen = Math.min(len, SAMPLE_TARGET_SEC);
        const mid = (s + e) / 2;
        const ws = Math.max(s, mid - winLen / 2);
        const we = Math.min(e, ws + winLen);
        const qual = probInfo
          ? scoreWindow(probInfo.flat, probInfo.numFrames, probInfo.numSlots, rawSlot, ws, we, frameHopSec)
          : 1;
        // Prefer windows closer to full 3s target when quality is comparable.
        const score = (winLen / SAMPLE_TARGET_SEC) * 2 + qual;
        if (score > bestScore) {
          bestScore = score;
          best = [ws, we];
        }
      } else {
        // Slide a 3.0s window across the span in 0.25s steps.
        const step = 0.25;
        for (let ws = s; ws + SAMPLE_TARGET_SEC <= e + 1e-6; ws += step) {
          const we = Math.min(e, ws + SAMPLE_TARGET_SEC);
          const qual = probInfo
            ? scoreWindow(probInfo.flat, probInfo.numFrames, probInfo.numSlots, rawSlot, ws, we, frameHopSec)
            : 1;
          const score = 2 + qual;
          if (score > bestScore) {
            bestScore = score;
            best = [ws, we];
          }
          // Without frame probabilities, every 3s step scores identically (3), so later steps cannot beat the first.
          if (!probInfo) break;
        }
      }
      // Without frame probabilities, score is bounded above by 3, so once 3 is reached no later span can beat it.
      if (!probInfo && bestScore >= 3) break;
    }
    return best;
  };

  // Prefer solo spans >= 1.5s first; then any solo span; finally fallback to longest own turn.
  const longSolo = soloSpans.filter(([s, e]) => e - s >= 1.5);
  let chosen = pickBestWindow(longSolo.length ? longSolo : soloSpans);
  if (!chosen) {
    const fallbackSpans = mine.map((t) => [t.start, t.end]);
    chosen = pickBestWindow(fallbackSpans) ?? [mine[0].start, Math.min(mine[0].end, mine[0].start + SAMPLE_TARGET_SEC)];
  }
  return {
    sampleStartSec: round3(chosen[0]),
    sampleEndSec: round3(chosen[1]),
  };
}

/**
 * Recompute per-speaker speaking time, share, turn count, and cleanest 3s solo voice sample.
 */
export function summarizeSpeakers(turns, speakerMeta, options = {}) {
  const { probInfo = null, rawSlotById = null, frameHopSec = DEFAULT_FRAME_HOP_SEC, existingSpeakers = null } = options;
  const existingMap = new Map((existingSpeakers || []).map((s) => [s.id, s]));
  const turnsBySpeaker = new Map();
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    let list = turnsBySpeaker.get(t.speakerId);
    if (!list) {
      list = [];
      turnsBySpeaker.set(t.speakerId, list);
    }
    list.push(t);
  }

  const stats = speakerMeta.map((meta, idx) => {
    const mine = meta.id === meta.id ? (turnsBySpeaker.get(meta.id) || []) : [];
    let speakingTotal = 0;
    for (let i = 0; i < mine.length; i++) {
      speakingTotal += Math.max(0, mine[i].end - mine[i].start);
    }
    const speakingSec = round3(speakingTotal);
    const prev = existingMap.get(meta.id);
    let sample;
    if (
      !probInfo &&
      prev &&
      Number.isFinite(prev.sampleStartSec) &&
      Number.isFinite(prev.sampleEndSec) &&
      prev.sampleEndSec > prev.sampleStartSec &&
      mine.some((t) => prev.sampleStartSec >= t.start - 0.05 && prev.sampleEndSec <= t.end + 0.05)
    ) {
      sample = { sampleStartSec: prev.sampleStartSec, sampleEndSec: prev.sampleEndSec };
    } else {
      sample = pickVoiceSample(meta.id, turns, rawSlotById?.get(meta.id) ?? null, probInfo, frameHopSec, mine);
    }
    return {
      id: meta.id,
      label: meta.label,
      color: meta.color || SPEAKER_PALETTE[idx % SPEAKER_PALETTE.length],
      speakingSec,
      share: 0,
      turnCount: mine.length,
      sampleStartSec: sample.sampleStartSec,
      sampleEndSec: sample.sampleEndSec,
    };
  });

  const totalSpeakingSec = stats.reduce((acc, s) => acc + s.speakingSec, 0);
  for (const s of stats) {
    s.share = totalSpeakingSec > 0 ? round4(s.speakingSec / totalSpeakingSec) : 0;
  }
  return stats;
}

function parseTimestampToken(raw) {
  const clean = String(raw || "").trim().replace(",", ".");
  const parts = clean.split(":");
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) return h * 3600 + m * 60 + s;
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s)) return m * 60 + s;
  }
  return NaN;
}

function stripCueTags(text) {
  return String(text || "")
    .replace(/<v\s+[^>]*>/gi, "")
    .replace(/<\/?[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseSrtOrVtt(text) {
  const normalized = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const segments = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock.split("\n").map((l) => l.trimEnd());
    if (!lines.length) continue;
    const first = lines[0].trim();
    if (!first || /^WEBVTT\b/i.test(first) || /^NOTE\b/i.test(first) || /^STYLE\b/i.test(first) || /^REGION\b/i.test(first)) {
      continue;
    }
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx < 0) continue;
    const timeLine = lines[timeIdx];
    const match = /([0-9:.]+(?:[.,][0-9]+)?)\s*-->\s*([0-9:.]+(?:[.,][0-9]+)?)/.exec(timeLine);
    if (!match) continue;
    const start = parseTimestampToken(match[1]);
    const end = parseTimestampToken(match[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const body = stripCueTags(lines.slice(timeIdx + 1).join(" "));
    if (!body) continue;
    segments.push({
      start: round3(Math.max(0, start)),
      end: round3(Math.max(start, end)),
      text: body,
    });
  }
  return segments;
}

function extractJsonSegments(obj) {
  if (Array.isArray(obj)) return readJsonRows(obj);
  const phrases = [obj?.segments, obj?.chunks].find((rows) => Array.isArray(rows) && rows.length);
  if (!Array.isArray(obj?.words) || !obj.words.length) return readJsonRows(phrases || obj?.turns);
  const text = typeof obj.text === "string" ? obj.text.trim() : "";
  if (!phrases && !text) return readJsonRows(obj.words);

  // Transcribe groups words for display. A phrase can span several speakers,
  // so attribute the words before grouping them into turns and captions.
  const words = readJsonRows(obj.words, true);
  const tokens = transcriptTokens(words.map((word) => word.text).join(" "));
  if (text && transcriptTokens(text).join(" ") !== tokens.join(" ")) {
    throw conflictingTranscript();
  }

  // Partial phrases are safe only if their text occurs in order, including repeats.
  let next = 0;
  for (const phrase of phrases || []) {
    for (const token of transcriptTokens(phrase?.text ?? phrase?.word ?? "")) {
      next = tokens.indexOf(token, next);
      if (next < 0) throw conflictingTranscript();
      next++;
    }
  }
  return words;
}

// Compare "go ." and "go." alike without rewriting the imported words.
function transcriptTokens(text) {
  return String(text).match(/[^\s.,!?:;…]+|[.,!?:;…]/gu) || [];
}

function conflictingTranscript() {
  return new Error("The transcript text and timed words disagree. Use matching text or supply just one version.");
}

function readJsonRows(list, requireTimedWords = false) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    const value = item?.text ?? item?.word ?? "";
    const text = String(value).replace(/\s+/g, " ").trim();
    let start = item?.start;
    let end = item?.end;
    if ((!Number.isFinite(Number(start)) || !Number.isFinite(Number(end))) && Array.isArray(item?.timestamp)) {
      [start, end] = item.timestamp;
    }
    if (
      requireTimedWords &&
      (typeof value !== "string" || !text || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start)
    ) {
      throw new Error("Check the timed words. Each word needs text and a valid start and end time.");
    }
    if (!text) continue;
    start = Number(start);
    end = Number(end);
    if (!Number.isFinite(start)) continue;
    if (!Number.isFinite(end) || end < start) end = start;
    out.push({ start: round3(Math.max(0, start)), end: round3(Math.max(start, end)), text });
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Parse a transcript from ToolDrawer transcribe JSON ({ segments | chunks | words }), SRT, or WebVTT.
 */
export function parseTranscript(input, filename = "") {
  if (input && typeof input === "object") {
    const segs = extractJsonSegments(input);
    if (!segs?.length) throw new Error("Transcript JSON does not contain timed segments.");
    return segs;
  }
  const raw = String(input ?? "").replace(/^\uFEFF/, "").trim();
  if (!raw) throw new Error("Transcript file is empty.");

  const ext = String(filename || "").toLowerCase().split(".").pop();
  const looksJson = raw.startsWith("{") || raw.startsWith("[") || ext === "json";
  if (looksJson) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      if (ext === "json" || raw.startsWith("{") || raw.startsWith("[")) {
        throw new Error(`Invalid transcript JSON: ${err.message}`);
      }
      parsed = null;
    }
    if (parsed !== null) {
      const segs = extractJsonSegments(parsed);
      if (!segs?.length) throw new Error("Transcript JSON does not contain timed segments.");
      return segs;
    }
  }

  const segs = parseSrtOrVtt(raw);
  if (!segs.length) {
    throw new Error("Could not read timed cues from this transcript. Use JSON, SRT, or VTT.");
  }
  return segs.sort((a, b) => a.start - b.start || a.end - b.end);
}

function splitToCaptionCues(seg, maxDurationSec = CAPTION_MAX_SEC, maxChars = CAPTION_MAX_CHARS, depth = 0) {
  const text = String(seg?.text || "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  const start = round3(Math.max(0, Number(seg.start) || 0));
  const end = round3(Math.max(start, Number(seg.end) || start));
  const dur = end - start;
  if (depth >= 4 || (text.length <= maxChars && dur <= maxDurationSec)) {
    return [{ start, end, text }];
  }
  const words = text.split(" ");
  const minByDur =
    dur > maxDurationSec && words.length >= 4
      ? Math.min(Math.floor(words.length / 2), Math.ceil(dur / maxDurationSec))
      : 1;
  if (text.length <= maxChars && minByDur <= 1) {
    return [{ start, end, text }];
  }

  const targetChars =
    minByDur > 1
      ? Math.min(maxChars, Math.max(20, Math.ceil(text.length / minByDur)))
      : maxChars;

  const chunks = [];
  let cur = "";
  for (let wi = 0; wi < words.length; wi++) {
    const w = words[wi];
    const next = cur ? `${cur} ${w}` : w;
    const remainingWords = words.length - wi;
    const remainingNeeded = Math.max(0, minByDur - chunks.length - 1);
    const hitCharLimit = cur && next.length > maxChars;
    const hitBalancedLimit =
      cur && remainingNeeded > 0 && cur.length >= targetChars && remainingWords >= remainingNeeded * 2;
    if (hitCharLimit || hitBalancedLimit) {
      chunks.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) chunks.push(cur);

  if (chunks.length <= 1) {
    return [{ start, end, text }];
  }

  const totalWeight = chunks.reduce((acc, c) => acc + Math.max(1, c.length), 0);
  const out = [];
  let cursor = start;
  let accWeight = 0;
  for (let i = 0; i < chunks.length; i++) {
    accWeight += Math.max(1, chunks[i].length);
    const cueEnd = i === chunks.length - 1 ? end : round3(start + (dur * accWeight) / totalWeight);
    const clampedEnd = Math.max(cursor, Math.min(end, cueEnd));
    const sub = { start: round3(cursor), end: round3(clampedEnd), text: chunks[i] };
    if (sub.end - sub.start > maxDurationSec && chunks[i].split(" ").length >= 4) {
      out.push(...splitToCaptionCues(sub, maxDurationSec, maxChars, depth + 1));
    } else {
      out.push(sub);
    }
    cursor = clampedEnd;
  }
  return out;
}

function buildCaptionCues(segments, maxDurationSec = CAPTION_MAX_SEC, maxChars = CAPTION_MAX_CHARS) {
  const split = [];
  if (segments) {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const text = String(seg?.text || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const start = round3(Math.max(0, Number(seg.start) || 0));
      const end = round3(Math.max(start, Number(seg.end) || start));
      if (text.length <= maxChars && end - start <= maxDurationSec) {
        split.push({ start, end, text });
      } else {
        const sub = splitToCaptionCues(seg, maxDurationSec, maxChars);
        for (let j = 0; j < sub.length; j++) split.push(sub[j]);
      }
    }
  }
  if (split.length <= 1) return split;

  // Gently pack word-level sub-1s fragments into readable captions while keeping sentence-sized cues intact.
  const maxCombinedDur = Math.min(4.5, maxDurationSec);
  const packed = [];
  for (let i = 0; i < split.length; i++) {
    const cue = split[i];
    const prev = packed[packed.length - 1];
    if (prev) {
      const prevDur = prev.end - prev.start;
      const curDur = cue.end - cue.start;
      const gap = cue.start - prev.end;
      const combinedLen = prev.text.length + 1 + cue.text.length;
      const combinedDur = Math.max(prev.end, cue.end) - prev.start;
      if (
        prevDur < 1.0 &&
        curDur < 1.0 &&
        gap >= -0.05 &&
        gap <= 0.6 &&
        combinedLen <= maxChars &&
        combinedDur <= maxCombinedDur
      ) {
        prev.end = round3(Math.max(prev.end, cue.end));
        prev.text = `${prev.text} ${cue.text}`;
        continue;
      }
    }
    packed.push(cue);
  }
  return packed;
}

/**
 * Assign each transcript segment to the speaker with max temporal overlap
 * (fallback to nearest turn within `maxNearestGapSec`), then merge adjacent
 * same-speaker blocks cleanly.
 */
export function alignTranscript(turns, transcriptSegments, options = {}) {
  const { maxNearestGapSec = 0.5, maxMergeGapSec = 2.0 } = options;
  if (!Array.isArray(transcriptSegments) || !transcriptSegments.length) return [];

  const sortedTurns = (turns || []).slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const numTurns = sortedTurns.length;
  const labelById = new Map();
  for (let i = 0; i < numTurns; i++) {
    const t = sortedTurns[i];
    if (t.speakerId && !labelById.has(t.speakerId)) labelById.set(t.speakerId, t.speaker);
  }

  const turnIndex = prepareTurnIndex(sortedTurns);
  const { cleanTurns, tStart, tEnd } = turnIndex;
  const assigned = assignSegmentsToSpeakers(
    sortedTurns,
    turnIndex,
    transcriptSegments,
    labelById,
    maxNearestGapSec,
  );

  // Merge adjacent segments assigned to the same speaker when no other speaker intervenes,
  // preserving individual aligned segments for caption-sized SRT/VTT export.
  const merged = [];
  let interveneIndex = null;
  for (let i = 0; i < assigned.length; i++) {
    const item = assigned[i];
    const prev = merged[merged.length - 1];
    const gap = prev ? item.start - prev.end : Infinity;
    let otherIntervened = false;
    if (
      prev &&
      prev.speakerId &&
      item.speakerId === prev.speakerId &&
      gap >= 0.25 &&
      gap <= maxMergeGapSec &&
      numTurns > 0
    ) {
      if (cleanTurns && Number.isFinite(prev.end) && Number.isFinite(item.start)) {
        if (!interveneIndex) interveneIndex = buildInterveneIndex(sortedTurns, tStart, tEnd);
        otherIntervened = hasInterveningTurn(
          tStart,
          interveneIndex,
          prev.end,
          item.start,
          prev.speakerId,
        );
      } else {
        otherIntervened = sortedTurns.some(
          (t) =>
            t.speakerId !== prev.speakerId &&
            Math.min(t.end, item.start) - Math.max(t.start, prev.end) >= 0.25,
        );
      }
    }

    if (prev && prev.speakerId === item.speakerId && gap <= maxMergeGapSec && !otherIntervened) {
      prev.end = Math.max(prev.end, item.end);
      if (prev.textParts.length > 0 || item.text) prev.textParts.push(item.text);
      prev.segments.push({ start: item.start, end: item.end, text: item.text });
    } else {
      merged.push({
        speakerId: item.speakerId,
        speaker: item.speaker,
        start: item.start,
        end: item.end,
        textParts: item.text ? [item.text] : [],
        segments: [{ start: item.start, end: item.end, text: item.text }],
      });
    }
  }

  // Finalize ids, durations, caption cues, and overlap flags between the output aligned turns themselves.
  const alignedTurns = merged.map((block, idx) => ({
    id: `turn_${idx + 1}`,
    speakerId: block.speakerId,
    speaker: block.speaker,
    start: round3(block.start),
    end: round3(block.end),
    durationSec: round3(Math.max(0, block.end - block.start)),
    overlap: false,
    text: block.textParts.join(" "),
    cues: buildCaptionCues(block.segments),
  }));
  markOverlaps(alignedTurns);
  return alignedTurns;
}

/**
 * Attach parsed transcript segments to a diarization result, returning a new result object.
 */
export function attachTranscript(result, transcriptSegments, options = {}) {
  const alignedTurns = alignTranscript(result.turns, transcriptSegments, options);
  const existingSpeakers = result.speakers || [];
  const existingById = new Map();
  for (let i = 0; i < existingSpeakers.length; i++) {
    existingById.set(existingSpeakers[i].id, existingSpeakers[i]);
  }
  const presentIds = new Set();
  for (let i = 0; i < alignedTurns.length; i++) {
    presentIds.add(alignedTurns[i].speakerId);
  }
  const seen = new Set();
  const speakerMeta = [];

  for (let i = 0; i < existingSpeakers.length; i++) {
    const s = existingSpeakers[i];
    if (s.id === s.id && presentIds.has(s.id)) {
      seen.add(s.id);
      speakerMeta.push({ id: s.id, label: s.label, color: s.color });
    }
  }
  for (let i = 0; i < alignedTurns.length; i++) {
    const t = alignedTurns[i];
    if (t.speakerId && !seen.has(t.speakerId)) {
      seen.add(t.speakerId);
      const prev = existingById.get(t.speakerId);
      speakerMeta.push({
        id: t.speakerId,
        label: prev?.label || t.speaker,
        color: prev?.color || SPEAKER_PALETTE[speakerMeta.length % SPEAKER_PALETTE.length],
      });
    }
  }

  const speakers = summarizeSpeakers(alignedTurns, speakerMeta, { existingSpeakers: result.speakers });
  return {
    ...result,
    speakerCount: speakers.length,
    speakers,
    turns: alignedTurns,
    transcriptAligned: alignedTurns.length > 0,
  };
}

/**
 * Pure immutable application of user speaker edits: global renames, speaker merges,
 * and single-turn speaker overrides.
 */
export function applySpeakerEdits(result, edits = {}) {
  const { renames = {}, merges = {}, turnOverrides = {} } = edits || {};

  // Resolve transitive merge chains with cycle guard.
  const resolveMerge = (id) => {
    if (!id) return id;
    let cur = id;
    const visited = new Set([cur]);
    while (Object.prototype.hasOwnProperty.call(merges, cur) && merges[cur]) {
      const target = merges[cur];
      if (!target || visited.has(target)) break;
      visited.add(target);
      cur = target;
    }
    return cur;
  };

  const baseSpeakers = new Map();
  for (const s of result.speakers || []) {
    baseSpeakers.set(s.id, { ...s });
  }

  // Determine canonical speaker label after renames.
  const labelFor = (id, fallback) => {
    if (!id) return fallback || "Unknown";
    if (Object.prototype.hasOwnProperty.call(renames, id)) {
      const custom = String(renames[id] ?? "").trim();
      if (custom) return custom;
    }
    return baseSpeakers.get(id)?.label || fallback || id;
  };

  const nextTurns = (result.turns || []).map((turn, idx) => {
    const override = turnOverrides[turn.id] ?? turnOverrides[String(idx)];
    const rawTarget = override || turn.speakerId;
    const speakerId = resolveMerge(rawTarget);
    return {
      ...turn,
      speakerId,
      speaker: labelFor(speakerId, turn.speaker),
    };
  });

  markOverlaps(nextTurns);

  // Keep surviving speakers in their existing order, omitting merged-away speakers.
  const mergedAway = new Set();
  for (const [fromId, toId] of Object.entries(merges)) {
    if (toId && resolveMerge(fromId) !== fromId) mergedAway.add(fromId);
  }

  const activeIds = new Set(nextTurns.map((t) => t.speakerId).filter(Boolean));
  const survivingMeta = [];
  const seen = new Set();

  for (const s of result.speakers || []) {
    if (mergedAway.has(s.id) || !activeIds.has(s.id)) continue;
    seen.add(s.id);
    survivingMeta.push({
      id: s.id,
      label: labelFor(s.id, s.label),
      color: s.color,
    });
  }
  for (const t of nextTurns) {
    if (t.speakerId && !seen.has(t.speakerId)) {
      seen.add(t.speakerId);
      const prev = baseSpeakers.get(t.speakerId);
      survivingMeta.push({
        id: t.speakerId,
        label: labelFor(t.speakerId, t.speaker),
        color: prev?.color || SPEAKER_PALETTE[survivingMeta.length % SPEAKER_PALETTE.length],
      });
    }
  }

  const speakers = summarizeSpeakers(nextTurns, survivingMeta, { existingSpeakers: result.speakers });
  return {
    ...result,
    speakerCount: speakers.length,
    speakers,
    turns: nextTurns,
  };
}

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

function collectSubtitleCues(result) {
  const cues = [];
  for (const t of result.turns || []) {
    const speaker = sanitizeSubtitleSpeaker(t.speaker);
    if (Array.isArray(t.cues) && t.cues.length) {
      for (const c of t.cues) {
        cues.push({
          start: c.start,
          end: c.end,
          speaker,
          text: sanitizeSubtitleText(c.text),
        });
      }
    } else if (t.text) {
      for (const c of splitToCaptionCues({ start: t.start, end: t.end, text: t.text })) {
        cues.push({
          start: c.start,
          end: c.end,
          speaker,
          text: sanitizeSubtitleText(c.text),
        });
      }
    } else {
      cues.push({
        start: t.start,
        end: t.end,
        speaker,
        text: "",
      });
    }
  }
  return cues;
}

export function formatSpeakersSrt(result) {
  const cues = collectSubtitleCues(result);
  if (!cues.length) return "";
  return cues
    .map((c, i) => {
      const line = c.text ? `${c.speaker}: ${c.text}` : c.speaker;
      return `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${line}\n`;
    })
    .join("\n");
}

export function formatSpeakersVtt(result) {
  const cues = collectSubtitleCues(result);
  if (!cues.length) return "WEBVTT\n";
  const body = cues
    .map((c, i) => {
      const line = c.text ? `<v ${c.speaker}>${c.text}` : c.speaker;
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
        if (t.text) return `${formatClock(t.start)} ${t.speaker}: ${t.text}`;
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
        return `${startStr} - ${endStr} ${t.speaker}${tag}`;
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
