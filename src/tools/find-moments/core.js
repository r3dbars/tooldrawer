// Pure-JS core for Find Video Moments (TinyCLIP ViT-40M-32).
// Shared byte-for-byte between the browser worker and packages/tooldrawer.
// Zero DOM and zero Node-only imports. No default exports.

export const CLIP_SIZE = 224;
export const CLIP_MEAN = Object.freeze([0.48145466, 0.4578275, 0.40821073]);
export const CLIP_STD = Object.freeze([0.26862954, 0.26130258, 0.27577711]);
export const CLIP_MAX_LEN = 77;
export const CLIP_BOS_ID = 49406;
export const CLIP_EOS_ID = 49407;
export const DEFAULT_TOP = 5;
export const AUDIO_RMS_RATE = 16000;

function buildByteEncoder() {
  const bs = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) {
      bs.push(b);
      cs.push(256 + n);
      n++;
    }
  }
  const map = new Map();
  for (let i = 0; i < bs.length; i++) {
    map.set(bs[i], String.fromCharCode(cs[i]));
  }
  return map;
}

const BYTE_ENCODER = buildByteEncoder();
const CLIP_TOKEN_PATTERN = /'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+/gu;

/**
 * Pure-JS CLIP ByteLevel BPE tokenizer built from Hugging Face `tokenizer.json`.
 * Returns `{ encode(text), bosId, eosId, padId, maxLen }`.
 */
export function createClipTokenizer(tokenizerJson, { maxLen = CLIP_MAX_LEN, padId } = {}) {
  const data = typeof tokenizerJson === "string" ? JSON.parse(tokenizerJson) : tokenizerJson;
  const vocab = data?.model?.vocab;
  const rawMerges = data?.model?.merges;
  if (!vocab || typeof vocab !== "object" || !Array.isArray(rawMerges)) {
    throw new Error("Invalid CLIP tokenizer.json: missing model.vocab or model.merges");
  }

  const merges = new Map();
  for (let i = 0; i < rawMerges.length; i++) {
    const entry = rawMerges[i];
    const key = Array.isArray(entry) ? `${entry[0]} ${entry[1]}` : String(entry);
    merges.set(key, i);
  }

  const bosId = vocab["<|startoftext|>"] ?? CLIP_BOS_ID;
  const eosId = vocab["<|endoftext|>"] ?? CLIP_EOS_ID;
  const resolvedPadId = padId ?? eosId;
  const cache = new Map();
  const utf8 = new TextEncoder();

  function bpe(token) {
    const hit = cache.get(token);
    if (hit !== undefined) return hit;
    let word = Array.from(token);
    if (!word.length) return [];
    word[word.length - 1] += "</w>";

    while (word.length > 1) {
      let bestPair = null;
      let bestRank = Infinity;
      for (let i = 0; i < word.length - 1; i++) {
        const rank = merges.get(`${word[i]} ${word[i + 1]}`);
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          bestPair = [word[i], word[i + 1]];
        }
      }
      if (!bestPair) break;

      const next = [];
      for (let i = 0; i < word.length; ) {
        if (i < word.length - 1 && word[i] === bestPair[0] && word[i + 1] === bestPair[1]) {
          next.push(bestPair[0] + bestPair[1]);
          i += 2;
        } else {
          next.push(word[i]);
          i++;
        }
      }
      word = next;
    }

    if (cache.size < 4096) cache.set(token, word);
    return word;
  }

  function encode(text) {
    const norm = String(text ?? "").slice(0, 500).normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
    const ids = [bosId];
    const matches = norm.match(CLIP_TOKEN_PATTERN);
    if (matches) {
      for (const word of matches) {
        if (ids.length >= maxLen - 1) break;
        let byteStr = "";
        for (const b of utf8.encode(word)) {
          byteStr += BYTE_ENCODER.get(b);
        }
        for (const piece of bpe(byteStr)) {
          const id = vocab[piece];
          if (id !== undefined) {
            ids.push(id);
            if (ids.length >= maxLen - 1) break;
          }
        }
      }
    }

    if (ids.length >= maxLen) ids.length = maxLen - 1;
    ids.push(eosId);

    const activeLen = ids.length;
    const inputIds = new BigInt64Array(maxLen);
    const attentionMask = new BigInt64Array(maxLen);
    for (let i = 0; i < maxLen; i++) {
      if (i < activeLen) {
        inputIds[i] = BigInt(ids[i]);
        attentionMask[i] = 1n;
      } else {
        inputIds[i] = BigInt(resolvedPadId);
        attentionMask[i] = 0n;
      }
    }
    return { inputIds, attentionMask, length: maxLen, activeLength: activeLen };
  }

  return { encode, bosId, eosId, padId: resolvedPadId, maxLen };
}

