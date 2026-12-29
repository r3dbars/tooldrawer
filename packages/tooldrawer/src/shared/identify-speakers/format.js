// Pure-JS transcript parsing, alignment, speaker-edit application, and speaker
// stats for Identify Speakers. JSON/SRT/VTT/TXT writers live in export.js.
// Zero DOM, zero Node-only imports — shared verbatim between the browser bundle
// and the Node CLI / local MCP runtime.
// No default exports.
import { decodeTranscript, isWebVtt, subtitleBlocks, subtitleMilliseconds, subtitleText } from "../formats.js";
import {
  assignSegmentsToSpeakers,
  assignedSpeakerLabel,
  buildInterveneIndex,
  hasInterveningTurn,
  isDisjointCleanIntervals,
  prepareTurnIndex,
  segmentTimes,
  subtractDisjointIntervals,
  turnFinder,
} from "./align.js";

export const OVERLAP_MIN_SEC = 0.25;
export const SAMPLE_TARGET_SEC = 3.0;
export const CAPTION_MAX_SEC = 6.0;
export const CAPTION_MAX_CHARS = 84;
export const CAPTION_MAX_LINE = 42;
const DEFAULT_FRAME_HOP_SEC = 0.01;
// A phrase stays whole when one speaker talks through this much of it and
// nobody else has this long to themselves inside it.
const PHRASE_COVER = 0.9;
const PHRASE_OTHER_SEC = 0.5;
// A breath in the middle of a sentence does not start a new turn.
const BREATH_SEC = 0.5;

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

function speakerIdPresent(id) {
  return id != null && id !== "";
}

