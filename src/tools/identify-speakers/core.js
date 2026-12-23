// Pure-JS core for Identify Speakers (Nemotron-3-Diarization ONNX Q4).
// Zero DOM, zero Node-only imports — shared verbatim between the browser worker
// and the Node CLI / local MCP runtime.

export const SAMPLE_RATE = 16000;
export const N_FFT = 512;
export const WIN_LEN = 400;
export const HOP = 160;
export const N_MELS = 128;
export const PREEMPH = 0.97;
export const SUBSAMPLE_FACTOR = 8;
export const NUM_SPEAKERS = 8;
export const HIDDEN_DIM = 512;
export const CACHE_LEN = 264;
export const HISTORY_SAMPLES = 320;
export const FRAME_HOP_SEC = HOP / SAMPLE_RATE; // 0.01s (100 Hz)
export const OVERLAP_MIN_SEC = 0.25;
export const SAMPLE_TARGET_SEC = 3.0;
export const CAPTION_MAX_SEC = 6.0;
export const CAPTION_MAX_CHARS = 84;
const REASSIGN_MIN_PROB = 0.12;

export const LONG_PROFILE = Object.freeze({
  chunk: 340,
  right: 40,
  fifo: 40,
  update: 300,
});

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

let melEngine = null;

function makeFFT(n) {
  const half = n >> 1;
  const cos = new Float32Array(half);
  const sin = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    const a = (-2 * Math.PI * i) / n;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
  }
  const rev = new Uint32Array(n);
  const bits = Math.log2(n) | 0;
  for (let i = 0; i < n; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    rev[i] = r;
  }
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const bins = half + 1;
  return function fftPower(frame, outPow) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < frame.length; i++) re[rev[i]] = frame[i];
    for (let size = 2; size <= n; size <<= 1) {
      const h = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < h; j++) {
          const k = j * step;
          const wr = cos[k];
          const wi = sin[k];
          const tr = wr * re[i + j + h] - wi * im[i + j + h];
          const ti = wr * im[i + j + h] + wi * re[i + j + h];
          re[i + j + h] = re[i + j] - tr;
          im[i + j + h] = im[i + j] - ti;
          re[i + j] += tr;
          im[i + j] += ti;
        }
      }
    }
    for (let i = 0; i < bins; i++) outPow[i] = re[i] * re[i] + im[i] * im[i];
  };
}

function getMelEngine() {
  if (melEngine) return melEngine;
  const fftPower = makeFFT(N_FFT);
  const bins = (N_FFT >> 1) + 1;
  const padLeft = (N_FFT - WIN_LEN) >> 1; // 56
  // Symmetric Hann window (periodic=False) centered in 512 samples.
  const win = new Float32Array(N_FFT);
  for (let i = 0; i < WIN_LEN; i++) {
    win[padLeft + i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN_LEN - 1));
  }
  const fSp = 200.0 / 3.0;
  const minLogHz = 1000.0;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27.0;
  const hzToMel = (f) => (f < minLogHz ? f / fSp : minLogMel + Math.log(f / minLogHz) / logStep);
  const melToHz = (m) => (m < minLogMel ? m * fSp : minLogHz * Math.exp(logStep * (m - minLogMel)));
  const melLow = hzToMel(0);
  const melHigh = hzToMel(SAMPLE_RATE / 2);
  const hzPts = new Float64Array(N_MELS + 2);
  for (let i = 0; i < N_MELS + 2; i++) {
    hzPts[i] = melToHz(melLow + ((melHigh - melLow) * i) / (N_MELS + 1));
  }

  const filters = new Array(N_MELS);
  for (let m = 0; m < N_MELS; m++) {
    const idxs = [];
    const wts = [];
    const enorm = 2.0 / (hzPts[m + 2] - hzPts[m]);
    for (let k = 0; k < bins; k++) {
      const f = (k * (SAMPLE_RATE / 2)) / (bins - 1);
      const lo = (f - hzPts[m]) / (hzPts[m + 1] - hzPts[m]);
      const hi = (hzPts[m + 2] - f) / (hzPts[m + 2] - hzPts[m + 1]);
      const w = Math.max(0, Math.min(lo, hi)) * enorm;
      if (w > 0) {
        idxs.push(k);
        wts.push(w);
      }
    }
    filters[m] = { idxs: Int32Array.from(idxs), wts: Float32Array.from(wts) };
  }
  melEngine = { fftPower, win, filters, bins, eps: Math.pow(2, -24) };
  return melEngine;
}