/**
 * Converts RGB (3 channels) or RGBA (4 channels) uint8 pixels into a planar
 * NCHW Float32Array normalized with CLIP mean and std.
 */
export function rgbToClipTensor(rgbBytes, width = CLIP_SIZE, height = CLIP_SIZE) {
  const hw = width * height;
  if (!(hw > 0)) throw new Error("Invalid image dimensions");
  let channels;
  if (rgbBytes.length === hw * 3) channels = 3;
  else if (rgbBytes.length === hw * 4) channels = 4;
  else throw new Error(`Expected ${hw * 3} (RGB) or ${hw * 4} (RGBA) bytes, got ${rgbBytes.length}`);

  const out = new Float32Array(3 * hw);
  const m0 = CLIP_MEAN[0], m1 = CLIP_MEAN[1], m2 = CLIP_MEAN[2];
  const s0 = CLIP_STD[0], s1 = CLIP_STD[1], s2 = CLIP_STD[2];
  const inv255 = 1 / 255;

  for (let i = 0, p = 0; i < hw; i++, p += channels) {
    out[i] = (rgbBytes[p] * inv255 - m0) / s0;
    out[hw + i] = (rgbBytes[p + 1] * inv255 - m1) / s1;
    out[2 * hw + i] = (rgbBytes[p + 2] * inv255 - m2) / s2;
  }
  return out;
}

/** L2-normalizes a vector into a new Float32Array. */
export function l2Normalize(vec) {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  const out = new Float32Array(vec.length);
  if (!(norm > 0)) return out;
  const inv = 1 / norm;
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] * inv;
  return out;
}

/** Cosine similarity between two equal-length vectors. */
export function cosineSim(a, b) {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  const denom = Math.sqrt(na * nb);
  return denom > 0 ? dot / denom : 0;
}

/** Averages a list of vectors and returns an L2-normalized Float32Array. */
export function averageEmbeddings(vectors) {
  if (!vectors.length) return new Float32Array(0);
  const dim = vectors[0].length;
  const acc = new Float32Array(dim);
  for (const vec of vectors) {
    for (let i = 0; i < dim; i++) acc[i] += vec[i];
  }
  return l2Normalize(acc);
}