export function markOverlaps(turns) {
  for (let i = 0; i < turns.length; i++) turns[i].overlap = false;
  for (let i = 0; i < turns.length; i++) {
    const a = turns[i];
    for (let j = i + 1; j < turns.length; j++) {
      const b = turns[j];
      if (b.start >= a.end) break;
      if (a.speakerId === b.speakerId || !speakerIdPresent(a.speakerId) || !speakerIdPresent(b.speakerId)) continue;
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
    if (speakerIdPresent(t.speakerId) && t.speakerId !== speakerId) otherIntervals.push([t.start, t.end]);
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

function parseSrtOrVtt(text) {
  const segments = [];
  const vtt = isWebVtt(text);

  for (const lines of subtitleBlocks(text)) {
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx < 0) continue;
    const timeLine = lines[timeIdx];
    const match = /([0-9:.]+(?:[.,][0-9]+)?)\s*-->\s*([0-9:.]+(?:[.,][0-9]+)?)/.exec(timeLine);
    if (!match) continue;
    const start = parseTimestampToken(match[1]);
    const end = parseTimestampToken(match[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const body = subtitleText(lines.slice(timeIdx + 1), vtt);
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
  if (input instanceof ArrayBuffer || input instanceof Uint8Array) input = decodeTranscript(input);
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

const cueSeconds = seconds => subtitleMilliseconds(seconds) / 1000;

export function splitToCaptionCues(seg, maxDurationSec = CAPTION_MAX_SEC, maxChars = CAPTION_MAX_CHARS, depth = 0) {
  const text = String(seg?.text || "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  const times = segmentTimes(seg);
  const start = cueSeconds(Math.max(0, Number.isFinite(times.start) ? times.start : 0));
  const end = cueSeconds(Math.max(start, Number.isFinite(times.end) ? times.end : start));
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
    const cueEnd = i === chunks.length - 1 ? end : cueSeconds(start + (dur * accWeight) / totalWeight);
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

function uniqueInteriorCuts(start, end, turns) {
  const cuts = [];
  for (let i = 0; i < turns.length; i++) {
    const ts = turns[i].start;
    const te = turns[i].end;
    if (ts > start && ts < end) cuts.push(ts);
    if (te > start && te < end) cuts.push(te);
  }
  if (!cuts.length) return null;
  cuts.sort((a, b) => a - b);
  const uniq = [start];
  for (let i = 0; i < cuts.length; i++) {
    if (cuts[i] > uniq[uniq.length - 1]) uniq.push(cuts[i]);
  }
  if (end > uniq[uniq.length - 1]) uniq.push(end);
  return uniq.length > 2 ? uniq : null;
}

/**
 * The one speaker who says this whole phrase, or null when it runs across a
 * change of speaker. People talk over each other, so more than one can cover
 * the phrase. Then it belongs to the one who starts and stops closest to it.
 */
function wholePhraseSpeaker(start, end, turns) {
  const bySpeaker = new Map();
  const spoken = [];
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const part = [Math.max(start, t.start), Math.min(end, t.end)];
    spoken.push(part);
    if (!speakerIdPresent(t.speakerId)) continue;
    const own = bySpeaker.get(t.speakerId);
    if (!own) bySpeaker.set(t.speakerId, { parts: [part], from: t.start, to: t.end });
    else {
      own.parts.push(part);
      own.from = Math.min(own.from, t.start);
      own.to = Math.max(own.to, t.end);
    }
  }
  const length = (parts) => parts.reduce((sum, [a, b]) => sum + b - a, 0);
  // Pauses belong to nobody, so measure against the time somebody is talking.
  const total = length(mergeIntervals(spoken));
  let best = null;
  let bestDistance = Infinity;
  for (const [id, { parts, from, to }] of bySpeaker) {
    const own = length(mergeIntervals(parts));
    if (own < total * PHRASE_COVER || total - own >= PHRASE_OTHER_SEC) continue;
    const distance = Math.abs(start - from) + Math.abs(end - to);
    if (distance < bestDistance - 1e-6) {
      best = id;
      bestDistance = distance;
    }
  }
  return best;
}

function splitTextByWeights(text, weights) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();
  const words = raw ? raw.split(" ") : [];
  const n = weights.length;
  if (n <= 0) return [];
  if (n === 1) return [raw];
  if (!words.length) return Array.from({ length: n }, () => "");

  const safeW = weights.map((w) => Math.max(0, Number(w) || 0));
  const total = safeW.reduce((acc, w) => acc + w, 0) || 1;
  const parts = Array.from({ length: n }, () => []);
  let allocated = 0;
  let cum = 0;
  for (let i = 0; i < n; i++) {
    cum += safeW[i];
    const target = i === n - 1 ? words.length : Math.round((cum / total) * words.length);
    const take = Math.max(allocated, Math.min(words.length, target));
    parts[i] = words.slice(allocated, take);
    allocated = take;
  }
  if (allocated < words.length) {
    for (let i = allocated; i < words.length; i++) parts[n - 1].push(words[i]);
  }
  return parts.map((p) => p.join(" "));
}

/**
 * Split a phrase that crosses a speaker change so words are not attributed to
 * only the speaker with max overlap. A phrase one speaker says from start to
 * end stays whole and names that speaker in `saidBy`, even when somebody else
 * talks over it. Same-speaker fragments merge later. A segment that already
 * names the turn it was heard in (`said`) is left alone.
 */
export function splitTranscriptAtTurns(segments, sortedTurns) {
  if (!Array.isArray(segments) || !segments.length || !sortedTurns?.length) return segments || [];
  const out = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const { start, end } = segmentTimes(seg);
    const text = String(seg.text || "").replace(/\s+/g, " ").trim();
    if (seg.said || !text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      out.push(seg);
      continue;
    }
    const inside = [];
    for (let k = 0; k < sortedTurns.length; k++) {
      const t = sortedTurns[k];
      if (t.start >= end) break;
      if (t.end > start && t.start < t.end) inside.push(t);
    }
    // A pause or a little silence at the end of a supplied cue can otherwise
    // turn the last word into a separate, fraction-of-a-second subtitle.
    if (!inside.some((t) => t.speakerId !== inside[0].speakerId)) {
      out.push(seg);
      continue;
    }
    // One word is too short to tell two people apart by where it starts and stops.
    const saidBy = text.includes(" ") ? wholePhraseSpeaker(start, end, inside) : null;
    if (saidBy != null) {
      out.push({ ...seg, saidBy });
      continue;
    }
    const cuts = uniqueInteriorCuts(start, end, inside);
    if (!cuts) {
      out.push(seg);
      continue;
    }
    const slices = [];
    const weights = [];
    for (let k = 0; k < cuts.length - 1; k++) {
      const a = cuts[k];
      const b = cuts[k + 1];
      if (b <= a) continue;
      slices.push({ start: a, end: b });
      weights.push(b - a);
    }
    if (slices.length <= 1) {
      out.push(seg);
      continue;
    }
    const parts = splitTextByWeights(text, weights);
    let emitted = 0;
    for (let k = 0; k < slices.length; k++) {
      if (!parts[k]) continue;
      out.push({ start: slices[k].start, end: slices[k].end, text: parts[k] });
      emitted++;
    }
    if (!emitted) out.push(seg);
  }
  return out;
}

function clampTurnBound(n) {
  if (!Number.isFinite(n)) return n;
  return Math.max(0, n);
}

function buildCaptionCues(segments, maxDurationSec = CAPTION_MAX_SEC, maxChars = CAPTION_MAX_CHARS) {
  const split = [];
  if (segments) {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const text = String(seg?.text || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const times = segmentTimes(seg);
      const start = cueSeconds(Math.max(0, Number.isFinite(times.start) ? times.start : 0));
      const end = cueSeconds(Math.max(start, Number.isFinite(times.end) ? times.end : start));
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
    if (speakerIdPresent(t.speakerId) && !labelById.has(t.speakerId)) labelById.set(t.speakerId, t.speaker);
  }

  const turnIndex = prepareTurnIndex(sortedTurns);
  const { cleanTurns, tStart, tEnd } = turnIndex;
  const splitSegments = splitTranscriptAtTurns(transcriptSegments, sortedTurns);
  const assigned = assignSegmentsToSpeakers(sortedTurns, turnIndex, splitSegments, labelById, maxNearestGapSec);

  for (let i = 0; i < assigned.length; i++) {
    const { said, saidBy = said?.speakerId } = splitSegments[i];
    if (said) assigned[i].home = said;
    if (said || saidBy != null) {
      assigned[i].speakerId = saidBy;
      assigned[i].speaker = assignedSpeakerLabel(saidBy, labelById);
    }
  }
  const homeOf = cleanTurns ? turnFinder(sortedTurns) : () => null;

  // Chronological order keeps merged turn bounds monotonic and preserves every word.
  assigned.sort((a, b) => a.start - b.start || a.end - b.end);

  // Merge adjacent segments of the same detected turn when no other speaker intervenes.
  // Separate turns stay separate, so each one can still be given to somebody else.
  // Preserve individual aligned segments for caption-sized SRT/VTT export.
  const merged = [], wordless = [];
  let interveneIndex = null;
  for (let i = 0; i < assigned.length; i++) {
    const item = assigned[i];
    // A turn heard without words keeps its row, and does not break the sentence it falls in.
    if (item.home && !item.text) {
      wordless.push({ ...item, textParts: [], segments: [] }); continue;
    }
    const prev = merged[merged.length - 1];
    const gap = prev ? item.start - prev.end : Infinity;
    const home = item.home ?? homeOf(item);
    const sameTurn =
      !prev || home === prev.home ||
      (home && prev.home && home.start - prev.home.end < BREATH_SEC && !/[.?!…]["'”’)\]]*$/.test(prev.textParts.at(-1) ?? ""));
    let otherIntervened = false;
    if (
      prev &&
      speakerIdPresent(prev.speakerId) &&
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

    const finiteBounds =
      Number.isFinite(item.start) &&
      Number.isFinite(item.end) &&
      (!prev || (Number.isFinite(prev.start) && Number.isFinite(prev.end)));
    if (
      prev &&
      prev.speakerId === item.speakerId &&
      gap <= maxMergeGapSec &&
      sameTurn &&
      !otherIntervened &&
      finiteBounds
    ) {
      prev.start = Math.min(prev.start, item.start);
      prev.end = Math.max(prev.end, item.end);
      if (prev.textParts.length > 0 || item.text) prev.textParts.push(item.text);
      prev.segments.push({ start: item.start, end: item.end, text: item.text });
      prev.home = home;
    } else {
      merged.push({
        speakerId: item.speakerId,
        speaker: item.speaker,
        start: item.start,
        end: item.end,
        home,
        textParts: item.text ? [item.text] : [],
        segments: [{ start: item.start, end: item.end, text: item.text }],
      });
    }
  }

  if (wordless.length) merged.push(...wordless), merged.sort((a, b) => a.start - b.start || a.end - b.end);

  // Finalize ids, durations, caption cues, and overlap flags between the output aligned turns themselves.
  const alignedTurns = merged.map((block, idx) => {
    const start = round3(clampTurnBound(block.start));
    const end = round3(Math.max(start, clampTurnBound(block.end)));
    return {
      id: `turn_${idx + 1}`,
      speakerId: block.speakerId,
      speaker: block.speaker,
      start,
      end,
      durationSec: round3(Math.max(0, end - start)),
      overlap: false,
      text: block.textParts.join(" "),
      cues: buildCaptionCues(block.segments),
    };
  });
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
    if (speakerIdPresent(alignedTurns[i].speakerId)) presentIds.add(alignedTurns[i].speakerId);
  }
  const originalTurnIds = new Set();
  const originalTurns = result.turns || [];
  for (let i = 0; i < originalTurns.length; i++) {
    if (speakerIdPresent(originalTurns[i].speakerId)) originalTurnIds.add(originalTurns[i].speakerId);
  }
  const seen = new Set();
  const speakerMeta = [];

  for (let i = 0; i < existingSpeakers.length; i++) {
    const s = existingSpeakers[i];
    if (s.id !== s.id) continue;
    if (presentIds.has(s.id) || originalTurnIds.has(s.id)) {
      seen.add(s.id);
      speakerMeta.push({ id: s.id, label: s.label, color: s.color });
    }
  }
  for (let i = 0; i < alignedTurns.length; i++) {
    const t = alignedTurns[i];
    if (speakerIdPresent(t.speakerId) && !seen.has(t.speakerId)) {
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
    if (!speakerIdPresent(id)) return id;
    let cur = id;
    const visited = new Set([cur]);
    while (Object.prototype.hasOwnProperty.call(merges, cur) && speakerIdPresent(merges[cur])) {
      const target = merges[cur];
      if (visited.has(target)) break;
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
    if (!speakerIdPresent(id)) return fallback || "Unknown";
    if (Object.prototype.hasOwnProperty.call(renames, id)) {
      const custom = String(renames[id] ?? "").trim();
      if (custom) return custom;
    }
    return baseSpeakers.get(id)?.label || fallback || id;
  };

  const nextTurns = (result.turns || []).map((turn, idx) => {
    const override = turnOverrides[turn.id] ?? turnOverrides[String(idx)];
    const rawTarget = speakerIdPresent(override) ? override : turn.speakerId;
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
    if (speakerIdPresent(toId) && resolveMerge(fromId) !== fromId) mergedAway.add(fromId);
  }

  const activeIds = new Set(nextTurns.map((t) => t.speakerId).filter(speakerIdPresent));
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
    if (speakerIdPresent(t.speakerId) && !seen.has(t.speakerId)) {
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
 * Attach a transcript to turns somebody has already corrected. `detected` holds the turns
 * the words are matched to, `shown` the rows on screen, which are the same turns or an
 * earlier transcript. Rows are rebuilt around the words, so the corrections are carried
 * over by time, not by row number. Words heard in one detected turn carry its place in
 * `detected.turns` as `turn`, and stay with whoever has that turn. Returns the next `detected`, `shown` and `turnOverrides`.
 */
export function attachToCorrected({ detected, shown }, edits, segments) {
  const { merges = {}, turnOverrides = {} } = edits || {};
  const said = applySpeakerEdits(shown, { merges, turnOverrides }).turns;
  const corrected = said
    .map((turn, i) => ({ start: turn.start, end: turn.end, was: shown.turns[i].speakerId, now: turn.speakerId, id: turn.id }))
    .filter((row, i) => speakerIdPresent(turnOverrides[row.id] ?? turnOverrides[String(i)]));

  // Move the corrected part of each detected turn, so the words land on the right person.
  const turns = [];
  const pieces = [];
  for (const turn of detected.turns) {
    let from = turn.start;
    const own = [];
    pieces.push(own);
    const piece = (end, speakerId) => {
      if (end > from) own.push({ ...turn, start: from, end, durationSec: round3(end - from), speakerId });
      from = Math.max(from, end);
    };
    for (const row of corrected) {
      if (row.was !== turn.speakerId || row.end <= from || row.start >= turn.end) continue;
      if (row.start - from >= OVERLAP_MIN_SEC) piece(row.start, turn.speakerId);
      piece(turn.end - row.end < OVERLAP_MIN_SEC ? turn.end : row.end, row.now);
    }
    piece(turn.end, turn.speakerId);
    turns.push(...own);
  }
  turns.sort((a, b) => a.start - b.start || a.end - b.end);
  turns.forEach((turn, i) => (turn.id = `turn_${i + 1}`));
  const nextDetected = applySpeakerEdits({ ...detected, turns }, { merges });
  const place = new Map(turns.map((turn, i) => [turn, nextDetected.turns[i]]));
  const shared = (piece, seg) => Math.min(piece.end, seg.end) - Math.max(piece.start, seg.start);
  const nextShown = attachTranscript(nextDetected, segments.map((seg) => {
    const own = pieces[seg.turn];
    return own?.length ? { ...seg, said: place.get(own.reduce((a, b) => (shared(b, seg) > shared(a, seg) ? b : a))) } : seg;
  }));

  // Words outside every detected turn have only the correction to go by.
  const nextOverrides = {};
  for (const row of corrected) {
    for (const turn of nextShown.turns) {
      const overlap = Math.min(turn.end, row.end) - Math.max(turn.start, row.start);
      const same = turn.speakerId === row.was || !speakerIdPresent(turn.speakerId) || !speakerIdPresent(row.was);
      if (same && turn.speakerId !== row.now && overlap > (turn.end - turn.start) / 2) nextOverrides[turn.id] = row.now;
    }
  }
  return { detected: nextDetected, shown: nextShown, turnOverrides: nextOverrides };
}