/**
 * Prepare a pre-emphasized PCM window for STFT framing (matches NeMo / torch.stft).
 */
export function prepareWindow(samples, firstFrame, frames) {
  const start = firstFrame * HOP - (N_FFT >> 1);
  const size = (frames - 1) * HOP + N_FFT;
  const win = new Float32Array(size);
  const end = Math.min(samples.length, start + size);
  for (let idx = Math.max(0, start); idx < end; idx++) {
    const prev = idx === 0 ? 0 : samples[idx - 1];
    win[idx - start] = Math.fround(samples[idx] - Math.fround(PREEMPH * prev));
  }
  return win;
}

/**
 * Exact Nemotron-3 128-bin Slaney Log-Mel frontend (matches torch.stft + mel_filters to ~3.7e-9).
 */
export function computeMelChunk(preemphWin, nFrames, validFrames = nFrames) {
  const { fftPower, win, filters, bins, eps } = getMelEngine();
  const out = new Float32Array(nFrames * N_MELS);
  const frame = new Float32Array(N_FFT);
  const pow = new Float32Array(bins);
  const limit = Math.min(nFrames, validFrames);
  for (let t = 0; t < limit; t++) {
    const base = t * HOP;
    for (let i = 0; i < N_FFT; i++) frame[i] = (preemphWin[base + i] ?? 0) * win[i];
    fftPower(frame, pow);
    const row = t * N_MELS;
    for (let m = 0; m < N_MELS; m++) {
      const { idxs, wts } = filters[m];
      let e = 0;
      for (let j = 0; j < idxs.length; j++) e += pow[idxs[j]] * wts[j];
      out[row + m] = Math.log(e + eps);
    }
  }
  return out;
}

/**
 * Create a fresh streaming AOSC + FIFO speaker cache state.
 */
export function createDiarizerState(profile = LONG_PROFILE) {
  return {
    context: new Float32Array(0),
    cached: 0,
    saved: [],
    profile,
  };
}

/**
 * Nemotron AOSC (Arrival-Order Speaker Cache) frame selection.
 */
export function selectCacheFrames(probs) {
  const count = probs.length;
  const stride = count + 1;
  const scores = new Float32Array(NUM_SPEAKERS * stride).fill(-Infinity);
  const boost = Math.log(2.0);
  const budget = Math.floor(CACHE_LEN / NUM_SPEAKERS) - 1;

  for (let f = 0; f < count; f++) {
    const comps = new Float32Array(NUM_SPEAKERS);
    let sum = 0;
    for (let s = 0; s < NUM_SPEAKERS; s++) {
      comps[s] = Math.log(Math.max(0.25, 1 - probs[f][s]));
      sum += comps[s];
    }
    for (let s = 0; s < NUM_SPEAKERS; s++) {
      const p = probs[f][s];
      if (p > 0.5) scores[s * stride + f] = Math.log(p) - comps[s] + sum + boost;
    }
  }

  const cmp = (a, b) => (scores[a] === scores[b] ? a - b : scores[b] - scores[a]);
  for (let s = 0; s < NUM_SPEAKERS; s++) {
    const base = s * stride;
    let pos = 0;
    for (let f = 0; f < count; f++) if (scores[base + f] > 0) pos++;
    for (let f = 0; f < count; f++) {
      const idx = base + f;
      if (pos >= Math.floor(budget / 2) && scores[idx] <= 0) scores[idx] = -Infinity;
      else if (f >= CACHE_LEN) scores[idx] += 0.05;
    }
    const order = Array.from({ length: count }, (_, i) => base + i).sort(cmp);
    const weak = Math.min(count, Math.floor((budget * 3) / 2));
    for (let rank = 0; rank < weak; rank++) {
      if (rank < Math.floor((budget * 3) / 4)) scores[order[rank]] += 2 * boost;
      scores[order[rank]] += boost;
    }
    scores[base + count] = Infinity;
  }

  const order = Array.from({ length: scores.length }, (_, i) => i).sort(cmp).slice(0, CACHE_LEN);
  while (order.length < CACHE_LEN) order.push(scores.length);
  for (let i = 0; i < order.length; i++) {
    if (order[i] < scores.length && scores[order[i]] === -Infinity) order[i] = scores.length;
  }
  order.sort((a, b) => a - b);
  return order.map((idx) => (idx === scores.length ? count : idx % stride));
}