/** Prompt ensemble templates for TinyCLIP text queries. */
export function queryPrompts(query) {
  const clean = String(query ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const framed = `a video frame showing ${clean}`;
  return clean.toLowerCase() === framed.toLowerCase() ? [clean] : [clean, framed];
}

/** Adaptive sampling rate clamped to [0.1, 2.0] fps. */
export function adaptiveFps(durationSec) {
  const dur = Number(durationSec);
  if (!Number.isFinite(dur) || dur <= 0) return 1.0;
  const raw = dur <= 300 ? 1.0 : dur <= 1200 ? 0.5 : 0.25;
  return Math.max(0.1, Math.min(2.0, raw));
}

export function clampFps(fps) {
  const v = Number(fps);
  if (!Number.isFinite(v)) return 1.0;
  return Math.max(0.1, Math.min(2.0, v));
}

/**
 * Computes the canonical frame-sampling timestamps (in seconds) for a video window.
 * Shared across browser and CLI/MCP so every surface samples the same frame centers.
 */
export function sampleTimestamps(durationSec, fps, { startSec = 0, endSec } = {}) {
  const start = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
  const rawEnd = Number.isFinite(endSec) && endSec > start ? endSec : Number(durationSec);
  const end = Number.isFinite(durationSec) && durationSec > 0 ? Math.min(durationSec, rawEnd) : rawEnd;
  const windowDur = end - start;
  if (!(Number.isFinite(windowDur) && windowDur > 0)) return [];
  const rate = clampFps(fps);
  const step = 1 / rate;
  const out = [];
  for (let idx = 0; ; idx++) {
    const t = start + (idx + 0.5) * step;
    if (t >= end - 0.05) break;
    out.push(round2(t));
  }
  if (out.length) return out;

  const midpoint = start + windowDur * 0.5;
  const rounded = round2(midpoint);
  if (rounded >= start && rounded < end) return [rounded];
  // Even the unrounded midpoint can land on the excluded end for adjacent floats.
  return [midpoint < end ? midpoint : start];
}

/** Half-window in seconds around each frame timestamp for audio RMS calculation. */
export function audioRmsHalfWindow(stepSec) {
  const step = Number(stepSec);
  return Math.max(0.25, (Number.isFinite(step) && step > 0 ? step : 1) * 0.5);
}

/**
 * Maps frame timestamps to `[startSample, endSample)` audio RMS windows at `sampleRate`,
 * relative to `offsetSec` (0 for full-file decode, `startSec` for trimmed streams).
 */
export function audioRmsSampleWindows(timestamps, stepSec, sampleRate = AUDIO_RMS_RATE, { offsetSec = 0, maxSamples = Infinity } = {}) {
  if (!Array.isArray(timestamps) || !timestamps.length) return [];
  const half = audioRmsHalfWindow(stepSec);
  const rate = Number(sampleRate) > 0 ? Number(sampleRate) : AUDIO_RMS_RATE;
  const offset = Number.isFinite(offsetSec) ? offsetSec : 0;
  const cap = Number.isFinite(maxSamples) ? Math.max(0, Math.floor(maxSamples)) : Infinity;
  return timestamps.map((t) => {
    const rel = Number(t) - offset;
    const s0 = Math.max(0, Math.min(cap, Math.floor((rel - half) * rate)));
    const s1 = Math.max(s0, Math.min(cap, Math.ceil((rel + half) * rate)));
    return [s0, s1];
  });
}

/** Default temporal diversity spacing between ranked highlight moments. */
export function defaultHighlightMinGap(durationSec) {
  const dur = Number(durationSec);
  if (!Number.isFinite(dur) || dur <= 0) return 8;
  return dur < 24 ? Math.max(2.5, dur / 4) : Math.max(8, dur * 0.05);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function getEmbedding(frame) {
  return frame.embedding ?? frame.emb;
}

function queryConfidence(score) {
  if (score >= 0.25) return "high";
  if (score >= 0.20) return "medium";
  return "low";
}

function queryReason(confidence, mode = "text") {
  if (mode === "image") {
    if (confidence === "high") return "Strong visual match";
    if (confidence === "medium") return "Visual match";
    return "Possible visual match";
  }
  if (confidence === "high") return "Strong match";
  if (confidence === "medium") return "Good match";
  return "Possible match";
}

/**
 * Ranks video frames against a query embedding (from text or reference photo),
 * merging adjacent hits within `mergeGapSec` (default 3s) into contiguous
 * `[start, end]` moment ranges padded by `padSec`.
 */
export function rankQueryMoments(
  frames,
  queryEmbed,
  {
    top = DEFAULT_TOP,
    padSec = 2,
    minScore = 0.16,
    durationSec,
    mergeGapSec,
    fps,
    stepSec,
    matchMode = "text",
    query,
  } = {},
) {
  if (!Array.isArray(frames) || !frames.length || !queryEmbed?.length) return [];
  const limit = Math.max(1, Math.min(25, Math.floor(Number(top) || DEFAULT_TOP)));
  const pad = Math.max(0, Number.isFinite(padSec) ? padSec : 2);
  const threshold = Number.isFinite(minScore) ? minScore : 0.16;
  const resolvedStep = Number.isFinite(stepSec) && stepSec > 0
    ? stepSec
    : Number.isFinite(fps) && fps > 0
      ? 1 / fps
      : null;
  const gap = Number.isFinite(mergeGapSec)
    ? Math.max(0, mergeGapSec)
    : resolvedStep
      ? Math.max(3, 2.5 * resolvedStep)
      : 3;
  const trimmedQuery = typeof query === "string" ? query.trim() : "";

  const lastT = frames.reduce((max, f) => Math.max(max, Number(f.t) || 0), 0);
  const maxDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : lastT + 1;

  const scored = [];
  let maxScore = -Infinity;
  for (let i = 0; i < frames.length; i++) {
    const emb = getEmbedding(frames[i]);
    if (!emb?.length) continue;
    const score = cosineSim(emb, queryEmbed);
    if (score > maxScore) maxScore = score;
    scored.push({ index: i, t: Number(frames[i].t) || 0, score });
  }
  if (!scored.length || maxScore < threshold) return [];

  // When a strong peak exists (>= 0.25), apply a gentle relative drop floor so
  // weak unrelated frames don't leak into the results as false positives.
  let effectiveMin = maxScore >= 0.25 ? Math.max(threshold, maxScore - 0.11) : threshold;
  const rawPassCount = scored.reduce((acc, s) => acc + (s.score >= threshold ? 1 : 0), 0);
  // When a background color/setting makes >25% of a video clear the raw floor
  // (e.g. a red studio backdrop when searching for "a red shoe"), tighten to
  // true standout peaks so results don't collapse into one giant clip.
  if (scored.length >= 12 && rawPassCount / scored.length > 0.25) {
    let mean = 0;
    for (const s of scored) mean += s.score;
    mean /= scored.length;
    let variance = 0;
    for (const s of scored) {
      const d = s.score - mean;
      variance += d * d;
    }
    const sd = Math.sqrt(variance / scored.length);
    const adaptive = Math.max(effectiveMin, mean + 1.15 * sd, maxScore * 0.76);
    effectiveMin = Math.min(adaptive, Math.max(effectiveMin, maxScore - 0.015));
  }

  const hits = scored.filter((s) => s.score >= effectiveMin);
  if (!hits.length) return [];

  hits.sort((a, b) => a.t - b.t || a.index - b.index);

  const groups = [];
  let cur = {
    startT: hits[0].t,
    endT: hits[0].t,
    peakSec: hits[0].t,
    score: hits[0].score,
    frameIndex: hits[0].index,
    hitCount: 1,
  };

  for (let i = 1; i < hits.length; i++) {
    const h = hits[i];
    if (h.t - cur.endT <= gap + 1e-6) {
      cur.endT = h.t;
      cur.hitCount++;
      if (h.score > cur.score) {
        cur.score = h.score;
        cur.peakSec = h.t;
        cur.frameIndex = h.index;
      }
    } else {
      groups.push(cur);
      cur = {
        startT: h.t,
        endT: h.t,
        peakSec: h.t,
        score: h.score,
        frameIndex: h.index,
        hitCount: 1,
      };
    }
  }
  groups.push(cur);

  // Pad each group and merge overlapping or touching post-pad intervals so one
  // continuous scene never splits into two adjacent clips.
  const padded = groups.map((g) => {
    const start = Math.max(0, round2(g.startT - pad));
    const end = Math.min(round2(maxDur), Math.max(round2(start + 0.5), round2(g.endT + pad)));
    return { ...g, start, end };
  });

  const merged = [];
  for (const item of padded) {
    const prev = merged[merged.length - 1];
    if (prev && item.start <= prev.end + 1e-6) {
      prev.end = Math.max(prev.end, item.end);
      prev.endT = Math.max(prev.endT, item.endT);
      prev.hitCount += item.hitCount;
      if (item.score > prev.score) {
        prev.score = item.score;
        prev.peakSec = item.peakSec;
        prev.frameIndex = item.frameIndex;
      }
    } else {
      merged.push(item);
    }
  }

  merged.sort((a, b) => b.score - a.score || a.peakSec - b.peakSec);

  return merged.slice(0, limit).map((g, idx) => {
    const confidence = queryConfidence(g.score);
    return {
      rank: idx + 1,
      start: g.start,
      end: g.end,
      peakSec: round2(g.peakSec),
      score: round4(g.score),
      confidence,
      reason: queryReason(confidence, matchMode),
      ...(trimmedQuery ? { query: trimmedQuery } : {}),
      frameIndex: g.frameIndex,
    };
  });
}

const VIS_FLAT_FLOOR = 0.04;

function zScoreStats(values, minSd = 0) {
  const n = values.length;
  if (!n) return { sd: 0, z: [] };
  let mean = 0;
  for (let i = 0; i < n; i++) mean += values[i];
  mean /= n;
  let variance = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i] - mean;
    variance += d * d;
  }
  const sd = Math.sqrt(variance / n);
  const denom = Math.max(sd, minSd);
  if (!(denom > 1e-9)) return { sd, z: new Array(n).fill(0) };
  return { sd, z: values.map((v) => (v - mean) / denom) };
}

function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Discovers highlight moments automatically by combining rolling-window visual
 * novelty (`zNov`), adjacent semantic scene jump (`zJump`), and audio RMS energy
 * (`zAudio`), gated against silent/flat intro & outro edges and filtered with
 * temporal diversity NMS (`defaultHighlightMinGap(durationSec)`).
 */
export function rankHighlightMoments(
  frames,
  {
    top = DEFAULT_TOP,
    padSec = 2,
    durationSec,
    mode = "auto",
    minGapSec,
    windowSec = 30,
  } = {},
) {
  if (!Array.isArray(frames) || !frames.length) return [];
  const limit = Math.max(1, Math.min(25, Math.floor(Number(top) || DEFAULT_TOP)));
  const pad = Math.max(0, Number.isFinite(padSec) ? padSec : 2);

  const valid = [];
  for (let i = 0; i < frames.length; i++) {
    const emb = getEmbedding(frames[i]);
    if (!emb?.length) continue;
    valid.push({
      index: i,
      t: Number(frames[i].t) || 0,
      emb,
      audioRms: Number.isFinite(frames[i].audioRms) ? Math.max(0, frames[i].audioRms) : null,
    });
  }
  if (!valid.length) return [];

  const n = valid.length;
  const dim = valid[0].emb.length;
  const lastT = valid[n - 1].t;
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : Math.max(1, lastT + 1);

  // Prefix sums of embeddings for O(n * dim) rolling-window visual novelty.
  const prefix = new Float32Array((n + 1) * dim);
  for (let i = 0; i < n; i++) {
    const emb = valid[i].emb;
    const prevOff = i * dim;
    const curOff = (i + 1) * dim;
    for (let d = 0; d < dim; d++) {
      prefix[curOff + d] = prefix[prevOff + d] + emb[d];
    }
  }

  const globalMean = l2Normalize(prefix.subarray(n * dim, (n + 1) * dim));
  const localAcc = new Float32Array(dim);
  const visNov = new Array(n);
  const visJump = new Array(n);

  let left = 0;
  let right = 0;
  for (let i = 0; i < n; i++) {
    const ti = valid[i].t;
    while (left < n && valid[left].t < ti - windowSec) left++;
    while (right < n && valid[right].t <= ti + windowSec) right++;

    const count = right - left;
    let localNovelty;
    if (count > 2) {
      const lOff = left * dim;
      const rOff = right * dim;
      const emb = valid[i].emb;
      for (let d = 0; d < dim; d++) {
        localAcc[d] = prefix[rOff + d] - prefix[lOff + d] - emb[d];
      }
      const localMean = l2Normalize(localAcc);
      localNovelty = 1 - cosineSim(emb, localMean);
    } else {
      localNovelty = 1 - cosineSim(valid[i].emb, globalMean);
    }
    const globalNovelty = 1 - cosineSim(valid[i].emb, globalMean);
    visNov[i] = 0.5 * globalNovelty + 0.5 * localNovelty;
    visJump[i] = i === 0 ? 0 : 1 - cosineSim(valid[i].emb, valid[i - 1].emb);
  }

  const audioVals = valid.map((v) => v.audioRms ?? 0);
  const hasAudioSignal = valid.some((v) => v.audioRms !== null && v.audioRms > 1e-6);
  const audioMedian = hasAudioSignal ? median(audioVals.filter((v) => v > 0)) : 0;

  // Regularize visual cosine-distance z-scores by VIS_FLAT_FLOOR so near-static
  // clips (e.g. single-frame Zoom interviews where visual SD is below the
  // quantized embedding noise floor) cannot inflate sub-noise jitter into
  // high-confidence visual reveals.
  const novStats = zScoreStats(visNov, VIS_FLAT_FLOOR);
  const jumpStats = zScoreStats(visJump, VIS_FLAT_FLOOR);
  const zNov = novStats.z;
  const zJump = jumpStats.z;
  const zAudio = hasAudioSignal ? zScoreStats(audioVals).z : new Array(n).fill(0);

  // Determine whether audio has meaningful variance.
  const useAudio = hasAudioSignal && zAudio.some((z) => Math.abs(z) > 1e-4);
  const visReliability = Math.min(1, Math.max(novStats.sd, jumpStats.sd) / VIS_FLAT_FLOOR);

  const edgeSec = dur * 0.05;
  const candidates = [];

  for (let i = 0; i < n; i++) {
    const t = valid[i].t;
    const isEdge = n >= 6 && (t <= edgeSec || t >= dur - edgeSec);
    const prevJump = visJump[i];
    const nextJump = i + 1 < n ? 1 - cosineSim(valid[i].emb, valid[i + 1].emb) : 0;
    const isFlatAtEdge =
      Math.max(prevJump, nextJump) < VIS_FLAT_FLOOR ||
      (t >= dur - edgeSec && nextJump < VIS_FLAT_FLOOR) ||
      (t <= edgeSec && prevJump < VIS_FLAT_FLOOR);
    const isSilentEdge = useAudio
      ? (audioVals[i] <= audioMedian * 0.25 || zAudio[i] < -0.5)
      : false;

    // Outro / intro dead-air gate: suppress silent or visually flat edge frames
    // (e.g., black fade-in, static intro slate, YouTube outro end-screen).
    if (isEdge && (isSilentEdge || isFlatAtEdge)) {
      continue;
    }

    const posNov = Math.max(0, zNov[i]);
    const posJump = Math.max(0, zJump[i]);
    const posAudio = useAudio ? Math.max(0, zAudio[i]) : 0;

    let score;
    if (mode === "visual") {
      score = 0.6 * posNov + 0.4 * posJump;
    } else if (mode === "energy" && useAudio) {
      const wNov = 0.25 * visReliability;
      const wJump = 0.2 * visReliability;
      const wAudio = 1 - wNov - wJump;
      score = wNov * posNov + wJump * posJump + wAudio * posAudio;
    } else if (useAudio) {
      const wNov = 0.45 * visReliability;
      const wJump = 0.3 * visReliability;
      const wAudio = 1 - wNov - wJump;
      score = wNov * posNov + wJump * posJump + wAudio * posAudio;
    } else {
      score = 0.6 * posNov + 0.4 * posJump;
    }

    let reason = "Visual reveal";
    if (useAudio && posAudio >= posNov && posAudio >= posJump && posAudio >= 0.6) {
      reason = "High energy";
    } else if (posJump > posNov && posJump >= 0.6) {
      reason = "Scene shift";
    }

    candidates.push({
      frameIndex: valid[i].index,
      t,
      score,
      zNov: zNov[i],
      zJump: zJump[i],
      zAudio: zAudio[i],
      reason,
    });
  }

  // Fallback if every frame was gated on a tiny synthetic clip.
  const pool = candidates.length ? candidates : valid.map((v, i) => ({
    frameIndex: v.index,
    t: v.t,
    score: Math.max(0, zNov[i]) * 0.6 + Math.max(0, zJump[i]) * 0.4,
    zNov: zNov[i],
    zJump: zJump[i],
    zAudio: zAudio[i],
    reason: "Visual reveal",
  }));

  pool.sort((a, b) => b.score - a.score || a.t - b.t);

  const gap = Number.isFinite(minGapSec) && minGapSec >= 0 ? minGapSec : defaultHighlightMinGap(dur);
  const picked = [];
  for (const c of pool) {
    if (picked.every((p) => Math.abs(p.t - c.t) >= gap - 1e-6)) {
      picked.push(c);
      if (picked.length >= limit) break;
    }
  }

  return picked.map((p, idx) => {
    const start = Math.max(0, round2(p.t - pad));
    const end = Math.min(round2(dur), Math.max(round2(start + 0.5), round2(p.t + pad)));
    const confidence = p.score >= 1.4 ? "high" : p.score >= 0.7 ? "medium" : "low";
    return {
      rank: idx + 1,
      start,
      end,
      peakSec: round2(p.t),
      score: round4(p.score),
      confidence,
      reason: p.reason,
      frameIndex: p.frameIndex,
    };
  });
}