function sigmoid(v) {
  const e = Math.exp(-Math.abs(v));
  return (v >= 0 ? 1.0 : e) / (1.0 + e);
}

/**
 * Update the AOSC + FIFO speaker cache after a chunk inference step.
 */
export function updateDiarizerCache(state, allEmbeds, logits, silence, profile = state.profile || LONG_PROFILE) {
  const curSize = state.context.length / HIDDEN_DIM;
  const end = curSize + profile.chunk;
  const fifo = end - state.cached;
  if (fifo <= profile.fifo) {
    const next = new Float32Array(end * HIDDEN_DIM);
    next.set(state.context, 0);
    next.set(allEmbeds.subarray(curSize * HIDDEN_DIM, end * HIDDEN_DIM), curSize * HIDDEN_DIM);
    state.context = next;
    return state;
  }
  const popped = Math.min(fifo, Math.max(profile.update, fifo - profile.fifo));
  const candidates = state.cached + popped;
  if (candidates <= CACHE_LEN) {
    state.context = Float32Array.from(allEmbeds.subarray(0, end * HIDDEN_DIM));
    state.cached = candidates;
    return state;
  }
  const probs = state.saved.slice();
  for (let f = probs.length; f < candidates; f++) {
    const p = new Float32Array(NUM_SPEAKERS);
    for (let sub = 0; sub < SUBSAMPLE_FACTOR; sub++) {
      const off = (f * SUBSAMPLE_FACTOR + sub) * NUM_SPEAKERS;
      for (let s = 0; s < NUM_SPEAKERS; s++) {
        p[s] += sigmoid(logits[off + s]) / SUBSAMPLE_FACTOR;
      }
    }
    probs.push(p);
  }
  const selected = selectCacheFrames(probs);
  state.saved = new Array(CACHE_LEN);
  state.cached = CACHE_LEN;
  const remaining = end - candidates;
  const next = new Float32Array((CACHE_LEN + remaining) * HIDDEN_DIM);
  for (let slot = 0; slot < CACHE_LEN; slot++) {
    const frame = selected[slot];
    const pad = frame === candidates;
    state.saved[slot] = pad ? new Float32Array(NUM_SPEAKERS) : probs[frame];
    next.set(pad ? silence : allEmbeds.subarray(frame * HIDDEN_DIM, (frame + 1) * HIDDEN_DIM), slot * HIDDEN_DIM);
  }
  next.set(allEmbeds.subarray(candidates * HIDDEN_DIM, end * HIDDEN_DIM), CACHE_LEN * HIDDEN_DIM);
  state.context = next;
  return state;
}

/**
 * Run a single chunk of Nemotron-3-Diarization against `runModel`.
 */
export async function stepChunk(state, pcm, offset, runModel) {
  const profile = state.profile || LONG_PROFILE;
  const winFrames = (profile.chunk + profile.right) * SUBSAMPLE_FACTOR;
  const commitFrames = profile.chunk * SUBSAMPLE_FACTOR;
  const wSamp = (winFrames - 1) * HOP + (WIN_LEN >> 1);

  if (offset >= pcm.length) {
    return { nextOffset: pcm.length, commit: 0, frameProbs: new Float32Array(0), done: true };
  }

  const avail = Math.min(pcm.length - offset, wSamp);
  const valid = Math.floor(avail / HOP);
  const frames = Math.min(winFrames, valid + 1);
  const commit = Math.min(commitFrames, valid);
  const keepHistory = valid > commit;

  if (commit <= 0) {
    return { nextOffset: pcm.length, commit: 0, frameProbs: new Float32Array(0), done: true };
  }

  const hist = Math.min(offset, HISTORY_SAMPLES);
  const slice = pcm.subarray(offset - hist, offset + avail);
  const win = prepareWindow(slice, Math.floor(hist / HOP), frames);
  const ctxLen = state.context.length / HIDDEN_DIM;

  const inputFeatures = computeMelChunk(win, frames, valid);
  const chunkEncLen = Math.ceil(frames / SUBSAMPLE_FACTOR);
  const validEncLen = Math.ceil(valid / SUBSAMPLE_FACTOR);
  const totalEnc = ctxLen + chunkEncLen;
  const attentionMask = new BigInt64Array(totalEnc);
  for (let i = 0; i < ctxLen + validEncLen; i++) attentionMask[i] = 1n;

  const { logits, chunkEmbeds, silenceEmbeds } = await runModel({
    inputFeatures,
    frames,
    validFrames: valid,
    cachedEmbeds: state.context,
    ctxLen,
    attentionMask,
    totalEnc,
  });

  const frameProbs = new Float32Array(commit * NUM_SPEAKERS);
  const baseFrame = ctxLen * SUBSAMPLE_FACTOR;
  for (let f = 0; f < commit; f++) {
    const srcOff = (baseFrame + f) * NUM_SPEAKERS;
    const dstOff = f * NUM_SPEAKERS;
    for (let s = 0; s < NUM_SPEAKERS; s++) {
      frameProbs[dstOff + s] = sigmoid(logits[srcOff + s]);
    }
  }

  if (keepHistory) {
    const allEmbeds = new Float32Array((ctxLen + chunkEncLen) * HIDDEN_DIM);
    allEmbeds.set(state.context, 0);
    allEmbeds.set(chunkEmbeds, ctxLen * HIDDEN_DIM);
    updateDiarizerCache(state, allEmbeds, logits, silenceEmbeds, profile);
  }

  const nextOffset = offset + commit * HOP;
  return {
    nextOffset,
    commit,
    frameProbs,
    done: nextOffset >= pcm.length || !keepHistory,
  };
}