/** Formats seconds as `0:12`, `1:05`, or `1:02:05` for YouTube chapters. */
export function formatTimestamp(sec) {
  const whole = Math.max(0, Math.floor((Number.isFinite(sec) ? sec : 0) + 1e-6));
  const s = String(whole % 60).padStart(2, "0");
  const totalMin = Math.floor(whole / 60);
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const m = String(totalMin % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }
  return `${totalMin}:${s}`;
}

/** Keep one chapter per displayed second, even when padding gives several hits the same start. */
export function formatChapters(moments) {
  if (!Array.isArray(moments) || !moments.length) return "";
  const sorted = moments.slice().sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  const chapters = new Map();
  const clean = value => String(value || "").replace(/\s+/g, " ").trim();
  for (const m of sorted) {
    const time = formatTimestamp(m.start);
    if (!chapters.has(time)) chapters.set(time, new Set());
    chapters.get(time).add(clean(m.label) || clean(m.query) || clean(m.reason) || "Moment");
  }
  return Array.from(chapters, ([time, labels]) => `${time} ${[...labels].join(" / ")}`).join("\n");
}

function csvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Formats moments as RFC-4180 CSV. */
export function formatMomentsCsv(moments) {
  const header = "rank,start,end,peak_sec,score,confidence,reason";
  if (!Array.isArray(moments) || !moments.length) return header + "\n";
  const rows = moments.map((m, i) => [
    m.rank ?? i + 1,
    m.start ?? 0,
    m.end ?? 0,
    m.peakSec ?? m.start ?? 0,
    m.score ?? 0,
    m.confidence ?? "",
    m.reason ?? "",
  ].map(csvCell).join(","));
  return [header, ...rows].join("\n") + "\n";
}