/**
 * Run full chunked diarization over 16 kHz mono Float32Array PCM.
 */
export async function diarizePcm(pcm, runModel, options = {}) {
  const {
    maxSpeakers = NUM_SPEAKERS,
    minOnSec = 0.25,
    minOffSec = 0.25,
    threshold = 0.5,
    speakerNames = [],
    profile = LONG_PROFILE,
    onProgress,
    signal,
  } = options;

  const durationSec = round3(pcm.length / SAMPLE_RATE);
  if (pcm.length < HOP) {
    onProgress?.(1);
    return { durationSec, speakerCount: 0, speakers: [], turns: [], transcriptAligned: false };
  }

  const state = createDiarizerState(profile);
  const chunks = [];
  let totalFrames = 0;
  let offset = 0;

  while (offset < pcm.length) {
    signal?.throwIfAborted();
    const step = await stepChunk(state, pcm, offset, runModel);
    signal?.throwIfAborted();
    if (step.commit > 0) {
      chunks.push(step.frameProbs);
      totalFrames += step.commit;
    }
    offset = step.nextOffset;
    onProgress?.(Math.min(1, offset / pcm.length));
    if (step.done || step.commit <= 0) break;
  }

  const flatProbs = new Float32Array(totalFrames * NUM_SPEAKERS);
  let write = 0;
  for (const chunk of chunks) {
    flatProbs.set(chunk, write);
    write += chunk.length;
  }

  const extracted = extractTurns(flatProbs, {
    durationSec,
    minOnSec,
    minOffSec,
    threshold,
    maxSpeakers,
    speakerNames,
  });

  return {
    durationSec,
    speakerCount: extracted.speakers.length,
    speakers: extracted.speakers,
    turns: extracted.turns,
    transcriptAligned: false,
  };
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function normalizeFrameProbs(frameProbs) {
  if (!frameProbs) return { flat: new Float32Array(0), numFrames: 0, numSlots: NUM_SPEAKERS };
  if (Array.isArray(frameProbs)) {
    const numFrames = frameProbs.length;
    if (!numFrames) return { flat: new Float32Array(0), numFrames: 0, numSlots: NUM_SPEAKERS };
    const numSlots = Math.min(NUM_SPEAKERS, frameProbs[0]?.length ?? NUM_SPEAKERS);
    const flat = new Float32Array(numFrames * numSlots);
    for (let t = 0; t < numFrames; t++) {
      const row = frameProbs[t];
      for (let s = 0; s < numSlots; s++) flat[t * numSlots + s] = row[s] ?? 0;
    }
    return { flat, numFrames, numSlots };
  }
  if (frameProbs instanceof Float32Array || ArrayBuffer.isView(frameProbs)) {
    const numSlots = NUM_SPEAKERS;
    const numFrames = Math.floor(frameProbs.length / numSlots);
    return { flat: frameProbs, numFrames, numSlots };
  }
  if (frameProbs.data) {
    const numSlots = frameProbs.speakers ?? NUM_SPEAKERS;
    const numFrames = frameProbs.frames ?? Math.floor(frameProbs.data.length / numSlots);
    return { flat: frameProbs.data, numFrames, numSlots };
  }
  return { flat: new Float32Array(0), numFrames: 0, numSlots: NUM_SPEAKERS };
}

function markOverlaps(turns) {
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

/**
 * Subtract a sorted list of [start, end] intervals from [a, b].
 */
function subtractIntervals(a, b, others) {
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

function pickVoiceSample(speakerId, turns, rawSlot, probInfo, frameHopSec) {
  const mine = turns.filter((t) => t.speakerId === speakerId);
  if (!mine.length) return { sampleStartSec: 0, sampleEndSec: 0 };

  const others = mergeIntervals(
    turns.filter((t) => t.speakerId && t.speakerId !== speakerId).map((t) => [t.start, t.end]),
  );

  const soloSpans = [];
  for (const t of mine) {
    for (const [s, e] of subtractIntervals(t.start, t.end, others)) {
      if (e - s >= 0.1) soloSpans.push([s, e]);
    }
  }

  const pickBestWindow = (spans) => {
    let best = null;
    let bestScore = -Infinity;
    for (const [s, e] of spans) {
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
        }
      }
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

function extractSlotRuns(flat, numFrames, numSlots, slot, { threshold, minOnSec, minOffSec, frameHopSec, durationSec }) {
  const rawRuns = [];
  for (let t = 0; t < numFrames; t++) {
    if (flat[t * numSlots + slot] > threshold) {
      const last = rawRuns[rawRuns.length - 1];
      if (!last || last.end !== t) rawRuns.push({ begin: t, end: t + 1 });
      else last.end = t + 1;
    }
  }
  const kept = [];
  let totalProb = 0;
  let i = 0;
  while (i < rawRuns.length) {
    const cur = { begin: rawRuns[i].begin, end: rawRuns[i].end };
    i++;
    while (i < rawRuns.length && (rawRuns[i].begin - cur.end) * frameHopSec < minOffSec) {
      cur.end = rawRuns[i].end;
      i++;
    }
    const st = cur.begin * frameHopSec;
    const en = Math.min(durationSec, cur.end * frameHopSec);
    if (en - st >= minOnSec) {
      let sumP = 0;
      let cnt = 0;
      for (let f = cur.begin; f < cur.end && f < numFrames; f++) {
        sumP += flat[f * numSlots + slot];
        cnt++;
      }
      totalProb += sumP;
      kept.push({
        start: round3(st),
        end: round3(en),
        durationSec: round3(en - st),
        confidence: cnt > 0 ? round3(sumP / cnt) : 1,
      });
    }
  }
  if (!kept.length) return null;
  const totalSec = kept.reduce((acc, item) => acc + (item.end - item.start), 0);
  return {
    rawSlot: slot,
    firstStart: kept[0].start,
    totalSec,
    totalProb,
    turns: kept,
  };
}

/**
 * Extract smoothed, arrival-ordered turns and speaker stats from frame probabilities.
 */
export function extractTurns(frameProbs, options = {}) {
  const {
    minOnSec = 0.25,
    minOffSec = 0.25,
    threshold = 0.5,
    maxSpeakers = NUM_SPEAKERS,
    speakerNames = [],
    frameHopSec = FRAME_HOP_SEC,
  } = options;

  const probInfo = normalizeFrameProbs(frameProbs);
  const { flat, numFrames, numSlots } = probInfo;
  const durationSec = round3(options.durationSec ?? numFrames * frameHopSec);
  const maxSpk = Math.max(1, Math.min(numSlots, Math.floor(maxSpeakers || NUM_SPEAKERS)));
  const runCfg = { threshold, minOnSec, minOffSec, frameHopSec, durationSec };

  const slotData = [];
  for (let s = 0; s < numSlots; s++) {
    const info = extractSlotRuns(flat, numFrames, numSlots, s, runCfg);
    if (info) slotData.push(info);
  }

  // Enforce maxSpeakers by keeping the top speakers by speaking duration / active probability
  // and reassigning dropped-speaker speech frames to the best kept slot instead of deleting them into silence.
  let activeSlots = slotData;
  if (activeSlots.length > maxSpk) {
    const ranked = activeSlots
      .slice()
      .sort(
        (a, b) =>
          b.totalSec - a.totalSec ||
          b.totalProb - a.totalProb ||
          a.firstStart - b.firstStart ||
          a.rawSlot - b.rawSlot,
      );
    const keptSlotIndices = ranked.slice(0, maxSpk).map((s) => s.rawSlot);
    const droppedSlotIndices = ranked.slice(maxSpk).map((s) => s.rawSlot);

    // Precompute the best correlated kept slot for each dropped slot (used when no kept slot >= 0.12 on a frame).
    const fallbackKeptByDropped = new Map();
    for (const d of droppedSlotIndices) {
      const corrSums = new Float64Array(keptSlotIndices.length);
      for (let t = 0; t < numFrames; t++) {
        const off = t * numSlots;
        if (flat[off + d] > threshold) {
          for (let ki = 0; ki < keptSlotIndices.length; ki++) {
            corrSums[ki] += flat[off + keptSlotIndices[ki]];
          }
        }
      }
      let bestKi = 0;
      for (let ki = 1; ki < keptSlotIndices.length; ki++) {
        if (corrSums[ki] > corrSums[bestKi]) bestKi = ki;
      }
      fallbackKeptByDropped.set(d, keptSlotIndices[bestKi]);
    }

    const reassignedFlat = new Float32Array(flat);
    for (let t = 0; t < numFrames; t++) {
      const off = t * numSlots;
      let keptActive = false;
      let bestKeptSlot = keptSlotIndices[0];
      let bestKeptProb = -1;
      for (let ki = 0; ki < keptSlotIndices.length; ki++) {
        const k = keptSlotIndices[ki];
        const p = flat[off + k];
        if (p > threshold) keptActive = true;
        if (p > bestKeptProb) {
          bestKeptProb = p;
          bestKeptSlot = k;
        }
      }
      if (keptActive) continue;

      let bestDroppedSlot = -1;
      let bestDroppedProb = 0;
      for (let di = 0; di < droppedSlotIndices.length; di++) {
        const d = droppedSlotIndices[di];
        const p = flat[off + d];
        if (p > threshold && p > bestDroppedProb) {
          bestDroppedProb = p;
          bestDroppedSlot = d;
        }
      }
      if (bestDroppedSlot < 0) continue;

      const targetSlot =
        bestKeptProb >= REASSIGN_MIN_PROB
          ? bestKeptSlot
          : fallbackKeptByDropped.get(bestDroppedSlot);
      if (targetSlot != null) {
        reassignedFlat[off + targetSlot] = Math.max(reassignedFlat[off + targetSlot], bestDroppedProb);
      }
    }

    activeSlots = [];
    for (const k of keptSlotIndices) {
      const info = extractSlotRuns(reassignedFlat, numFrames, numSlots, k, runCfg);
      if (info) activeSlots.push(info);
    }
  }

  // Renumber in arrival order (earliest first turn).
  activeSlots.sort((a, b) => a.firstStart - b.firstStart || b.totalSec - a.totalSec || a.rawSlot - b.rawSlot);

  const customNames = Array.isArray(speakerNames) ? speakerNames : [];
  const rawSlotById = new Map();
  const speakerMeta = activeSlots.map((slot, idx) => {
    const id = `speaker_${idx + 1}`;
    const custom = typeof customNames[idx] === "string" ? customNames[idx].trim() : "";
    const label = custom || `Speaker ${idx + 1}`;
    rawSlotById.set(id, slot.rawSlot);
    return {
      id,
      label,
      color: SPEAKER_PALETTE[idx % SPEAKER_PALETTE.length],
      rawSlot: slot.rawSlot,
      turns: slot.turns,
    };
  });

  const turns = [];
  for (const spk of speakerMeta) {
    for (const t of spk.turns) {
      turns.push({
        id: "",
        speakerId: spk.id,
        speaker: spk.label,
        start: t.start,
        end: t.end,
        durationSec: t.durationSec,
        overlap: false,
        confidence: t.confidence,
      });
    }
  }

  turns.sort((a, b) => a.start - b.start || a.end - b.end || a.speakerId.localeCompare(b.speakerId));
  for (let i = 0; i < turns.length; i++) turns[i].id = `turn_${i + 1}`;
  markOverlaps(turns);

  const speakers = summarizeSpeakers(turns, speakerMeta, { probInfo, rawSlotById, frameHopSec });
  return { durationSec, speakerCount: speakers.length, speakers, turns };
}

/**
 * Recompute per-speaker speaking time, share, turn count, and cleanest 3s solo voice sample.
 */
export function summarizeSpeakers(turns, speakerMeta, options = {}) {
  const { probInfo = null, rawSlotById = null, frameHopSec = FRAME_HOP_SEC, existingSpeakers = null } = options;
  const existingMap = new Map((existingSpeakers || []).map((s) => [s.id, s]));

  const stats = speakerMeta.map((meta, idx) => {
    const mine = turns.filter((t) => t.speakerId === meta.id);
    const speakingSec = round3(mine.reduce((acc, t) => acc + Math.max(0, t.end - t.start), 0));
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
      sample = pickVoiceSample(meta.id, turns, rawSlotById?.get(meta.id) ?? null, probInfo, frameHopSec);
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
  const list = Array.isArray(obj)
    ? obj
    : Array.isArray(obj?.segments)
      ? obj.segments
      : Array.isArray(obj?.chunks)
        ? obj.chunks
        : Array.isArray(obj?.words)
          ? obj.words
          : Array.isArray(obj?.turns)
            ? obj.turns
            : null;
  if (!list) return null;

  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const text = String(item.text ?? item.word ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    let start = Number(item.start);
    let end = Number(item.end);
    if ((!Number.isFinite(start) || !Number.isFinite(end)) && Array.isArray(item.timestamp)) {
      start = Number(item.timestamp[0]);
      end = Number(item.timestamp[1] ?? item.timestamp[0]);
    }
    if (!Number.isFinite(start)) continue;
    if (!Number.isFinite(end) || end < start) end = start;
    out.push({ start: round3(Math.max(0, start)), end: round3(Math.max(start, end)), text });
  }
  return out;
}

/**
 * Parse a transcript from ToolDrawer transcribe JSON ({ segments | chunks | words }), SRT, or WebVTT.
 */
export function parseTranscript(input, filename = "") {
  if (input && typeof input === "object") {
    const segs = extractJsonSegments(input);
    if (!segs?.length) throw new Error("Transcript JSON does not contain timed segments.");
    return segs.sort((a, b) => a.start - b.start || a.end - b.end);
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
      return segs.sort((a, b) => a.start - b.start || a.end - b.end);
    }
  }

  const segs = parseSrtOrVtt(raw);
  if (!segs.length) {
    throw new Error("Could not read timed cues from this transcript. Use JSON, SRT, or VTT.");
  }
  return segs.sort((a, b) => a.start - b.start || a.end - b.end);
}

function splitToCaptionCues(seg, maxDurationSec = CAPTION_MAX_SEC, maxChars = CAPTION_MAX_CHARS, depth = 0) {
  const text = String(seg?.text || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return [];
  const start = round3(Math.max(0, Number(seg.start) || 0));
  const end = round3(Math.max(start, Number(seg.end) || start));
  const dur = end - start;
  const words = text.split(" ");
  const minByDur =
    dur > maxDurationSec && words.length >= 4
      ? Math.min(Math.floor(words.length / 2), Math.ceil(dur / maxDurationSec))
      : 1;
  if (depth >= 4 || (text.length <= maxChars && minByDur <= 1)) {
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
  for (const seg of segments || []) {
    split.push(...splitToCaptionCues(seg, maxDurationSec, maxChars));
  }
  if (split.length <= 1) return split;

  // Gently pack word-level sub-1s fragments into readable captions while keeping sentence-sized cues intact.
  const packed = [];
  for (const cue of split) {
    const prev = packed[packed.length - 1];
    const prevDur = prev ? prev.end - prev.start : Infinity;
    const curDur = cue.end - cue.start;
    const gap = prev ? cue.start - prev.end : Infinity;
    const combinedLen = prev ? prev.text.length + 1 + cue.text.length : Infinity;
    const combinedDur = prev ? Math.max(prev.end, cue.end) - prev.start : Infinity;
    if (
      prev &&
      prevDur < 1.0 &&
      curDur < 1.0 &&
      gap >= -0.05 &&
      gap <= 0.6 &&
      combinedLen <= maxChars &&
      combinedDur <= Math.min(4.5, maxDurationSec)
    ) {
      prev.end = round3(Math.max(prev.end, cue.end));
      prev.text = `${prev.text} ${cue.text}`;
    } else {
      packed.push({ ...cue });
    }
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
  const labelById = new Map();
  for (const t of sortedTurns) {
    if (t.speakerId && !labelById.has(t.speakerId)) labelById.set(t.speakerId, t.speaker);
  }

  const assigned = transcriptSegments.map((seg) => {
    const segStart = Number(seg.start) || 0;
    const segEnd = Math.max(segStart, Number(seg.end) || segStart);
    const overlapBySpeaker = new Map();
    const firstTurnBySpeaker = new Map();

    for (const turn of sortedTurns) {
      if (turn.end <= segStart) continue;
      if (turn.start >= segEnd) break;
      const ov = Math.min(segEnd, turn.end) - Math.max(segStart, turn.start);
      if (ov > 0) {
        overlapBySpeaker.set(turn.speakerId, (overlapBySpeaker.get(turn.speakerId) || 0) + ov);
        if (!firstTurnBySpeaker.has(turn.speakerId)) firstTurnBySpeaker.set(turn.speakerId, turn.start);
      }
    }

    let chosenId = null;
    if (overlapBySpeaker.size > 0) {
      let bestOv = -1;
      let bestStart = Infinity;
      for (const [spkId, ov] of overlapBySpeaker.entries()) {
        const st = firstTurnBySpeaker.get(spkId) ?? Infinity;
        if (ov > bestOv + 1e-6 || (Math.abs(ov - bestOv) <= 1e-6 && st < bestStart)) {
          bestOv = ov;
          bestStart = st;
          chosenId = spkId;
        }
      }
    } else if (sortedTurns.length) {
      let bestDist = Infinity;
      let bestTurn = null;
      for (const turn of sortedTurns) {
        const dist = segEnd < turn.start ? turn.start - segEnd : segStart > turn.end ? segStart - turn.end : 0;
        if (dist < bestDist) {
          bestDist = dist;
          bestTurn = turn;
        }
      }
      if (bestTurn && bestDist <= maxNearestGapSec) {
        chosenId = bestTurn.speakerId;
      }
    }

    return {
      speakerId: chosenId,
      speaker: chosenId ? (labelById.get(chosenId) || chosenId) : "Unknown",
      start: round3(segStart),
      end: round3(segEnd),
      text: String(seg.text || "").trim(),
    };
  });

  // Merge adjacent segments assigned to the same speaker when no other speaker intervenes,
  // preserving individual aligned segments for caption-sized SRT/VTT export.
  const merged = [];
  for (const item of assigned) {
    const prev = merged[merged.length - 1];
    const gap = prev ? item.start - prev.end : Infinity;
    const otherIntervened =
      prev &&
      prev.speakerId &&
      item.speakerId === prev.speakerId &&
      gap > 0 &&
      sortedTurns.some(
        (t) =>
          t.speakerId !== prev.speakerId &&
          Math.min(t.end, item.start) - Math.max(t.start, prev.end) >= 0.25,
      );

    if (prev && prev.speakerId === item.speakerId && gap <= maxMergeGapSec && !otherIntervened) {
      prev.end = Math.max(prev.end, item.end);
      prev.text = prev.text ? `${prev.text} ${item.text}` : item.text;
      prev.segments.push({ start: item.start, end: item.end, text: item.text });
    } else {
      merged.push({
        ...item,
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
    text: block.text,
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
  const existingById = new Map((result.speakers || []).map((s) => [s.id, s]));
  const seen = new Set();
  const speakerMeta = [];

  for (const s of result.speakers || []) {
    if (alignedTurns.some((t) => t.speakerId === s.id)) {
      seen.add(s.id);
      speakerMeta.push({ id: s.id, label: s.label, color: s.color });
    }
  }
  for (const t of alignedTurns) {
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

/**
 * Pure-JS linear resampler to 16 kHz mono (fallback when OfflineAudioContext is unavailable).
 */
export function resamplePcmLinear(pcm, fromRate, toRate = SAMPLE_RATE) {
  if (!pcm?.length || fromRate === toRate) return pcm instanceof Float32Array ? pcm : Float32Array.from(pcm || []);
  const outLen = Math.max(1, Math.round((pcm.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(pcm.length - 1, lo + 1);
    const frac = pos - lo;
    out[i] = pcm[lo] + (pcm[hi] - pcm[lo]) * frac;
  }
  return out;
}
